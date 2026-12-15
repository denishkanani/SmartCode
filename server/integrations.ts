import { getCodexDetailedStatus } from './codex.ts';
import { getExecutionPolicy, nowIso } from './db.ts';
import { getGitHubSession, getRedirectUri } from './oauthHelpers.ts';
import { listProviderDescriptors } from './providers.ts';
import { getVSCodeBridgeStatus } from './vscodeBridge.ts';
import type { IntegrationStatus } from '../src/types/smartcode.ts';

export function buildIntegrationStatuses(githubSessionCookie?: string): IntegrationStatus[] {
  const codex = getCodexDetailedStatus();
  const providers = listProviderDescriptors();
  const openAiApi = providers.find((p) => p.id === 'openai_api');
  const gemini = providers.find((p) => p.id === 'gemini');
  const policy = getExecutionPolicy();
  const vscode = getVSCodeBridgeStatus();
  const ghSession = getGitHubSession(githubSessionCookie);
  const ghConfigured = Boolean(
    process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
  );
  const ts = nowIso();

  // Provider 1: Official OpenAI Codex CLI (ChatGPT OAuth — strictly distinct from API key)
  const codexStatus: IntegrationStatus = codex.chatGptOAuthAuthenticated
    ? {
        provider: 'openai_codex',
        name: 'OpenAI Codex CLI (ChatGPT OAuth)',
        status: 'connected',
        accountLabel: `Codex CLI ${codex.cliVersion || ''}`.trim(),
        details:
          policy.executionMode === 'local'
            ? 'Authenticated via official ChatGPT OAuth (`codex login`). Paused while LOCAL MODE is active.'
            : 'Authenticated via official ChatGPT OAuth (`codex login`) and operational for CLOUD AI MODE.',
        updatedAt: ts,
      }
    : {
        provider: 'openai_codex',
        name: 'OpenAI Codex CLI (ChatGPT OAuth)',
        status:
          codex.authState === 'expired' || codex.authState === 'revoked' || codex.authState === 'invalid'
            ? 'error'
            : codex.cliInstalled
              ? 'disconnected'
              : 'unconfigured',
        accountLabel: codex.cliVersion ? `CLI ${codex.cliVersion} (${codex.authState})` : null,
        details: codex.cliInstalled
          ? codex.chatGptOAuthStatusText
          : 'Official Codex CLI not installed on this host. SmartCode never simulates ChatGPT login or collects ChatGPT passwords.',
        requiresSetup: codex.setupInstructions,
        updatedAt: ts,
      };

  // Provider 2: Official OpenAI API (Server-side API Key — separate billing from ChatGPT)
  const openAiApiStatus: IntegrationStatus = openAiApi?.configured
    ? {
        provider: 'openai_api',
        name: 'OpenAI API (API Key)',
        status: 'ready',
        accountLabel: `${openAiApi.model} (server-side)`,
        details:
          policy.executionMode === 'local'
            ? 'Server-side OPENAI_API_KEY configured (separate API billing). Blocked while LOCAL MODE is active.'
            : 'Authorized in CLOUD AI MODE via official OpenAI Responses API (separate API billing).',
        updatedAt: ts,
      }
    : {
        provider: 'openai_api',
        name: 'OpenAI API (API Key)',
        status: 'unconfigured',
        accountLabel: null,
        details: 'OPENAI_API_KEY is not configured in server secrets (separate API billing from ChatGPT).',
        requiresSetup: openAiApi?.recoverySteps,
        updatedAt: ts,
      };

  const vscodeStatus: IntegrationStatus = vscode.extensionConnected
    ? {
        provider: 'vscode',
        name: 'VS Code Extension',
        status: 'connected',
        accountLabel: vscode.connectedWorkspaces[0]?.workspaceName || 'Active Workspace',
        details: `Authenticated local IPC bridge connected (${vscode.bridgeEndpoint}).`,
        updatedAt: ts,
      }
    : {
        provider: 'vscode',
        name: 'VS Code Extension',
        status: vscode.vscodeInstalled ? 'disconnected' : 'unconfigured',
        accountLabel: vscode.vscodeVersion ? `VS Code ${vscode.vscodeVersion}` : null,
        details: vscode.vscodeInstalled
          ? 'VS Code binary detected. Configure the pairing token in the SmartCode VS Code Extension to connect.'
          : 'VS Code binary not detected on this host. Ready for Windows 10/11 via ./vscode-extension.',
        requiresSetup: [
          'Open ./vscode-extension in VS Code on Windows 10/11 and run `npm install && npm run compile`.',
          'Copy the Bridge Pairing Token from VS Code Workspace -> Extension Bridge into `smartcode.bridgeToken` in VS Code settings.',
        ],
        updatedAt: ts,
      };

  const githubStatus: IntegrationStatus = ghSession
    ? {
        provider: 'github',
        name: 'GitHub',
        status: 'connected',
        accountLabel: ghSession.accountLogin ? `@${ghSession.accountLogin}` : 'GitHub Account',
        details: `Authenticated via official GitHub OAuth 2.0 (PKCE).${
          ghSession.grantedScopes?.length
            ? ` Scopes: ${ghSession.grantedScopes.join(', ')}.`
            : ''
        }`,
        updatedAt: ts,
      }
    : {
        provider: 'github',
        name: 'GitHub',
        status: ghConfigured ? 'disconnected' : 'unconfigured',
        accountLabel: null,
        details: ghConfigured
          ? 'GitHub OAuth app configured (PKCE). Click Connect GitHub to authorize repositories, issues, and PRs.'
          : 'GitHub OAuth credentials are not configured on the server yet.',
        requiresSetup: [
          `Register a GitHub OAuth App with callback URL: ${getRedirectUri('/auth/callback')}`,
          'Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in server environment secrets.',
        ],
        updatedAt: ts,
      };

  // Provider 3: Google Gemini
  const geminiStatus: IntegrationStatus = gemini?.configured
    ? {
        provider: 'gemini',
        name: 'Built-in AI Engine (Gemini)',
        status: 'ready',
        accountLabel: `${gemini.model} (server-side)`,
        details:
          policy.executionMode === 'local'
            ? 'Server key available, but external calls are blocked while LOCAL MODE is active.'
            : 'Authorized in CLOUD AI MODE for autonomous planning, code edits, and verification.',
        updatedAt: ts,
      }
    : {
        provider: 'gemini',
        name: 'Built-in AI Engine (Gemini)',
        status: 'unconfigured',
        accountLabel: null,
        details: 'GEMINI_API_KEY is not configured in server secrets.',
        updatedAt: ts,
      };

  return [codexStatus, openAiApiStatus, geminiStatus, vscodeStatus, githubStatus];
}
