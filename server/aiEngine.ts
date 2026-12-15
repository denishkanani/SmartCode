import path from 'node:path';
import {
  addSessionMessage,
  assertStagedChangeBelongsToProject,
  createAgentRun,
  createApproval,
  createStagedChange,
  createTask,
  getAgentRunById,
  getAiSessionById,
  getDataDir,
  getExecutionPolicy,
  getProjectById,
  getProjectSettings,
  listSessionMessages,
  listStagedChanges,
  logActivity,
  newId,
  nowIso,
  resolveStagedChangeStatus,
  updateAgentRun,
  updateAiSession,
  updateProjectMemory,
  updateTask,
} from './db.ts';
import { createBackupSnapshot } from './backups.ts';
import { getCodexDetailedStatus } from './codex.ts';
import { analyzeProjectContext } from './contextEngine.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { computeLineDiff, readWorkspaceFile, writeWorkspaceFile } from './files.ts';
import { syncProjectKnowledgeGraph } from './knowledgeGraph.ts';
import { recordProjectError, refreshProjectFolderMemory, retrieveProjectContext } from './memory.ts';
import {
  extractMemoryProposalsFromRun,
  handleAcceptedCodeChangesForMemory,
} from './memoryEngine.ts';
import {
  classifyProviderError,
  getProviderAdapter,
  ProviderError,
} from './providers.ts';
import { redactSecrets, resolveSafeWorkspacePath } from './security.ts';
import {
  cancelStreamRun,
  closeStreamChannel,
  createStreamChannel,
  emitStreamEvent,
} from './streamHub.ts';
import { cancelRunningProcess, startStreamingWorkspaceCommand } from './terminal.ts';
import { detectProjectVerificationWorkflows } from './testAutomation.ts';
import { broadcastWorkspaceFileChange } from './workspaceSync.ts';
import type {
  AgentRunRecord,
  AgentRunState,
  AiProviderId,
  ApprovalRecord,
  CodexDetailedStatus,
  ProviderUsageMetadata,
  StagedChangeRecord,
  StructuredProviderError,
  TaskRecord,
  TerminalLogRecord,
  TransmissionDisclosure,
} from '../src/types/smartcode.ts';

export interface CodexProviderDetection {
  codex: CodexDetailedStatus;
  codexCliInstalled: boolean;
  codexCliAuthenticated: boolean;
  codexCliVersion: string | null;
  openAiApiConfigured: boolean;
  geminiApiConfigured: boolean;
}

export function detectAiProviders(): CodexProviderDetection {
  const codex = getCodexDetailedStatus();
  const geminiKey = process.env['GEMINI_API_KEY']?.trim();

  return {
    codex,
    codexCliInstalled: codex.cliInstalled,
    codexCliAuthenticated: codex.chatGptOAuthAuthenticated,
    codexCliVersion: codex.cliVersion,
    openAiApiConfigured: codex.apiKeyConfigured,
    geminiApiConfigured: Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY'),
  };
}

export interface AgentPlanResult {
  analysis: string;
  architectureNotes: string;
  tasks: Array<{ title: string; description: string; priority: 'low' | 'medium' | 'high' }>;
  fileOperations: Array<{
    action: 'write' | 'delete';
    path: string;
    content?: string;
    reason: string;
  }>;
  verificationCommand?: string;
  sessionSummary: string;
}

const SYSTEM_PROMPT = `You are SMARTCODE, an autonomous senior software engineering agent working on a real local project workspace.
Rules:
1. Analyze the user's requirements against the retrieved Project Memory and actual workspace files.
2. Break work into clear, concrete, verifiable tasks.
3. Only propose file edits that fit the project's actual codebase and language.
4. Never propose editing .git/, secret files (.env, private keys), or files outside the workspace root.
5. For file edits, return the COMPLETE updated file content (never partial diffs or ellipses).
6. Propose a real, safe verification command (e.g. "node --test tests/*.test.mjs" or "npm test") whenever tests can verify the change.
7. Never pretend a task is verified until the verification command actually passes.
8. Return strictly valid JSON matching the requested schema.`;

export function getAgentRunStreamId(runId: string): string {
  return `agent:${runId}`;
}

export function cancelAutonomousRun(runId: string): boolean {
  const cancelled = cancelStreamRun(getAgentRunStreamId(runId));
  if (cancelled) {
    try {
      const existing = getAgentRunById(runId);
      if (existing && !['completed', 'failed', 'cancelled'].includes(existing.state)) {
        updateAgentRun(runId, {
          state: 'cancelled',
          errorCode: 'CANCELLED',
          errorMessage: 'AI execution was cancelled by the user.',
          finishedAt: nowIso(),
        });
      }
    } catch {
      // ignore if run not persisted yet
    }
  }
  return cancelled;
}

export function normalizeProviderId(raw?: unknown): AiProviderId {
  if (raw === 'openai_codex' || raw === 'openai_api' || raw === 'gemini') {
    return raw;
  }
  return 'gemini';
}

export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

/**
 * Validates AI-proposed file operations strictly against workspace boundaries,
 * secret files, `.git/`, and SmartCode's isolated internal data directory.
 */
export function validateProposedFileOperations(
  workspaceRoot: string,
  operations: AgentPlanResult['fileOperations'],
): {
  validOps: AgentPlanResult['fileOperations'];
  rejectedOps: Array<{ path: string; reason: string }>;
} {
  const validOps: AgentPlanResult['fileOperations'] = [];
  const rejectedOps: Array<{ path: string; reason: string }> = [];
  const dataDir = path.resolve(getDataDir());

  for (const op of operations || []) {
    const rawPath = String(op.path || '').trim();
    if (!rawPath) {
      rejectedOps.push({ path: '(empty)', reason: 'Empty file path proposed by AI.' });
      continue;
    }

    if (
      path.isAbsolute(rawPath) ||
      rawPath.startsWith('/') ||
      rawPath.startsWith('\\') ||
      /^[a-zA-Z]:[\\/]/.test(rawPath)
    ) {
      rejectedOps.push({
        path: rawPath,
        reason: 'Blocked absolute or external path proposed by AI; workspace-relative paths only.',
      });
      continue;
    }

    const normalizedRel = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (normalizedRel === '.git' || normalizedRel.startsWith('.git/') || normalizedRel.includes('/.git/')) {
      rejectedOps.push({ path: rawPath, reason: 'Blocked modification inside .git directory.' });
      continue;
    }

    if (isSensitiveSecretFile(normalizedRel)) {
      rejectedOps.push({
        path: rawPath,
        reason: 'Blocked AI modification of sensitive secret/credential file.',
      });
      continue;
    }

    try {
      const resolved = resolveSafeWorkspacePath(workspaceRoot, rawPath);
      if (resolved === dataDir || resolved.startsWith(`${dataDir}${path.sep}`)) {
        rejectedOps.push({
          path: rawPath,
          reason: 'Blocked path overlapping SmartCode isolated internal data directory.',
        });
        continue;
      }
      validOps.push({ ...op, path: normalizedRel });
    } catch (err) {
      rejectedOps.push({
        path: rawPath,
        reason: err instanceof Error ? err.message : 'Path escapes workspace root.',
      });
    }
  }

  return { validOps, rejectedOps };
}

export interface ContextBudgetResult {
  fullPrompt: string;
  includedFiles: Array<{ path: string; bytesSent: number }>;
  estimatedTokens: number;
  contextLimit: number;
  contextPercent: number;
  trimmed: boolean;
  warning: string | null;
}

const SESSION_LIMIT_DISCLOSURE =
  'Starting a new SmartCode session manages conversation context size only (Project Memory stays saved in local SQLite) and does NOT reset external AI provider subscription limits.';

export function prepareContextBudget(opts: {
  provider: AiProviderId;
  systemPrompt: string;
  overviewText: string;
  memoryContext: string;
  sessionSummary: string;
  recentHistory: Array<{ role: string; content: string }>;
  fileEntries: Array<{ path: string; content: string }>;
  userPrompt: string;
  applyChanges: boolean;
  maxContextTokensOverride?: number;
}): ContextBudgetResult {
  const adapter = getProviderAdapter(opts.provider);
  const contextLimit = Math.max(
    400,
    opts.maxContextTokensOverride ?? Math.min(adapter.getDescriptor().maxContextTokens, 64_000),
  );
  const softTargetTokens = Math.floor(contextLimit * 0.8);
  const hardPromptLimit = Math.floor(contextLimit * 0.92);

  let history = [...opts.recentHistory];
  let files = opts.fileEntries.map((f) => ({ path: f.path, content: f.content.slice(0, 4500) }));
  let overview = opts.overviewText;
  let memory = opts.memoryContext;
  let trimmed = false;
  const trimReasons: string[] = [];

  const assemble = () => {
    const historyBlock = history
      .map((m) => `[${m.role.toUpperCase()}]: ${m.content.slice(0, 800)}`)
      .join('\n');
    const fileBlock = files
      .map((f) => `### File: ${f.path}\n\`\`\`\n${f.content}\n\`\`\``)
      .join('\n\n');

    return [
      '=== STRUCTURED PROJECT CONTEXT ===',
      overview,
      '=== RETRIEVED PROJECT MEMORY ===',
      memory,
      opts.sessionSummary ? `=== SESSION SUMMARY ===\n${opts.sessionSummary}` : '',
      historyBlock ? `=== RECENT SESSION HISTORY ===\n${historyBlock}` : '',
      '=== RELEVANT WORKSPACE FILES ===',
      fileBlock || '(No existing files found)',
      '=== USER REQUEST ===',
      opts.userPrompt,
      opts.applyChanges
        ? 'Mode: Plan AND produce complete fileOperations to implement the request.'
        : 'Mode: Plan and analyze only (keep fileOperations empty unless proposing explicit changes).',
    ]
      .filter(Boolean)
      .join('\n\n');
  };

  let prompt = assemble();
  let tokens = estimateTokens(opts.systemPrompt) + estimateTokens(prompt);

  // Step 1: Trim older session history messages first
  if (tokens > softTargetTokens && history.length > 0) {
    const originalCount = history.length;
    while (tokens > softTargetTokens && history.length > 0) {
      history.shift();
      prompt = assemble();
      tokens = estimateTokens(opts.systemPrompt) + estimateTokens(prompt);
    }
    trimmed = true;
    trimReasons.push(`trimmed ${originalCount - history.length} older session message(s)`);
  }

  // Step 2: Trim lower-priority workspace files if still above budget
  if (tokens > softTargetTokens && files.length > 1) {
    const originalFiles = files.length;
    while (tokens > softTargetTokens && files.length > 1) {
      files.pop();
      prompt = assemble();
      tokens = estimateTokens(opts.systemPrompt) + estimateTokens(prompt);
    }
    trimmed = true;
    trimReasons.push(`reduced attached files from ${originalFiles} to ${files.length}`);
  }

  // Step 3: Truncate remaining file excerpts & overview if still over soft target
  if (tokens > softTargetTokens) {
    files = files.map((f) => ({ path: f.path, content: f.content.slice(0, 1200) }));
    overview = overview.slice(0, 1600);
    memory = memory.slice(0, 2000);
    prompt = assemble();
    tokens = estimateTokens(opts.systemPrompt) + estimateTokens(prompt);
    trimmed = true;
    trimReasons.push('compacted workspace file excerpts and context summary');
  }

  // Hard overflow check: if essential prompt + core context still exceeds provider limit, fail explicitly
  if (tokens > hardPromptLimit) {
    throw new ProviderError({
      code: 'CONTEXT_LIMIT_EXCEEDED',
      provider: opts.provider,
      message: `Prepared prompt (~${tokens} tokens) exceeds the ${contextLimit}-token context limit even after selective trimming.`,
      retryable: false,
      recoverySteps: [
        'Shorten your prompt or break the request into smaller focused tasks.',
        SESSION_LIMIT_DISCLOSURE,
      ],
    });
  }

  const contextPercent = Math.min(100, Math.round((tokens / contextLimit) * 100));
  let warning: string | null = null;
  if (trimmed) {
    warning = `Context selectively trimmed to fit within ~${contextLimit.toLocaleString()} tokens (${trimReasons.join('; ')}). ${SESSION_LIMIT_DISCLOSURE}`;
  } else if (contextPercent >= 75) {
    warning = `Context usage is high (~${contextPercent}% of ${contextLimit.toLocaleString()} tokens). ${SESSION_LIMIT_DISCLOSURE}`;
  }

  return {
    fullPrompt: prompt,
    includedFiles: files.map((f) => ({
      path: f.path,
      bytesSent: Buffer.byteLength(f.content, 'utf8'),
    })),
    estimatedTokens: tokens,
    contextLimit,
    contextPercent,
    trimmed,
    warning,
  };
}

/**
 * Computes an exact, transparent disclosure of what local files and memory summary would be
 * transmitted to an external AI provider before any cloud request is sent.
 */
export function buildTransmissionDisclosure(
  projectId: string,
  prompt: string,
  provider: AiProviderId,
  selectedFiles?: string[],
): TransmissionDisclosure {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const policy = getExecutionPolicy();
  const context = retrieveProjectContext(project.id, prompt);
  const overview = analyzeProjectContext(project.id);
  const descriptor = getProviderAdapter(provider).getDescriptor();
  const fileEntries: Array<{ path: string; content: string }> = [];

  const candidatePaths = Array.from(
    new Set([...(selectedFiles || []), ...context.matchedFiles]),
  )
    .filter((rel) => !isSensitiveSecretFile(rel))
    .slice(0, 6);

  for (const rel of candidatePaths) {
    try {
      const f = readWorkspaceFile(project.rootPath, rel);
      fileEntries.push({ path: f.path, content: f.content.slice(0, 4500) });
    } catch {
      // skip unreadable files
    }
  }

  let budget: ContextBudgetResult;
  try {
    budget = prepareContextBudget({
      provider,
      systemPrompt: SYSTEM_PROMPT,
      overviewText: overview.summaryText,
      memoryContext: context.assembledPromptContext,
      sessionSummary: '',
      recentHistory: [],
      fileEntries,
      userPrompt: prompt,
      applyChanges: true,
    });
  } catch {
    const rawTokens =
      estimateTokens(SYSTEM_PROMPT) +
      estimateTokens(overview.summaryText) +
      estimateTokens(context.assembledPromptContext) +
      estimateTokens(prompt) +
      fileEntries.reduce((acc, f) => acc + estimateTokens(f.content), 0);
    budget = {
      fullPrompt: '',
      includedFiles: fileEntries.map((f) => ({
        path: f.path,
        bytesSent: Buffer.byteLength(f.content, 'utf8'),
      })),
      estimatedTokens: rawTokens,
      contextLimit: Math.min(descriptor.maxContextTokens, 64_000),
      contextPercent: 100,
      trimmed: true,
      warning: `Prompt exceeds the provider context limit (~${rawTokens.toLocaleString()} tokens). ${SESSION_LIMIT_DISCLOSURE}`,
    };
  }

  const destinationHost =
    provider === 'openai_codex'
      ? 'api.openai.com (Official OpenAI Codex CLI / ChatGPT OAuth)'
      : provider === 'openai_api'
        ? 'api.openai.com (Official OpenAI API via OPENAI_API_KEY)'
        : 'generativelanguage.googleapis.com (Google Gemini API)';

  return {
    executionMode: policy.executionMode,
    cloudAiAuthorized: policy.cloudAiAuthorized,
    provider,
    model: descriptor.model,
    destinationHost,
    smartcodeHostedServerUpload: false,
    filesIncluded: budget.includedFiles,
    excludedSecretFilesCount: overview.excludedSecretFilesCount,
    memorySummaryChars: context.assembledPromptContext.length + overview.summaryText.length,
    estimatedTokens: budget.estimatedTokens,
    contextLimit: budget.contextLimit,
    contextPercent: budget.contextPercent,
    willTrimContext: budget.trimmed,
    contextWarning: budget.warning,
    billingNote: descriptor.billingDisclosure,
    policyNote:
      policy.executionMode === 'local'
        ? 'LOCAL MODE is active. No project files or source code will be sent to any external AI provider until you explicitly switch to CLOUD AI MODE and authorize transmission.'
        : 'CLOUD AI MODE is authorized. Only the listed workspace file excerpts, structured project context summary, retrieved project memory, and your prompt are sent directly to the selected provider. Sensitive files (.env, private keys) are automatically excluded.',
  };
}

export interface AutonomousRunOutcome {
  runId: string;
  runState: AgentRunState;
  providerUsed: string;
  model: string;
  executionMode: 'local' | 'cloud_ai';
  analysis: string;
  architectureNotes: string;
  createdTasks: TaskRecord[];
  appliedFiles: string[];
  stagedChanges: StagedChangeRecord[];
  rejectedFileOperations: Array<{ path: string; reason: string }>;
  queuedApprovals: ApprovalRecord[];
  verificationLog: TerminalLogRecord | null;
  verified: boolean;
  contextTokens: number;
  contextLimit: number;
  contextWarning: string | null;
  usage: ProviderUsageMetadata | null;
  sessionSummary: string;
  steps: string[];
  disclosure: TransmissionDisclosure;
}

export interface AutonomousRunInput {
  projectId: string;
  sessionId: string;
  prompt: string;
  provider: AiProviderId;
  model?: string;
  applyChanges: boolean;
  stageChanges?: boolean;
  selectedFiles?: string[];
  runVerification: boolean;
  runId?: string;
  timeoutMs?: number;
  maxContextTokensOverride?: number;
  signal?: AbortSignal;
  onEvent?: (event: string, data: Record<string, unknown>) => void;
  /** Optional custom planner hook used strictly for deterministic unit tests */
  plannerOverride?: (opts: {
    promptPayload: string;
    signal?: AbortSignal;
    onAiChunk?: (delta: string) => void;
  }) => Promise<AgentPlanResult>;
}

function throwIfAborted(signal: AbortSignal | undefined, provider: AiProviderId): void {
  if (signal?.aborted) {
    throw new ProviderError({
      code: 'CANCELLED',
      provider,
      message: 'AI execution was cancelled by the user.',
      retryable: false,
    });
  }
}

export async function runAutonomousCodingTurn(
  input: AutonomousRunInput,
): Promise<AutonomousRunOutcome> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const userPrompt = input.prompt.trim();
  if (!userPrompt) throw new Error('Prompt cannot be empty.');

  const provider = normalizeProviderId(input.provider);
  const adapter = getProviderAdapter(provider);
  const descriptor = adapter.getDescriptor();
  const model = input.model?.trim() || descriptor.model;
  const runId = input.runId || newId('run');
  const steps: string[] = [];

  const emit = (event: string, data: Record<string, unknown>) => {
    input.onEvent?.(event, { runId, sessionId: input.sessionId, ...data });
  };

  // Persist run record immediately in SQLite ('queued')
  let persistedRun: AgentRunRecord = createAgentRun({
    id: runId,
    projectId: project.id,
    sessionId: input.sessionId,
    provider,
    model,
    prompt: userPrompt,
    state: 'queued',
    contextLimit: Math.min(descriptor.maxContextTokens, 64_000),
  });

  const setRunState = (
    nextState: AgentRunState,
    extra?: Partial<Omit<AgentRunRecord, 'id' | 'projectId' | 'sessionId' | 'provider' | 'prompt' | 'startedAt'>>,
  ) => {
    persistedRun = updateAgentRun(runId, {
      state: nextState,
      planSteps: steps,
      ...extra,
    });
    emit('status', {
      state: nextState,
      provider,
      model: persistedRun.model,
      run: persistedRun,
    });
  };

  const pushStep = (phase: string, text: string) => {
    steps.push(text);
    emit('step', { phase, step: text });
    try {
      persistedRun = updateAgentRun(runId, { planSteps: steps });
    } catch {
      // non-fatal
    }
  };

  const policy = getExecutionPolicy();
  const projectSettings = getProjectSettings(project.id);
  const disclosure = buildTransmissionDisclosure(
    project.id,
    userPrompt,
    provider,
    input.selectedFiles,
  );

  emit('session', {
    projectId: project.id,
    provider,
    model,
    executionMode: policy.executionMode,
    startedAt: persistedRun.startedAt,
  });

  emit('provider_status', {
    provider: descriptor,
    executionMode: policy.executionMode,
  });

  setRunState('analyzing');
  pushStep(
    'policy_check',
    `Checking local-first policy (${policy.executionMode === 'local' ? 'LOCAL MODE' : 'CLOUD AI MODE'})`,
  );

  // Strict Local-First Enforcement: block external AI calls unless CLOUD AI MODE is explicitly enabled and authorized
  if (policy.executionMode === 'local' || !policy.cloudAiAuthorized) {
    logActivity(
      project.id,
      'security',
      `Blocked external AI call (${provider}) because LOCAL MODE is active.`,
      'warning',
    );
    const msg = `LOCAL MODE active: SmartCode blocked transmitting ${disclosure.filesIncluded.length} workspace file(s) (~${disclosure.estimatedTokens} tokens) to ${disclosure.destinationHost}. Switch to CLOUD AI MODE and authorize transmission to invoke external AI providers.`;
    const blockedErr = new ProviderError({
      code: 'LOCAL_MODE_BLOCKED',
      provider,
      message: msg,
      retryable: false,
      recoverySteps: [
        'Review the Pre-Transmission Disclosure and explicitly switch to CLOUD AI MODE if you want to invoke an external AI provider.',
      ],
    });
    setRunState('waiting_for_authorization', {
      errorCode: 'LOCAL_MODE_BLOCKED',
      errorMessage: blockedErr.message,
      recoverySteps: blockedErr.recoverySteps,
      finishedAt: nowIso(),
    });
    emit('error', {
      message: blockedErr.message,
      code: blockedErr.code,
      structuredError: blockedErr.toStructured(),
    });
    throw blockedErr;
  }

  throwIfAborted(input.signal, provider);
  pushStep('authorized', `Verified CLOUD AI MODE authorization for ${disclosure.destinationHost}`);

  addSessionMessage(input.sessionId, 'user', userPrompt, {
    provider,
    model,
    applyChanges: input.applyChanges,
    executionMode: policy.executionMode,
    runId,
  });

  const sessionRecord = getAiSessionById(input.sessionId);
  const priorMessages = listSessionMessages(input.sessionId)
    .slice(-11, -1) // last 10 prior messages before the one just added
    .map((m) => ({ role: m.role, content: m.content }));

  const context = retrieveProjectContext(project.id, userPrompt, 5400, input.selectedFiles);
  const projectOverview = analyzeProjectContext(project.id);
  pushStep(
    'context',
    `Retrieved SQLite project memory + Project Context Engine (~${context.estimatedTokens} tokens, ${projectOverview.totalIndexedFiles} indexed files, ${projectOverview.excludedSecretFilesCount} secret file(s) excluded)`,
  );

  // Read top relevant workspace files (bounded size, strictly excluding .env & private keys)
  const fileEntries: Array<{ path: string; content: string }> = [];
  const candidateFiles = Array.from(
    new Set([...(input.selectedFiles || []), ...context.matchedFiles]),
  )
    .filter((rel) => !isSensitiveSecretFile(rel))
    .slice(0, 6);

  for (const rel of candidateFiles) {
    try {
      const f = readWorkspaceFile(project.rootPath, rel);
      fileEntries.push({ path: f.path, content: f.content.slice(0, 4500) });
    } catch {
      // skip unreadable
    }
  }

  let budget: ContextBudgetResult;
  try {
    budget = prepareContextBudget({
      provider,
      systemPrompt: SYSTEM_PROMPT,
      overviewText: projectOverview.summaryText,
      memoryContext: context.assembledPromptContext,
      sessionSummary: sessionRecord?.summary || '',
      recentHistory: priorMessages,
      fileEntries,
      userPrompt,
      applyChanges: input.applyChanges,
      maxContextTokensOverride: input.maxContextTokensOverride,
    });
  } catch (err) {
    const classified = classifyProviderError(provider, err);
    setRunState('failed', {
      errorCode: classified.code,
      errorMessage: classified.message,
      recoverySteps: classified.recoverySteps,
      finishedAt: nowIso(),
    });
    throw classified;
  }

  updateAgentRun(runId, {
    contextTokens: budget.estimatedTokens,
    contextLimit: budget.contextLimit,
    contextTrimmed: budget.trimmed,
    contextWarning: budget.warning,
  });

  if (budget.warning) {
    emit('context_warning', {
      warning: budget.warning,
      contextTokens: budget.estimatedTokens,
      contextLimit: budget.contextLimit,
      contextPercent: budget.contextPercent,
      trimmed: budget.trimmed,
    });
  }

  let totalStreamedChars = 0;
  const onAiChunk = (delta: string) => {
    totalStreamedChars += delta.length;
    emit('ai_chunk', { delta, totalChars: totalStreamedChars });
  };

  let plan: AgentPlanResult;
  let providerUsedLabel: string = provider;
  let resolvedModel = model;
  let nextProviderThreadId: string | null = sessionRecord?.providerThreadId ?? null;
  let usage: ProviderUsageMetadata | null = null;

  throwIfAborted(input.signal, provider);
  setRunState('running');

  try {
    if (input.plannerOverride) {
      pushStep('provider', `Invoking autonomous planner (${provider})`);
      const startedMs = Date.now();
      plan = await input.plannerOverride({
        promptPayload: budget.fullPrompt,
        signal: input.signal,
        onAiChunk,
      });
      providerUsedLabel = provider;
      usage = {
        provider,
        model: resolvedModel,
        inputTokens: budget.estimatedTokens,
        durationMs: Date.now() - startedMs,
      };
    } else {
      const canReuseThread =
        Boolean(sessionRecord?.providerThreadId) &&
        descriptor.supportsSessionContinuity &&
        (sessionRecord?.provider === provider || sessionRecord?.provider === `${provider}_cli`);

      const executeWithThread = async (threadIdToUse: string | null) => {
        pushStep(
          'provider',
          `Streaming ${descriptor.name} (${resolvedModel})${threadIdToUse ? ' [continuing provider thread]' : ''}`,
        );
        return adapter.executePlan({
          workspaceRoot: project.rootPath,
          systemPrompt: SYSTEM_PROMPT,
          promptPayload: budget.fullPrompt,
          model: input.model,
          providerThreadId: threadIdToUse,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
          onProgress: (evt) => pushStep('provider_progress', evt),
          onAiChunk,
          onRetry: ({ attempt, delayMs, code, message }) => {
            pushStep(
              'retry',
              `Transient ${code} — retrying attempt ${attempt} in ${Math.round(delayMs / 100) / 10}s (${message})`,
            );
          },
        });
      };

      let response;
      try {
        response = await executeWithThread(canReuseThread ? sessionRecord!.providerThreadId! : null);
      } catch (firstErr) {
        const errMsg = firstErr instanceof Error ? firstErr.message.toLowerCase() : '';
        const looksLikeExpiredThread =
          canReuseThread &&
          (errMsg.includes('previous_response_id') ||
            errMsg.includes('thread') ||
            errMsg.includes('conversation') ||
            errMsg.includes('resume'));

        if (looksLikeExpiredThread && !input.signal?.aborted) {
          const fallbackNotice =
            'Previous provider session thread expired or was unavailable; safely falling back to SmartCode SQLite project memory and starting a fresh provider thread.';
          emit('context_warning', {
            warning: fallbackNotice,
            contextTokens: budget.estimatedTokens,
            contextLimit: budget.contextLimit,
            contextPercent: budget.contextPercent,
            trimmed: budget.trimmed,
          });
          pushStep('session_fallback', fallbackNotice);
          updateAiSession(input.sessionId, { providerThreadId: null });
          response = await executeWithThread(null);
        } else {
          throw firstErr;
        }
      }

      plan = response.plan;
      providerUsedLabel = provider === 'openai_codex' ? 'openai_codex_cli' : provider;
      resolvedModel = response.model;
      nextProviderThreadId = response.providerThreadId;
      usage = response.usage;
    }
  } catch (err) {
    const classified = classifyProviderError(provider, err);
    if (classified.code === 'CANCELLED' || input.signal?.aborted) {
      updateAiSession(input.sessionId, { status: 'interrupted' });
      setRunState('cancelled', {
        errorCode: 'CANCELLED',
        errorMessage: classified.message,
        recoverySteps: classified.recoverySteps,
        finishedAt: nowIso(),
      });
    } else {
      recordProjectError(project.id, provider, `[${classified.code}] ${classified.message}`);
      setRunState('failed', {
        errorCode: classified.code,
        errorMessage: classified.message,
        recoverySteps: classified.recoverySteps,
        finishedAt: nowIso(),
      });
    }
    throw classified;
  }

  if (usage) {
    emit('usage', { usage });
    updateAgentRun(runId, { model: resolvedModel, usage });
  }

  throwIfAborted(input.signal, provider);

  // Validate all proposed file operations strictly against workspace boundaries & secret exclusions
  const { validOps, rejectedOps } = validateProposedFileOperations(
    project.rootPath,
    plan.fileOperations || [],
  );
  if (rejectedOps.length > 0) {
    pushStep(
      'security_filter',
      `Blocked ${rejectedOps.length} unsafe AI file proposal(s): ${rejectedOps.map((r) => `${r.path} (${r.reason})`).join('; ')}`,
    );
    logActivity(
      project.id,
      'security',
      `Blocked ${rejectedOps.length} unsafe AI-proposed file path(s): ${rejectedOps.map((r) => r.path).join(', ')}`,
      'warning',
    );
  }

  // Decide whether changes must be staged for user review before disk writes:
  // Real provider runs ALWAYS default to staging changes for diff inspection unless explicitly disabled.
  const shouldStage =
    input.stageChanges !== undefined
      ? input.stageChanges
      : input.plannerOverride
        ? projectSettings.reviewChangesBeforeApply
        : true;

  // Create planned tasks in SQLite
  const createdTasks: TaskRecord[] = [];
  const hasFileOps = input.applyChanges && validOps.length > 0;
  for (const t of (plan.tasks || []).slice(0, 8)) {
    const priority = t.priority === 'high' || t.priority === 'low' ? t.priority : 'medium';
    const created = createTask({
      projectId: project.id,
      sessionId: input.sessionId,
      title: t.title,
      description: t.description,
      status: hasFileOps ? (shouldStage ? 'waiting_for_review' : 'in_progress') : 'pending',
      priority,
      filesTouched: validOps.map((op) => op.path),
    });
    createdTasks.push(created);
  }
  pushStep('tasks', `Planned ${createdTasks.length} task(s) in local SQLite task tracker`);

  const appliedFiles: string[] = [];
  const stagedChanges: StagedChangeRecord[] = [];
  const queuedApprovals: ApprovalRecord[] = [];

  if (hasFileOps) {
    if (shouldStage) {
      for (const op of validOps.slice(0, 10)) {
        throwIfAborted(input.signal, provider);
        if (op.action === 'delete') {
          let beforeContent = '';
          let baseHash: string | null = null;
          try {
            const existing = readWorkspaceFile(project.rootPath, op.path);
            beforeContent = existing.content;
            baseHash = existing.hash;
          } catch {
            // file may already be missing
          }
          const staged = createStagedChange({
            projectId: project.id,
            sessionId: input.sessionId,
            runId,
            action: 'delete',
            path: op.path,
            proposedContent: null,
            baseHash,
            reason: op.reason || 'AI agent proposed file deletion.',
            diff: computeLineDiff(beforeContent, ''),
          });
          stagedChanges.push(staged);
          emit('file_staged', { staged });
        } else if (op.action === 'write' && typeof op.content === 'string') {
          let beforeContent = '';
          let baseHash: string | null = null;
          try {
            const existing = readWorkspaceFile(project.rootPath, op.path);
            beforeContent = existing.content;
            baseHash = existing.hash;
          } catch {
            // new file
          }
          const staged = createStagedChange({
            projectId: project.id,
            sessionId: input.sessionId,
            runId,
            action: 'write',
            path: op.path,
            proposedContent: op.content,
            baseHash,
            reason: op.reason || 'AI agent proposed file update.',
            diff: computeLineDiff(beforeContent, op.content),
          });
          stagedChanges.push(staged);
          emit('file_staged', { staged });
        }
      }
      setRunState('waiting_for_review', { stagedCount: stagedChanges.length });
      pushStep(
        'staged',
        `Staged ${stagedChanges.length} proposed change(s) for diff inspection before applying to workspace`,
      );
    } else {
      setRunState('applying_changes');
      createBackupSnapshot(
        project.id,
        `Before AI turn: ${userPrompt.slice(0, 42)}`,
        'before_change',
        `Automatic snapshot prior to AI-proposed modifications (${validOps.length} operations)`,
      );
      pushStep('backup', 'Captured automatic pre-change local backup snapshot');

      try {
        for (const op of validOps.slice(0, 10)) {
          throwIfAborted(input.signal, provider);
          if (op.action === 'delete') {
            const apr = createApproval({
              projectId: project.id,
              sessionId: input.sessionId,
              actionType: 'file_delete',
              title: `Approve file deletion: ${op.path}`,
              description: op.reason || 'AI agent requested file deletion.',
              payload: { path: op.path },
              riskLevel: 'high',
            });
            queuedApprovals.push(apr);
            emit('file_modified', {
              path: op.path,
              action: 'delete_pending_approval',
              reason: op.reason,
              approvalId: apr.id,
            });
          } else if (op.action === 'write' && typeof op.content === 'string') {
            const written = writeWorkspaceFile(project.rootPath, op.path, op.content);
            appliedFiles.push(written.path);
            broadcastWorkspaceFileChange({
              projectId: project.id,
              path: written.path,
              eventType: written.created ? 'created' : 'modified',
              source: 'ai_agent',
              contentHash: written.hash,
              sizeBytes: written.size,
            });
            emit('file_modified', {
              path: written.path,
              action: 'write',
              reason: op.reason,
              size: written.size,
            });
            logActivity(project.id, 'ai_agent', `Updated ${written.path}: ${op.reason}`, 'info');
          }
        }
      } catch (fileErr) {
        for (const task of createdTasks) {
          updateTask(task.id, {
            status: 'interrupted',
            verificationOutput: `Interrupted during file modification: ${redactSecrets(
              fileErr instanceof Error ? fileErr.message : 'File operation failed',
            )}`,
          });
        }
        updateAiSession(input.sessionId, {
          status: 'interrupted',
          summary: `Interrupted during file edit: ${redactSecrets(
            fileErr instanceof Error ? fileErr.message : 'File error',
          )}`,
        });
        setRunState('failed', {
          errorCode: 'UNKNOWN_PROVIDER_ERROR',
          errorMessage: redactSecrets(fileErr instanceof Error ? fileErr.message : 'File edit failed'),
          finishedAt: nowIso(),
        });
        throw fileErr;
      }

      refreshProjectFolderMemory(project.id);
      updateAgentRun(runId, { appliedCount: appliedFiles.length });
      pushStep(
        'files',
        `Applied ${appliedFiles.length} local file write(s) & synced VS Code; queued ${queuedApprovals.length} approval(s)`,
      );
    }
  }

  let verificationLog: TerminalLogRecord | null = null;
  let verified = false;
  // Run verification only when files were actually applied (or no file edits were staged)
  if (input.runVerification && plan.verificationCommand?.trim() && stagedChanges.length === 0) {
    throwIfAborted(input.signal, provider);
    const verifyCmd = plan.verificationCommand.trim();
    setRunState('verifying');
    emit('verification_start', { command: verifyCmd });
    pushStep('verification', `Running verification command locally: ${verifyCmd}`);

    for (const task of createdTasks) {
      updateTask(task.id, { status: 'verifying' });
    }

    const isMatchedSafeWorkflow =
      Boolean(input.plannerOverride) ||
      detectProjectVerificationWorkflows(project.id).some(
        (wf) => !wf.requiresApproval && wf.command === verifyCmd,
      );

    const startedTerm = startStreamingWorkspaceCommand({
      projectId: project.id,
      command: verifyCmd,
      sessionId: input.sessionId,
      forceApproval: !isMatchedSafeWorkflow,
      forceApprovalReason: !isMatchedSafeWorkflow
        ? 'AI-proposed command is not an approved workspace verification workflow and requires explicit approval.'
        : undefined,
      onStdout: (chunk) => emit('terminal_output', { stream: 'stdout', chunk, command: verifyCmd }),
      onStderr: (chunk) => emit('terminal_output', { stream: 'stderr', chunk, command: verifyCmd }),
    });

    const onAbortVerify = () => {
      cancelRunningProcess(startedTerm.log.id);
    };
    input.signal?.addEventListener('abort', onAbortVerify, { once: true });

    try {
      const done = await startedTerm.completion;
      verificationLog = done.log;
    } finally {
      input.signal?.removeEventListener('abort', onAbortVerify);
    }

    if (startedTerm.approval) {
      queuedApprovals.push(startedTerm.approval);
    }
    verified = verificationLog.status === 'completed' && verificationLog.exitCode === 0;
    emit('terminal_exit', {
      logId: verificationLog.id,
      command: verificationLog.command,
      status: verificationLog.status,
      exitCode: verificationLog.exitCode,
      durationMs: verificationLog.durationMs ?? null,
    });
    pushStep(
      'verification_done',
      verified
        ? `Verification passed (exit 0)`
        : `Verification finished with status "${verificationLog.status}"`,
    );
  }

  throwIfAborted(input.signal, provider);

  // Never pretend a task is completed unless verified
  for (const task of createdTasks) {
    if (verified && appliedFiles.length > 0) {
      updateTask(task.id, {
        status: 'completed',
        verificationOutput: verificationLog?.stdout.slice(0, 1200) || 'Verified with exit code 0.',
      });
    } else if (verificationLog && verificationLog.status === 'failed') {
      updateTask(task.id, {
        status: 'failed',
        verificationOutput:
          verificationLog.stderr.slice(0, 1200) ||
          verificationLog.stdout.slice(0, 1200) ||
          'Verification failed.',
      });
    } else if (stagedChanges.length > 0) {
      updateTask(task.id, { status: 'waiting_for_review' });
    }
  }

  if (verificationLog && verificationLog.status === 'failed') {
    recordProjectError(
      project.id,
      'verification',
      verificationLog.stderr || verificationLog.stdout || 'Verification command failed',
    );
  }

  const refreshedTasks = createdTasks.map((t) => ({
    ...t,
    status:
      verified && appliedFiles.length > 0
        ? ('completed' as const)
        : verificationLog?.status === 'failed'
          ? ('failed' as const)
          : stagedChanges.length > 0
            ? ('waiting_for_review' as const)
            : t.status,
  }));

  const finalRunState: AgentRunState =
    stagedChanges.length > 0
      ? 'waiting_for_review'
      : verificationLog?.status === 'failed'
        ? 'failed'
        : 'completed';

  setRunState(finalRunState, {
    stagedCount: stagedChanges.length,
    appliedCount: appliedFiles.length,
    verified,
    finishedAt: finalRunState === 'waiting_for_review' ? null : nowIso(),
  });

  const summaryText =
    plan.sessionSummary?.trim() ||
    `${plan.analysis.slice(0, 180)} (${appliedFiles.length} applied, ${stagedChanges.length} staged, verified=${verified})`;

  const touchedRelatedFiles = Array.from(
    new Set([
      ...(sessionRecord?.relatedFiles || []),
      ...appliedFiles,
      ...stagedChanges.map((s) => s.path),
      ...(input.selectedFiles || []),
    ]),
  ).slice(0, 60);

  updateAiSession(input.sessionId, {
    summary: summaryText,
    provider: providerUsedLabel,
    model: resolvedModel,
    status: 'active',
    currentTaskId: refreshedTasks[0]?.id ?? null,
    providerThreadId: nextProviderThreadId,
    contextTokens: budget.estimatedTokens,
    contextLimit: budget.contextLimit,
    contextWarning: budget.warning,
    relatedFiles: touchedRelatedFiles,
  });

  if (verified) {
    updateProjectMemory(project.id, {
      lastWorkingState: `Verified via \`${plan.verificationCommand}\` on ${new Date().toISOString()}`,
      currentTaskId: refreshedTasks.find((t) => t.status !== 'completed')?.id ?? null,
    });
  }

  // Phase 6: Automatically propose structured memories (strictly distinguishing verified facts vs AI assumptions)
  // and update file-change awareness + lightweight SQLite knowledge graph.
  try {
    extractMemoryProposalsFromRun({
      projectId: project.id,
      sessionId: input.sessionId,
      runId,
      userPrompt,
      analysis: plan.analysis,
      architectureNotes: plan.architectureNotes,
      tasks: refreshedTasks.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        status: t.status,
      })),
      appliedFiles,
      stagedFiles: stagedChanges.map((s) => s.path),
      verified,
      verificationCommand: plan.verificationCommand,
      verificationFailed: verificationLog?.status === 'failed',
      verificationError: verificationLog?.stderr || verificationLog?.stdout || undefined,
    });

    if (appliedFiles.length > 0) {
      handleAcceptedCodeChangesForMemory({
        projectId: project.id,
        files: appliedFiles,
        runId,
        sessionId: input.sessionId,
        verified,
        verificationCommand: plan.verificationCommand,
        source: 'ai_agent',
      });
    }

    syncProjectKnowledgeGraph(project.id);
  } catch {
    // Non-fatal: never block AI turn completion if secondary memory indexing fails
  }

  const assistantMarkdown = [
    plan.analysis,
    plan.architectureNotes ? `\nArchitecture Impact: ${plan.architectureNotes}` : '',
    appliedFiles.length ? `\nModified Files: ${appliedFiles.join(', ')}` : '',
    stagedChanges.length
      ? `\nStaged for Diff Review (${stagedChanges.length}): ${stagedChanges.map((s) => s.path).join(', ')}`
      : '',
    rejectedOps.length
      ? `\nBlocked Unsafe Paths (${rejectedOps.length}): ${rejectedOps.map((r) => r.path).join(', ')}`
      : '',
    queuedApprovals.length
      ? `\nPending Approvals: ${queuedApprovals.map((a) => a.title).join('; ')}`
      : '',
    verificationLog
      ? `\nVerification (${verificationLog.command}): ${verificationLog.status} (exit ${verificationLog.exitCode ?? 'pending'})`
      : '\nVerification: Not executed yet — tasks remain unverified until changes are accepted and tests pass.',
  ]
    .filter(Boolean)
    .join('\n');

  addSessionMessage(input.sessionId, 'assistant', assistantMarkdown, {
    providerUsed: providerUsedLabel,
    model: resolvedModel,
    appliedFiles,
    stagedChangeIds: stagedChanges.map((s) => s.id),
    rejectedFileOperations: rejectedOps,
    verified,
    verificationCommand: plan.verificationCommand || null,
    contextTokens: budget.estimatedTokens,
    contextLimit: budget.contextLimit,
    usage,
    steps,
    runId,
    runState: finalRunState,
  });

  logActivity(
    project.id,
    'ai_agent',
    `AI run ${finalRunState} (${providerUsedLabel}/${resolvedModel}): ${appliedFiles.length} applied, ${stagedChanges.length} staged, verified=${verified}`,
    verified ? 'success' : verificationLog?.status === 'failed' ? 'error' : 'info',
  );

  const outcome: AutonomousRunOutcome = {
    runId,
    runState: finalRunState,
    providerUsed: providerUsedLabel,
    model: resolvedModel,
    executionMode: policy.executionMode,
    analysis: plan.analysis,
    architectureNotes: plan.architectureNotes,
    createdTasks: refreshedTasks,
    appliedFiles,
    stagedChanges,
    rejectedFileOperations: rejectedOps,
    queuedApprovals,
    verificationLog,
    verified,
    contextTokens: budget.estimatedTokens,
    contextLimit: budget.contextLimit,
    contextWarning: budget.warning,
    usage,
    sessionSummary: summaryText,
    steps,
    disclosure,
  };

  emit('done', { outcome, run: persistedRun });
  return outcome;
}

/**
 * Applies a previously staged AI file edit after user diff inspection, capturing a pre-change backup,
 * guarding against concurrent external edits, updating SQLite history, and syncing VS Code.
 */
export function applyStagedChange(
  projectId: string,
  changeId: string,
  opts?: { forceOverwrite?: boolean },
): { staged: StagedChangeRecord; approval?: ApprovalRecord } {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const staged = assertStagedChangeBelongsToProject(changeId, projectId);
  if (staged.status !== 'pending') {
    throw new Error(`Staged change "${changeId}" is already ${staged.status}.`);
  }

  // Re-validate path before applying to disk
  const { validOps, rejectedOps } = validateProposedFileOperations(project.rootPath, [
    {
      action: staged.action,
      path: staged.path,
      content: staged.proposedContent ?? undefined,
      reason: staged.reason,
    },
  ]);
  if (validOps.length === 0) {
    throw new Error(rejectedOps[0]?.reason || 'Staged path failed workspace safety validation.');
  }

  if (staged.action === 'delete') {
    const approval = createApproval({
      projectId: project.id,
      sessionId: staged.sessionId,
      actionType: 'file_delete',
      title: `Approve staged deletion: ${staged.path}`,
      description: staged.reason || 'User accepted staged AI deletion.',
      payload: { path: staged.path },
      riskLevel: 'high',
    });
    const updated = resolveStagedChangeStatus(staged.id, 'accepted');
    syncRunAfterStagedResolution(project.id, staged.runId);
    return { staged: updated, approval };
  }

  createBackupSnapshot(
    project.id,
    `Before accepting staged edit: ${staged.path}`,
    'before_change',
    `Automatic pre-change snapshot before applying staged edit to ${staged.path}`,
  );

  const written = writeWorkspaceFile(project.rootPath, staged.path, staged.proposedContent ?? '', {
    expectedHash: staged.baseHash ?? undefined,
    forceOverwrite: Boolean(opts?.forceOverwrite),
  });

  broadcastWorkspaceFileChange({
    projectId: project.id,
    path: written.path,
    eventType: written.created ? 'created' : 'modified',
    source: 'ai_agent',
    contentHash: written.hash,
    sizeBytes: written.size,
  });

  refreshProjectFolderMemory(project.id);
  try {
    handleAcceptedCodeChangesForMemory({
      projectId: project.id,
      files: [written.path],
      runId: staged.runId,
      sessionId: staged.sessionId,
      verified: false, // Accepting a diff does not claim verification until tests pass
      source: 'staged_accept',
    });
    syncProjectKnowledgeGraph(project.id);
  } catch {
    // non-fatal
  }
  logActivity(project.id, 'ai_agent', `Accepted & applied staged edit to ${written.path}`, 'success');

  const resolved = resolveStagedChangeStatus(staged.id, 'accepted');
  syncRunAfterStagedResolution(project.id, staged.runId);
  return { staged: resolved };
}

export function rejectStagedChange(projectId: string, changeId: string): StagedChangeRecord {
  const staged = assertStagedChangeBelongsToProject(changeId, projectId);
  if (staged.status !== 'pending') {
    throw new Error(`Staged change "${changeId}" is already ${staged.status}.`);
  }
  logActivity(projectId, 'ai_agent', `Rejected staged AI edit for ${staged.path}`, 'info');
  const resolved = resolveStagedChangeStatus(staged.id, 'rejected');
  syncRunAfterStagedResolution(projectId, staged.runId);
  return resolved;
}

function syncRunAfterStagedResolution(projectId: string, runId: string | null): void {
  if (!runId) return;
  try {
    const run = getAgentRunById(runId);
    if (!run || run.projectId !== projectId) return;
    const allForRun = listStagedChanges(projectId).filter((c) => c.runId === runId);
    const remainingPending = allForRun.filter((c) => c.status === 'pending').length;
    const acceptedCount = allForRun.filter((c) => c.status === 'accepted').length;
    if (remainingPending === 0 && run.state === 'waiting_for_review') {
      updateAgentRun(runId, {
        state: 'completed',
        appliedCount: acceptedCount,
        finishedAt: nowIso(),
      });
    } else {
      updateAgentRun(runId, { appliedCount: acceptedCount });
    }
  } catch {
    // non-fatal
  }
}

/**
 * Starts an asynchronous SSE-streamed autonomous coding run.
 * Immediately returns `{ runId, sessionId, streamUrl }` while emitting real events
 * into StreamHub so the UI can stream progress, cancel mid-run, or recover on disconnect.
 */
export function startStreamingAutonomousRun(
  input: Omit<AutonomousRunInput, 'runId' | 'signal' | 'onEvent'>,
): {
  runId: string;
  sessionId: string;
  streamUrl: string;
  completion: Promise<AutonomousRunOutcome | null>;
} {
  const runId = newId('run');
  const streamId = getAgentRunStreamId(runId);
  const controller = new AbortController();
  createStreamChannel(streamId, {
    abortController: controller,
    metadata: { runId, sessionId: input.sessionId, projectId: input.projectId },
  });

  const completion = runAutonomousCodingTurn({
    ...input,
    runId,
    signal: controller.signal,
    onEvent: (event, data) => {
      emitStreamEvent(streamId, event, data);
    },
  })
    .then((outcome) => {
      closeStreamChannel(streamId);
      return outcome;
    })
    .catch((err) => {
      const classified = classifyProviderError(normalizeProviderId(input.provider), err);
      const structured: StructuredProviderError = classified.toStructured();
      if (controller.signal.aborted || classified.code === 'CANCELLED') {
        updateAiSession(input.sessionId, { status: 'interrupted' });
        emitStreamEvent(streamId, 'cancelled', {
          runId,
          sessionId: input.sessionId,
          reason: 'Cancelled by user.',
          structuredError: structured,
        });
      } else if (classified.code !== 'LOCAL_MODE_BLOCKED') {
        emitStreamEvent(streamId, 'error', {
          runId,
          sessionId: input.sessionId,
          code: structured.code,
          message: structured.message,
          structuredError: structured,
        });
      }
      closeStreamChannel(streamId);
      return null;
    });

  return {
    runId,
    sessionId: input.sessionId,
    streamUrl: `/api/agent/runs/${runId}/stream`,
    completion,
  };
}
