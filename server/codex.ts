import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { classifyProviderError, ProviderError } from './providerErrors.ts';
import { redactSecrets } from './security.ts';
import { killChildProcessTree, resolvePlatformBinary } from './windowsCompat.ts';
import type {
  CodexAuthState,
  CodexDetailedStatus,
  ProviderUsageMetadata,
} from '../src/types/smartcode.ts';
import type { AgentPlanResult } from './aiEngine.ts';

/**
 * Official OpenAI Codex Integration Adapter.
 *
 * Security & authenticity invariants:
 * - Uses ONLY official OpenAI Codex CLI commands (`codex --version`, `codex login`, `codex login status`, `codex logout`, `codex exec`).
 * - Never collects ChatGPT passwords, never scrapes ChatGPT webpages, never automates private browser sessions, and never extracts browser cookies.
 * - Strictly separates four independent states:
 *     1. CLI installed (+ version)
 *     2. User authenticated (actual `codex login status` check)
 *     3. Provider operational
 *     4. Last AI request succeeded
 * - Never fakes authentication status or swallows auth failures.
 */

export interface CodexCommandRunner {
  execSync: (
    command: string,
    args: string[],
    opts: { timeoutMs: number; cwd?: string },
  ) => { stdout: string; stderr: string; exitCode: number };
  spawn: (
    command: string,
    args: string[],
    opts: { cwd?: string },
  ) => ChildProcess;
}

const defaultRunner: CodexCommandRunner = {
  execSync(command, args, opts) {
    try {
      const stdout = execFileSync(command, args, {
        cwd: opts.cwd,
        encoding: 'utf8',
        timeout: opts.timeoutMs,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { stdout: String(stdout || ''), stderr: '', exitCode: 0 };
    } catch (err) {
      const e = err as {
        status?: number | null;
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        message?: string;
        code?: string;
      };
      const stdout =
        typeof e.stdout === 'string'
          ? e.stdout
          : Buffer.isBuffer(e.stdout)
            ? e.stdout.toString('utf8')
            : '';
      const stderr =
        typeof e.stderr === 'string'
          ? e.stderr
          : Buffer.isBuffer(e.stderr)
            ? e.stderr.toString('utf8')
            : e.message || '';
      const exitCode = typeof e.status === 'number' ? e.status : e.code === 'ENOENT' ? -1 : 1;
      return { stdout, stderr, exitCode };
    }
  },
  spawn(command, args, opts) {
    return spawn(command, args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  },
};

let activeRunner: CodexCommandRunner = defaultRunner;

// Runtime telemetry for actual Codex CLI requests and active login process
let lastRequestSucceeded: boolean | null = null;
let lastRequestAt: string | null = null;
let lastError: string | null = null;
let activeLoginProcess: ChildProcess | null = null;
let activeLoginNotice: string | null = null;

export function setCodexRunnerForTests(runner: CodexCommandRunner): void {
  activeRunner = runner;
}

export function resetCodexRunnerForTests(): void {
  activeRunner = defaultRunner;
  lastRequestSucceeded = null;
  lastRequestAt = null;
  lastError = null;
  if (activeLoginProcess) {
    killChildProcessTree(activeLoginProcess);
    activeLoginProcess = null;
  }
  activeLoginNotice = null;
}

export function recordCodexRequestOutcome(succeeded: boolean, error?: string | null): void {
  lastRequestSucceeded = succeeded;
  lastRequestAt = new Date().toISOString();
  lastError = succeeded ? null : redactSecrets(error || 'Codex request failed');
}

export function parseCodexVersionOutput(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return null;
  const semver = firstLine.match(/\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  return semver ? semver[1] : redactSecrets(firstLine.slice(0, 64));
}

export function parseCodexAuthStatusOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
): { authState: CodexAuthState; authenticated: boolean; summary: string } {
  const combined = `${stdout}\n${stderr}`.trim();
  const lower = combined.toLowerCase();

  if (lower.includes('expired') || lower.includes('session expired') || lower.includes('token expired')) {
    return {
      authState: 'expired',
      authenticated: false,
      summary: redactSecrets(
        combined.split(/\r?\n/)[0] || 'Codex CLI authentication session has expired. Run `codex login`.',
      ),
    };
  }

  if (lower.includes('revoked') || lower.includes('access revoked')) {
    return {
      authState: 'revoked',
      authenticated: false,
      summary: redactSecrets(
        combined.split(/\r?\n/)[0] || 'Codex CLI authentication was revoked. Run `codex login`.',
      ),
    };
  }

  if (
    lower.includes('invalid token') ||
    lower.includes('invalid credentials') ||
    lower.includes('unauthorized') ||
    lower.includes('401')
  ) {
    return {
      authState: 'invalid',
      authenticated: false,
      summary: redactSecrets(
        combined.split(/\r?\n/)[0] || 'Codex CLI credentials are invalid. Run `codex login`.',
      ),
    };
  }

  if (
    lower.includes('not logged in') ||
    lower.includes('logged out') ||
    lower.includes('unauthenticated') ||
    lower.includes('no credentials') ||
    lower.includes('not authenticated')
  ) {
    return {
      authState: 'unauthenticated',
      authenticated: false,
      summary: redactSecrets(
        combined.split(/\r?\n/)[0] || 'Codex CLI detected, not logged in yet. Run `codex login`.',
      ),
    };
  }

  if (exitCode === 0 && combined.length > 0) {
    const positiveSignal =
      lower.includes('logged in') ||
      lower.includes('authenticated') ||
      lower.includes('chatgpt') ||
      lower.includes('account') ||
      lower.includes('signed in') ||
      lower.includes('oauth') ||
      lower.includes('api key');

    if (positiveSignal) {
      return {
        authState: 'authenticated',
        authenticated: true,
        summary: redactSecrets(combined.split(/\r?\n/)[0] || 'Authenticated via official Codex CLI.'),
      };
    }

    return {
      authState: 'unknown',
      authenticated: false,
      summary: redactSecrets(
        `Unable to confirm Codex authentication from CLI output: ${combined.split(/\r?\n/)[0]}`,
      ),
    };
  }

  return {
    authState: exitCode !== 0 ? 'unauthenticated' : 'unknown',
    authenticated: false,
    summary: redactSecrets(
      combined.split(/\r?\n/)[0] || 'Codex CLI authentication status could not be verified.',
    ),
  };
}

export function getCodexDetailedStatus(): CodexDetailedStatus {
  const codexBin = resolvePlatformBinary('codex');
  const verifiedAt = new Date().toISOString();

  let cliInstalled = false;
  let cliVersion: string | null = null;
  let authState: CodexAuthState = 'cli_missing';
  let chatGptOAuthAuthenticated = false;
  let chatGptOAuthStatusText = 'Official OpenAI Codex CLI is not installed on this host.';

  const versionProbe = activeRunner.execSync(codexBin, ['--version'], { timeoutMs: 2500 });
  if (versionProbe.exitCode === 0) {
    cliInstalled = true;
    cliVersion = parseCodexVersionOutput(versionProbe.stdout || versionProbe.stderr) || 'installed';
  }

  if (cliInstalled) {
    const statusProbe = activeRunner.execSync(codexBin, ['login', 'status'], { timeoutMs: 3500 });
    const parsed = parseCodexAuthStatusOutput(
      statusProbe.stdout,
      statusProbe.stderr,
      statusProbe.exitCode,
    );
    authState = parsed.authState;
    chatGptOAuthAuthenticated = parsed.authenticated;
    chatGptOAuthStatusText = parsed.summary;
  }

  let sdkAvailable = false;
  try {
    const req = createRequire(import.meta.url);
    req.resolve('@openai/codex-sdk');
    sdkAvailable = true;
  } catch {
    sdkAvailable = false;
  }

  const openAiKey = process.env['OPENAI_API_KEY']?.trim();
  const apiKeyConfigured = Boolean(openAiKey && openAiKey !== 'MY_OPENAI_API_KEY');
  const model = process.env['OPENAI_CODEX_MODEL']?.trim() || 'gpt-5-codex';

  const preferredAuthMethod: CodexDetailedStatus['preferredAuthMethod'] = chatGptOAuthAuthenticated
    ? 'chatgpt_oauth_cli'
    : apiKeyConfigured
      ? 'openai_api_key'
      : 'unauthenticated';

  const operational = cliInstalled && chatGptOAuthAuthenticated && !activeLoginProcess;

  const connectionStatus: CodexDetailedStatus['connectionStatus'] = !cliInstalled
    ? 'cli_missing'
    : authState === 'authenticated'
      ? 'connected'
      : authState === 'expired'
        ? 'expired'
        : authState === 'revoked'
          ? 'revoked'
          : authState === 'invalid' || authState === 'unknown'
            ? 'error'
            : 'not_authenticated';

  const setupInstructions: string[] = [];
  const recoveryInstructions: string[] = [];

  if (!cliInstalled) {
    setupInstructions.push(
      'Install the official OpenAI Codex CLI on Windows 10/11: `npm install -g @openai/codex`',
    );
    recoveryInstructions.push('Run `npm install -g @openai/codex` and confirm `codex --version`.');
  }
  if (!chatGptOAuthAuthenticated) {
    setupInstructions.push(
      'Sign in with your ChatGPT account using official OAuth: click "Connect Codex" or run `codex login` in Windows Terminal / PowerShell.',
    );
    setupInstructions.push('Verify your session anytime with `codex login status`.');

    if (authState === 'expired' || authState === 'revoked' || authState === 'invalid') {
      recoveryInstructions.push(
        'Your Codex session is no longer valid. Click "Disconnect Codex" and then "Connect Codex" (or run `codex logout && codex login`).',
      );
    } else if (cliInstalled) {
      recoveryInstructions.push('Click "Connect Codex" or run `codex login` to complete ChatGPT OAuth.');
    }
  }
  if (!apiKeyConfigured && !chatGptOAuthAuthenticated) {
    setupInstructions.push(
      'Alternative provider: configure `OPENAI_API_KEY` in server environment secrets to use the separate OpenAI API provider.',
    );
  }

  return {
    cliInstalled,
    cliVersion,
    chatGptOAuthAuthenticated,
    chatGptOAuthStatusText,
    authState,
    operational,
    connectionStatus,
    lastVerifiedAt: verifiedAt,
    lastRequestSucceeded,
    lastRequestAt,
    lastError,
    loginInProgress: Boolean(activeLoginProcess),
    loginNotice: activeLoginNotice,
    sdkAvailable,
    apiKeyConfigured,
    preferredAuthMethod,
    model,
    billingNote:
      'Official Codex CLI authentication uses your ChatGPT account OAuth session subject to OpenAI Codex/ChatGPT subscription limits. OpenAI API (`OPENAI_API_KEY`) is billed separately as an API provider.',
    setupInstructions,
    recoveryInstructions,
  };
}

/**
 * Initiates the official `codex login` OAuth flow using a real child process (`shell: false`).
 * Never collects ChatGPT passwords or scrapes browser sessions.
 */
export async function connectCodexCli(): Promise<{
  ok: boolean;
  started: boolean;
  authenticated: boolean;
  message: string;
  authNotice: string | null;
  status: CodexDetailedStatus;
}> {
  const initialStatus = getCodexDetailedStatus();
  if (!initialStatus.cliInstalled) {
    return {
      ok: false,
      started: false,
      authenticated: false,
      message: 'Official OpenAI Codex CLI is not installed on this computer.',
      authNotice: null,
      status: initialStatus,
    };
  }

  if (initialStatus.chatGptOAuthAuthenticated) {
    return {
      ok: true,
      started: false,
      authenticated: true,
      message: 'Already authenticated with official OpenAI Codex CLI.',
      authNotice: null,
      status: initialStatus,
    };
  }

  if (activeLoginProcess) {
    return {
      ok: true,
      started: true,
      authenticated: false,
      message: 'An official `codex login` flow is already in progress. Complete sign-in in your browser, then click Re-verify.',
      authNotice: activeLoginNotice,
      status: getCodexDetailedStatus(),
    };
  }

  const codexBin = resolvePlatformBinary('codex');
  const child = activeRunner.spawn(codexBin, ['login'], {});
  activeLoginProcess = child;
  activeLoginNotice = 'Launched official `codex login`. Complete authentication in your browser.';

  let capturedOutput = '';

  return new Promise((resolve) => {
    let settled = false;

    const finish = (result: {
      ok: boolean;
      started: boolean;
      authenticated: boolean;
      message: string;
      authNotice: string | null;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      resolve({ ...result, status: getCodexDetailedStatus() });
    };

    const appendOutput = (chunk: Buffer | string) => {
      const text = redactSecrets(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      capturedOutput = `${capturedOutput}\n${text}`.trim().slice(-1500);
      const urlMatch = capturedOutput.match(/https?:\/\/[^\s"'<>]+/i);
      if (urlMatch) {
        activeLoginNotice = `Official Codex login URL detected: ${urlMatch[0]}`;
      } else if (capturedOutput.length > 0) {
        activeLoginNotice = capturedOutput.split(/\r?\n/).slice(-2).join(' ').slice(0, 260);
      }
    };

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      activeLoginProcess = null;
      activeLoginNotice = null;
      finish({
        ok: false,
        started: false,
        authenticated: false,
        message: `Failed to launch official \`codex login\`: ${redactSecrets(err.message)}`,
        authNotice: null,
      });
    });

    child.on('close', (code) => {
      activeLoginProcess = null;
      const updated = getCodexDetailedStatus();
      if (updated.chatGptOAuthAuthenticated) {
        activeLoginNotice = null;
        finish({
          ok: true,
          started: true,
          authenticated: true,
          message: 'Successfully authenticated with official OpenAI Codex CLI.',
          authNotice: null,
        });
      } else {
        activeLoginNotice = null;
        finish({
          ok: false,
          started: true,
          authenticated: false,
          message:
            code === 0
              ? 'Official `codex login` exited, but `codex login status` still reports unauthenticated.'
              : redactSecrets(
                  capturedOutput || `Official \`codex login\` exited with code ${code ?? 'unknown'}.`,
                ),
          authNotice: null,
        });
      }
    });

    // If `codex login` stays open waiting for the browser OAuth callback, return cleanly so UI can track it.
    const startupTimer = setTimeout(() => {
      finish({
        ok: true,
        started: true,
        authenticated: false,
        message:
          'Official `codex login` launched. Complete ChatGPT OAuth in your browser, then click Re-verify Status.',
        authNotice: activeLoginNotice,
      });
    }, 350);
  });
}

export function cancelCodexConnect(): { ok: boolean; message: string; status: CodexDetailedStatus } {
  if (!activeLoginProcess) {
    return {
      ok: false,
      message: 'No Codex login process is currently running.',
      status: getCodexDetailedStatus(),
    };
  }
  killChildProcessTree(activeLoginProcess);
  activeLoginProcess = null;
  activeLoginNotice = null;
  return {
    ok: true,
    message: 'Cancelled active `codex login` process.',
    status: getCodexDetailedStatus(),
  };
}

export function logoutCodexCli(): { ok: boolean; message: string; status?: CodexDetailedStatus } {
  if (activeLoginProcess) {
    killChildProcessTree(activeLoginProcess);
    activeLoginProcess = null;
    activeLoginNotice = null;
  }

  const status = getCodexDetailedStatus();
  if (!status.cliInstalled) {
    return {
      ok: false,
      message: 'Official OpenAI Codex CLI is not installed on this host.',
      status,
    };
  }

  const res = activeRunner.execSync(resolvePlatformBinary('codex'), ['logout'], { timeoutMs: 5000 });
  lastRequestSucceeded = null;
  lastError = null;
  const refreshed = getCodexDetailedStatus();

  if (res.exitCode !== 0) {
    return {
      ok: false,
      message: redactSecrets(res.stderr.trim() || res.stdout.trim() || 'Codex logout failed.'),
      status: refreshed,
    };
  }

  return {
    ok: true,
    message: redactSecrets(res.stdout.trim() || 'Signed out of official OpenAI Codex CLI session.'),
    status: refreshed,
  };
}

export const disconnectCodexCli = logoutCodexCli;

/**
 * Executes a turn using official OpenAI Codex CLI (`codex exec`) when installed and
 * authenticated via official ChatGPT OAuth (`codex login`).
 */
export async function invokeCodexCliPlanner(opts: {
  workspaceRoot: string;
  systemPrompt: string;
  promptPayload: string;
  model?: string;
  codexThreadId?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  onAiChunk?: (delta: string) => void;
}): Promise<{
  plan: AgentPlanResult;
  threadId: string | null;
  usage: ProviderUsageMetadata;
}> {
  const startedAt = Date.now();
  const status = getCodexDetailedStatus();

  if (!status.cliInstalled) {
    const err = new ProviderError({
      code: 'CODEX_CLI_NOT_INSTALLED',
      provider: 'openai_codex',
      message: 'Official OpenAI Codex CLI is not installed on this computer.',
      retryable: false,
      recoverySteps: status.setupInstructions,
    });
    recordCodexRequestOutcome(false, err.message);
    throw err;
  }

  if (!status.chatGptOAuthAuthenticated) {
    const code =
      status.authState === 'expired' || status.authState === 'revoked' || status.authState === 'invalid'
        ? 'AUTH_EXPIRED'
        : 'CODEX_NOT_AUTHENTICATED';
    const err = new ProviderError({
      code,
      provider: 'openai_codex',
      message: status.chatGptOAuthStatusText,
      retryable: false,
      recoverySteps: status.recoveryInstructions.length
        ? status.recoveryInstructions
        : status.setupInstructions,
    });
    recordCodexRequestOutcome(false, err.message);
    throw err;
  }

  const model = opts.model || status.model;
  const combinedPrompt = [
    opts.systemPrompt,
    'Return ONLY a raw JSON object (no markdown fences) matching keys: analysis, architectureNotes, tasks ([{title, description, priority}]), fileOperations ([{action: "write"|"delete", path, content, reason}]), verificationCommand, sessionSummary.',
    opts.promptPayload,
  ].join('\n\n');

  const args = opts.codexThreadId
    ? ['exec', 'resume', opts.codexThreadId, '--json', combinedPrompt]
    : ['exec', '--json', '--sandbox', 'read-only', combinedPrompt];

  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      const cancelErr = new ProviderError({
        code: 'CANCELLED',
        provider: 'openai_codex',
        message: 'AI execution was cancelled by the user.',
        retryable: false,
      });
      reject(cancelErr);
      return;
    }

    const child = activeRunner.spawn(resolvePlatformBinary('codex'), args, {
      cwd: opts.workspaceRoot,
    });

    let stdout = '';
    let stderr = '';
    let threadId: string | null = opts.codexThreadId ?? null;
    let lastAssistantText = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let totalTokens: number | undefined;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      killChildProcessTree(child);
      const cancelErr = new ProviderError({
        code: 'CANCELLED',
        provider: 'openai_codex',
        message: 'AI execution was cancelled by the user.',
        retryable: false,
      });
      finish(() => reject(cancelErr));
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const timeout = setTimeout(() => {
      killChildProcessTree(child);
      const timeoutErr = new ProviderError({
        code: 'NETWORK_TIMEOUT',
        provider: 'openai_codex',
        message: `Official OpenAI Codex CLI execution timed out after ${Math.round((opts.timeoutMs ?? 90_000) / 1000)}s.`,
        retryable: true,
        recoverySteps: [
          'Retry the request or select fewer workspace context files.',
          'Check your network connection and OpenAI Codex service status.',
        ],
      });
      recordCodexRequestOutcome(false, timeoutErr.message);
      finish(() => reject(timeoutErr));
    }, opts.timeoutMs ?? 90_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const evt = JSON.parse(trimmed) as Record<string, unknown>;
          if (typeof evt['thread_id'] === 'string') {
            threadId = evt['thread_id'];
          }
          if (typeof evt['delta'] === 'string') {
            opts.onAiChunk?.(evt['delta']);
          }
          if (typeof evt['message'] === 'string') {
            lastAssistantText = evt['message'];
            opts.onAiChunk?.(evt['message']);
          } else if (typeof evt['text'] === 'string') {
            lastAssistantText = evt['text'];
            opts.onAiChunk?.(evt['text']);
          } else if (evt['item'] && typeof evt['item'] === 'object') {
            const item = evt['item'] as Record<string, unknown>;
            if (typeof item['text'] === 'string') {
              lastAssistantText = item['text'];
              opts.onAiChunk?.(item['text']);
            }
          }
          if (evt['usage'] && typeof evt['usage'] === 'object') {
            const u = evt['usage'] as Record<string, unknown>;
            if (typeof u['input_tokens'] === 'number') inputTokens = u['input_tokens'];
            if (typeof u['output_tokens'] === 'number') outputTokens = u['output_tokens'];
            if (typeof u['total_tokens'] === 'number') totalTokens = u['total_tokens'];
          }
          if (opts.onProgress && typeof evt['type'] === 'string') {
            opts.onProgress(`codex:${evt['type']}`);
          }
        } catch {
          // non-JSON progress line
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      const classified = classifyProviderError('openai_codex', err, { stderr });
      recordCodexRequestOutcome(false, classified.message);
      finish(() => reject(classified));
    });

    child.on('close', (code) => {
      if (code !== 0) {
        const classified = classifyProviderError(
          'openai_codex',
          new Error(stderr.trim() || stdout.trim() || `Codex CLI exited with code ${code}`),
          { exitCode: code ?? 1, stderr },
        );
        recordCodexRequestOutcome(false, classified.message);
        finish(() => reject(classified));
        return;
      }

      const candidate = (lastAssistantText || stdout).trim();
      const jsonMatch = candidate.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        const malformed = new ProviderError({
          code: 'MALFORMED_RESPONSE',
          provider: 'openai_codex',
          message: 'Codex CLI did not return structured JSON output.',
          retryable: false,
          recoverySteps: ['Retry the request or refine your prompt.'],
        });
        recordCodexRequestOutcome(false, malformed.message);
        finish(() => reject(malformed));
        return;
      }

      try {
        const plan = JSON.parse(jsonMatch[0]) as AgentPlanResult;
        recordCodexRequestOutcome(true);
        const usage: ProviderUsageMetadata = {
          provider: 'openai_codex',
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
        finish(() => resolve({ plan, threadId, usage }));
      } catch (parseErr) {
        const malformed = new ProviderError({
          code: 'MALFORMED_RESPONSE',
          provider: 'openai_codex',
          message: 'Failed to parse structured JSON plan from Codex CLI output.',
          retryable: false,
          recoverySteps: ['Retry the request or simplify the requested task.'],
          cause: parseErr,
        });
        recordCodexRequestOutcome(false, malformed.message);
        finish(() => reject(malformed));
      }
    });
  });
}

/**
 * Official OpenAI Responses API helper (preserved for direct callers; OpenAIApiAdapter in
 * server/providers.ts provides full streaming, retry, timeout, and structured error handling).
 */
export async function invokeOpenAIResponsesPlanner(opts: {
  systemPrompt: string;
  promptPayload: string;
  signal?: AbortSignal;
}): Promise<AgentPlanResult> {
  const apiKey = process.env['OPENAI_API_KEY']?.trim();
  if (!apiKey || apiKey === 'MY_OPENAI_API_KEY') {
    throw new ProviderError({
      code: 'INVALID_API_KEY',
      provider: 'openai_api',
      message:
        'OPENAI_API_KEY is not configured in server secrets. Configure OPENAI_API_KEY or authenticate Codex CLI via `codex login`.',
      retryable: false,
      recoverySteps: [
        'Set OPENAI_API_KEY in server environment secrets to use the OpenAI API provider.',
        'Or run `codex login` to use official Codex CLI ChatGPT OAuth.',
      ],
    });
  }

  const baseUrl = (process.env['OPENAI_API_BASE_URL']?.trim() || 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  );
  const model =
    process.env['OPENAI_API_MODEL']?.trim() ||
    process.env['OPENAI_CODEX_MODEL']?.trim() ||
    'gpt-5-codex';

  const resp = await fetch(`${baseUrl}/responses`, {
    method: 'POST',
    signal: opts.signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      instructions: `${opts.systemPrompt}\nOutput JSON with keys: analysis, architectureNotes, tasks ([{title, description, priority}]), fileOperations ([{action: "write"|"delete", path, content, reason}]), verificationCommand, sessionSummary.`,
      input: opts.promptPayload,
      text: { format: { type: 'json_object' } },
    }),
  });

  const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errObj = body['error'] as Record<string, unknown> | undefined;
    throw classifyProviderError(
      'openai_api',
      new Error(String(errObj?.['message'] || `OpenAI API returned ${resp.status}`)),
      {
        httpStatus: resp.status,
        retryAfterHeader: resp.headers.get('retry-after'),
      },
    );
  }

  const outputText =
    typeof body['output_text'] === 'string'
      ? body['output_text']
      : JSON.stringify(body['output'] ?? '{}');
  return JSON.parse(outputText) as AgentPlanResult;
}
