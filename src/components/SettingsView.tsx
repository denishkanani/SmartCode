import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Monitor, FolderLock, Lock, Cloud } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { CodexAuthPanel } from './CodexAuthPanel';
import type {
  CodexDetailedStatus,
  ExecutionPolicy,
  IntegrationStatus,
  NavSection,
  ProviderDescriptor,
  SmartCodeUser,
} from '../types/smartcode';

interface SettingsViewProps {
  user: SmartCodeUser;
  onNavigate: (section: NavSection) => void;
  onPolicyChanged?: () => void;
  onLogout: () => void;
}

export function SettingsView({ user, onNavigate, onPolicyChanged, onLogout }: SettingsViewProps) {
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [executionPolicy, setExecutionPolicy] = useState<ExecutionPolicy | null>(null);
  const [codex, setCodex] = useState<CodexDetailedStatus | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [workspacesDir, setWorkspacesDir] = useState('');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [updatingMode, setUpdatingMode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const [intRes, provRes] = await Promise.all([
        apiRequest<{
          integrations: IntegrationStatus[];
          executionPolicy: ExecutionPolicy;
          codex: CodexDetailedStatus;
          dataDir: string;
          workspacesDir: string;
          callbackUrl: string;
        }>('/api/integrations'),
        apiRequest<{
          providers: ProviderDescriptor[];
          codex: CodexDetailedStatus;
        }>('/api/providers'),
      ]);
      setIntegrations(intRes.integrations);
      setExecutionPolicy(intRes.executionPolicy);
      setCodex(provRes.codex || intRes.codex);
      setProviders(provRes.providers || []);
      setDataDir(intRes.dataDir);
      setWorkspacesDir(intRes.workspacesDir);
      setCallbackUrl(intRes.callbackUrl);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleDisconnectGitHub = async () => {
    setError(null);
    await apiRequest('/api/github/disconnect', { method: 'POST' });
    setNotice('Disconnected GitHub OAuth integration.');
    await loadSettings();
    if (onPolicyChanged) onPolicyChanged();
  };

  const handleSetExecutionMode = async (mode: 'local' | 'cloud_ai') => {
    setError(null);
    setNotice(null);
    setUpdatingMode(true);
    try {
      const res = await apiRequest<{ executionPolicy: ExecutionPolicy }>(
        '/api/settings/execution-mode',
        {
          method: 'PUT',
          body: {
            executionMode: mode,
            cloudAiAuthorized: mode === 'cloud_ai',
            authorizedProvider: mode === 'cloud_ai' ? 'any' : null,
          },
        },
      );
      setExecutionPolicy(res.executionPolicy);
      setNotice(
        mode === 'local'
          ? 'Switched to LOCAL MODE. All external AI source code transmission is now blocked.'
          : 'Enabled CLOUD AI MODE with explicit authorization. SmartCode still never uploads your codebase to SmartCode-hosted servers.',
      );
      await loadSettings();
      if (onPolicyChanged) onPolicyChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update execution mode');
    } finally {
      setUpdatingMode(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Execution Mode: Strict Local-First vs Cloud AI Mode */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold text-white">
              Local-First Execution Mode & Data Privacy
            </h1>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              Your project files, SQLite memory, Git history, terminal processes, and backups always
              stay on your local computer. Choose whether external AI providers (OpenAI Codex CLI,
              OpenAI API, or Gemini) are allowed to receive selected file excerpts for autonomous
              coding turns.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={updatingMode || executionPolicy?.executionMode === 'local'}
              onClick={() => void handleSetExecutionMode('local')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                executionPolicy?.executionMode === 'local'
                  ? 'bg-emerald-950/40 border-emerald-700 text-emerald-200'
                  : 'bg-[#0B0F17] border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>LOCAL MODE</span>
            </button>
            <button
              type="button"
              disabled={updatingMode || executionPolicy?.executionMode === 'cloud_ai'}
              onClick={() => void handleSetExecutionMode('cloud_ai')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                executionPolicy?.executionMode === 'cloud_ai'
                  ? 'bg-amber-950/40 border-amber-700 text-amber-200'
                  : 'bg-[#2563EB] border-[#2563EB] text-white hover:bg-[#3B82F6]'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>Authorize CLOUD AI MODE</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-800/80 text-xs">
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5">
            <div className="font-semibold text-emerald-400">LOCAL MODE (Default)</div>
            <p className="text-slate-400 leading-relaxed">
              Strictly blocks outbound project source code transmission to external AI APIs. Full
              local file editing, SQLite project memory, local terminal execution, Git commits,
              backups, and local VS Code IPC bridge continue operating offline.
            </p>
          </div>
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5">
            <div className="font-semibold text-amber-400">CLOUD AI MODE (Explicit Consent)</div>
            <p className="text-slate-400 leading-relaxed">
              Permits sending only the matched workspace file excerpts (max 6 files, secret files
              excluded), retrieved SQLite memory summary, and prompt directly to your selected
              provider. SmartCode never uploads your project to SmartCode-hosted servers.
            </p>
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-xl">
          {notice}
        </div>
      )}

      {/* Official OpenAI Codex Authentication & Modular Providers Panel */}
      {codex && (
        <CodexAuthPanel
          codex={codex}
          providers={providers}
          onRefresh={async () => {
            await loadSettings();
            if (onPolicyChanged) onPolicyChanged();
          }}
        />
      )}

      {/* Account & Storage Boundaries */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-white">SmartCode Account & Local Storage</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Signed in as <span className="text-slate-200 font-medium">{user.name}</span> ({user.email}) · Role:{' '}
              <span className="capitalize">{user.role}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg whitespace-nowrap"
          >
            Sign Out
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-800/80 text-xs">
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="flex items-center gap-2 font-medium text-slate-200">
              <FolderLock className="w-4 h-4 text-[#3B82F6]" />
              <span>Isolated Application Data Directory</span>
            </div>
            <div className="mt-1.5 font-mono text-slate-400 break-all">{dataDir || 'Loading...'}</div>
            <p className="mt-1.5 text-slate-500">
              Holds SQLite project memory, session transcripts, and backup snapshots—never written
              into your project folders.
            </p>
          </div>

          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="flex items-center gap-2 font-medium text-slate-200">
              <Monitor className="w-4 h-4 text-[#3B82F6]" />
              <span>Local Workspaces Root</span>
            </div>
            <div className="mt-1.5 font-mono text-slate-400 break-all">
              {workspacesDir || 'Loading...'}
            </div>
            <p className="mt-1.5 text-slate-500">
              Contains only clean user project code and standard project config files.
            </p>
          </div>
        </div>
      </section>

      {/* Official Integrations Status */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80">
          <h2 className="text-sm font-semibold text-white">External Integrations & Official Auth</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            All third-party credentials stay strictly in server-side environment secrets or Windows
            DPAPI safeStorage. SmartCode never simulates ChatGPT logins or stores passwords.
          </p>
        </div>

        <div className="divide-y divide-slate-800/70">
          {integrations.map((item) => (
            <div key={item.provider} className="p-6 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    {item.name}
                    {item.accountLabel ? (
                      <span className="ml-2 text-xs font-mono font-normal text-slate-400">
                        · {item.accountLabel}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{item.details}</p>
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className={`text-xs font-medium capitalize ${
                      item.status === 'connected' || item.status === 'ready'
                        ? 'text-emerald-400'
                        : item.status === 'disconnected'
                          ? 'text-amber-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {item.status}
                  </span>

                  {item.provider === 'github' && item.status === 'connected' && (
                    <button
                      type="button"
                      onClick={() => void handleDisconnectGitHub()}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg"
                    >
                      Disconnect
                    </button>
                  )}
                  {item.provider === 'github' && item.status !== 'connected' && (
                    <button
                      type="button"
                      onClick={() => onNavigate('github')}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg"
                    >
                      Open GitHub Setup
                    </button>
                  )}
                </div>
              </div>

              {item.requiresSetup && item.requiresSetup.length > 0 && (
                <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400 space-y-1">
                  <div className="font-medium text-slate-300">Configuration Steps:</div>
                  {item.requiresSetup.map((step, idx) => (
                    <div key={idx} className="font-mono text-[11px]">
                      {idx + 1}. {step}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Security & Windows Desktop Architecture */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">Verified Security Safeguards</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-400">
          <div>· Electron contextIsolation enabled, nodeIntegration disabled, sandbox + will-navigate guard.</div>
          <div>· Strict workspace confinement blocks traversal & multi-level symlink escapes.</div>
          <div>· Authenticated VS Code WebSocket IPC bridge with CSWSH browser Origin blocking.</div>
          <div>· Dangerous terminal commands, file deletions, pushes, and PRs require explicit approval.</div>
          <div>· LOCAL MODE blocks outbound project source transmission to external AI APIs by default.</div>
          <div>
            · GitHub OAuth callback URI:{' '}
            <code className="text-slate-300">{callbackUrl || `${window.location.origin}/auth/callback`}</code>
          </div>
        </div>
      </section>
    </div>
  );
}
