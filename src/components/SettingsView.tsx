import { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  Monitor,
  FolderLock,
  Lock,
  Workflow,
  Keyboard,
  Puzzle,
  RotateCcw,
  Trash2,
  Plus,
} from 'lucide-react';
import { apiRequest, phase12Api } from '../lib/api';
import { CodexAuthPanel } from './CodexAuthPanel';
import type {
  ExecutionPolicy,
  IntegrationStatus,
  KeyboardShortcutBinding,
  LocalExtensionRecord,
  NavSection,
  SmartCodeUser,
} from '../types/smartcode';

interface SettingsViewProps {
  user: SmartCodeUser;
  onNavigate: (section: NavSection) => void;
  onPolicyChanged?: () => void;
  onShortcutsUpdated?: (shortcuts: KeyboardShortcutBinding[]) => void;
  onLogout: () => void;
}

export function SettingsView({
  user,
  onNavigate,
  onPolicyChanged,
  onShortcutsUpdated,
  onLogout,
}: SettingsViewProps) {
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);
  const [executionPolicy, setExecutionPolicy] = useState<ExecutionPolicy | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [workspacesDir, setWorkspacesDir] = useState('');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [updatingMode, setUpdatingMode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Phase 12 Keyboard Shortcuts & Local Extensions
  const [shortcuts, setShortcuts] = useState<KeyboardShortcutBinding[]>([]);
  const [shortcutDraft, setShortcutDraft] = useState<Record<string, string>>({});
  const [savingShortcuts, setSavingShortcuts] = useState(false);
  const [extensions, setExtensions] = useState<LocalExtensionRecord[]>([]);
  const [manifestJson, setManifestJson] = useState('');
  const [installingExt, setInstallingExt] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const [intRes, scRes, extRes] = await Promise.all([
        apiRequest<{
          integrations: IntegrationStatus[];
          executionPolicy: ExecutionPolicy;
          dataDir: string;
          workspacesDir: string;
          callbackUrl: string;
        }>('/api/integrations'),
        phase12Api.getKeyboardShortcuts().catch(() => ({ shortcuts: [] })),
        phase12Api.listExtensions().catch(() => ({ extensions: [] })),
      ]);
      setIntegrations(intRes.integrations);
      setExecutionPolicy(intRes.executionPolicy);
      setDataDir(intRes.dataDir);
      setWorkspacesDir(intRes.workspacesDir);
      setCallbackUrl(intRes.callbackUrl);
      setShortcuts(scRes.shortcuts);
      const draft: Record<string, string> = {};
      for (const s of scRes.shortcuts) draft[s.commandId] = s.keys;
      setShortcutDraft(draft);
      setExtensions(extRes.extensions);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSaveShortcuts = async () => {
    setError(null);
    setNotice(null);
    const bindings = Object.entries(shortcutDraft).map(([commandId, keys]) => ({
      commandId,
      keys: keys.trim(),
    }));
    const seen = new Set<string>();
    const reserved = new Set(['ctrl+w', 'ctrl+t', 'ctrl+r', 'ctrl+n', 'ctrl+q']);
    for (const b of bindings) {
      const norm = b.keys.toLowerCase();
      if (!norm) {
        setError(`Shortcut for ${b.commandId} cannot be empty.`);
        return;
      }
      if (reserved.has(norm)) {
        setError(`Shortcut "${b.keys}" is browser-reserved and cannot be bound.`);
        return;
      }
      if (seen.has(norm)) {
        setError(`Duplicate shortcut "${b.keys}" detected across multiple commands.`);
        return;
      }
      seen.add(norm);
    }
    setSavingShortcuts(true);
    try {
      const res = await phase12Api.saveKeyboardShortcuts(bindings);
      setShortcuts(res.shortcuts);
      onShortcutsUpdated?.(res.shortcuts);
      setNotice('Saved custom IDE keyboard shortcuts.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save shortcuts');
    } finally {
      setSavingShortcuts(false);
    }
  };

  const handleResetShortcuts = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await phase12Api.resetKeyboardShortcuts();
      setShortcuts(res.shortcuts);
      const draft: Record<string, string> = {};
      for (const s of res.shortcuts) draft[s.commandId] = s.keys;
      setShortcutDraft(draft);
      onShortcutsUpdated?.(res.shortcuts);
      setNotice('Reset keyboard shortcuts to SmartCode defaults.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset shortcuts');
    }
  };

  const handleToggleExtension = async (ext: LocalExtensionRecord) => {
    setError(null);
    try {
      const res = await phase12Api.updateExtension(ext.id, { enabled: !ext.enabled });
      setExtensions((prev) => prev.map((e) => (e.id === ext.id ? res.extension : e)));
      setNotice(`${res.extension.name} ${res.extension.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update extension');
    }
  };

  const handleUpdateExtensionSetting = async (
    ext: LocalExtensionRecord,
    key: string,
    val: boolean | string | number,
  ) => {
    setError(null);
    try {
      const res = await phase12Api.updateExtension(ext.id, {
        settingsValues: { ...ext.settingsValues, [key]: val },
      });
      setExtensions((prev) => prev.map((e) => (e.id === ext.id ? res.extension : e)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save extension setting');
    }
  };

  const handleInstallManifest = async () => {
    if (!manifestJson.trim()) return;
    setError(null);
    setNotice(null);
    setInstallingExt(true);
    try {
      const parsed = JSON.parse(manifestJson) as Record<string, unknown>;
      const res = await phase12Api.installExtension(parsed, 'local-manifest.json');
      setExtensions((prev) => [
        res.extension,
        ...prev.filter((e) => e.id !== res.extension.id),
      ]);
      setManifestJson('');
      setNotice(`Installed local extension "${res.extension.name}" v${res.extension.version}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid local extension manifest');
    } finally {
      setInstallingExt(false);
    }
  };

  const handleUninstallExtension = async (id: string) => {
    setError(null);
    try {
      await phase12Api.uninstallExtension(id);
      setExtensions((prev) => prev.filter((e) => e.id !== id));
      setNotice(`Uninstalled local extension "${id}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to uninstall extension');
    }
  };

  const handleDisconnectGitHub = async () => {
    setError(null);
    await apiRequest('/api/github/disconnect', { method: 'POST' });
    setNotice('Disconnected GitHub OAuth integration.');
    await loadSettings();
    if (onPolicyChanged) onPolicyChanged();
  };

  const handleEnforceLocalMode = async () => {
    setError(null);
    setNotice(null);
    setUpdatingMode(true);
    try {
      const res = await apiRequest<{ executionPolicy: ExecutionPolicy }>(
        '/api/settings/execution-mode',
        {
          method: 'PUT',
          body: {
            executionMode: 'local',
            cloudAiAuthorized: false,
            authorizedProvider: null,
          },
        },
      );
      setExecutionPolicy(res.executionPolicy);
      setNotice('Confirmed strict LOCAL MODE. Zero external AI APIs are enabled.');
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
      {/* Execution Mode: Strict Zero-API Local-First Privacy */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold text-white">
              Local-First Execution &amp; Zero-API Privacy Policy
            </h1>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              Your project files, SQLite memory, Git history, terminal processes, and backups always
              remain strictly on your local computer. SmartCode operates under a Zero-API policy:
              no paid AI API keys, external model subscriptions, or automated ChatGPT logins are used.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {executionPolicy?.executionMode !== 'local' ? (
              <button
                type="button"
                disabled={updatingMode}
                onClick={() => void handleEnforceLocalMode()}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border bg-[#2563EB] border-[#2563EB] text-white hover:bg-[#3B82F6] flex items-center gap-1.5 whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Enforce LOCAL MODE</span>
              </button>
            ) : (
              <div className="px-3.5 py-2 text-xs font-medium rounded-lg border bg-emerald-950/40 border-emerald-700 text-emerald-200 flex items-center gap-1.5 whitespace-nowrap">
                <Lock className="w-3.5 h-3.5" />
                <span>LOCAL MODE (Zero-API Active)</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-xl">
          {notice}
        </div>
      )}

      {/* Zero-API Multi-Agent Policy Card */}
      <CodexAuthPanel />

      {/* Phase 10 Multi-Agent Studio & Manual ChatGPT Free Bridge Shortcut */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Workflow className="w-4 h-4 text-[#3B82F6]" />
            <span>Multi-Agent Studio &amp; ChatGPT Free Manual Bridge</span>
          </div>
          <p className="text-xs text-slate-400">
            Coordinate Architect, Developer, Tester, Security Auditor, and Code Reviewer agents locally, or export/import manual ChatGPT Free prompts safely.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('multi_agent')}
          className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg whitespace-nowrap"
        >
          Open Multi-Agent Studio
        </button>
      </section>

      {/* Account & Storage Boundaries */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-white">SmartCode Account &amp; Local Storage</h2>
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
              Holds SQLite project memory, agent workflows, session transcripts, and backup
              snapshots—never written into your project folders.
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

      {/* Local Capabilities & Official VCS/Editor Integrations */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80">
          <h2 className="text-sm font-semibold text-white">Local Capabilities &amp; Developer Integrations</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Zero external AI APIs are connected. GitHub OAuth (PKCE) and the VS Code Extension IPC bridge remain local-user controlled.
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
                  <div className="font-medium text-slate-300">Setup Steps:</div>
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

      {/* Phase 12: Customizable Keyboard Shortcuts */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Keyboard className="w-4 h-4 text-[#3B82F6]" />
              <h2>Customizable IDE Keyboard Shortcuts</h2>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Customize global IDE and editor keybindings. Duplicate bindings and browser-reserved
              shortcuts (Ctrl+W, Ctrl+T, Ctrl+R, Ctrl+N) are automatically rejected.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleResetShortcuts()}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Defaults</span>
            </button>
            <button
              type="button"
              disabled={savingShortcuts}
              onClick={() => void handleSaveShortcuts()}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 text-white rounded-lg"
            >
              {savingShortcuts ? 'Saving...' : 'Save Shortcuts'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {shortcuts.map((sc) => (
            <div
              key={sc.commandId}
              className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg flex items-center justify-between gap-3 text-xs"
            >
              <div className="min-w-0">
                <div className="font-medium text-slate-200 truncate">{sc.label}</div>
                <div className="text-[11px] text-slate-500">
                  {sc.category} · Default: {sc.defaultKeys}
                </div>
              </div>
              <input
                type="text"
                aria-label={`Shortcut for ${sc.label}`}
                value={shortcutDraft[sc.commandId] ?? sc.keys}
                onChange={(e) =>
                  setShortcutDraft((prev) => ({ ...prev, [sc.commandId]: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
                  if (e.ctrlKey || e.metaKey || e.altKey || e.key.startsWith('F')) {
                    e.preventDefault();
                    const parts: string[] = [];
                    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
                    if (e.shiftKey) parts.push('Shift');
                    if (e.altKey) parts.push('Alt');
                    const mainKey = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
                    parts.push(mainKey);
                    setShortcutDraft((prev) => ({ ...prev, [sc.commandId]: parts.join('+') }));
                  }
                }}
                className="w-36 px-2.5 py-1 font-mono text-xs bg-[#111827] border border-slate-700 rounded text-sky-300 text-center shrink-0"
              />
            </div>
          ))}
        </div>
      </section>

      {/* Phase 12: Local Extensions & Declarative Capability Packs */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Puzzle className="w-4 h-4 text-[#3B82F6]" />
              <h2>Local Extensions &amp; Capability Packs</h2>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Security boundary: Extensions are strictly declarative local manifests with scoped
              permissions and version checks. Arbitrary downloaded code or binary execution is
              disabled.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {extensions.map((ext) => (
            <div
              key={ext.id}
              className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-white">{ext.name}</span>
                    <span className="px-1.5 py-0.5 font-mono text-[10px] bg-slate-800 text-slate-300 rounded">
                      v{ext.version}
                    </span>
                    <span className="px-1.5 py-0.5 font-mono text-[10px] bg-slate-900 border border-slate-700 text-sky-300 rounded">
                      {ext.sourceType === 'builtin' ? 'Built-In' : 'Local Manifest'}
                    </span>
                  </div>
                  <p className="text-slate-400">{ext.description}</p>
                  <div className="text-[11px] text-slate-500">
                    Permissions:{' '}
                    <span className="font-mono text-slate-300">
                      {ext.permissions.join(', ')}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleToggleExtension(ext)}
                    className={`px-3 py-1.5 rounded-lg font-medium ${
                      ext.enabled
                        ? 'bg-emerald-950/60 border border-emerald-700/70 text-emerald-200'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {ext.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                  {ext.sourceType !== 'builtin' && (
                    <button
                      type="button"
                      onClick={() => void handleUninstallExtension(ext.id)}
                      className="p-1.5 text-rose-300 bg-rose-950/50 hover:bg-rose-900/60 border border-rose-800/60 rounded-lg"
                      title="Uninstall local extension"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {ext.manifest.contributes?.settings && ext.manifest.contributes.settings.length > 0 && (
                <div className="pt-2 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {ext.manifest.contributes.settings.map((field) => {
                    const currentVal = ext.settingsValues[field.key] ?? field.defaultValue;
                    return (
                      <div key={field.key} className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">{field.label}</span>
                        {field.type === 'boolean' ? (
                          <input
                            type="checkbox"
                            checked={Boolean(currentVal)}
                            onChange={(e) =>
                              void handleUpdateExtensionSetting(ext, field.key, e.target.checked)
                            }
                          />
                        ) : field.type === 'select' && field.options ? (
                          <select
                            value={String(currentVal)}
                            onChange={(e) =>
                              void handleUpdateExtensionSetting(ext, field.key, e.target.value)
                            }
                            className="px-2 py-1 bg-[#111827] border border-slate-700 rounded text-slate-200"
                          >
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={field.type === 'number' ? 'number' : 'text'}
                            value={String(currentVal)}
                            onChange={(e) =>
                              void handleUpdateExtensionSetting(
                                ext,
                                field.key,
                                field.type === 'number' ? Number(e.target.value) : e.target.value,
                              )
                            }
                            className="w-32 px-2 py-1 bg-[#111827] border border-slate-700 rounded text-slate-200"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Install from local JSON manifest */}
        <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-200">
              Install Declarative Local Extension Manifest (JSON)
            </span>
            <label className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded cursor-pointer">
              Load .json file
              <input
                type="file"
                accept=".json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then(setManifestJson);
                }}
              />
            </label>
          </div>
          <textarea
            rows={4}
            value={manifestJson}
            onChange={(e) => setManifestJson(e.target.value)}
            placeholder='{"id":"local.formatter.pack","name":"Team Pack","version":"1.0.0","description":"Declarative pack","author":"Local Dev","minSmartCodeVersion":"1.0.0","permissions":["workspace:read","editor:commands"]}'
            className="w-full p-2.5 font-mono text-[11px] bg-[#111827] border border-slate-700/80 rounded text-slate-200 placeholder:text-slate-600"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={installingExt || !manifestJson.trim()}
              onClick={() => void handleInstallManifest()}
              className="px-3.5 py-1.5 font-medium bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded-lg flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{installingExt ? 'Validating...' : 'Install Local Manifest'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Security & Windows Desktop Architecture */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">Verified Security Safeguards</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-400">
          <div>· Strict Zero-API enforcement: zero outbound LLM API calls, zero API key inputs, and zero browser automation.</div>
          <div>· Strict workspace confinement blocks traversal &amp; multi-level symlink escapes.</div>
          <div>· Imported ChatGPT Free responses run through prompt-injection, secret redaction, and staged diff review before touching disk.</div>
          <div>· Dangerous terminal commands, file deletions, pushes, and PRs require explicit approval.</div>
          <div>· Electron contextIsolation enabled, nodeIntegration disabled, sandbox + will-navigate guard.</div>
          <div>
            · GitHub OAuth callback URI:{' '}
            <code className="text-slate-300">{callbackUrl || `${window.location.origin}/auth/callback`}</code>
          </div>
        </div>
      </section>
    </div>
  );
}
