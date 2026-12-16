import path from 'node:path';
import {
  getDb,
  getProjectById,
  listMultiAgentWorkflows,
  listTerminalLogs,
  newId,
  nowIso,
} from '../db.ts';
import { listDebuggingIncidents } from '../debugEngine.ts';
import { detectErrorsFromOutput } from '../errorDetector.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { getGitCommitDetail, getLocalGitStatus } from '../git.ts';
import { redactSecrets } from '../security.ts';
import { detectProjectVerificationWorkflows } from '../testAutomation.ts';
import type {
  DetectedErrorCategory,
  ErrorCorrelationCluster,
  ErrorCorrelationReport,
} from '../../src/types/smartcode.ts';

function normalizeErrorSignature(category: string, message: string): string {
  const cleaned = redactSecrets(message)
    .toLowerCase()
    .replace(/\b0x[a-f0-9]+\b/g, '<hex>')
    .replace(/:\d+:\d+/g, ':<line>:<col>')
    .replace(/\bline \d+\b/g, 'line <n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${category}::${cleaned || 'generic_error'}`;
}

function extractWorkspaceRelativeFiles(text: string, workspaceRoot: string): string[] {
  const found = new Set<string>();
  const normRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const matches = text.matchAll(/(?:[A-Za-z]:[\\/]|[/.])?[A-Za-z0-9_./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|sql)/g);
  for (const m of matches) {
    let candidate = m[0]!.replace(/\\/g, '/');
    if (normRoot && candidate.startsWith(normRoot + '/')) {
      candidate = candidate.slice(normRoot.length + 1);
    }
    candidate = candidate.replace(/^\.\//, '').replace(/^\/+/, '');
    if (!candidate || candidate.includes('..') || candidate.startsWith('node_modules/') || isSensitiveSecretFile(candidate)) {
      continue;
    }
    found.add(candidate);
  }
  return Array.from(found).slice(0, 15);
}

function syncErrorClustersToKnowledgeGraph(
  projectId: string,
  clusters: ErrorCorrelationCluster[],
): boolean {
  if (clusters.length === 0) return false;
  const db = getDb();
  const ts = nowIso();
  try {
    for (const cluster of clusters.slice(0, 20)) {
      const nodeId = `kn_err_${cluster.id}`;
      db.prepare(
        `INSERT INTO knowledge_nodes
          (id, project_id, node_type, label, external_ref, summary, metadata_json, created_at, updated_at)
         VALUES (?, ?, 'error_pattern', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, node_type, external_ref)
         DO UPDATE SET label = excluded.label, summary = excluded.summary, metadata_json = excluded.metadata_json, updated_at = excluded.updated_at`,
      ).run(
        nodeId,
        projectId,
        `${cluster.category} (${cluster.occurrences}x)`,
        cluster.signature,
        cluster.messageSample.slice(0, 240),
        JSON.stringify({
          status: cluster.status,
          occurrences: cluster.occurrences,
          affectedFiles: cluster.affectedFiles,
        }),
        ts,
        ts,
      );

      for (const filePath of cluster.affectedFiles.slice(0, 5)) {
        const fileNode = db
          .prepare(`SELECT id FROM knowledge_nodes WHERE project_id = ? AND node_type = 'file' AND external_ref = ?`)
          .get(projectId, filePath) as Record<string, unknown> | undefined;
        if (fileNode?.['id']) {
          db.prepare(
            `INSERT OR IGNORE INTO knowledge_edges
              (id, project_id, from_node_id, to_node_id, relation, weight, metadata_json, created_at)
             VALUES (?, ?, ?, ?, 'error_impacts', ?, ?, ?)`,
          ).run(
            newId('kedge'),
            projectId,
            nodeId,
            String(fileNode['id']),
            Math.min(5, cluster.occurrences),
            JSON.stringify({ category: cluster.category }),
            ts,
          );
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function runErrorCorrelation(options: {
  projectId: string;
  syncGraph?: boolean;
}): ErrorCorrelationReport {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const incidents = listDebuggingIncidents(project.id, { limit: 60 });
  const logs = listTerminalLogs(project.id, 80);
  const workflows = listMultiAgentWorkflows(project.id, 30);
  const testWorkflows = detectProjectVerificationWorkflows(project.id);

  interface RawEvent {
    category: DetectedErrorCategory;
    message: string;
    timestamp: string;
    resolved: boolean;
    verifiedFixNote: string | null;
    files: string[];
    terminalLogId?: string;
    incidentId?: string;
    workflowId?: string;
  }

  const events: RawEvent[] = [];

  for (const inc of incidents) {
    const primaryMsg = inc.errorDetails[0]?.message || inc.rootCauseAnalysis || inc.commandExecuted;
    const files = new Set<string>(extractWorkspaceRelativeFiles(primaryMsg + '\n' + inc.rootCauseAnalysis, project.rootPath));
    for (const d of inc.errorDetails) {
      if (d.filePath) {
        for (const f of extractWorkspaceRelativeFiles(d.filePath, project.rootPath)) files.add(f);
      }
    }
    events.push({
      category: inc.errorCategory,
      message: primaryMsg,
      timestamp: inc.updatedAt || inc.createdAt,
      resolved: inc.resolutionStatus === 'resolved',
      verifiedFixNote: inc.resolutionStatus === 'resolved' && inc.verificationResult ? inc.proposedSolution : null,
      files: Array.from(files),
      incidentId: inc.id,
      terminalLogId: inc.terminalLogId || undefined,
    });
  }

  for (const log of logs) {
    if (log.status !== 'failed' && (log.exitCode === null || log.exitCode === 0)) continue;
    const detected = detectErrorsFromOutput({
      command: log.command,
      stdout: log.stdout,
      stderr: log.stderr,
      exitCode: log.exitCode,
    });
    if (detected.errors.length === 0) {
      events.push({
        category: 'unknown_error',
        message: `${log.command} exited with ${log.exitCode ?? 'failure'}`,
        timestamp: log.finishedAt || log.startedAt,
        resolved: false,
        verifiedFixNote: null,
        files: extractWorkspaceRelativeFiles(`${log.stderr}\n${log.stdout}`, project.rootPath),
        terminalLogId: log.id,
      });
    } else {
      for (const err of detected.errors.slice(0, 3)) {
        const files = extractWorkspaceRelativeFiles(
          `${err.filePath || ''}\n${err.message}\n${err.stackTrace || ''}`,
          project.rootPath,
        );
        events.push({
          category: err.category,
          message: err.message,
          timestamp: log.finishedAt || log.startedAt,
          resolved: false,
          verifiedFixNote: null,
          files,
          terminalLogId: log.id,
        });
      }
    }
  }

  for (const wf of workflows) {
    if (wf.status !== 'failed') continue;
    const failedSteps = wf.steps.filter((s) => s.status === 'failed');
    for (const step of failedSteps) {
      events.push({
        category: 'unknown_error',
        message: step.outputSummary || `Workflow step ${step.title} failed`,
        timestamp: step.finishedAt || wf.updatedAt,
        resolved: false,
        verifiedFixNote: null,
        files: extractWorkspaceRelativeFiles(step.outputSummary, project.rootPath),
        workflowId: wf.id,
      });
    }
  }

  // Recent git commits (inspect last 8 commits for file correlation)
  const commitIndex: Array<{ hash: string; subject: string; date: string; files: Set<string> }> = [];
  const gitStatus = getLocalGitStatus(project.rootPath, project.id);
  if (gitStatus.isGitRepo) {
    for (const c of gitStatus.commits.slice(0, 8)) {
      try {
        const detail = getGitCommitDetail(project.id, c.fullHash || c.hash);
        commitIndex.push({
          hash: c.hash,
          subject: c.message,
          date: c.date,
          files: new Set(detail.files.map((f) => f.path)),
        });
      } catch {
        // ignore commit lookup failures
      }
    }
  }

  // Group into clusters
  const clusterMap = new Map<
    string,
    {
      category: DetectedErrorCategory;
      signature: string;
      occurrences: number;
      unresolvedCount: number;
      firstSeenAt: string;
      latestSeenAt: string;
      messageSample: string;
      files: Set<string>;
      terminalLogIds: Set<string>;
      incidentIds: Set<string>;
      workflowIds: Set<string>;
      verifiedFixes: string[];
    }
  >();

  for (const ev of events) {
    const signature = normalizeErrorSignature(ev.category, ev.message);
    let entry = clusterMap.get(signature);
    if (!entry) {
      entry = {
        category: ev.category,
        signature,
        occurrences: 0,
        unresolvedCount: 0,
        firstSeenAt: ev.timestamp,
        latestSeenAt: ev.timestamp,
        messageSample: redactSecrets(ev.message).slice(0, 320),
        files: new Set(),
        terminalLogIds: new Set(),
        incidentIds: new Set(),
        workflowIds: new Set(),
        verifiedFixes: [],
      };
      clusterMap.set(signature, entry);
    }
    entry.occurrences++;
    if (!ev.resolved) entry.unresolvedCount++;
    if (ev.timestamp < entry.firstSeenAt) entry.firstSeenAt = ev.timestamp;
    if (ev.timestamp > entry.latestSeenAt) entry.latestSeenAt = ev.timestamp;
    for (const f of ev.files) entry.files.add(f);
    if (ev.terminalLogId) entry.terminalLogIds.add(ev.terminalLogId);
    if (ev.incidentId) entry.incidentIds.add(ev.incidentId);
    if (ev.workflowId) entry.workflowIds.add(ev.workflowId);
    if (ev.verifiedFixNote) entry.verifiedFixes.push(ev.verifiedFixNote);
  }

  const clusters: ErrorCorrelationCluster[] = [];
  for (const entry of clusterMap.values()) {
    const affectedFiles = Array.from(entry.files);
    const linkedCommits: ErrorCorrelationCluster['linkedCommits'] = [];
    for (const c of commitIndex) {
      const matchedFiles = affectedFiles.filter((f) => c.files.has(f));
      if (matchedFiles.length > 0) {
        linkedCommits.push({
          hash: c.hash,
          subject: c.subject,
          date: c.date,
          matchedFiles,
        });
      }
    }

    const suggestedTests = testWorkflows
      .filter(
        (w) =>
          w.category === 'test' ||
          w.category === 'typecheck' ||
          affectedFiles.some((f) => w.command.includes(path.posix.basename(f, path.posix.extname(f)))),
      )
      .map((w) => w.command)
      .slice(0, 4);

    const possibleCauses: Array<{ description: string; verified: boolean }> = [];
    for (const fix of entry.verifiedFixes.slice(0, 2)) {
      possibleCauses.push({ description: `Previously resolved via: ${fix}`, verified: true });
    }
    if (possibleCauses.length === 0) {
      if (linkedCommits.length > 0) {
        possibleCauses.push({
          description: `Recent commit ${linkedCommits[0]!.hash} touched correlated file(s): ${linkedCommits[0]!.matchedFiles.join(', ')} (unverified hypothesis).`,
          verified: false,
        });
      } else {
        possibleCauses.push({
          description: `Observed ${entry.category.replace(/_/g, ' ')} pattern; inspect stack/files to confirm root cause (unverified).`,
          verified: false,
        });
      }
    }

    const status: ErrorCorrelationCluster['status'] =
      entry.unresolvedCount === 0
        ? 'resolved'
        : entry.occurrences >= 2
          ? 'recurring'
          : 'unresolved';

    clusters.push({
      id: newId('errcl'),
      signature: entry.signature,
      category: entry.category,
      occurrences: entry.occurrences,
      unresolvedCount: entry.unresolvedCount,
      status,
      firstSeenAt: entry.firstSeenAt,
      latestSeenAt: entry.latestSeenAt,
      messageSample: entry.messageSample,
      affectedFiles,
      linkedCommits,
      linkedTerminalLogIds: Array.from(entry.terminalLogIds),
      linkedIncidentIds: Array.from(entry.incidentIds),
      linkedWorkflowIds: Array.from(entry.workflowIds),
      suggestedTests,
      possibleCauses,
    });
  }

  clusters.sort((a, b) => b.unresolvedCount - a.unresolvedCount || b.occurrences - a.occurrences);

  const syncedToGraph = options.syncGraph !== false
    ? syncErrorClustersToKnowledgeGraph(project.id, clusters)
    : false;

  const recurringPatternCount = clusters.filter((c) => c.occurrences >= 2).length;
  const unresolvedIncidentCount = incidents.filter((i) => i.resolutionStatus !== 'resolved').length;

  return {
    projectId: project.id,
    generatedAt: nowIso(),
    totalErrorsAnalyzed: events.length,
    unresolvedIncidentCount,
    recurringPatternCount,
    clusters: clusters.slice(0, 40),
    summary:
      clusters.length === 0
        ? 'No recorded terminal, workflow, or debugging errors found for correlation.'
        : `Correlated ${events.length} error event(s) into ${clusters.length} cluster(s) (${recurringPatternCount} recurring pattern(s), ${unresolvedIncidentCount} unresolved incident(s)).`,
    syncedToGraph,
    usesExternalAiApi: false,
  };
}
