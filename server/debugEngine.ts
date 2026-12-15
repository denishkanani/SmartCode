import fs from 'node:fs';
import path from 'node:path';
import {
  assertDebuggingIncidentBelongsToProject,
  assertTaskBelongsToProject,
  assertTerminalLogBelongsToProject,
  assertTerminalSessionBelongsToProject,
  createDebuggingIncident,
  createStagedChange,
  getExecutionPolicy,
  getProjectById,
  getProjectSettings,
  getTerminalLogById,
  listDebuggingIncidents,
  logActivity,
  nowIso,
  updateDebuggingIncident,
  updateTask,
} from './db.ts';
import {
  applyStagedChange,
  normalizeProviderId,
  prepareContextBudget,
  validateProposedFileOperations,
  type AgentPlanResult,
} from './aiEngine.ts';
import { analyzeProjectContext } from './contextEngine.ts';
import { detectErrorsFromOutput } from './errorDetector.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { computeLineDiff, readWorkspaceFile } from './files.ts';
import { syncProjectKnowledgeGraph } from './knowledgeGraph.ts';
import { retrieveProjectContext } from './memory.ts';
import { createMemoryEntry, retrieveRelevantMemories } from './memoryEngine.ts';
import { getProviderAdapter } from './providers.ts';
import { redactSecrets, resolveSafeWorkspacePath } from './security.ts';
import { detectProjectVerificationWorkflows, runVerificationWorkflow } from './testAutomation.ts';
import type {
  AiProviderId,
  DebuggingIncidentRecord,
  DetectedErrorItem,
  ErrorDetectionReport,
  MemoryEntryRecord,
  StagedChangeRecord,
  VerificationRunResult,
} from '../src/types/smartcode.ts';

export interface DebugPlannerOverrideInput {
  incident: DebuggingIncidentRecord;
  errorReport: ErrorDetectionReport;
  fileEntries: Array<{ path: string; content: string }>;
  memorySummary: string;
}

export interface DebugAnalysisResult {
  incident: DebuggingIncidentRecord;
  errorReport: ErrorDetectionReport;
  stagedChanges: StagedChangeRecord[];
  memoryMatchesCount: number;
  aiTransmissionUsed: boolean;
  aiProviderNotice: string | null;
}

const DEBUG_SYSTEM_PROMPT = `You are SMARTCODE's Autonomous Debugging Engine.
Rules:
1. Perform root-cause analysis strictly from the captured terminal error, stack trace, workspace files, and retrieved project memory.
2. Propose minimal, targeted repairs as complete updated fileContents inside fileOperations.
3. Never edit .git/, .env, private keys, or files outside the project workspace.
4. Propose a safe verification command that actually tests the fix.
5. Return strictly valid JSON matching the requested schema.`;

function toWorkspaceRelativePath(workspaceRoot: string, rawPath: string | null): string | null {
  if (!rawPath) return null;
  const cleaned = rawPath.trim().replace(/^file:\/\//, '');
  if (!cleaned) return null;

  try {
    const absRoot = path.resolve(workspaceRoot);
    if (path.isAbsolute(cleaned) || /^[a-zA-Z]:[/\\]/.test(cleaned)) {
      const resolved = path.resolve(cleaned);
      const rel = path.relative(absRoot, resolved).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return null;
      }
      resolveSafeWorkspacePath(absRoot, rel);
      return rel;
    }
    const normalized = cleaned.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    resolveSafeWorkspacePath(absRoot, normalized);
    return normalized;
  } catch {
    return null;
  }
}

function buildExcerptAroundLine(content: string, line: number | null): string {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return '';
  if (!line || line < 1) {
    return lines.slice(0, 80).join('\n');
  }
  const start = Math.max(0, line - 18);
  const end = Math.min(lines.length, line + 22);
  return lines
    .slice(start, end)
    .map((l, idx) => `${start + idx + 1}: ${l}`)
    .join('\n');
}

function pickVerificationCommand(
  projectId: string,
  executedCommand: string,
  candidateCommand?: string | null,
): string {
  const workflows = detectProjectVerificationWorkflows(projectId);
  if (candidateCommand && candidateCommand.trim()) {
    const matched = workflows.find((w) => w.command === candidateCommand.trim());
    if (matched) return matched.command;
  }
  if (executedCommand && /\b(test|lint|build|tsc|pytest|unittest|node\s+--test)\b/i.test(executedCommand)) {
    return executedCommand;
  }
  const testWf = workflows.find((w) => w.category === 'test');
  if (testWf) return testWf.command;
  const typeWf = workflows.find((w) => w.category === 'typecheck' || w.category === 'build');
  if (typeWf) return typeWf.command;
  return executedCommand || 'git status';
}

function buildDeterministicLocalRootCause(
  errorReport: ErrorDetectionReport,
  fileEntries: Array<{ path: string; content: string }>,
  priorMemories: MemoryEntryRecord[],
): {
  rootCauseAnalysis: string;
  repairPlan: string[];
  proposedSolution: string;
} {
  const primary: DetectedErrorItem | undefined = errorReport.errors[0];
  if (!primary) {
    return {
      rootCauseAnalysis:
        'Command failed without a specific stack trace pattern; inspect the full terminal output and workspace files.',
      repairPlan: [
        'Inspect command stderr and exit code.',
        'Check recent file edits or backups before re-running verification.',
      ],
      proposedSolution: 'Review the captured terminal stderr output and update the failing target.',
    };
  }

  const locationPart = primary.filePath
    ? ` at ${primary.filePath}${primary.line ? `:${primary.line}` : ''}${primary.column ? `:${primary.column}` : ''}`
    : '';
  const excerpt = primary.filePath
    ? fileEntries.find((f) => f.path === primary.filePath || f.path.endsWith(primary.filePath!))
    : fileEntries[0];
  const codeContext = excerpt ? `\n\nInspected file (${excerpt.path}):\n${buildExcerptAroundLine(excerpt.content, primary.line)}` : '';
  const memoryHint =
    priorMemories.length > 0
      ? `\n\nRelated project memory (${priorMemories[0]!.category}): ${priorMemories[0]!.title} — ${priorMemories[0]!.content.slice(0, 220)}`
      : '';

  const rootCauseAnalysis = `[LOCAL ANALYSIS — ${primary.category}${primary.code ? ` (${primary.code})` : ''}]${locationPart}: ${primary.message}${codeContext}${memoryHint}`;

  const repairPlan = [
    `Inspect ${primary.filePath || 'failing module'}${primary.line ? ` around line ${primary.line}` : ''} for ${primary.category.replace(/_/g, ' ')}.`,
    primary.suggestedNextStep,
    'Stage or edit the fix, inspect diffs, and re-run workspace verification to confirm resolution.',
  ];

  const proposedSolution =
    primary.suggestedNextStep +
    ' (LOCAL MODE active: no source files were sent to an external AI provider; switch to CLOUD AI MODE or connect an authorized provider for automated patch generation.)';

  return { rootCauseAnalysis, repairPlan, proposedSolution };
}

function stageValidatedOperations(
  projectId: string,
  workspaceRoot: string,
  incidentId: string,
  operations: AgentPlanResult['fileOperations'],
  agentRunId?: string | null,
): StagedChangeRecord[] {
  const { validOps } = validateProposedFileOperations(workspaceRoot, operations || []);
  const staged: StagedChangeRecord[] = [];
  for (const op of validOps.slice(0, 8)) {
    if (op.action === 'write' && typeof op.content === 'string') {
      let beforeContent = '';
      let baseHash: string | null = null;
      try {
        const existing = readWorkspaceFile(workspaceRoot, op.path);
        beforeContent = existing.content;
        baseHash = existing.hash;
      } catch {
        // new file
      }
      staged.push(
        createStagedChange({
          projectId,
          sessionId: null,
          runId: agentRunId ?? null,
          action: 'write',
          path: op.path,
          proposedContent: op.content,
          baseHash,
          reason: `[Debug ${incidentId}] ${op.reason || 'Proposed repair patch'}`,
          diff: computeLineDiff(beforeContent, op.content),
        }),
      );
    }
  }
  return staged;
}

/**
 * Runs the controlled autonomous debugging diagnosis & staged repair workflow:
 * 1. Captures command output + detects structured errors.
 * 2. Links incident to project/task/session/log.
 * 3. Retrieves Phase 6 project memory + safely reads referenced workspace files (no secrets).
 * 4. Runs root-cause analysis (CLOUD AI if explicitly authorized, or deterministic LOCAL analysis).
 * 5. Stages file diffs for explicit user approval (never overwrites silently before approval).
 */
export async function createOrAnalyzeDebugIncident(input: {
  projectId: string;
  terminalLogId?: string | null;
  command?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  taskId?: string | null;
  agentRunId?: string | null;
  terminalSessionId?: string | null;
  provider?: AiProviderId;
  maxRetries?: number;
  plannerOverride?: (ctx: DebugPlannerOverrideInput) => Promise<AgentPlanResult>;
}): Promise<DebugAnalysisResult> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  if (input.taskId) {
    assertTaskBelongsToProject(input.taskId, project.id);
  }
  if (input.terminalSessionId) {
    assertTerminalSessionBelongsToProject(input.terminalSessionId, project.id);
  }

  let terminalLog = null;
  if (input.terminalLogId) {
    terminalLog = assertTerminalLogBelongsToProject(input.terminalLogId, project.id);
  }

  const command = (input.command ?? terminalLog?.command ?? '').trim() || 'verification';
  const stdout = input.stdout ?? terminalLog?.stdout ?? '';
  const stderr = input.stderr ?? terminalLog?.stderr ?? '';
  const exitCode =
    input.exitCode !== undefined ? input.exitCode : (terminalLog?.exitCode ?? -1);
  const terminalSessionId = input.terminalSessionId ?? terminalLog?.terminalSessionId ?? null;

  const errorReport = detectErrorsFromOutput({
    command,
    stdout,
    stderr,
    exitCode,
    taskId: input.taskId ?? null,
  });

  const primaryCategory = errorReport.primaryCategory || 'unknown_error';
  const defaultVerifyCmd = pickVerificationCommand(project.id, command);

  let incident = createDebuggingIncident({
    projectId: project.id,
    taskId: input.taskId ?? null,
    terminalSessionId,
    terminalLogId: terminalLog?.id ?? null,
    agentRunId: input.agentRunId ?? null,
    commandExecuted: command,
    errorCategory: primaryCategory,
    errorDetails: errorReport.errors,
    verificationCommand: defaultVerifyCmd,
    maxRetries: input.maxRetries ?? 2,
    resolutionStatus: 'analyzing',
  });

  // Retrieve Phase 6 structured memory + project context
  const queryTerms = [
    command,
    primaryCategory,
    ...errorReport.errors.map((e) => `${e.code || ''} ${e.filePath || ''} ${e.message.slice(0, 80)}`),
  ]
    .filter(Boolean)
    .join(' ');
  const memoryContext = retrieveProjectContext(project.id, queryTerms, 3200);
  const memoryRetrieval = retrieveRelevantMemories(project.id, { query: queryTerms, maxItems: 8 });
  const priorMemories = memoryRetrieval.matches.map((m) => m.memory);

  // Safely read referenced workspace files (never reading secrets or outside workspace)
  const referencedRelPaths = new Set<string>();
  for (const errItem of errorReport.errors) {
    const rel = toWorkspaceRelativePath(project.rootPath, errItem.filePath);
    if (rel && !isSensitiveSecretFile(rel)) {
      referencedRelPaths.add(rel);
    }
  }
  for (const rel of memoryContext.matchedFiles) {
    if (!isSensitiveSecretFile(rel)) referencedRelPaths.add(rel);
  }

  const fileEntries: Array<{ path: string; content: string }> = [];
  for (const rel of Array.from(referencedRelPaths).slice(0, 6)) {
    try {
      const f = readWorkspaceFile(project.rootPath, rel);
      fileEntries.push({ path: f.path, content: f.content.slice(0, 4500) });
    } catch {
      // skip unreadable/missing file
    }
  }

  let rootCauseAnalysis = '';
  let repairPlan: string[] = [];
  let proposedSolution = '';
  let stagedChanges: StagedChangeRecord[] = [];
  let resolvedVerifyCmd = defaultVerifyCmd;
  let aiTransmissionUsed = false;
  let aiProviderNotice: string | null = null;

  const settings = getProjectSettings(project.id);
  const policy = getExecutionPolicy();
  const provider = normalizeProviderId(input.provider || settings.defaultProvider);

  if (input.plannerOverride) {
    const plan = await input.plannerOverride({
      incident,
      errorReport,
      fileEntries,
      memorySummary: memoryContext.assembledPromptContext,
    });
    rootCauseAnalysis = redactSecrets(plan.analysis || '');
    repairPlan = (plan.tasks || []).map((t) => redactSecrets(`${t.title}: ${t.description}`));
    proposedSolution = redactSecrets(plan.architectureNotes || plan.sessionSummary || plan.analysis || '');
    resolvedVerifyCmd = pickVerificationCommand(project.id, command, plan.verificationCommand);
    stagedChanges = stageValidatedOperations(
      project.id,
      project.rootPath,
      incident.id,
      plan.fileOperations || [],
      input.agentRunId,
    );
  } else if (policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) {
    try {
      const overview = analyzeProjectContext(project.id);
      const debugPrompt = [
        `Diagnose and fix this failing workspace command:`,
        `Command: ${redactSecrets(command)} (exit code ${exitCode})`,
        `Detected Errors:\n${JSON.stringify(errorReport.errors, null, 2)}`,
        `Stderr:\n${redactSecrets(stderr).slice(0, 2500)}`,
        `Stdout:\n${redactSecrets(stdout).slice(0, 1500)}`,
      ].join('\n\n');

      const budget = prepareContextBudget({
        provider,
        systemPrompt: DEBUG_SYSTEM_PROMPT,
        overviewText: overview.summaryText,
        memoryContext: memoryContext.assembledPromptContext,
        sessionSummary: '',
        recentHistory: [],
        fileEntries,
        userPrompt: debugPrompt,
        applyChanges: true,
      });

      const response = await getProviderAdapter(provider).executePlan({
        workspaceRoot: project.rootPath,
        systemPrompt: DEBUG_SYSTEM_PROMPT,
        promptPayload: budget.fullPrompt,
      });
      aiTransmissionUsed = true;

      rootCauseAnalysis = redactSecrets(response.plan.analysis || '');
      repairPlan = (response.plan.tasks || []).map((t) =>
        redactSecrets(`${t.title}: ${t.description}`),
      );
      proposedSolution = redactSecrets(
        response.plan.architectureNotes || response.plan.sessionSummary || response.plan.analysis || '',
      );
      resolvedVerifyCmd = pickVerificationCommand(
        project.id,
        command,
        response.plan.verificationCommand,
      );
      stagedChanges = stageValidatedOperations(
        project.id,
        project.rootPath,
        incident.id,
        response.plan.fileOperations || [],
        input.agentRunId,
      );
    } catch (err) {
      aiProviderNotice = redactSecrets(
        err instanceof Error ? err.message : 'External AI provider call failed; using local analysis.',
      );
      const local = buildDeterministicLocalRootCause(errorReport, fileEntries, priorMemories);
      rootCauseAnalysis = `${local.rootCauseAnalysis}\n\n[Provider Fallback Note]: ${aiProviderNotice}`;
      repairPlan = local.repairPlan;
      proposedSolution = local.proposedSolution;
    }
  } else {
    aiProviderNotice =
      'LOCAL MODE active: performed local structured diagnosis without transmitting workspace files to external AI providers.';
    const local = buildDeterministicLocalRootCause(errorReport, fileEntries, priorMemories);
    rootCauseAnalysis = local.rootCauseAnalysis;
    repairPlan = local.repairPlan;
    proposedSolution = local.proposedSolution;
  }

  incident = updateDebuggingIncident(incident.id, {
    rootCauseAnalysis,
    repairPlan,
    proposedSolution,
    stagedChangeIds: stagedChanges.map((s) => s.id),
    verificationCommand: resolvedVerifyCmd,
    resolutionStatus: stagedChanges.length > 0 ? 'staged' : 'unresolved',
  });

  if (input.taskId) {
    updateTask(input.taskId, {
      status: stagedChanges.length > 0 ? 'waiting_for_review' : 'failed',
      verificationOutput: `Debugging incident ${incident.id} (${primaryCategory}): ${errorReport.summary}`,
    });
  }

  logActivity(
    project.id,
    'debugging',
    `Analyzed failure (${primaryCategory}) in incident ${incident.id}: staged ${stagedChanges.length} fix diff(s).`,
    stagedChanges.length > 0 ? 'info' : 'warning',
  );

  return {
    incident,
    errorReport,
    stagedChanges,
    memoryMatchesCount: priorMemories.length,
    aiTransmissionUsed,
    aiProviderNotice,
  };
}

/**
 * Applies staged changes linked to a debugging incident after user approval (with automatic backup snapshot).
 */
export function applyDebugIncidentFix(
  incidentId: string,
  projectId: string,
  opts?: { forceOverwrite?: boolean },
): { incident: DebuggingIncidentRecord; appliedPaths: string[] } {
  const incident = assertDebuggingIncidentBelongsToProject(incidentId, projectId);
  const appliedPaths: string[] = [...incident.appliedChanges];

  for (const changeId of incident.stagedChangeIds) {
    try {
      const res = applyStagedChange(projectId, changeId, {
        forceOverwrite: opts?.forceOverwrite,
      });
      if (!appliedPaths.includes(res.staged.path)) {
        appliedPaths.push(res.staged.path);
      }
    } catch (err) {
      // Skip already accepted changes safely, rethrow conflicts/validation errors
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('already accepted')) {
        throw err;
      }
    }
  }

  const updated = updateDebuggingIncident(incident.id, {
    appliedChanges: appliedPaths,
  });

  if (updated.taskId) {
    updateTask(updated.taskId, {
      status: 'applying_changes',
      filesTouched: appliedPaths,
    });
  }

  return { incident: updated, appliedPaths };
}

/**
 * Runs post-fix verification, enforces retry limits, compares results against initial failure,
 * and writes ONLY verified resolutions into Phase 6 resolved_bugs memory.
 */
export async function verifyDebugIncidentFix(
  incidentId: string,
  projectId: string,
  opts?: { command?: string; approved?: boolean },
): Promise<{
  incident: DebuggingIncidentRecord;
  verification: VerificationRunResult | null;
  retryLimitReached: boolean;
  memoryEntry: MemoryEntryRecord | null;
}> {
  const incident = assertDebuggingIncidentBelongsToProject(incidentId, projectId);

  if (incident.attemptCount >= incident.maxRetries) {
    const blocked = updateDebuggingIncident(incident.id, {
      resolutionStatus: 'retry_limit_reached',
    });
    logActivity(
      projectId,
      'debugging',
      `Debugging incident ${incident.id} reached retry limit (${incident.attemptCount}/${incident.maxRetries}).`,
      'warning',
    );
    return {
      incident: blocked,
      verification: null,
      retryLimitReached: true,
      memoryEntry: null,
    };
  }

  const cmd = (opts?.command || incident.verificationCommand || incident.commandExecuted).trim();
  if (incident.taskId) {
    updateTask(incident.taskId, { status: 'verifying' });
  }

  const verification = await runVerificationWorkflow(projectId, {
    command: cmd,
    approved: opts?.approved,
    terminalSessionId: incident.terminalSessionId,
    taskId: incident.taskId,
  });

  // If the verification command itself requires user approval before running, do not count an attempt
  if (verification.approval) {
    return {
      incident,
      verification,
      retryLimitReached: false,
      memoryEntry: null,
    };
  }

  const nextAttempts = incident.attemptCount + 1;
  const verifText = redactSecrets(
    [verification.output, verification.stderr].filter(Boolean).join('\n'),
  ).slice(0, 6000);

  if (verification.passed) {
    const resolvedAt = nowIso();
    let memoryEntry: MemoryEntryRecord | null = null;
    try {
      memoryEntry = createMemoryEntry({
        projectId,
        category: 'resolved_bugs',
        title: `Verified fix (${incident.errorCategory}): ${incident.commandExecuted.slice(0, 80)}`,
        content: [
          `Root Cause: ${incident.rootCauseAnalysis.slice(0, 400)}`,
          `Applied Changes: ${incident.appliedChanges.join(', ') || 'None'}`,
          `Verified By: ${cmd} (exit 0 on attempt ${nextAttempts})`,
        ].join('\n'),
        sourceReference: `debug_incident:${incident.id}`,
        importanceScore: 85,
        verificationStatus: 'verified_fact',
        relatedFiles: incident.appliedChanges,
        relatedTaskIds: incident.taskId ? [incident.taskId] : [],
        relatedRunId: incident.agentRunId,
        changedBy: 'autonomous_debugger',
        changeReason: `Verified debugging resolution via ${cmd}`,
      });
      syncProjectKnowledgeGraph(projectId);
    } catch {
      // Non-fatal if memory entry cap reached
    }

    const resolved = updateDebuggingIncident(incident.id, {
      attemptCount: nextAttempts,
      verificationCommand: cmd,
      verificationResult: verifText || 'Passed with exit code 0',
      verificationExitCode: 0,
      resolutionStatus: 'resolved',
      resolvedAt,
      memoryEntryId: memoryEntry?.id ?? null,
    });

    if (resolved.taskId) {
      updateTask(resolved.taskId, {
        status: 'completed',
        verificationOutput: verifText || `Verified with exit code 0 via ${cmd}`,
      });
    }

    logActivity(
      projectId,
      'debugging',
      `Resolved debugging incident ${incident.id} after verification (${cmd}, exit 0).`,
      'success',
    );

    return {
      incident: resolved,
      verification,
      retryLimitReached: false,
      memoryEntry,
    };
  }

  // Failed or partially resolved — NEVER claim resolved in memory!
  const prevErrCount = incident.errorDetails.length;
  const newErrCount = verification.errorReport.errors.length;
  const prevPrimary = incident.errorDetails[0]?.category;
  const newPrimary = verification.errorReport.primaryCategory;
  const improved =
    (prevErrCount > 0 && newErrCount < prevErrCount) ||
    Boolean(prevPrimary && newPrimary && newPrimary !== prevPrimary);

  const nextStatus =
    nextAttempts >= incident.maxRetries
      ? 'retry_limit_reached'
      : improved
        ? 'partially_resolved'
        : 'unresolved';

  const updated = updateDebuggingIncident(incident.id, {
    attemptCount: nextAttempts,
    verificationCommand: cmd,
    verificationResult: verifText || `Failed with exit code ${verification.exitCode}`,
    verificationExitCode: verification.exitCode,
    resolutionStatus: nextStatus,
  });

  if (updated.taskId) {
    updateTask(updated.taskId, {
      status: 'failed',
      verificationOutput: verifText || `Verification failed (exit ${verification.exitCode})`,
    });
  }

  logActivity(
    projectId,
    'debugging',
    `Debugging verification attempt ${nextAttempts}/${updated.maxRetries} for ${updated.id} finished as "${nextStatus}".`,
    'warning',
  );

  return {
    incident: updated,
    verification,
    retryLimitReached: nextStatus === 'retry_limit_reached',
    memoryEntry: null,
  };
}

/**
 * Retries diagnosis on an unresolved/partially-resolved debugging incident if under retry limit.
 */
export async function retryDebugIncident(
  incidentId: string,
  projectId: string,
  opts?: {
    provider?: AiProviderId;
    plannerOverride?: (ctx: DebugPlannerOverrideInput) => Promise<AgentPlanResult>;
  },
): Promise<DebugAnalysisResult> {
  const existing = assertDebuggingIncidentBelongsToProject(incidentId, projectId);
  if (existing.attemptCount >= existing.maxRetries) {
    updateDebuggingIncident(existing.id, { resolutionStatus: 'retry_limit_reached' });
    throw new Error(
      `Retry limit reached (${existing.attemptCount}/${existing.maxRetries} verification attempts). Review diagnostics manually before retrying.`,
    );
  }

  const latestLog = existing.terminalLogId ? getTerminalLogById(existing.terminalLogId) : null;
  const stderrToAnalyze = existing.verificationResult || latestLog?.stderr || '';
  const analysis = await createOrAnalyzeDebugIncident({
    projectId,
    terminalLogId: null,
    command: existing.verificationCommand || existing.commandExecuted,
    stdout: latestLog?.stdout || '',
    stderr: stderrToAnalyze,
    exitCode: existing.verificationExitCode ?? -1,
    taskId: existing.taskId,
    agentRunId: existing.agentRunId,
    terminalSessionId: existing.terminalSessionId,
    provider: opts?.provider,
    maxRetries: existing.maxRetries,
    plannerOverride: opts?.plannerOverride,
  });

  // Preserve cumulative attempt count on the newly refreshed incident or link cleanly
  const merged = updateDebuggingIncident(analysis.incident.id, {
    attemptCount: existing.attemptCount,
  });
  return {
    ...analysis,
    incident: merged,
  };
}

export { listDebuggingIncidents };
