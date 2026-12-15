import {
  assertGitHubIssueRunBelongsToProject,
  createGitHubIssueRun,
  createGitHubPrDraft,
  createStagedChange,
  createTask,
  getExecutionPolicy,
  getProjectById,
  listTasks,
  logActivity,
  updateGitHubIssueRun,
  updateTask,
} from './db.ts';
import { validateProposedFileOperations, type AgentPlanResult } from './aiEngine.ts';
import { analyzeProjectContext } from './contextEngine.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { computeLineDiff, readWorkspaceFile } from './files.ts';
import { getLocalGitStatus, getGitFileDiff } from './git.ts';
import { getGitHubIssue } from './github.ts';
import { syncProjectKnowledgeGraph } from './knowledgeGraph.ts';
import { createMemoryEntry, retrieveRelevantMemories } from './memoryEngine.ts';
import { getProviderAdapter } from './providers.ts';
import { redactSecrets, validateGitOwnerRepo, validateGitRefName } from './security.ts';
import { detectProjectVerificationWorkflows, runVerificationWorkflow } from './testAutomation.ts';
import type {
  AiProviderId,
  GitHubIssueRunRecord,
  GitHubIssueSummary,
  GitHubPrDraftRecord,
  VerificationRunResult,
} from '../src/types/smartcode.ts';

function extractFileMentionsFromIssue(text: string, knownPaths: string[]): string[] {
  const lowerText = text.toLowerCase();
  const matched: string[] = [];
  for (const rel of knownPaths) {
    if (isSensitiveSecretFile(rel)) continue;
    const base = rel.split('/').pop()?.toLowerCase() || '';
    if (lowerText.includes(rel.toLowerCase()) || (base.length >= 5 && lowerText.includes(base))) {
      matched.push(rel);
    }
    if (matched.length >= 8) break;
  }
  return matched;
}

/**
 * Analyzes a real GitHub issue with local workspace context + Phase 6 Project Memory,
 * generates a structured fix plan + staged file diffs (never auto-applying edits or auto-closing),
 * and links the workflow to a SmartCode Task and persistent `github_issue_runs` record.
 */
export async function prepareAndSolveGitHubIssue(input: {
  projectId: string;
  accessToken: string;
  ownerRepo: string;
  issueNumber: number;
  provider?: AiProviderId;
  sessionId?: string | null;
  plannerOverride?: (ctx: {
    issue: GitHubIssueSummary;
    affectedFiles: string[];
    memoryContext: string;
  }) => Promise<AgentPlanResult>;
}): Promise<{
  issue: GitHubIssueSummary;
  run: GitHubIssueRunRecord;
  stagedChangesCount: number;
}> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const ownerRepo = validateGitOwnerRepo(input.ownerRepo);
  const issue = await getGitHubIssue(input.accessToken, ownerRepo, input.issueNumber);

  const overview = analyzeProjectContext(project.id);
  const candidatePaths = Array.from(
    new Set([
      ...overview.importantFiles.map((f) => f.path),
      ...overview.entryPoints,
      ...overview.testFiles,
    ]),
  ).filter((p) => !isSensitiveSecretFile(p));

  const issueText = `${issue.title}\n${issue.body}`;
  const mentioned = extractFileMentionsFromIssue(issueText, candidatePaths);
  const affectedFiles = mentioned.length > 0 ? mentioned : candidatePaths.slice(0, 5);

  const memoryResult = retrieveRelevantMemories(project.id, {
    query: `${issue.title} ${issue.body}`.slice(0, 400),
    relatedFiles: affectedFiles,
    maxItems: 8,
    maxChars: 2400,
  });

  const workflows = detectProjectVerificationWorkflows(project.id);
  const suggestedVerifyCmd = workflows[0]?.command || null;

  const task = createTask({
    projectId: project.id,
    sessionId: input.sessionId ?? project.activeSessionId,
    title: `Solve GitHub Issue #${issue.number}: ${issue.title.slice(0, 100)}`,
    description: issue.body.slice(0, 1000) || issue.title,
    status: 'analyzing',
    priority: 'high',
    filesTouched: affectedFiles,
  });

  const issueRun = createGitHubIssueRun({
    projectId: project.id,
    ownerRepo,
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueUrl: issue.htmlUrl,
    taskId: task.id,
    status: 'analyzing',
    affectedFiles,
    verificationCommand: suggestedVerifyCmd,
  });

  let planResult: AgentPlanResult;
  const policy = getExecutionPolicy();

  if (input.plannerOverride) {
    planResult = await input.plannerOverride({
      issue,
      affectedFiles,
      memoryContext: memoryResult.formattedBlock,
    });
  } else if (policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) {
    const fileSnippets = affectedFiles
      .slice(0, 5)
      .map((rel) => {
        try {
          const read = readWorkspaceFile(project.rootPath, rel);
          if (read.excludedFromAi) return '';
          return `### ${rel}\n\`\`\`\n${redactSecrets(read.content).slice(0, 3500)}\n\`\`\``;
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .join('\n\n');

    const adapter = getProviderAdapter(input.provider || 'gemini');
    const resp = await adapter.executePlan({
      workspaceRoot: project.rootPath,
      systemPrompt:
        'Solve the GitHub issue for this local codebase. Return strictly JSON matching AgentPlanResult with complete updated file content inside fileOperations and a real verificationCommand.',
      promptPayload: [
        `GitHub Repository: ${ownerRepo}`,
        `Issue #${issue.number}: ${issue.title}`,
        `Labels: ${issue.labels.join(', ') || 'none'}`,
        `Issue Body:\n${redactSecrets(issue.body || '(no description)')}`,
        memoryResult.formattedBlock ? `Relevant Project Memory:\n${memoryResult.formattedBlock}` : '',
        fileSnippets ? `Workspace Files:\n${fileSnippets}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      timeoutMs: 35000,
    });
    planResult = resp.plan;
  } else {
    // LOCAL MODE: prepare deterministic investigation plan without uploading source code externally
    planResult = {
      analysis: `LOCAL MODE analysis for GitHub Issue #${issue.number} ("${issue.title}"). Matched ${affectedFiles.length} local workspace file(s): ${affectedFiles.join(', ') || 'none'}. Cloud AI source code upload is disabled while LOCAL MODE is active.`,
      architectureNotes: 'Inspect matched workspace files, apply targeted edits safely, and verify before closing.',
      tasks: [
        {
          title: `Inspect affected files (${affectedFiles.slice(0, 3).join(', ') || 'workspace'})`,
          description: `Review issue #${issue.number} requirements against local implementation.`,
          priority: 'high',
        },
        {
          title: 'Stage fix & run workspace test suite',
          description: 'Apply proposed changes via diff review and confirm tests pass before claiming resolved.',
          priority: 'high',
        },
      ],
      fileOperations: [],
      verificationCommand: suggestedVerifyCmd || undefined,
      sessionSummary: `Analyzed Issue #${issue.number} locally (${affectedFiles.length} candidate files).`,
    };
  }

  // Stage valid file operations cleanly (never silently overwrite workspace files or auto-close issue)
  const { validOps } = validateProposedFileOperations(
    project.rootPath,
    planResult.fileOperations || [],
  );

  const stagedChangeIds: string[] = [];
  const stagedFilePaths = new Set<string>(affectedFiles);

  for (const op of validOps) {
    let baseContent = '';
    let baseHash: string | null = null;
    try {
      const existing = readWorkspaceFile(project.rootPath, op.path);
      if (existing.excludedFromAi) continue;
      baseContent = existing.content;
      baseHash = existing.hash;
    } catch {
      baseContent = '';
    }

    const diff =
      op.action === 'delete'
        ? computeLineDiff(baseContent, '')
        : computeLineDiff(baseContent, op.content ?? '');

    const staged = createStagedChange({
      projectId: project.id,
      sessionId: input.sessionId ?? project.activeSessionId,
      runId: issueRun.id,
      action: op.action,
      path: op.path,
      proposedContent: op.content ?? null,
      baseHash,
      reason: op.reason || `Fix for GitHub Issue #${issue.number}`,
      diff,
    });
    stagedChangeIds.push(staged.id);
    stagedFilePaths.add(op.path);
  }

  const nextStatus = stagedChangeIds.length > 0 ? 'staged' : 'analyzing';
  updateTask(task.id, {
    status: stagedChangeIds.length > 0 ? 'waiting_for_review' : 'pending',
    filesTouched: Array.from(stagedFilePaths),
  });

  const updatedRun = updateGitHubIssueRun(issueRun.id, {
    status: nextStatus,
    analysis: redactSecrets(planResult.analysis || ''),
    plan: (planResult.tasks || []).map((t) => t.title),
    affectedFiles: Array.from(stagedFilePaths),
    stagedChangeIds,
    verificationCommand: planResult.verificationCommand || suggestedVerifyCmd,
  });

  // Record unverified analysis note in Phase 6 memory as ai_assumption (NEVER verified_fact until tests pass)
  try {
    createMemoryEntry({
      projectId: project.id,
      category: 'known_bugs',
      title: `GitHub Issue #${issue.number}: ${issue.title.slice(0, 90)}`,
      content: `${redactSecrets(planResult.analysis).slice(0, 600)}\nStatus: pending verification (do not close issue until verification passes).`,
      sourceReference: `github:issue:${ownerRepo}#${issue.number}`,
      importanceScore: 70,
      verificationStatus: 'ai_assumption',
      relatedFiles: Array.from(stagedFilePaths),
      relatedTaskIds: [task.id],
      changedBy: 'github_issue_solver',
      changeReason: 'Analyzed GitHub issue (awaiting fix application and verification)',
    });
    syncProjectKnowledgeGraph(project.id);
  } catch {
    // non-fatal
  }

  logActivity(
    project.id,
    'github',
    `Analyzed GitHub Issue #${issue.number} (${ownerRepo}): staged ${stagedChangeIds.length} change(s) for review`,
    'info',
  );

  return {
    issue,
    run: updatedRun,
    stagedChangesCount: stagedChangeIds.length,
  };
}

/**
 * Runs real workspace verification for a GitHub issue workflow run.
 * NEVER marks the issue run `verified` or writes a `verified_fact` memory unless verification passes with exit code 0.
 */
export async function verifyGitHubIssueSolution(input: {
  projectId: string;
  issueRunId: string;
  workflowId?: string;
  command?: string;
  approved?: boolean;
}): Promise<{ run: GitHubIssueRunRecord; verification: VerificationRunResult }> {
  const issueRun = assertGitHubIssueRunBelongsToProject(input.issueRunId, input.projectId);
  const workflows = detectProjectVerificationWorkflows(input.projectId);
  const targetCommand =
    input.command?.trim() || issueRun.verificationCommand || workflows[0]?.command || '';

  if (!input.workflowId && !targetCommand) {
    throw new Error(
      'No real test or verification workflow was found for this workspace. Provide a safe verification command explicitly.',
    );
  }

  updateGitHubIssueRun(issueRun.id, { status: 'verifying' });
  if (issueRun.taskId) {
    try {
      updateTask(issueRun.taskId, { status: 'verifying' });
    } catch {
      // ignore if task deleted
    }
  }

  const verification = await runVerificationWorkflow(input.projectId, {
    workflowId: input.workflowId,
    command: input.workflowId ? undefined : targetCommand,
    approved: input.approved,
    taskId: issueRun.taskId,
  });

  if (verification.approval && verification.status === 'pending_approval') {
    const waiting = updateGitHubIssueRun(issueRun.id, {
      status: 'staged',
      verificationCommand: verification.command,
      verificationPassed: false,
      verificationOutput: 'Verification command queued for explicit user approval.',
    });
    return { run: waiting, verification };
  }

  const passed = verification.passed === true && verification.exitCode === 0;
  const outputSummary = redactSecrets(
    (verification.output || verification.stderr || `Exit code: ${verification.exitCode}`).slice(0, 3000),
  );

  let memoryEntryId = issueRun.memoryEntryId;
  if (passed) {
    try {
      const mem = createMemoryEntry({
        projectId: input.projectId,
        category: 'resolved_bugs',
        title: `Verified Fix for Issue #${issueRun.issueNumber}: ${issueRun.issueTitle.slice(0, 80)}`,
        content: `Verified via \`${verification.command}\` (exit code 0, ${verification.durationMs}ms).\nFiles: ${issueRun.affectedFiles.join(', ') || 'none'}.\n\n${issueRun.analysis.slice(0, 400)}`,
        sourceReference: `github:issue:${issueRun.ownerRepo}#${issueRun.issueNumber}`,
        importanceScore: 84,
        verificationStatus: 'verified_fact',
        relatedFiles: issueRun.affectedFiles,
        relatedTaskIds: issueRun.taskId ? [issueRun.taskId] : [],
        changedBy: 'verification_passed',
        changeReason: `Verification command \`${verification.command}\` passed with exit code 0`,
      });
      memoryEntryId = mem.id;
    } catch {
      // non-fatal
    }
  }

  if (issueRun.taskId) {
    try {
      updateTask(issueRun.taskId, {
        status: passed ? 'completed' : 'failed',
        verificationOutput: outputSummary,
      });
    } catch {
      // ignore
    }
  }

  const finalRun = updateGitHubIssueRun(issueRun.id, {
    status: passed ? 'verified' : 'failed',
    verificationCommand: verification.command,
    verificationPassed: passed,
    verificationOutput: outputSummary,
    memoryEntryId,
  });

  try {
    syncProjectKnowledgeGraph(input.projectId);
  } catch {
    // non-fatal
  }

  logActivity(
    input.projectId,
    'github',
    passed
      ? `Verified fix for Issue #${issueRun.issueNumber} via \`${verification.command}\``
      : `Verification failed for Issue #${issueRun.issueNumber} (exit ${verification.exitCode ?? 'unknown'})`,
    passed ? 'success' : 'error',
  );

  return { run: finalRun, verification };
}

/**
 * Prepares an accurate Pull Request draft using real local Git diffs, commits, and actual
 * verification/task outcomes (never fabricates test results). Leaves publishing gated by approval.
 */
export async function prepareAiPullRequestDraft(input: {
  projectId: string;
  ownerRepo: string;
  headBranch?: string;
  baseBranch?: string;
  linkedIssueNumbers?: number[];
  customNotes?: string;
  provider?: AiProviderId;
}): Promise<GitHubPrDraftRecord> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const ownerRepo = validateGitOwnerRepo(input.ownerRepo);
  const git = getLocalGitStatus(project.rootPath, project.id);
  const headBranch = validateGitRefName(input.headBranch || git.branch || 'main', 'head branch');
  const baseBranch = validateGitRefName(input.baseBranch || 'main', 'base branch');

  let changedFiles: string[] = [];
  let diffExcerpt = '';
  try {
    if (git.isGitRepo && headBranch !== baseBranch) {
      const diffRes = getGitFileDiff(project.id, { baseRef: baseBranch, targetRef: headBranch });
      diffExcerpt = diffRes.diffText.slice(0, 3000);
    } else if (git.isGitRepo) {
      const diffRes = getGitFileDiff(project.id, { staged: (git.stagedFiles?.length ?? 0) > 0 });
      diffExcerpt = diffRes.diffText.slice(0, 3000);
    }
  } catch {
    diffExcerpt = '';
  }

  changedFiles = Array.from(
    new Set([
      ...git.changedFiles.map((f) => f.path),
      ...(git.commits.length > 0 ? [] : []),
    ]),
  ).filter((p) => !isSensitiveSecretFile(p));

  if (changedFiles.length === 0 && git.isGitRepo && git.commits.length > 0) {
    // Pull touched files from latest commit or branch comparison safely
    const diffNamesMatch = Array.from(diffExcerpt.matchAll(/^diff --git a\/(.+?) b\//gm)).map(
      (m) => m[1]!,
    );
    changedFiles = Array.from(new Set(diffNamesMatch)).filter((p) => !isSensitiveSecretFile(p));
  }

  const linkedIssues = Array.from(
    new Set((input.linkedIssueNumbers || []).filter((n) => Number.isInteger(n) && n > 0)),
  );

  // Pull real task verification evidence (never invent verification claims)
  const completedVerifiedTasks = listTasks(project.id)
    .filter((t) => t.status === 'completed' && t.verificationOutput)
    .slice(0, 5);

  const verificationSummary =
    completedVerifiedTasks.length > 0
      ? completedVerifiedTasks
          .map((t) => `- ${t.title}: ${String(t.verificationOutput).split('\n')[0]}`)
          .join('\n')
      : 'No automated test verification run has been recorded for these changes yet.';

  const risks: string[] = [];
  if (git.changedFiles.length > 0) {
    risks.push(`${git.changedFiles.length} uncommitted file(s) remain in the local working tree.`);
  }
  if (git.inMergeConflict) {
    risks.push('Repository currently has unresolved merge conflicts.');
  }
  if (completedVerifiedTasks.length === 0) {
    risks.push('Automated verification tests have not yet passed on this branch.');
  }

  const commitBullets = git.commits
    .slice(0, 6)
    .map((c) => `- \`${c.hash}\` ${c.message}`)
    .join('\n');

  const issueLinksText =
    linkedIssues.length > 0 ? linkedIssues.map((n) => `Closes #${n}`).join(', ') : '';

  let title =
    linkedIssues.length === 1
      ? `Fix #${linkedIssues[0]}: update ${changedFiles[0] || headBranch}`
      : git.commits[0]?.message || `Changes from ${headBranch}`;
  let description = [
    '## Summary',
    input.customNotes?.trim() ||
      `Prepared Pull Request from \`${headBranch}\` into \`${baseBranch}\` for \`${ownerRepo}\`.`,
    issueLinksText ? `\n**Linked Issues:** ${issueLinksText}` : '',
    changedFiles.length > 0 ? `\n## Changed Files\n${changedFiles.map((f) => `- \`${f}\``).join('\n')}` : '',
    commitBullets ? `\n## Recent Commits\n${commitBullets}` : '',
    `\n## Verification\n${verificationSummary}`,
    risks.length > 0 ? `\n## Review Risks\n${risks.map((r) => `- ${r}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const policy = getExecutionPolicy();
  if (policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized && diffExcerpt) {
    try {
      const adapter = getProviderAdapter(input.provider || 'gemini');
      const resp = await adapter.executePlan({
        workspaceRoot: project.rootPath,
        systemPrompt:
          'Draft a clear, accurate GitHub PR description based strictly on the real diff, commits, and recorded verification summary below. Do NOT claim unverified tests passed. Put PR title in `sessionSummary` and markdown body in `analysis`.',
        promptPayload: [
          `Base: ${baseBranch} <- Head: ${headBranch}`,
          issueLinksText ? `Issues: ${issueLinksText}` : '',
          `Commits:\n${commitBullets || '(none)'}`,
          `Recorded Verification:\n${verificationSummary}`,
          `Diff Excerpt:\n${diffExcerpt}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        timeoutMs: 15000,
      });
      if (resp.plan.sessionSummary?.trim()) {
        title = redactSecrets(resp.plan.sessionSummary).slice(0, 120);
      }
      if (resp.plan.analysis?.trim()) {
        description = redactSecrets(resp.plan.analysis).slice(0, 6000);
      }
    } catch {
      // keep accurate deterministic template
    }
  }

  const draft = createGitHubPrDraft({
    projectId: project.id,
    ownerRepo,
    headBranch,
    baseBranch,
    title,
    description,
    changedFiles,
    verificationSummary,
    risks,
    linkedIssues,
  });

  try {
    syncProjectKnowledgeGraph(project.id);
  } catch {
    // non-fatal
  }

  return draft;
}
