import { getCodexDetailedStatus } from '../codex.ts';
import { getExecutionPolicy, recordAiModelUsage } from '../db.ts';
import {
  classifyProviderError,
  getProviderAdapter,
  listProviderDescriptors,
  ProviderError,
  recordProviderRequestOutcome,
  withRetryPolicy,
} from '../providers.ts';
import { redactSecrets } from '../security.ts';
import { sanitizeAiMarkdown } from './aiSecurity.ts';
import type {
  AiProviderId,
  AiTaskComplexity,
  AiTaskKind,
  ModelSelectionDecision,
  OrchestratorModelCapability,
} from '../../src/types/smartcode.ts';

export interface OrchestratedAiRequest {
  projectId?: string | null;
  sessionId?: string | null;
  workspaceRoot?: string;
  taskKind: AiTaskKind;
  complexity?: AiTaskComplexity;
  systemPrompt: string;
  prompt: string;
  preferredProvider?: AiProviderId;
  preferredModel?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  allowFallback?: boolean;
  signal?: AbortSignal;
  onChunk?: (delta: string) => void;
  /** Deterministic test hook avoiding live API calls during unit/integration tests */
  mockExecutor?: (attempt: {
    provider: AiProviderId;
    model: string;
    attemptNumber: number;
    systemPrompt: string;
    prompt: string;
    signal?: AbortSignal;
    onChunk?: (delta: string) => void;
  }) => Promise<{
    text: string;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  }>;
}

export interface OrchestratedAiResponse {
  text: string;
  provider: AiProviderId;
  model: string;
  executionMode: 'local' | 'cloud_ai';
  fallbackUsed: boolean;
  attemptedProviders: AiProviderId[];
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number;
  selection: ModelSelectionDecision;
}

function estimateTokensSimple(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text || '', 'utf8') / 4));
}

/**
 * Returns the model capability registry with dynamic availability status.
 * Under Phase 10 Zero-API Policy, external AI APIs are disabled.
 */
export function listOrchestratorModelCapabilities(): OrchestratorModelCapability[] {
  const descriptors = listProviderDescriptors();
  const byId = new Map(descriptors.map((d) => [d.id, d]));

  const geminiDesc = byId.get('gemini');
  const openAiApiDesc = byId.get('openai_api');
  const codexDesc = byId.get('openai_codex');
  const codexStatus = getCodexDetailedStatus();

  const geminiAvail = false;
  const openAiApiAvail = false;
  const codexAvail = Boolean(codexDesc?.operational);

  const openAiModel = 'local-decommissioned';

  return [
    {
      id: 'gemini-4-hydrogen',
      provider: 'gemini',
      displayName: 'Gemini 4 Hydrogen (Fast & Lightweight)',
      tier: 'lightweight',
      maxContextTokens: geminiDesc?.maxContextTokens ?? 256_000,
      supportsStreaming: true,
      supportsStructuredJson: true,
      supportsSessionContinuity: false,
      recommendedFor: ['quick_qa', 'chat'],
      available: geminiAvail,
      unavailableReason: geminiAvail ? null : 'Server-side GEMINI_API_KEY is not configured.',
    },
    {
      id: 'gemini-4-neon',
      provider: 'gemini',
      displayName: 'Gemini 4 Neon (Balanced Coding & Review)',
      tier: 'balanced',
      maxContextTokens: geminiDesc?.maxContextTokens ?? 256_000,
      supportsStreaming: true,
      supportsStructuredJson: true,
      supportsSessionContinuity: false,
      recommendedFor: ['coding', 'debugging', 'code_review', 'test_generation', 'planning'],
      available: geminiAvail,
      unavailableReason: geminiAvail ? null : 'Server-side GEMINI_API_KEY is not configured.',
    },
    {
      id: 'gemini-4-carbon',
      provider: 'gemini',
      displayName: 'Gemini 4 Carbon (Deep Architecture & Reasoning)',
      tier: 'flagship',
      maxContextTokens: geminiDesc?.maxContextTokens ?? 256_000,
      supportsStreaming: true,
      supportsStructuredJson: true,
      supportsSessionContinuity: false,
      recommendedFor: ['architecture_analysis', 'planning', 'debugging', 'coding'],
      available: geminiAvail,
      unavailableReason: geminiAvail ? null : 'Server-side GEMINI_API_KEY is not configured.',
    },
    {
      id: openAiModel,
      provider: 'openai_api',
      displayName: `OpenAI API (${openAiModel})`,
      tier: 'flagship',
      maxContextTokens: openAiApiDesc?.maxContextTokens ?? 128_000,
      supportsStreaming: true,
      supportsStructuredJson: true,
      supportsSessionContinuity: true,
      recommendedFor: ['coding', 'debugging', 'code_review', 'architecture_analysis', 'planning'],
      available: openAiApiAvail,
      unavailableReason: openAiApiAvail ? null : openAiApiDesc?.statusLabel || 'OPENAI_API_KEY not configured.',
    },
    {
      id: codexStatus.model || 'gpt-5-codex',
      provider: 'openai_codex',
      displayName: `OpenAI Codex CLI (${codexStatus.model || 'gpt-5-codex'})`,
      tier: 'balanced',
      maxContextTokens: codexDesc?.maxContextTokens ?? 128_000,
      supportsStreaming: true,
      supportsStructuredJson: true,
      supportsSessionContinuity: true,
      recommendedFor: ['coding', 'debugging', 'planning', 'test_generation'],
      available: codexAvail,
      unavailableReason: codexAvail ? null : codexDesc?.statusLabel || 'Codex CLI is not authenticated.',
    },
  ];
}

function inferDefaultComplexity(taskKind: AiTaskKind): AiTaskComplexity {
  switch (taskKind) {
    case 'quick_qa':
      return 'basic';
    case 'chat':
      return 'standard';
    case 'architecture_analysis':
    case 'planning':
      return 'deep_reasoning';
    case 'coding':
    case 'debugging':
    case 'code_review':
    case 'test_generation':
    default:
      return 'complex';
  }
}

function defaultModelForGeminiComplexity(complexity: AiTaskComplexity): string {
  if (complexity === 'basic') return 'gemini-4-hydrogen';
  if (complexity === 'deep_reasoning') return 'gemini-4-carbon';
  return 'gemini-4-neon';
}

/**
 * Selects the best model & ordered fallback chain based on task kind, complexity,
 * user preference, provider availability, and Local vs Cloud execution policy.
 */
export function selectOptimalModel(input: {
  taskKind: AiTaskKind;
  complexity?: AiTaskComplexity;
  preferredProvider?: AiProviderId;
  preferredModel?: string;
}): ModelSelectionDecision {
  const policy = getExecutionPolicy();
  const complexity = input.complexity || inferDefaultComplexity(input.taskKind);
  const catalog = listOrchestratorModelCapabilities();

  const desiredTier: OrchestratorModelCapability['tier'] =
    complexity === 'basic'
      ? 'lightweight'
      : complexity === 'deep_reasoning'
        ? 'flagship'
        : 'balanced';

  const cloudTransmissionAllowed =
    policy.executionMode === 'cloud_ai' && Boolean(policy.cloudAiAuthorized);

  // Build ordered candidates: preferred first, then available models matching tier/taskKind, then remaining providers
  const candidates: Array<{ provider: AiProviderId; model: string; reason: string; available: boolean }> = [];

  if (input.preferredProvider) {
    const provModels = catalog.filter((c) => c.provider === input.preferredProvider);
    const matching =
      (input.preferredModel
        ? {
            id: input.preferredModel,
            provider: input.preferredProvider,
            available: provModels.some((m) => m.available),
          }
        : provModels.find((m) => m.tier === desiredTier) || provModels[0]) || null;

    if (matching) {
      candidates.push({
        provider: matching.provider,
        model: matching.id,
        reason: `Explicitly preferred provider (${matching.provider}) for ${input.taskKind}`,
        available: matching.available,
      });
    }
  }

  // Score catalog entries for suitability & availability
  const ranked = [...catalog].sort((a, b) => {
    const aScore =
      (a.available ? 100 : 0) +
      (a.tier === desiredTier ? 30 : 0) +
      (a.recommendedFor.includes(input.taskKind) ? 20 : 0);
    const bScore =
      (b.available ? 100 : 0) +
      (b.tier === desiredTier ? 30 : 0) +
      (b.recommendedFor.includes(input.taskKind) ? 20 : 0);
    return bScore - aScore;
  });

  for (const item of ranked) {
    if (!candidates.some((c) => c.provider === item.provider && c.model === item.id)) {
      candidates.push({
        provider: item.provider,
        model: item.id,
        reason: item.available
          ? `Available ${item.tier} model suited for ${input.taskKind} (${complexity})`
          : `Unavailable fallback (${item.unavailableReason || 'not configured'})`,
        available: item.available,
      });
    }
  }

  // Ensure a sensible primary even when nothing is configured
  const primary =
    candidates.find((c) => c.available) ||
    candidates[0] || {
      provider: 'gemini' as AiProviderId,
      model: defaultModelForGeminiComplexity(complexity),
      reason: `Default ${complexity} selection`,
      available: false,
    };

  // Deduplicate fallback chain by provider (avoid retrying dead keys on same provider twice)
  const fallbackChain: Array<{ provider: AiProviderId; model: string; reason: string }> = [];
  const seenProviders = new Set<AiProviderId>([primary.provider]);
  for (const c of candidates) {
    if (seenProviders.has(c.provider)) continue;
    seenProviders.add(c.provider);
    fallbackChain.push({
      provider: c.provider,
      model: c.model,
      reason: c.reason,
    });
  }

  const primaryCap =
    catalog.find((c) => c.provider === primary.provider && c.id === primary.model) ||
    catalog.find((c) => c.provider === primary.provider) ||
    null;

  return {
    taskKind: input.taskKind,
    complexity,
    executionMode: policy.executionMode,
    selectedProvider: primary.provider,
    selectedModel: primary.model,
    fallbackChain,
    reason: primary.reason,
    cloudTransmissionAllowed,
    capability: primaryCap,
  };
}

async function runSingleProviderTextCall(opts: {
  provider: AiProviderId;
  model: string;
  systemPrompt: string;
  prompt: string;
  workspaceRoot?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onChunk?: (delta: string) => void;
}): Promise<{ text: string; inputTokens: number; outputTokens: number; totalTokens: number }> {
  if (opts.signal?.aborted) {
    throw new ProviderError({
      code: 'CANCELLED',
      provider: opts.provider,
      message: 'Execution was cancelled by the user.',
      retryable: false,
    });
  }
  throw new ProviderError({
    code: 'PROVIDER_UNAVAILABLE',
    provider: opts.provider,
    message:
      'External AI APIs and Codex CLI are disabled under SmartCode Phase 10 Zero-API Policy. Use local deterministic agents or Manual ChatGPT Free copy/paste.',
    retryable: false,
    recoverySteps: [
      'Open Multi-Agent Studio to run local specialized agents or export a prompt to ChatGPT Free manually.',
    ],
  });
}

/**
 * Centralized Phase 9 AI Model Orchestration entrypoint.
 * Enforces LOCAL AI MODE, automatic model selection, timeouts, exponential retry,
 * cross-provider fallback, honest error propagation, and persistent SQLite token tracking.
 */
export async function invokeOrchestratedAi(
  request: OrchestratedAiRequest,
): Promise<OrchestratedAiResponse> {
  const policy = getExecutionPolicy();
  const selection = selectOptimalModel({
    taskKind: request.taskKind,
    complexity: request.complexity,
    preferredProvider: request.preferredProvider,
    preferredModel: request.preferredModel,
  });

  if (policy.executionMode === 'local' || !policy.cloudAiAuthorized) {
    const err = new ProviderError({
      code: 'LOCAL_MODE_BLOCKED',
      provider: selection.selectedProvider,
      message:
        'LOCAL MODE active: External AI model invocation was blocked. Switch to CLOUD AI MODE and authorize transmission to invoke external AI providers.',
      retryable: false,
      recoverySteps: [
        'Enable CLOUD AI MODE and authorize transmission if you want to query cloud models.',
        'Or rely on SmartCode built-in local codebase intelligence, static code review heuristics, and deterministic debugging.',
      ],
    });
    recordAiModelUsage({
      projectId: request.projectId ?? null,
      sessionId: request.sessionId ?? null,
      taskKind: request.taskKind,
      provider: selection.selectedProvider,
      model: selection.selectedModel,
      executionMode: policy.executionMode,
      inputTokens: estimateTokensSimple(request.prompt),
      outputTokens: 0,
      durationMs: 0,
      succeeded: false,
      fallbackUsed: false,
      errorCode: err.code,
    });
    throw err;
  }

  const allowFallback = request.allowFallback !== false;
  const targets: Array<{ provider: AiProviderId; model: string }> = [
    { provider: selection.selectedProvider, model: selection.selectedModel },
    ...(allowFallback
      ? selection.fallbackChain.map((f) => ({ provider: f.provider, model: f.model }))
      : []),
  ];

  const attemptedProviders: AiProviderId[] = [];
  let lastError: ProviderError | null = null;
  const overallStarted = Date.now();
  let attemptCounter = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    const isFallback = i > 0;
    attemptedProviders.push(target.provider);
    const attemptStarted = Date.now();

    try {
      const result = await withRetryPolicy(
        async () => {
          attemptCounter += 1;
          if (request.mockExecutor) {
            const timeoutMs = request.timeoutMs ?? 60_000;
            const startedMock = Date.now();
            const mockRes = await Promise.race([
              request.mockExecutor({
                provider: target.provider,
                model: target.model,
                attemptNumber: attemptCounter,
                systemPrompt: request.systemPrompt,
                prompt: request.prompt,
                signal: request.signal,
                onChunk: request.onChunk,
              }),
              new Promise<never>((_, reject) => {
                const t = setTimeout(() => {
                  reject(
                    new ProviderError({
                      code: 'NETWORK_TIMEOUT',
                      provider: target.provider,
                      message: `${target.provider} timed out after ${timeoutMs}ms.`,
                      retryable: true,
                    }),
                  );
                }, timeoutMs);
                request.signal?.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(t);
                    reject(
                      new ProviderError({
                        code: 'CANCELLED',
                        provider: target.provider,
                        message: 'AI execution was cancelled by the user.',
                        retryable: false,
                      }),
                    );
                  },
                  { once: true },
                );
              }),
            ]);
            const inputTokens =
              mockRes.inputTokens ?? estimateTokensSimple(`${request.systemPrompt}\n${request.prompt}`);
            const outputTokens = mockRes.outputTokens ?? estimateTokensSimple(mockRes.text);
            const totalTokens = mockRes.totalTokens ?? inputTokens + outputTokens;
            void startedMock;
            return {
              text: mockRes.text,
              inputTokens,
              outputTokens,
              totalTokens,
            };
          }

          return await runSingleProviderTextCall({
            provider: target.provider,
            model: target.model,
            systemPrompt: request.systemPrompt,
            prompt: request.prompt,
            workspaceRoot: request.workspaceRoot,
            timeoutMs: request.timeoutMs ?? 60_000,
            signal: request.signal,
            onChunk: request.onChunk,
          });
        },
        {
          provider: target.provider,
          maxRetries: request.maxRetries ?? 1,
          baseDelayMs: request.retryBaseDelayMs ?? 300,
          signal: request.signal,
        },
      );

      const durationMs = Date.now() - overallStarted;
      const sanitizedText = sanitizeAiMarkdown(result.text);

      recordProviderRequestOutcome(target.provider, true);
      recordAiModelUsage({
        projectId: request.projectId ?? null,
        sessionId: request.sessionId ?? null,
        taskKind: request.taskKind,
        provider: target.provider,
        model: target.model,
        executionMode: policy.executionMode,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalTokens: result.totalTokens,
        durationMs,
        succeeded: true,
        fallbackUsed: isFallback,
        errorCode: null,
      });

      return {
        text: sanitizedText,
        provider: target.provider,
        model: target.model,
        executionMode: policy.executionMode,
        fallbackUsed: isFallback,
        attemptedProviders,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalTokens: result.totalTokens,
        durationMs,
        selection,
      };
    } catch (err) {
      const classified = classifyProviderError(target.provider, err);
      lastError = classified;
      recordProviderRequestOutcome(target.provider, false, redactSecrets(classified.message));
      recordAiModelUsage({
        projectId: request.projectId ?? null,
        sessionId: request.sessionId ?? null,
        taskKind: request.taskKind,
        provider: target.provider,
        model: target.model,
        executionMode: policy.executionMode,
        inputTokens: estimateTokensSimple(request.prompt),
        outputTokens: 0,
        totalTokens: estimateTokensSimple(request.prompt),
        durationMs: Date.now() - attemptStarted,
        succeeded: false,
        fallbackUsed: isFallback,
        errorCode: classified.code,
      });

      if (classified.code === 'CANCELLED' || request.signal?.aborted) {
        throw classified;
      }
      // Continue to fallback provider if allowed and available
    }
  }

  throw (
    lastError ||
    new ProviderError({
      code: 'PROVIDER_UNAVAILABLE',
      provider: selection.selectedProvider,
      message: 'External AI providers are disabled under SmartCode Phase 10 Zero-API Policy.',
      retryable: false,
      recoverySteps: [
        'Use local deterministic agents or Manual ChatGPT Free Bridge in Multi-Agent Studio.',
      ],
    })
  );
}

/**
 * Convenience helper exposing provider adapter metadata without leaking secrets.
 */
export function getOrchestratorHealthSummary(): {
  executionMode: 'local' | 'cloud_ai';
  cloudAiAuthorized: boolean;
  providers: Array<{
    id: AiProviderId;
    name: string;
    configured: boolean;
    operational: boolean;
    statusLabel: string;
    model: string;
  }>;
  models: OrchestratorModelCapability[];
} {
  const policy = getExecutionPolicy();
  const models = listOrchestratorModelCapabilities();
  const providers = (['gemini', 'openai_api', 'openai_codex'] as AiProviderId[]).map((id) => {
    const desc = getProviderAdapter(id).getDescriptor();
    return {
      id: desc.id,
      name: desc.name,
      configured: desc.configured,
      operational: desc.operational,
      statusLabel: desc.statusLabel,
      model: desc.model,
    };
  });
  return {
    executionMode: policy.executionMode,
    cloudAiAuthorized: policy.cloudAiAuthorized,
    providers,
    models,
  };
}
