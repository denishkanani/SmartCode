import { getVSCodeBridgeStatus } from './vscodeBridge.ts';
import { getGitHubSession, getRedirectUri } from './oauthHelpers.ts';
import type { IntegrationStatus } from '../src/types/smartcode.ts';

export function buildIntegrationStatuses(githubSessionCookie?: string): IntegrationStatus[] {
  const vscode = getVSCodeBridgeStatus();
  const ghSession = getGitHubSession(githubSessionCookie);
  const ghConfigured = Boolean(
    process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
  );
  const ts = new Date().toISOString();

  const localAgentsStatus: IntegrationStatus = {
    provider: 'local_agents',
    name: 'Local Multi-Agent Engine',
    status: 'ready',
    accountLabel: '5 Deterministic Agents',
    details:
      'Architect, Developer, Tester, Security Auditor, and Code Reviewer run 100% locally with zero external AI API calls.',
    updatedAt: ts,
  };

  const chatGptManualStatus: IntegrationStatus = {
    provider: 'chatgpt_manual',
    name: 'ChatGPT Free Manual Bridge',
    status: 'ready',
    accountLabel: 'Browser Copy/Paste Only',
    details:
      'Optional manual prompt export and untrusted response diff import for ChatGPT Free. Zero API keys, cookies, or browser automation.',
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

  return [localAgentsStatus, chatGptManualStatus, vscodeStatus, githubStatus];
}
