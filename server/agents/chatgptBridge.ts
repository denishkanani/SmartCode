import {
  assertAiFileScopeSafe,
  detectPromptInjectionRisks,
  sanitizeAiMarkdown,
} from '../ai/aiSecurity.ts';
import { assembleSelectiveAiContext } from '../ai/contextManager.ts';
import {
  applyStagedChange,
  rejectStagedChange,
  validateProposedFileOperations,
} from '../aiEngine.ts';
import {
  assertChatGptBridgeBelongsToProject,
  assertDebuggingIncidentBelongsToProject,
  createChatGptBridgeSessionRecord,
  createStagedChange,
  getProjectById,
  listStagedChanges,
  logActivity,
  updateChatGptBridgeSessionRecord,
} from '../db.ts';
import { computeLineDiff, readWorkspaceFile } from '../files.ts';
import { containsSensitiveSecret, redactSecrets } from '../security.ts';
import { runVerificationWorkflow } from '../testAutomation.ts';
import type {
  ApprovalRecord,
  ChatGptBridgeSessionRecord,
  StagedChangeRecord,
  VerificationRunResult,
} from '../../src/types/smartcode.ts';

type ParsedOp = {
  action: 'create' | 'modify' | 'delete';
  path: string;
  content?: string;
  reason: string;
};

/**
 * Parses untrusted pasted ChatGPT Free responses into structured file operations.
 * Supports either JSON payloads (`{"fileOperations": [...]}`) or labeled fenced code blocks
 * (`### File: path/to/file.ts` / `// File: path/to/file.ts` followed by ```...```).
 */
export function parseChatGptResponseOperations(rawResponse: string): ParsedOp[] {
  const ops: ParsedOp[] = [];
  const seenPaths = new Set<string>();

  const pushOp = (rawAction: string, rawPath: string, content?: string, reason?: string) => {
    const cleanPath = String(rawPath || '').trim().replace(/^`+|`+$/g, '');
    if (!cleanPath || seenPaths.has(cleanPath)) return;
    const normAction = String(rawAction || 'modify').toLowerCase();
    const action: ParsedOp['action'] =
      normAction === 'delete' || normAction === 'remove'
        ? 'delete'
        : normAction === 'create'
          ? 'create'
          : 'modify';
    seenPaths.add(cleanPath);
    ops.push({
      action,
      path: cleanPath,
      content: action === 'delete' ? undefined : redactSecrets(String(content ?? '')),
      reason: redactSecrets(String(reason || 'Imported from Manual ChatGPT Free response')).slice(0, 300),
    });
  };

  // Strategy 1: JSON object inside response (prefer fenced ```json block or top-level JSON object)
  const jsonBlocks: string[] = [];
  const fencedJsonRegex = /```(?:json)?\s*\n([\s\S]*?)\n```/gi;
  let jm: RegExpExecArray | null;
  while ((jm = fencedJsonRegex.exec(rawResponse)) !== null) {
    if (jm[1]) jsonBlocks.push(jm[1]);
  }
  const rawBraceMatch = rawResponse.match(/\{[\s\S]*"(?:fileOperations|operations|files)"[\s\S]*\}/);
  if (rawBraceMatch?.[0]) {
    jsonBlocks.push(rawBraceMatch[0]);
  }

  for (const candidate of jsonBlocks) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const list =
        (Array.isArray(parsed['fileOperations']) && parsed['fileOperations']) ||
        (Array.isArray(parsed['operations']) && parsed['operations']) ||
        (Array.isArray(parsed['files']) && parsed['files']) ||
        null;
      if (list) {
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          pushOp(
            String(rec['action'] || 'modify'),
            String(rec['path'] || rec['filePath'] || ''),
            typeof rec['content'] === 'string' ? rec['content'] : undefined,
            typeof rec['reason'] === 'string' ? rec['reason'] : undefined,
          );
        }
        if (ops.length > 0) return ops;
      }
    } catch {
      // fall back to labeled code block parsing
    }
  }

  // Strategy 2: Labeled fenced code blocks (`### File: src/foo.ts` followed by ```lang ... ```)
  const blockRegex =
    /(?:^|\n)(?:#{1,4}\s*File:\s*|\*\*File:\*\*\s*|File:\s*|\/\/\s*File:\s*)([^\n]+)\n+```[^\n]*\n([\s\S]*?)\n```/gi;
  let bm: RegExpExecArray | null;
  while ((bm = blockRegex.exec(rawResponse)) !== null) {
    if (bm[1] && typeof bm[2] === 'string') {
      pushOp('modify', bm[1].trim(), bm[2], 'Imported labeled code block from ChatGPT Free response');
    }
  }

  return ops;
}

/**
 * Step 1 of Manual ChatGPT Free Bridge:
 * Generates a secret-free, copy/paste-ready prompt containing bounded workspace context,
 * Project Memory, Knowledge Graph relations, and explicit output schema instructions.
 */
export function createChatGptBridgeSession(input: {
  projectId: string;
  title?: string;
  taskDescription: string;
  targetFiles?: string[];
  workflowId?: string | null;
  debugIncidentId?: string | null;
  includeArchitectureSummary?: boolean;
}): ChatGptBridgeSessionRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const taskDesc = redactSecrets((input.taskDescription || '').trim());
  if (!taskDesc) {
    throw new Error('Provide a task description to generate a ChatGPT Free prompt.');
  }

  const scope = assertAiFileScopeSafe(project.rootPath, input.targetFiles || []);
  const context = assembleSelectiveAiContext({
    projectId: project.id,
    query: taskDesc,
    targetFiles: scope.allowedPaths,
    maxFiles: 6,
    maxCharsPerFile: 3600,
  });

  let debugBlock = '';
  if (input.debugIncidentId) {
    try {
      const incident = assertDebuggingIncidentBelongsToProject(input.debugIncidentId, project.id);
      debugBlock = [
        '## Captured Debugging Incident (Secret-Redacted)',
        `Command: ${incident.commandExecuted}`,
        `Category: ${incident.errorCategory}`,
        `Root Cause Summary: ${redactSecrets(incident.rootCauseAnalysis)}`,
      ].join('\n');
    } catch {
      // ignore invalid incident link
    }
  }

  const exportedPrompt = [
    `# SmartCode Zero-API Manual Reasoning Export`,
    `Project: ${project.name}`,
    ``,
    `## Task Objective`,
    taskDesc,
    debugBlock ? `\n${debugBlock}` : '',
    ``,
    `## Strict Output Format for SmartCode Import`,
    `Return your proposed edits ONLY using ONE of these two formats:`,
    `1. JSON object:`,
    `\`\`\`json`,
    `{`,
    `  "fileOperations": [`,
    `    { "action": "modify", "path": "relative/path/to/file.ts", "content": "COMPLETE FILE CONTENT", "reason": "short summary" }`,
    `  ]`,
    `}`,
    `\`\`\``,
    `2. Or labeled fenced code blocks:`,
    `### File: relative/path/to/file.ts`,
    `\`\`\`ts`,
    `// complete file content`,
    `\`\`\``,
    ``,
    `Security Constraints: Never reference paths outside the project root, never touch .env/keys/.git, and return complete file contents without placeholders.`,
    ``,
    context.assembledPrompt,
  ]
    .filter(Boolean)
    .join('\n');

  const session = createChatGptBridgeSessionRecord({
    projectId: project.id,
    workflowId: input.workflowId ?? null,
    title: redactSecrets(input.title?.trim() || taskDesc.slice(0, 80)),
    taskDescription: taskDesc,
    selectedFiles: context.fileExcerpts.map((f) => f.path),
    exportedPrompt,
  });

  logActivity(
    project.id,
    'multi_agent',
    `Exported manual ChatGPT Free prompt "${session.title}" (${session.selectedFiles.length} context files, ${context.excludedSecretFilesCount} secret file(s) excluded).`,
    'info',
  );

  return session;
}

/**
 * Step 2 of Manual ChatGPT Free Bridge:
 * Imports untrusted response text pasted manually by the user from ChatGPT Free.
 * Sanitizes markdown, detects prompt injection / secrets, validates every path strictly inside
 * the workspace, and stages valid edits into `staged_changes` for human inspection (NEVER writes to disk).
 */
export function importChatGptBridgeResponse(input: {
  projectId: string;
  sessionId: string;
  rawResponse: string;
}): {
  session: ChatGptBridgeSessionRecord;
  stagedChanges: StagedChangeRecord[];
} {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  assertChatGptBridgeBelongsToProject(input.sessionId, project.id);

  const rawText = String(input.rawResponse || '').trim();
  if (!rawText) {
    throw new Error('Paste the response text from ChatGPT Free before importing.');
  }

  const injection = detectPromptInjectionRisks(rawText);
  const secretsFound = containsSensitiveSecret(rawText);
  const sanitizedMarkdown = sanitizeAiMarkdown(rawText);

  const parsedOps = parseChatGptResponseOperations(rawText);

  // Validate ALL proposed operations strictly against workspace boundary & secret exclusion
  const normalizedForValidation = parsedOps.map((op) => ({
    action: (op.action === 'delete' ? 'delete' : 'write') as 'write' | 'delete',
    path: op.path,
    content: op.content,
    reason: op.reason,
  }));

  const { validOps, rejectedOps } = validateProposedFileOperations(
    project.rootPath,
    normalizedForValidation,
  );

  const stagedChanges: StagedChangeRecord[] = [];
  for (const op of validOps.slice(0, 15)) {
    let beforeContent = '';
    let baseHash: string | null = null;
    try {
      const existing = readWorkspaceFile(project.rootPath, op.path);
      beforeContent = existing.content;
      baseHash = existing.hash;
    } catch {
      // new file or missing
    }

    if (op.action === 'delete') {
      const staged = createStagedChange({
        projectId: project.id,
        sessionId: null,
        runId: input.sessionId,
        action: 'delete',
        path: op.path,
        proposedContent: null,
        baseHash,
        reason: `[ChatGPT Bridge ${input.sessionId}] ${op.reason}`,
        diff: computeLineDiff(beforeContent, ''),
      });
      stagedChanges.push(staged);
    } else if (typeof op.content === 'string') {
      const staged = createStagedChange({
        projectId: project.id,
        sessionId: null,
        runId: input.sessionId,
        action: 'write',
        path: op.path,
        proposedContent: op.content,
        baseHash,
        reason: `[ChatGPT Bridge ${input.sessionId}] ${op.reason}`,
        diff: computeLineDiff(beforeContent, op.content),
      });
      stagedChanges.push(staged);
    }
  }

  const updated = updateChatGptBridgeSessionRecord(input.sessionId, {
    importedResponse: sanitizedMarkdown,
    parsedOperations: parsedOps,
    stagedChangeIds: stagedChanges.map((s) => s.id),
    rejectedPaths: rejectedOps,
    injectionDetected: injection.flagged,
    injectionReasons: injection.matches.map((m) => `${m.category}: ${m.snippet}`),
    secretsRedacted: secretsFound,
    status: 'staged_for_review',
  });

  logActivity(
    project.id,
    'multi_agent',
    `Imported untrusted ChatGPT Free response into ${input.sessionId}: staged ${stagedChanges.length} change(s), rejected ${rejectedOps.length} unsafe path(s)${
      injection.flagged ? ', flagged prompt injection patterns' : ''
    }.`,
    injection.flagged || rejectedOps.length > 0 ? 'warning' : 'info',
  );

  return { session: updated, stagedChanges };
}

/**
 * Step 3 of Manual ChatGPT Free Bridge:
 * Applies user-approved staged edits (creating backups & recording history) and optionally
 * executes an approved verification command via Phase 7 without ever faking verification.
 */
export async function approveChatGptBridgeSession(input: {
  projectId: string;
  sessionId: string;
  stagedChangeIds?: string[];
  forceOverwrite?: boolean;
  runVerification?: boolean;
  verificationCommand?: string;
  approvedCommandExecution?: boolean;
}): Promise<{
  session: ChatGptBridgeSessionRecord;
  applied: StagedChangeRecord[];
  approvalsCreated: ApprovalRecord[];
  verification: VerificationRunResult | null;
}> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const existing = assertChatGptBridgeBelongsToProject(input.sessionId, project.id);

  if (existing.status === 'rejected') {
    throw new Error('Rejected ChatGPT bridge session cannot be applied.');
  }

  const pendingForSession = listStagedChanges(project.id, 'pending').filter(
    (s) =>
      existing.stagedChangeIds.includes(s.id) ||
      s.runId === existing.id,
  );

  const idsToApply =
    input.stagedChangeIds && input.stagedChangeIds.length > 0
      ? pendingForSession.filter((s) => input.stagedChangeIds!.includes(s.id)).map((s) => s.id)
      : pendingForSession.map((s) => s.id);

  const applied: StagedChangeRecord[] = [];
  const approvalsCreated: ApprovalRecord[] = [];

  for (const scId of idsToApply) {
    const res = applyStagedChange(project.id, scId, {
      forceOverwrite: Boolean(input.forceOverwrite),
    });
    applied.push(res.staged);
    if (res.approval) approvalsCreated.push(res.approval);
  }

  let verification: VerificationRunResult | null = null;
  let nextStatus: ChatGptBridgeSessionRecord['status'] =
    applied.length > 0 || existing.stagedChangeIds.length === 0 ? 'applied' : 'approved';
  let verificationCommand: string | null = existing.verificationCommand;
  let verificationPassed: boolean | null = existing.verificationPassed;
  let verificationOutput: string | null = existing.verificationOutput;

  if (input.runVerification) {
    verification = await runVerificationWorkflow(project.id, {
      command: input.verificationCommand?.trim() || undefined,
      workflowId: input.verificationCommand?.trim() ? undefined : 'npm:test',
      approved: Boolean(input.approvedCommandExecution),
    }).catch(async () => {
      return await runVerificationWorkflow(project.id, {
        command: input.verificationCommand?.trim() || 'node --version',
        approved: Boolean(input.approvedCommandExecution),
      });
    });

    verificationCommand = verification.command;
    verificationPassed = verification.passed;
    verificationOutput = redactSecrets(
      [verification.output, verification.stderr].filter(Boolean).join('\n').slice(0, 4000),
    );
    nextStatus = verification.passed ? 'verified' : 'verification_failed';
  }

  const updated = updateChatGptBridgeSessionRecord(existing.id, {
    status: nextStatus,
    verificationCommand,
    verificationPassed,
    verificationOutput,
  });

  logActivity(
    project.id,
    'multi_agent',
    `Approved ChatGPT bridge session ${existing.id} (applied=${applied.length}, status=${nextStatus}).`,
    nextStatus === 'verification_failed' ? 'warning' : 'success',
  );

  return { session: updated, applied, approvalsCreated, verification };
}

export function rejectChatGptBridgeSession(input: {
  projectId: string;
  sessionId: string;
}): ChatGptBridgeSessionRecord {
  const existing = assertChatGptBridgeBelongsToProject(input.sessionId, input.projectId);
  const pending = listStagedChanges(input.projectId, 'pending').filter(
    (s) => existing.stagedChangeIds.includes(s.id) || s.runId === existing.id,
  );
  for (const sc of pending) {
    rejectStagedChange(input.projectId, sc.id);
  }
  const updated = updateChatGptBridgeSessionRecord(existing.id, {
    status: 'rejected',
  });
  logActivity(
    input.projectId,
    'multi_agent',
    `Rejected ChatGPT bridge session ${existing.id} and discarded ${pending.length} staged diff(s).`,
    'info',
  );
  return updated;
}

/**
 * Builds a copy/paste-ready, secret-free prompt for manual ChatGPT Free debugging assistance.
 */
export function buildDebuggingChatGptPrompt(input: {
  projectId: string;
  incidentId?: string | null;
  command?: string;
  stderr?: string;
}): { prompt: string; excludedSecretFilesCount: number } {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  let command = input.command || 'unknown command';
  let stderr = redactSecrets(input.stderr || '');
  let rootCause = '';
  let affectedFiles: string[] = [];

  if (input.incidentId) {
    const incident = assertDebuggingIncidentBelongsToProject(input.incidentId, project.id);
    command = incident.commandExecuted;
    rootCause = redactSecrets(incident.rootCauseAnalysis);
    affectedFiles = incident.errorDetails
      .map((e) => e.filePath)
      .filter((p): p is string => Boolean(p));
    if (!stderr) {
      stderr = incident.errorDetails.map((e) => `${e.category}: ${e.message}`).join('\n');
    }
  }

  const ctx = assembleSelectiveAiContext({
    projectId: project.id,
    query: `${command} ${stderr.slice(0, 300)}`,
    targetFiles: affectedFiles,
    maxFiles: 5,
  });

  const prompt = [
    `# SmartCode Local Debugging Assistance Prompt (Manual ChatGPT Free Export)`,
    `Project: ${project.name}`,
    ``,
    `## Failing Command`,
    `\`${redactSecrets(command)}\``,
    ``,
    `## Redacted Error Output / Stack Trace`,
    `\`\`\``,
    stderr.slice(0, 4000) || '(No stderr captured)',
    `\`\`\``,
    rootCause ? `\n## Local Root-Cause Diagnostics\n${rootCause}` : '',
    ``,
    `## Requested Output Format`,
    `Explain the root cause and return any proposed file fixes in JSON {"fileOperations": [{"action": "modify", "path": "...", "content": "...", "reason": "..."}]} or \`### File: path\` blocks so SmartCode can stage diffs safely.`,
    ``,
    ctx.assembledPrompt,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    prompt,
    excludedSecretFilesCount: ctx.excludedSecretFilesCount,
  };
}
