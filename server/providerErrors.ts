import { redactSecrets } from './security.ts';
import type {
  AiProviderId,
  ProviderErrorCode,
  StructuredProviderError,
} from '../src/types/smartcode.ts';

export interface ProviderErrorOptions {
  code: ProviderErrorCode;
  provider: AiProviderId | string;
  message: string;
  retryable?: boolean;
  retryAfterMs?: number;
  recoverySteps?: string[];
  cause?: unknown;
}

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly provider: AiProviderId | string;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly recoverySteps: string[];

  constructor(opts: ProviderErrorOptions) {
    const safeMessage = redactSecrets(opts.message);
    super(safeMessage);
    this.name = 'ProviderError';
    this.code = opts.code;
    this.provider = opts.provider;
    this.retryable = Boolean(opts.retryable);
    this.retryAfterMs = opts.retryAfterMs;
    this.recoverySteps = (opts.recoverySteps || []).map((s) => redactSecrets(s));
    if (opts.cause !== undefined) {
      (this as { cause?: unknown }).cause = opts.cause;
    }
  }

  toStructured(): StructuredProviderError {
    return {
      code: this.code,
      provider: this.provider,
      message: redactSecrets(this.message),
      retryable: this.retryable,
      ...(this.retryAfterMs !== undefined ? { retryAfterMs: this.retryAfterMs } : {}),
      recoverySteps: this.recoverySteps.map((s) => redactSecrets(s)),
    };
  }
}

export function parseRetryAfterMs(headerValue?: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 60_000);
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    return Math.max(0, Math.min(delta, 60_000));
  }
  return undefined;
}

export function classifyProviderError(
  provider: AiProviderId,
  err: unknown,
  opts?: {
    httpStatus?: number;
    retryAfterHeader?: string | null;
    exitCode?: number | null;
    stderr?: string;
  },
): ProviderError {
  if (err instanceof ProviderError) {
    return err;
  }

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'AI provider request failed.';
  const combined = `${rawMessage} ${opts?.stderr || ''}`.trim();
  const lower = combined.toLowerCase();
  const status = opts?.httpStatus;
  const retryAfterMs = parseRetryAfterMs(opts?.retryAfterHeader);

  // Cancellation
  if (
    (err instanceof Error && err.name === 'AbortError') ||
    lower.includes('cancelled by user') ||
    lower.includes('canceled by user') ||
    lower.includes('run cancelled') ||
    lower.includes('operation was aborted')
  ) {
    return new ProviderError({
      code: 'CANCELLED',
      provider,
      message: 'AI execution was cancelled by the user.',
      retryable: false,
      recoverySteps: ['Start a new run whenever you are ready to continue.'],
      cause: err,
    });
  }

  // Timeout
  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    (err instanceof Error && err.name === 'TimeoutError')
  ) {
    return new ProviderError({
      code: 'NETWORK_TIMEOUT',
      provider,
      message: `The ${provider} provider request timed out before completing.`,
      retryable: true,
      recoverySteps: [
        'Check your internet connection and provider status.',
        'Retry the request or reduce selected workspace context files.',
      ],
      cause: err,
    });
  }

  // Missing Codex CLI
  if (
    provider === 'openai_codex' &&
    (lower.includes('enoent') ||
      lower.includes('not recognized as an internal or external command') ||
      lower.includes('codex cli is not installed') ||
      lower.includes('command not found'))
  ) {
    return new ProviderError({
      code: 'CODEX_CLI_NOT_INSTALLED',
      provider,
      message: 'Official OpenAI Codex CLI is not installed on this computer.',
      retryable: false,
      recoverySteps: [
        'Install the official Codex CLI: `npm install -g @openai/codex`',
        'Restart SmartCode and run `codex login` to authenticate with ChatGPT.',
      ],
      cause: err,
    });
  }

  // Expired / revoked authentication
  if (
    lower.includes('token expired') ||
    lower.includes('session expired') ||
    lower.includes('auth expired') ||
    lower.includes('access revoked') ||
    lower.includes('token revoked') ||
    lower.includes('re-authenticate') ||
    lower.includes('refresh token')
  ) {
    return new ProviderError({
      code: 'AUTH_EXPIRED',
      provider,
      message:
        provider === 'openai_codex'
          ? 'Your official OpenAI Codex authentication session has expired or been revoked.'
          : `Authentication for ${provider} has expired or been revoked.`,
      retryable: false,
      recoverySteps:
        provider === 'openai_codex'
          ? [
              'Click "Connect Codex" in Settings or run `codex login` in your terminal.',
              'Re-verify status with `codex login status`.',
            ]
          : ['Update the provider credential in server environment secrets and restart SmartCode.'],
      cause: err,
    });
  }

  // Codex unauthenticated
  if (
    provider === 'openai_codex' &&
    (lower.includes('not logged in') ||
      lower.includes('logged out') ||
      lower.includes('unauthenticated') ||
      lower.includes('no credentials') ||
      lower.includes('run codex login'))
  ) {
    return new ProviderError({
      code: 'CODEX_NOT_AUTHENTICATED',
      provider,
      message: 'OpenAI Codex CLI is installed, but you are not signed in yet.',
      retryable: false,
      recoverySteps: [
        'Click "Connect Codex" in Settings or run `codex login` in Windows Terminal / PowerShell.',
        'Complete the official browser OAuth sign-in, then click Re-verify.',
      ],
      cause: err,
    });
  }

  // Invalid API key / 401
  if (
    status === 401 ||
    lower.includes('invalid_api_key') ||
    lower.includes('incorrect api key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized')
  ) {
    if (provider === 'openai_codex') {
      return new ProviderError({
        code: 'AUTH_EXPIRED',
        provider,
        message: 'OpenAI Codex authentication was rejected (401 Unauthorized).',
        retryable: false,
        recoverySteps: [
          'Disconnect Codex and re-authenticate with official `codex login`.',
        ],
        cause: err,
      });
    }
    return new ProviderError({
      code: 'INVALID_API_KEY',
      provider,
      message: `The configured ${provider === 'openai_api' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'} is invalid or lacks permission.`,
      retryable: false,
      recoverySteps: [
        `Verify ${provider === 'openai_api' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'} in your environment secrets.`,
        'Ensure the key is active and has access to the configured model.',
      ],
      cause: err,
    });
  }

  // Context limit exceeded
  if (
    lower.includes('context_length_exceeded') ||
    lower.includes('maximum context length') ||
    lower.includes('context window') ||
    lower.includes('too many tokens') ||
    lower.includes('input token count exceeds') ||
    lower.includes('prompt is too long')
  ) {
    return new ProviderError({
      code: 'CONTEXT_LIMIT_EXCEEDED',
      provider,
      message: 'The prompt and workspace context exceed the model context window limit.',
      retryable: false,
      recoverySteps: [
        'Start a new SmartCode session to reset conversation history size (Project Memory stays preserved in SQLite).',
        'Reduce the number of manually selected workspace files or exclude large generated folders in Workspace Settings.',
      ],
      cause: err,
    });
  }

  // Insufficient quota / billing
  if (
    lower.includes('insufficient_quota') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('billing hard limit') ||
    lower.includes('credit balance') ||
    lower.includes('quota exceeded') ||
    lower.includes('usage limit reached')
  ) {
    return new ProviderError({
      code: 'INSUFFICIENT_QUOTA',
      provider,
      message: `The ${provider} account has reached its quota or billing limit.`,
      retryable: false,
      recoverySteps: [
        provider === 'openai_codex'
          ? 'Check your ChatGPT / Codex plan usage limits. Note: starting a new SmartCode session does not reset provider subscription limits.'
          : 'Check your provider API billing and quota settings before retrying.',
        'You can also switch to another configured AI provider in Assistant Settings.',
      ],
      cause: err,
    });
  }

  // Rate limit / 429
  if (
    status === 429 ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('resource_exhausted')
  ) {
    return new ProviderError({
      code: 'RATE_LIMIT_EXCEEDED',
      provider,
      message: `Rate limit reached for ${provider}. Please wait before retrying.`,
      retryable: true,
      retryAfterMs: retryAfterMs ?? 2000,
      recoverySteps: [
        'Wait briefly for the provider rate-limit window to reset, then click Retry.',
        'Avoid sending multiple concurrent requests to the same provider.',
      ],
      cause: err,
    });
  }

  // Unsupported model / 404
  if (
    status === 404 ||
    lower.includes('model_not_found') ||
    lower.includes('unsupported model') ||
    lower.includes('model not found') ||
    lower.includes('not found for api version') ||
    (lower.includes('model') && lower.includes('does not exist'))
  ) {
    return new ProviderError({
      code: 'UNSUPPORTED_MODEL',
      provider,
      message: `The configured model is unavailable or unsupported by ${provider}.`,
      retryable: false,
      recoverySteps: [
        'Check your model environment configuration (OPENAI_API_MODEL / OPENAI_CODEX_MODEL / GEMINI_MODEL).',
        'Verify your account tier has access to the requested model.',
      ],
      cause: err,
    });
  }

  // Provider unavailable / 5xx
  if (
    (status !== undefined && status >= 500 && status <= 599) ||
    lower.includes('service unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('bad gateway') ||
    lower.includes('internal server error')
  ) {
    return new ProviderError({
      code: 'PROVIDER_UNAVAILABLE',
      provider,
      message: `The ${provider} provider service is temporarily unavailable (${status || '5xx'}).`,
      retryable: true,
      retryAfterMs: retryAfterMs ?? 1500,
      recoverySteps: [
        'Wait a moment and retry the request.',
        'Check the provider status page if the outage persists.',
      ],
      cause: err,
    });
  }

  // Connection interrupted / network drop
  if (
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('epipe') ||
    lower.includes('socket hang up') ||
    lower.includes('fetch failed') ||
    lower.includes('connection interrupted') ||
    lower.includes('network error') ||
    lower.includes('premature close')
  ) {
    return new ProviderError({
      code: 'CONNECTION_INTERRUPTED',
      provider,
      message: `Network connection to ${provider} was interrupted before the response completed.`,
      retryable: true,
      retryAfterMs: 1000,
      recoverySteps: [
        'Check your network connectivity and retry.',
        'Your local workspace files were not modified during the interrupted call.',
      ],
      cause: err,
    });
  }

  // Malformed response
  if (
    lower.includes('did not return structured json') ||
    lower.includes('failed to parse structured json') ||
    lower.includes('empty response') ||
    lower.includes('unexpected token') ||
    lower.includes('invalid json') ||
    lower.includes('malformed')
  ) {
    return new ProviderError({
      code: 'MALFORMED_RESPONSE',
      provider,
      message: `The ${provider} provider returned a malformed or incomplete structured response.`,
      retryable: false,
      recoverySteps: [
        'Retry the request or narrow your prompt so the response fits cleanly.',
        'Inspect the streamed output log for partial response details.',
      ],
      cause: err,
    });
  }

  // CLI process crash
  if (provider === 'openai_codex' && opts?.exitCode !== undefined && opts.exitCode !== 0) {
    return new ProviderError({
      code: 'PROVIDER_PROCESS_CRASH',
      provider,
      message: `Official Codex CLI exited unexpectedly (exit code ${opts.exitCode}): ${redactSecrets(combined.slice(0, 260))}`,
      retryable: false,
      recoverySteps: [
        'Verify `codex --version` and `codex login status` in your terminal.',
        'Update `@openai/codex` if the CLI binary crashed unexpectedly.',
      ],
      cause: err,
    });
  }

  return new ProviderError({
    code: 'UNKNOWN_PROVIDER_ERROR',
    provider,
    message: redactSecrets(rawMessage || `Unexpected error from ${provider}.`),
    retryable: false,
    recoverySteps: [
      'Review the error details and verify provider configuration in Settings.',
      'Retry the request once the issue is resolved.',
    ],
    cause: err,
  });
}

const RETRYABLE_TRANSIENT_CODES = new Set<ProviderErrorCode>([
  'RATE_LIMIT_EXCEEDED',
  'PROVIDER_UNAVAILABLE',
  'CONNECTION_INTERRUPTED',
  'NETWORK_TIMEOUT',
]);

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new ProviderError({
      code: 'CANCELLED',
      provider: 'smartcode',
      message: 'AI execution was cancelled by the user.',
      retryable: false,
    });
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new ProviderError({
          code: 'CANCELLED',
          provider: 'smartcode',
          message: 'AI execution was cancelled by the user.',
          retryable: false,
        }),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetryPolicy<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    provider: AiProviderId;
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    signal?: AbortSignal;
    onRetry?: (info: {
      attempt: number;
      delayMs: number;
      error: ProviderError;
    }) => void;
  },
): Promise<T> {
  const maxRetries = Math.max(0, opts.maxRetries ?? 2);
  const baseDelayMs = Math.max(10, opts.baseDelayMs ?? 750);
  const maxDelayMs = Math.max(baseDelayMs, opts.maxDelayMs ?? 12_000);

  let attempt = 0;
  while (true) {
    if (opts.signal?.aborted) {
      throw new ProviderError({
        code: 'CANCELLED',
        provider: opts.provider,
        message: 'AI execution was cancelled by the user.',
        retryable: false,
      });
    }

    try {
      return await fn(attempt);
    } catch (rawErr) {
      const classified = classifyProviderError(opts.provider, rawErr);
      const canRetry =
        attempt < maxRetries &&
        classified.retryable &&
        RETRYABLE_TRANSIENT_CODES.has(classified.code) &&
        !opts.signal?.aborted;

      if (!canRetry) {
        throw classified;
      }

      attempt += 1;
      const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const delayMs =
        classified.retryAfterMs !== undefined
          ? Math.min(maxDelayMs, Math.max(10, classified.retryAfterMs))
          : exponential;

      opts.onRetry?.({ attempt, delayMs, error: classified });
      await sleepWithAbort(delayMs, opts.signal);
    }
  }
}
