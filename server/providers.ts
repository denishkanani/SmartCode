import { GoogleGenAI, Type } from '@google/genai';
import {
  getCodexDetailedStatus,
  invokeCodexCliPlanner,
  recordCodexRequestOutcome,
} from './codex.ts';
import {
  classifyProviderError,
  ProviderError,
  withRetryPolicy,
} from './providerErrors.ts';
import { redactSecrets } from './security.ts';
import type {
  AiProviderId,
  ProviderDescriptor,
  ProviderErrorCode,
  ProviderUsageMetadata,
} from '../src/types/smartcode.ts';
import type { AgentPlanResult } from './aiEngine.ts';

export { classifyProviderError, ProviderError, withRetryPolicy } from './providerErrors.ts';

export interface ProviderPlanRequest {
  workspaceRoot: string;
  systemPrompt: string;
  promptPayload: string;
  model?: string;
  providerThreadId?: string | null;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  onAiChunk?: (delta: string) => void;
  onRetry?: (info: {
    attempt: number;
    delayMs: number;
    code: ProviderErrorCode;
    message: string;
  }) => void;
}

export interface ProviderPlanResponse {
  plan: AgentPlanResult;
  provider: AiProviderId;
  model: string;
  providerThreadId: string | null;
  usage: ProviderUsageMetadata;
}

export interface AiProviderAdapter {
  readonly id: AiProviderId;
  readonly name: string;
  getDescriptor(): ProviderDescriptor;
  verifyConnection(): Promise<ProviderDescriptor>;
  executePlan(request: ProviderPlanRequest): Promise<ProviderPlanResponse>;
}

interface ProviderRuntimeTelemetry {
  lastVerifiedAt: string;
  lastRequestSucceeded: boolean | null;
  lastRequestAt: string | null;
  lastError: string | null;
}

const telemetryByProvider: Record<AiProviderId, ProviderRuntimeTelemetry> = {
  openai_codex: {
    lastVerifiedAt: new Date().toISOString(),
    lastRequestSucceeded: null,
    lastRequestAt: null,
    lastError: null,
  },
  openai_api: {
    lastVerifiedAt: new Date().toISOString(),
    lastRequestSucceeded: null,
    lastRequestAt: null,
    lastError: null,
  },
  gemini: {
    lastVerifiedAt: new Date().toISOString(),
    lastRequestSucceeded: null,
    lastRequestAt: null,
    lastError: null,
  },
};

export function recordProviderRequestOutcome(
  provider: AiProviderId,
  succeeded: boolean,
  error?: string | null,
): void {
  const now = new Date().toISOString();
  telemetryByProvider[provider] = {
    lastVerifiedAt: now,
    lastRequestSucceeded: succeeded,
    lastRequestAt: now,
    lastError: succeeded ? null : redactSecrets(error || 'Provider request failed'),
  };
  if (provider === 'openai_codex') {
    recordCodexRequestOutcome(succeeded, error);
  }
}

export function resetProviderTelemetryForTests(): void {
  const now = new Date().toISOString();
  for (const key of ['openai_codex', 'openai_api', 'gemini'] as AiProviderId[]) {
    telemetryByProvider[key] = {
      lastVerifiedAt: now,
      lastRequestSucceeded: null,
      lastRequestAt: null,
      lastError: null,
    };
  }
}

export function parseAgentPlanJson(raw: string, provider: AiProviderId): AgentPlanResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ProviderError({
      code: 'MALFORMED_RESPONSE',
      provider,
      message: `${provider} returned an empty response.`,
      retryable: false,
      recoverySteps: ['Retry the request or narrow the scope of your prompt.'],
    });
  }

  let jsonCandidate = trimmed;
  if (!jsonCandidate.startsWith('{')) {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new ProviderError({
        code: 'MALFORMED_RESPONSE',
        provider,
        message: `${provider} did not return structured JSON output.`,
        retryable: false,
        recoverySteps: ['Retry the request so the provider returns a valid JSON engineering plan.'],
      });
    }
    jsonCandidate = match[0];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch (err) {
    throw new ProviderError({
      code: 'MALFORMED_RESPONSE',
      provider,
      message: `Failed to parse structured JSON plan from ${provider}.`,
      retryable: false,
      recoverySteps: ['Retry the request or simplify the requested task.'],
      cause: err,
    });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProviderError({
      code: 'MALFORMED_RESPONSE',
      provider,
      message: `${provider} returned a non-object JSON payload.`,
      retryable: false,
      recoverySteps: ['Retry the request.'],
    });
  }

  const obj = parsed as Record<string, unknown>;
  const analysis = typeof obj['analysis'] === 'string' ? obj['analysis'] : '';
  const architectureNotes =
    typeof obj['architectureNotes'] === 'string' ? obj['architectureNotes'] : '';
  const sessionSummary = typeof obj['sessionSummary'] === 'string' ? obj['sessionSummary'] : '';
  const verificationCommand =
    typeof obj['verificationCommand'] === 'string' ? obj['verificationCommand'] : undefined;

  if (!analysis && !sessionSummary && !Array.isArray(obj['fileOperations'])) {
    throw new ProviderError({
      code: 'MALFORMED_RESPONSE',
      provider,
      message: `${provider} response is missing required plan fields (analysis / tasks / fileOperations).`,
      retryable: false,
      recoverySteps: ['Retry the request with a clear coding instruction.'],
    });
  }

  const rawTasks = Array.isArray(obj['tasks']) ? obj['tasks'] : [];
  const tasks = rawTasks
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => ({
      title: String(t['title'] || 'Implementation task').slice(0, 160),
      description: String(t['description'] || '').slice(0, 600),
      priority: (t['priority'] === 'high' || t['priority'] === 'low' ? t['priority'] : 'medium') as
        | 'low'
        | 'medium'
        | 'high',
    }));

  const rawOps = Array.isArray(obj['fileOperations']) ? obj['fileOperations'] : [];
  const fileOperations: AgentPlanResult['fileOperations'] = rawOps
    .filter((op): op is Record<string, unknown> => Boolean(op && typeof op === 'object'))
    .map((op) => ({
      action: (op['action'] === 'delete' ? 'delete' : 'write') as 'write' | 'delete',
      path: String(op['path'] || '').trim(),
      content: typeof op['content'] === 'string' ? op['content'] : undefined,
      reason: String(op['reason'] || 'AI proposed file update').slice(0, 400),
    }))
    .filter((op) => Boolean(op.path));

  return {
    analysis: analysis || sessionSummary || 'Plan generated.',
    architectureNotes,
    tasks,
    fileOperations,
    verificationCommand,
    sessionSummary: sessionSummary || analysis.slice(0, 180),
  };
}

function createLinkedTimeoutSignal(
  parentSignal?: AbortSignal,
  timeoutMs = 90_000,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason || new Error('Cancelled'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason || new Error('Cancelled'));
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Provider 1: Official OpenAI Codex CLI (ChatGPT OAuth via `codex login`).
 */
export class OpenAICodexCliAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'openai_codex';
  readonly name = 'OpenAI Codex CLI (ChatGPT OAuth)';

  getDescriptor(): ProviderDescriptor {
    const codex = getCodexDetailedStatus();
    return {
      id: this.id,
      name: this.name,
      authMethodLabel: 'Official Codex CLI (ChatGPT OAuth)',
      cliInstalled: codex.cliInstalled,
      cliVersion: codex.cliVersion,
      configured: codex.cliInstalled,
      authenticated: codex.chatGptOAuthAuthenticated,
      operational: codex.operational,
      model: codex.model,
      supportsStreaming: true,
      supportsSessionContinuity: true,
      supportsCancellation: true,
      maxContextTokens: 128_000,
      statusLabel: !codex.cliInstalled
        ? 'CLI Not Installed'
        : codex.chatGptOAuthAuthenticated
          ? 'Authenticated & Operational'
          : codex.authState === 'expired'
            ? 'Session Expired'
            : codex.authState === 'revoked'
              ? 'Session Revoked'
              : 'CLI Installed (Not Signed In)',
      billingDisclosure: codex.billingNote,
      lastVerifiedAt: codex.lastVerifiedAt,
      lastRequestSucceeded: codex.lastRequestSucceeded,
      lastRequestAt: codex.lastRequestAt,
      lastError: codex.lastError,
      recoverySteps: codex.recoveryInstructions.length
        ? codex.recoveryInstructions
        : codex.setupInstructions,
    };
  }

  async verifyConnection(): Promise<ProviderDescriptor> {
    return this.getDescriptor();
  }

  async executePlan(request: ProviderPlanRequest): Promise<ProviderPlanResponse> {
    const result = await withRetryPolicy(
      async () => {
        const cliResult = await invokeCodexCliPlanner({
          workspaceRoot: request.workspaceRoot,
          systemPrompt: request.systemPrompt,
          promptPayload: request.promptPayload,
          model: request.model,
          codexThreadId: request.providerThreadId,
          timeoutMs: request.timeoutMs,
          signal: request.signal,
          onProgress: request.onProgress,
          onAiChunk: request.onAiChunk,
        });
        return {
          plan: parseAgentPlanJson(JSON.stringify(cliResult.plan), this.id),
          provider: this.id,
          model: cliResult.usage.model,
          providerThreadId: cliResult.threadId,
          usage: cliResult.usage,
        };
      },
      {
        provider: this.id,
        maxRetries: request.maxRetries ?? 1,
        baseDelayMs: request.retryBaseDelayMs ?? 1000,
        signal: request.signal,
        onRetry: ({ attempt, delayMs, error }) => {
          request.onRetry?.({
            attempt,
            delayMs,
            code: error.code,
            message: error.message,
          });
        },
      },
    );

    recordProviderRequestOutcome(this.id, true);
    return result;
  }
}

/**
 * Provider 2: Official OpenAI API (`OPENAI_API_KEY` via Responses API with real SSE streaming).
 * Strictly distinct from ChatGPT subscription / Codex CLI authentication.
 */
export class OpenAIApiAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'openai_api';
  readonly name = 'OpenAI API (Server API Key)';

  private getApiKey(): string | null {
    const key = process.env['OPENAI_API_KEY']?.trim();
    if (!key || key === 'MY_OPENAI_API_KEY') return null;
    return key;
  }

  private getBaseUrl(): string {
    return (process.env['OPENAI_API_BASE_URL']?.trim() || 'https://api.openai.com/v1').replace(
      /\/+$/,
      '',
    );
  }

  private getModel(override?: string): string {
    return (
      override?.trim() ||
      process.env['OPENAI_API_MODEL']?.trim() ||
      process.env['OPENAI_CODEX_MODEL']?.trim() ||
      'gpt-5-codex'
    );
  }

  getDescriptor(): ProviderDescriptor {
    const configured = Boolean(this.getApiKey());
    const tele = telemetryByProvider.openai_api;
    const model = this.getModel();

    return {
      id: this.id,
      name: this.name,
      authMethodLabel: 'Server-side OPENAI_API_KEY',
      configured,
      authenticated: configured,
      operational: configured,
      model,
      supportsStreaming: true,
      supportsSessionContinuity: true,
      supportsCancellation: true,
      maxContextTokens: 128_000,
      statusLabel: configured ? 'API Key Configured' : 'Unconfigured (OPENAI_API_KEY missing)',
      billingDisclosure:
        'OpenAI API uses pay-per-token API billing via server-side OPENAI_API_KEY. This is separate from ChatGPT Plus/Pro/Team subscriptions.',
      lastVerifiedAt: tele.lastVerifiedAt,
      lastRequestSucceeded: tele.lastRequestSucceeded,
      lastRequestAt: tele.lastRequestAt,
      lastError: tele.lastError,
      recoverySteps: configured
        ? []
        : [
            'Set OPENAI_API_KEY in server environment secrets (never enter API keys in the browser UI).',
            'Or authenticate OpenAI Codex CLI via `codex login` to use your ChatGPT account.',
          ],
    };
  }

  async verifyConnection(): Promise<ProviderDescriptor> {
    const apiKey = this.getApiKey();
    const now = new Date().toISOString();
    telemetryByProvider.openai_api.lastVerifiedAt = now;

    if (!apiKey) {
      return this.getDescriptor();
    }

    const { signal, cleanup } = createLinkedTimeoutSignal(undefined, 8000);
    try {
      const resp = await fetch(`${this.getBaseUrl()}/models`, {
        method: 'GET',
        signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        const errObj = body['error'] as Record<string, unknown> | undefined;
        const classified = classifyProviderError(
          this.id,
          new Error(String(errObj?.['message'] || `OpenAI API returned HTTP ${resp.status}`)),
          { httpStatus: resp.status, retryAfterHeader: resp.headers.get('retry-after') },
        );
        telemetryByProvider.openai_api.lastError = classified.message;
        return {
          ...this.getDescriptor(),
          authenticated: resp.status !== 401,
          operational: false,
          statusLabel:
            classified.code === 'INVALID_API_KEY' ? 'Invalid API Key' : `Unavailable (${resp.status})`,
          lastError: classified.message,
          recoverySteps: classified.recoverySteps,
        };
      }
      telemetryByProvider.openai_api.lastError = null;
      return {
        ...this.getDescriptor(),
        authenticated: true,
        operational: true,
        statusLabel: 'Verified & Operational',
      };
    } catch (err) {
      const classified = classifyProviderError(this.id, err);
      telemetryByProvider.openai_api.lastError = classified.message;
      return {
        ...this.getDescriptor(),
        operational: false,
        statusLabel: 'Verification Failed',
        lastError: classified.message,
        recoverySteps: classified.recoverySteps,
      };
    } finally {
      cleanup();
    }
  }

  async executePlan(request: ProviderPlanRequest): Promise<ProviderPlanResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      const err = new ProviderError({
        code: 'INVALID_API_KEY',
        provider: this.id,
        message: 'OPENAI_API_KEY is not configured in server environment secrets.',
        retryable: false,
        recoverySteps: [
          'Configure OPENAI_API_KEY in server environment secrets.',
          'Or switch to OpenAI Codex CLI (`codex login`) or Built-in Gemini.',
        ],
      });
      recordProviderRequestOutcome(this.id, false, err.message);
      throw err;
    }

    const model = this.getModel(request.model);
    const baseUrl = this.getBaseUrl();

    try {
      const result = await withRetryPolicy(
        async () => {
          const startedAt = Date.now();
          const { signal, didTimeout, cleanup } = createLinkedTimeoutSignal(
            request.signal,
            request.timeoutMs ?? 90_000,
          );

          try {
            const payload: Record<string, unknown> = {
              model,
              stream: true,
              instructions: `${request.systemPrompt}\nOutput strictly valid JSON with keys: analysis, architectureNotes, tasks ([{title, description, priority}]), fileOperations ([{action: "write"|"delete", path, content, reason}]), verificationCommand, sessionSummary.`,
              input: request.promptPayload,
              text: { format: { type: 'json_object' } },
            };
            if (request.providerThreadId) {
              payload['previous_response_id'] = request.providerThreadId;
            }

            const resp = await fetch(`${baseUrl}/responses`, {
              method: 'POST',
              signal,
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                Accept: 'text/event-stream, application/json',
              },
              body: JSON.stringify(payload),
            });

            if (!resp.ok) {
              const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
              const errObj = body['error'] as Record<string, unknown> | undefined;
              throw classifyProviderError(
                this.id,
                new Error(String(errObj?.['message'] || `OpenAI API returned HTTP ${resp.status}`)),
                {
                  httpStatus: resp.status,
                  retryAfterHeader: resp.headers.get('retry-after'),
                },
              );
            }

            const contentType = resp.headers.get('content-type') || '';
            let rawText = '';
            let responseId: string | null = null;
            let inputTokens: number | undefined;
            let outputTokens: number | undefined;
            let totalTokens: number | undefined;

            if (contentType.includes('text/event-stream') && resp.body) {
              const reader = resp.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';

              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                let sepIdx = buffer.indexOf('\n\n');
                while (sepIdx !== -1) {
                  const frame = buffer.slice(0, sepIdx);
                  buffer = buffer.slice(sepIdx + 2);
                  sepIdx = buffer.indexOf('\n\n');

                  const dataLines = frame
                    .split(/\r?\n/)
                    .filter((l) => l.startsWith('data:'))
                    .map((l) => l.slice(5).trim());

                  const dataStr = dataLines.join('\n');
                  if (!dataStr || dataStr === '[DONE]') continue;

                  let evt: Record<string, unknown>;
                  try {
                    evt = JSON.parse(dataStr) as Record<string, unknown>;
                  } catch {
                    continue;
                  }

                  const evtType = typeof evt['type'] === 'string' ? evt['type'] : '';
                  if (evtType === 'response.output_text.delta' && typeof evt['delta'] === 'string') {
                    rawText += evt['delta'];
                    request.onAiChunk?.(evt['delta']);
                  } else if (evtType === 'response.output_text.done' && typeof evt['text'] === 'string') {
                    if (!rawText) {
                      rawText = evt['text'];
                      request.onAiChunk?.(evt['text']);
                    }
                  } else if (evtType === 'response.completed' && evt['response'] && typeof evt['response'] === 'object') {
                    const completed = evt['response'] as Record<string, unknown>;
                    if (typeof completed['id'] === 'string') responseId = completed['id'];
                    if (typeof completed['output_text'] === 'string' && !rawText) {
                      rawText = completed['output_text'];
                    }
                    if (completed['usage'] && typeof completed['usage'] === 'object') {
                      const u = completed['usage'] as Record<string, unknown>;
                      if (typeof u['input_tokens'] === 'number') inputTokens = u['input_tokens'];
                      if (typeof u['output_tokens'] === 'number') outputTokens = u['output_tokens'];
                      if (typeof u['total_tokens'] === 'number') totalTokens = u['total_tokens'];
                    }
                  } else if (evtType === 'response.failed' || evtType === 'error') {
                    const errObj = (evt['error'] || (evt['response'] as Record<string, unknown> | undefined)?.['error']) as
                      | Record<string, unknown>
                      | undefined;
                    throw classifyProviderError(
                      this.id,
                      new Error(String(errObj?.['message'] || 'OpenAI API stream failed')),
                    );
                  }
                }
              }
            } else {
              const body = (await resp.json()) as Record<string, unknown>;
              if (typeof body['id'] === 'string') responseId = body['id'];
              rawText =
                typeof body['output_text'] === 'string'
                  ? body['output_text']
                  : JSON.stringify(body['output'] ?? '{}');
              if (rawText) request.onAiChunk?.(rawText);
              if (body['usage'] && typeof body['usage'] === 'object') {
                const u = body['usage'] as Record<string, unknown>;
                if (typeof u['input_tokens'] === 'number') inputTokens = u['input_tokens'];
                if (typeof u['output_tokens'] === 'number') outputTokens = u['output_tokens'];
                if (typeof u['total_tokens'] === 'number') totalTokens = u['total_tokens'];
              }
            }

            const plan = parseAgentPlanJson(rawText, this.id);
            const usage: ProviderUsageMetadata = {
              provider: this.id,
              model,
              inputTokens,
              outputTokens,
              totalTokens:
                totalTokens ??
                (inputTokens !== undefined && outputTokens !== undefined
                  ? inputTokens + outputTokens
                  : undefined),
              durationMs: Date.now() - startedAt,
            };

            return {
              plan,
              provider: this.id,
              model,
              providerThreadId: responseId,
              usage,
            };
          } catch (err) {
            if (didTimeout()) {
              throw new ProviderError({
                code: 'NETWORK_TIMEOUT',
                provider: this.id,
                message: `OpenAI API request timed out after ${Math.round((request.timeoutMs ?? 90_000) / 1000)}s.`,
                retryable: true,
                recoverySteps: ['Retry the request or reduce selected context files.'],
                cause: err,
              });
            }
            if (request.signal?.aborted) {
              throw new ProviderError({
                code: 'CANCELLED',
                provider: this.id,
                message: 'AI execution was cancelled by the user.',
                retryable: false,
                cause: err,
              });
            }
            throw classifyProviderError(this.id, err);
          } finally {
            cleanup();
          }
        },
        {
          provider: this.id,
          maxRetries: request.maxRetries ?? 2,
          baseDelayMs: request.retryBaseDelayMs ?? 750,
          signal: request.signal,
          onRetry: ({ attempt, delayMs, error }) => {
            request.onRetry?.({
              attempt,
              delayMs,
              code: error.code,
              message: error.message,
            });
          },
        },
      );

      recordProviderRequestOutcome(this.id, true);
      return result;
    } catch (err) {
      const classified = classifyProviderError(this.id, err);
      recordProviderRequestOutcome(this.id, false, classified.message);
      throw classified;
    }
  }
}

/**
 * Provider 3: Google Gemini (`@google/genai`, server-side `GEMINI_API_KEY`).
 */
export class GeminiProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'gemini';
  readonly name = 'Google Gemini (Built-in AI Engine)';

  private getApiKey(): string | null {
    const key = process.env['GEMINI_API_KEY']?.trim();
    if (!key || key === 'MY_GEMINI_API_KEY') return null;
    return key;
  }

  private getModel(override?: string): string {
    return override?.trim() || process.env['GEMINI_MODEL']?.trim() || 'gemini-4-hydrogen';
  }

  getDescriptor(): ProviderDescriptor {
    const configured = Boolean(this.getApiKey());
    const tele = telemetryByProvider.gemini;
    const model = this.getModel();

    return {
      id: this.id,
      name: this.name,
      authMethodLabel: 'Server-side GEMINI_API_KEY',
      configured,
      authenticated: configured,
      operational: configured,
      model,
      supportsStreaming: true,
      supportsSessionContinuity: false,
      supportsCancellation: true,
      maxContextTokens: 256_000,
      statusLabel: configured ? 'Ready (Server Key Configured)' : 'Unconfigured (GEMINI_API_KEY missing)',
      billingDisclosure:
        'Google Gemini requests use server-side GEMINI_API_KEY under your configured Gemini API quota and billing.',
      lastVerifiedAt: tele.lastVerifiedAt,
      lastRequestSucceeded: tele.lastRequestSucceeded,
      lastRequestAt: tele.lastRequestAt,
      lastError: tele.lastError,
      recoverySteps: configured
        ? []
        : ['Configure GEMINI_API_KEY in server environment secrets to enable the Built-in Gemini engine.'],
    };
  }

  async verifyConnection(): Promise<ProviderDescriptor> {
    telemetryByProvider.gemini.lastVerifiedAt = new Date().toISOString();
    return this.getDescriptor();
  }

  async executePlan(request: ProviderPlanRequest): Promise<ProviderPlanResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      const err = new ProviderError({
        code: 'INVALID_API_KEY',
        provider: this.id,
        message: 'Built-in Gemini AI provider is not configured (GEMINI_API_KEY unavailable).',
        retryable: false,
        recoverySteps: [
          'Configure GEMINI_API_KEY in server environment secrets.',
          'Or authenticate OpenAI Codex CLI via `codex login`.',
        ],
      });
      recordProviderRequestOutcome(this.id, false, err.message);
      throw err;
    }

    const model = this.getModel(request.model);

    try {
      const result = await withRetryPolicy(
        async () => {
          const startedAt = Date.now();
          const { signal, didTimeout, cleanup } = createLinkedTimeoutSignal(
            request.signal,
            request.timeoutMs ?? 90_000,
          );

          try {
            const ai = new GoogleGenAI({
              apiKey,
              httpOptions: {
                headers: {
                  'User-Agent': 'aistudio-build',
                },
              },
            });

            const stream = await ai.models.generateContentStream({
              model,
              contents: request.promptPayload,
              config: {
                abortSignal: signal,
                systemInstruction: request.systemPrompt,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    analysis: { type: Type.STRING },
                    architectureNotes: { type: Type.STRING },
                    tasks: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          description: { type: Type.STRING },
                          priority: { type: Type.STRING },
                        },
                        required: ['title', 'description', 'priority'],
                      },
                    },
                    fileOperations: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          action: { type: Type.STRING },
                          path: { type: Type.STRING },
                          content: { type: Type.STRING },
                          reason: { type: Type.STRING },
                        },
                        required: ['action', 'path', 'reason'],
                      },
                    },
                    verificationCommand: { type: Type.STRING },
                    sessionSummary: { type: Type.STRING },
                  },
                  required: ['analysis', 'architectureNotes', 'tasks', 'fileOperations', 'sessionSummary'],
                },
              },
            });

            let rawText = '';
            let inputTokens: number | undefined;
            let outputTokens: number | undefined;
            let totalTokens: number | undefined;

            for await (const chunk of stream) {
              if (signal.aborted) {
                throw new Error(didTimeout() ? 'Request timed out' : 'AI run cancelled by user.');
              }
              const delta = chunk.text ?? '';
              if (delta) {
                rawText += delta;
                request.onAiChunk?.(delta);
              }
              const meta = (chunk as { usageMetadata?: Record<string, unknown> }).usageMetadata;
              if (meta) {
                if (typeof meta['promptTokenCount'] === 'number') {
                  inputTokens = meta['promptTokenCount'];
                }
                if (typeof meta['candidatesTokenCount'] === 'number') {
                  outputTokens = meta['candidatesTokenCount'];
                }
                if (typeof meta['totalTokenCount'] === 'number') {
                  totalTokens = meta['totalTokenCount'];
                }
              }
            }

            const plan = parseAgentPlanJson(rawText, this.id);
            const usage: ProviderUsageMetadata = {
              provider: this.id,
              model,
              inputTokens,
              outputTokens,
              totalTokens:
                totalTokens ??
                (inputTokens !== undefined && outputTokens !== undefined
                  ? inputTokens + outputTokens
                  : undefined),
              durationMs: Date.now() - startedAt,
            };

            return {
              plan,
              provider: this.id,
              model,
              providerThreadId: null,
              usage,
            };
          } catch (err) {
            if (didTimeout()) {
              throw new ProviderError({
                code: 'NETWORK_TIMEOUT',
                provider: this.id,
                message: `Gemini request timed out after ${Math.round((request.timeoutMs ?? 90_000) / 1000)}s.`,
                retryable: true,
                recoverySteps: ['Retry the request or reduce selected context files.'],
                cause: err,
              });
            }
            if (request.signal?.aborted) {
              throw new ProviderError({
                code: 'CANCELLED',
                provider: this.id,
                message: 'AI execution was cancelled by the user.',
                retryable: false,
                cause: err,
              });
            }
            throw classifyProviderError(this.id, err);
          } finally {
            cleanup();
          }
        },
        {
          provider: this.id,
          maxRetries: request.maxRetries ?? 2,
          baseDelayMs: request.retryBaseDelayMs ?? 750,
          signal: request.signal,
          onRetry: ({ attempt, delayMs, error }) => {
            request.onRetry?.({
              attempt,
              delayMs,
              code: error.code,
              message: error.message,
            });
          },
        },
      );

      recordProviderRequestOutcome(this.id, true);
      return result;
    } catch (err) {
      const classified = classifyProviderError(this.id, err);
      recordProviderRequestOutcome(this.id, false, classified.message);
      throw classified;
    }
  }
}

const adapters: Record<AiProviderId, AiProviderAdapter> = {
  openai_codex: new OpenAICodexCliAdapter(),
  openai_api: new OpenAIApiAdapter(),
  gemini: new GeminiProviderAdapter(),
};

export function getProviderAdapter(id: AiProviderId): AiProviderAdapter {
  return adapters[id];
}

export function listProviderDescriptors(): ProviderDescriptor[] {
  return [
    adapters.openai_codex.getDescriptor(),
    adapters.openai_api.getDescriptor(),
    adapters.gemini.getDescriptor(),
  ];
}

export async function verifyProviderConnection(id: AiProviderId): Promise<ProviderDescriptor> {
  return adapters[id].verifyConnection();
}
