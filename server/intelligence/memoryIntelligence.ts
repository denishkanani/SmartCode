import {
  getLatestDependencyReport,
  getLatestPerformanceReport,
  getLatestProjectAnalysisReport,
  getProjectById,
  listRefactoringProposals,
  listSecurityAuditReports,
  listTerminalLogs,
  nowIso,
} from '../db.ts';
import { listDebuggingIncidents } from '../debugEngine.ts';
import { syncProjectKnowledgeGraph } from '../knowledgeGraph.ts';
import {
  createMemoryEntry,
  listMemoryEntries,
  updateMemoryEntry,
} from '../memoryEngine.ts';
import type {
  MemoryCategory,
  MemoryEntryRecord,
  MemoryVerificationStatus,
} from '../../src/types/smartcode.ts';
import { runErrorCorrelation } from './errorCorrelation.ts';

function normalizeKey(category: MemoryCategory, sourceReference: string, title: string): string {
  return `${category}::${sourceReference.trim().toLowerCase()}::${title.trim().toLowerCase()}`;
}

export interface MemoryIntelligenceSyncResult {
  projectId: string;
  syncedAt: string;
  createdCount: number;
  updatedCount: number;
  deduplicatedCount: number;
  knowledgeGraphSynced: { nodeCount: number; edgeCount: number };
  entriesAffected: MemoryEntryRecord[];
}

/**
 * Indexes verified engineering facts (architecture, dependency health, refactoring history,
 * resolved fixes, test verification runs) and unverified debt/warning notes into Phase 6
 * Structured Memory with strict deduplication so repeated runs never spam duplicate rows.
 */
export function syncProjectMemoryIntelligence(projectId: string): MemoryIntelligenceSyncResult {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const existing = listMemoryEntries(projectId, { limit: 200 }).entries;
  const existingByKey = new Map<string, MemoryEntryRecord>();
  for (const item of existing) {
    existingByKey.set(normalizeKey(item.category, item.sourceReference, item.title), item);
  }

  const createdOrUpdated: MemoryEntryRecord[] = [];
  let createdCount = 0;
  let updatedCount = 0;
  let deduplicatedCount = 0;

  const upsertFact = (input: {
    category: MemoryCategory;
    title: string;
    content: string;
    sourceReference: string;
    importanceScore: number;
    verificationStatus: MemoryVerificationStatus;
    relatedFiles?: string[];
  }) => {
    const key = normalizeKey(input.category, input.sourceReference, input.title);
    const prev = existingByKey.get(key);
    if (prev) {
      if (
        prev.content.trim() === input.content.trim() &&
        prev.verificationStatus === input.verificationStatus
      ) {
        deduplicatedCount++;
        return;
      }
      const updated = updateMemoryEntry(projectId, prev.id, {
        content: input.content,
        importanceScore: input.importanceScore,
        verificationStatus: input.verificationStatus,
        relatedFiles: input.relatedFiles,
        changeReason: 'Refreshed by Phase 11 local memory intelligence sync',
        changedBy: 'system',
      });
      existingByKey.set(key, updated);
      createdOrUpdated.push(updated);
      updatedCount++;
      return;
    }

    const created = createMemoryEntry({
      projectId,
      category: input.category,
      title: input.title,
      content: input.content,
      sourceReference: input.sourceReference,
      importanceScore: input.importanceScore,
      verificationStatus: input.verificationStatus,
      relatedFiles: input.relatedFiles || [],
    });
    existingByKey.set(key, created);
    createdOrUpdated.push(created);
    createdCount++;
  };

  // 1. Architecture & mapping facts
  const mapReport = getLatestProjectAnalysisReport(projectId);
  if (mapReport) {
    upsertFact({
      category: 'architecture_decisions',
      title: 'Mapped Project Architecture & Entry Points',
      content: `${mapReport.architectureSummary}\nEntry points: ${mapReport.entryPoints.join(', ') || 'none'}.\nCircular cycles: ${mapReport.circularDependencies.length}. Orphaned files: ${mapReport.orphanedFiles.length}.`,
      sourceReference: 'phase11:project_map',
      importanceScore: 85,
      verificationStatus: 'verified_fact',
      relatedFiles: mapReport.entryPoints.slice(0, 10),
    });

    if (mapReport.circularDependencies.length > 0 || mapReport.duplicateBlocks.length > 0) {
      upsertFact({
        category: 'technical_limitations',
        title: 'Detected Circular Dependencies & Code Duplication Debt',
        content: `Circular dependency cycles: ${mapReport.circularDependencies.length}. Duplicate >=5-line blocks: ${mapReport.duplicateBlocks.length}. Orphaned files: ${mapReport.orphanedFiles.length}.`,
        sourceReference: 'phase11:tech_debt_map',
        importanceScore: 72,
        verificationStatus: 'verified_fact',
        relatedFiles: mapReport.circularDependencies.flat().slice(0, 10),
      });
    }
  }

  // 2. Dependency snapshot
  const depReport = getLatestDependencyReport(projectId);
  if (depReport) {
    upsertFact({
      category: 'dependencies',
      title: 'Local Dependency Audit Summary',
      content: depReport.summary,
      sourceReference: 'phase11:dependency_audit',
      importanceScore: 80,
      verificationStatus: 'verified_fact',
      relatedFiles: depReport.manifestsInspected,
    });
  }

  // 3. Refactoring history
  const refactors = listRefactoringProposals(projectId, 15).filter(
    (r) => r.status === 'applied_verified' || r.status === 'approved_applied',
  );
  for (const ref of refactors.slice(0, 5)) {
    upsertFact({
      category: 'completed_features',
      title: `Applied Refactor: ${ref.title}`,
      content: `${ref.description} Backup ID: ${ref.backupId || 'none'}. Verification passed: ${ref.verificationPassed === true ? 'yes' : ref.verificationPassed === false ? 'no' : 'not run'}.`,
      sourceReference: `phase11:refactor:${ref.id}`,
      importanceScore: 70,
      verificationStatus: ref.verificationPassed === true ? 'verified_fact' : 'ai_assumption',
      relatedFiles: ref.targetFiles,
    });
  }

  // 4. Performance warnings (explicitly labeled unverified optimization/warning notes vs verified metrics)
  const perfReport = getLatestPerformanceReport(projectId);
  if (perfReport && (perfReport.measuredIssues.length > 0 || perfReport.staticWarnings.length > 0)) {
    upsertFact({
      category: 'technical_limitations',
      title: 'Local Performance & Complexity Hotspots',
      content: `${perfReport.summary}\nTop hotspots: ${perfReport.hotspots
        .slice(0, 5)
        .map((h) => `${h.filePath} (${h.lines} lines, complexity ${h.maxComplexity})`)
        .join('; ')}.`,
      sourceReference: 'phase11:performance_audit',
      importanceScore: 68,
      verificationStatus: perfReport.measuredIssues.length > 0 ? 'verified_fact' : 'ai_assumption',
      relatedFiles: perfReport.hotspots.slice(0, 5).map((h) => h.filePath),
    });
  }

  // 5. Latest Security audit
  const secReport = listSecurityAuditReports(projectId, 1)[0];
  if (secReport) {
    upsertFact({
      category: 'deployment_config',
      title: 'Local Security Hygiene Audit Snapshot',
      content: `Score ${secReport.score}/100 across ${secReport.filesScanned} file(s). ${secReport.summary}`,
      sourceReference: 'phase11:security_audit',
      importanceScore: 88,
      verificationStatus: 'verified_fact',
    });
  }

  // 6. Testing verification history
  const recentVerify = listTerminalLogs(projectId, 20).find((l) =>
    /\b(?:test|tsc|build|lint)\b/i.test(l.command),
  );
  if (recentVerify) {
    upsertFact({
      category: 'testing_verification',
      title: 'Latest Verification Run Result',
      content: `Command "${recentVerify.command}" finished with status=${recentVerify.status} (exitCode=${recentVerify.exitCode ?? 'null'}) at ${recentVerify.finishedAt || recentVerify.startedAt}.`,
      sourceReference: `phase11:verify:${recentVerify.id}`,
      importanceScore: 84,
      verificationStatus: recentVerify.status === 'completed' && recentVerify.exitCode === 0 ? 'verified_fact' : 'pending_decision',
    });
  }

  // 7. Resolved bug fixes & repeated error clusters
  const resolvedBugs = listDebuggingIncidents(projectId, { limit: 15 }).filter(
    (i) => i.resolutionStatus === 'resolved',
  );
  for (const bug of resolvedBugs.slice(0, 5)) {
    upsertFact({
      category: 'resolved_bugs',
      title: `Verified Bug Fix: ${bug.errorCategory} (${bug.commandExecuted.slice(0, 48)})`,
      content: `Fix: ${bug.proposedSolution}\nVerification: ${bug.verificationResult || 'verified'}`,
      sourceReference: `phase11:bugfix:${bug.id}`,
      importanceScore: 86,
      verificationStatus: bug.verificationExitCode === 0 ? 'verified_fact' : 'ai_assumption',
    });
  }

  const corr = runErrorCorrelation({ projectId, syncGraph: true });
  for (const cluster of corr.clusters.filter((c) => c.occurrences >= 2 && c.unresolvedCount > 0).slice(0, 4)) {
    upsertFact({
      category: 'known_bugs',
      title: `Recurring Error (${cluster.occurrences}x): ${cluster.category}`,
      content: `Message: ${cluster.messageSample}\nPossible causes (unverified unless noted): ${cluster.possibleCauses.map((p) => p.description).join(' ')}`,
      sourceReference: `phase11:err_cluster:${cluster.signature.slice(0, 64)}`,
      importanceScore: 78,
      verificationStatus: 'ai_assumption',
      relatedFiles: cluster.affectedFiles,
    });
  }

  const graphRes = syncProjectKnowledgeGraph(projectId);

  return {
    projectId,
    syncedAt: nowIso(),
    createdCount,
    updatedCount,
    deduplicatedCount,
    knowledgeGraphSynced: { nodeCount: graphRes.nodeCount, edgeCount: graphRes.edgeCount },
    entriesAffected: createdOrUpdated,
  };
}
