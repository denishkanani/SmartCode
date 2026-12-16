import path from 'node:path';
import { assertAiFileScopeSafe } from '../ai/aiSecurity.ts';
import { assembleSelectiveAiContext } from '../ai/contextManager.ts';
import { applyStagedChange, validateProposedFileOperations } from '../aiEngine.ts';
import { createStagedChange, getProjectById, logActivity } from '../db.ts';
import { computeLineDiff, readWorkspaceFile } from '../files.ts';
import { getGitFileDiff, getLocalGitStatus } from '../git.ts';
import { redactSecrets } from '../security.ts';
import type { ApprovalRecord, StagedChangeRecord } from '../../src/types/smartcode.ts';

export type DeveloperTemplateKind = 'module' | 'route' | 'service' | 'test' | 'custom';

export interface DeveloperProposalOperation {
  action: 'write' | 'delete';
  path: string;
  content?: string;
  reason: string;
}

export interface DeveloperAgentResult {
  projectId: string;
  goal: string;
  templateKind: DeveloperTemplateKind;
  stagedChanges: StagedChangeRecord[];
  rejectedOperations: Array<{ path: string; reason: string }>;
  gitDiffPreview: string;
  manualChatGptPrompt: string;
  notes: string[];
}

function buildStarterTemplateContent(
  filePath: string,
  goal: string,
  templateKind: DeveloperTemplateKind,
): string {
  const ext = path.posix.extname(filePath).toLowerCase();
  const baseName = path.posix
    .basename(filePath, ext)
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^_+/, '') || 'feature';
  const pascal = baseName
    .split('_')
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join('');

  if (ext === '.py') {
    return [
      `"""`,
      `${goal}`,
      `Generated as a local starter template by SmartCode Developer Agent.`,
      `"""`,
      ``,
      `def run_${baseName.toLowerCase()}(payload: dict | None = None) -> dict:`,
      `    data = payload or {}`,
      `    return {"ok": True, "module": "${baseName}", "received": data}`,
      ``,
    ].join('\n');
  }

  const isPlainJs = ext === '.js' || ext === '.mjs' || ext === '.cjs';

  if (templateKind === 'route') {
    if (isPlainJs) {
      return [
        `// Route template generated locally by SmartCode Developer Agent`,
        `// Goal: ${goal}`,
        `export function handle${pascal}(req = {}) {`,
        `  const clean = typeof req.input === 'string' ? req.input.trim() : '';`,
        `  return { ok: true, message: clean || '${pascal} handler ready' };`,
        `}`,
        ``,
      ].join('\n');
    }
    return [
      `// Route template generated locally by SmartCode Developer Agent`,
      `// Goal: ${goal}`,
      `export interface ${pascal}Request {`,
      `  input?: string;`,
      `}`,
      ``,
      `export function handle${pascal}(req: ${pascal}Request): { ok: boolean; message: string } {`,
      `  const clean = typeof req.input === 'string' ? req.input.trim() : '';`,
      `  return { ok: true, message: clean || '${pascal} handler ready' };`,
      `}`,
      ``,
    ].join('\n');
  }

  if (templateKind === 'service') {
    if (isPlainJs) {
      return [
        `// Service template generated locally by SmartCode Developer Agent`,
        `// Goal: ${goal}`,
        `export class ${pascal}Service {`,
        `  execute(opts = {}) {`,
        `    return { completed: true, dryRun: Boolean(opts.dryRun) };`,
        `  }`,
        `}`,
        ``,
      ].join('\n');
    }
    return [
      `// Service template generated locally by SmartCode Developer Agent`,
      `// Goal: ${goal}`,
      `export interface ${pascal}Options {`,
      `  dryRun?: boolean;`,
      `}`,
      ``,
      `export class ${pascal}Service {`,
      `  execute(opts: ${pascal}Options = {}): { completed: boolean; dryRun: boolean } {`,
      `    return { completed: true, dryRun: Boolean(opts.dryRun) };`,
      `  }`,
      `}`,
      ``,
    ].join('\n');
  }

  if (templateKind === 'test') {
    return [
      `import { describe, it } from 'node:test';`,
      `import assert from 'node:assert/strict';`,
      ``,
      `describe('${filePath}', () => {`,
      `  it('satisfies local verification template for: ${goal.replace(/'/g, '')}', () => {`,
      `    assert.ok(true);`,
      `  });`,
      `});`,
      ``,
    ].join('\n');
  }

  if (isPlainJs) {
    return [
      `// Module scaffold prepared by SmartCode Local Developer Agent`,
      `// Objective: ${goal}`,
      `export function execute${pascal}() {`,
      `  return { ok: true, note: 'Implement domain logic or import refined output via ChatGPT Bridge' };`,
      `}`,
      ``,
    ].join('\n');
  }

  return [
    `// Module scaffold prepared by SmartCode Local Developer Agent`,
    `// Objective: ${goal}`,
    `export function execute${pascal}(): { ok: boolean; note: string } {`,
    `  return { ok: true, note: 'Implement domain logic or import refined output via ChatGPT Bridge' };`,
    `}`,
    ``,
  ].join('\n');
}

/**
 * Formats a secret-free, copy/paste-ready prompt for manual use in ChatGPT Free.
 */
export function buildDeveloperChatGptPrompt(input: {
  projectId: string;
  goal: string;
  targetFiles?: string[];
  constraints?: string[];
}): { prompt: string; excludedSecretFilesCount: number; includedFiles: string[] } {
  const ctx = assembleSelectiveAiContext({
    projectId: input.projectId,
    query: input.goal,
    targetFiles: input.targetFiles,
    maxFiles: 6,
  });

  const rules = [
    'Please provide clean, production-ready code changes for this local project.',
    'Format each file either inside a JSON block {"fileOperations": [{"action": "write", "path": "relative/path", "content": "...", "reason": "..."}]} OR as labeled fenced code blocks using "### File: relative/path" followed by ```lang ... ```.',
    'Do NOT reference secrets or paths outside the project root.',
    ...(input.constraints || []),
  ];

  const prompt = [
    `# SmartCode Task Request: ${redactSecrets(input.goal)}`,
    '',
    '## Output Instructions',
    ...rules.map((r, i) => `${i + 1}. ${r}`),
    '',
    ctx.assembledPrompt,
  ].join('\n');

  return {
    prompt,
    excludedSecretFilesCount: ctx.excludedSecretFilesCount,
    includedFiles: ctx.fileExcerpts.map((f) => f.path),
  };
}

/**
 * Local-First AI Developer Agent.
 * Validates file boundaries strictly, builds code templates or custom operations,
 * stages diffs into `staged_changes` for human review, prepares Git diffs, and NEVER
 * mutates workspace disk silently without user approval.
 */
export function runDeveloperAgent(input: {
  projectId: string;
  goal: string;
  targetFiles?: string[];
  templateKind?: DeveloperTemplateKind;
  operations?: DeveloperProposalOperation[];
  workflowId?: string | null;
}): DeveloperAgentResult {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const goal = redactSecrets((input.goal || 'Prepare code modification plan').trim());
  const templateKind: DeveloperTemplateKind = input.templateKind || 'module';

  let candidateOps: DeveloperProposalOperation[] = [];
  if (input.operations && input.operations.length > 0) {
    candidateOps = input.operations;
  } else if (input.targetFiles && input.targetFiles.length > 0) {
    const scope = assertAiFileScopeSafe(project.rootPath, input.targetFiles);
    for (const rel of scope.allowedPaths.slice(0, 6)) {
      let existingContent: string | null = null;
      try {
        existingContent = readWorkspaceFile(project.rootPath, rel).content;
      } catch {
        existingContent = null;
      }
      const nextContent = existingContent
        ? existingContent
        : buildStarterTemplateContent(rel, goal, templateKind);
      if (existingContent === null) {
        candidateOps.push({
          action: 'write',
          path: rel,
          content: nextContent,
          reason: `Starter ${templateKind} template generated for "${goal.slice(0, 120)}"`,
        });
      }
    }
  }

  const { validOps, rejectedOps } = validateProposedFileOperations(project.rootPath, candidateOps);
  const stagedChanges: StagedChangeRecord[] = [];
  const notes: string[] = [];

  for (const op of validOps.slice(0, 12)) {
    let beforeContent = '';
    let baseHash: string | null = null;
    try {
      const existing = readWorkspaceFile(project.rootPath, op.path);
      beforeContent = existing.content;
      baseHash = existing.hash;
    } catch {
      // new file or missing file
    }

    if (op.action === 'delete') {
      const staged = createStagedChange({
        projectId: project.id,
        sessionId: null,
        runId: input.workflowId ?? null,
        action: 'delete',
        path: op.path,
        proposedContent: null,
        baseHash,
        reason: `[Developer Agent] ${op.reason || 'Requested deletion'}`,
        diff: computeLineDiff(beforeContent, ''),
      });
      stagedChanges.push(staged);
    } else if (typeof op.content === 'string') {
      const staged = createStagedChange({
        projectId: project.id,
        sessionId: null,
        runId: input.workflowId ?? null,
        action: 'write',
        path: op.path,
        proposedContent: op.content,
        baseHash,
        reason: `[Developer Agent] ${op.reason || 'Proposed edit'}`,
        diff: computeLineDiff(beforeContent, op.content),
      });
      stagedChanges.push(staged);
    }
  }

  if (stagedChanges.length === 0) {
    notes.push(
      'No existing files were overwritten and no explicit template operations were staged. Specify a new file path or import a ChatGPT Free patch into the Bridge to stage diffs.',
    );
  } else {
    notes.push(
      `Staged ${stagedChanges.length} change(s) into diff review queue. Files on disk remain untouched until user approval.`,
    );
  }
  if (rejectedOps.length > 0) {
    notes.push(
      `Blocked ${rejectedOps.length} out-of-scope or secret file operation(s): ${rejectedOps.map((r) => r.path).join(', ')}`,
    );
  }

  let gitDiffPreview = '';
  try {
    const git = getLocalGitStatus(project.rootPath, project.id);
    if (git.isGitRepo) {
      gitDiffPreview = getGitFileDiff(project.id, {
        filePath: validOps[0]?.path,
        staged: false,
      }).diffText.slice(0, 8000);
    }
  } catch {
    // non-git workspace is valid
  }

  const promptPkg = buildDeveloperChatGptPrompt({
    projectId: project.id,
    goal,
    targetFiles: validOps.map((o) => o.path).length ? validOps.map((o) => o.path) : input.targetFiles,
  });

  logActivity(
    project.id,
    'multi_agent',
    `AI Developer Agent prepared ${stagedChanges.length} staged change(s) (${rejectedOps.length} rejected) for "${goal.slice(0, 80)}".`,
    'info',
  );

  return {
    projectId: project.id,
    goal,
    templateKind,
    stagedChanges,
    rejectedOperations: rejectedOps,
    gitDiffPreview,
    manualChatGptPrompt: promptPkg.prompt,
    notes,
  };
}

/**
 * Applies user-approved staged changes via SmartCode's safe staged pipeline
 * (capturing backup snapshots, checking concurrent edits, and syncing VS Code).
 */
export function applyDeveloperStagedChanges(
  projectId: string,
  stagedChangeIds: string[],
  opts?: { forceOverwrite?: boolean },
): {
  applied: StagedChangeRecord[];
  approvalsCreated: ApprovalRecord[];
} {
  const applied: StagedChangeRecord[] = [];
  const approvalsCreated: ApprovalRecord[] = [];
  for (const id of stagedChangeIds) {
    const res = applyStagedChange(projectId, id, opts);
    applied.push(res.staged);
    if (res.approval) approvalsCreated.push(res.approval);
  }
  return { applied, approvalsCreated };
}
