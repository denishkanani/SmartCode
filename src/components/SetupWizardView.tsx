import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  FolderOpen,
  Terminal,
  ShieldCheck,
  ArrowRight,
  Copy,
  Check,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { NavSection, SetupEnvironmentReport } from '../types/smartcode';

interface SetupWizardViewProps {
  onNavigate: (section: NavSection) => void;
  onRefreshDashboard: () => void;
}

interface ElectronDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  pickWorkspaceDirectory?: () => Promise<string | null>;
  openPathInExplorer?: (targetPath: string) => Promise<boolean>;
}

function getDesktopBridge(): ElectronDesktopBridge | undefined {
  return (window as unknown as { smartcodeDesktop?: ElectronDesktopBridge }).smartcodeDesktop;
}

export function SetupWizardView({ onNavigate, onRefreshDashboard }: SetupWizardViewProps) {
  const [report, setReport] = useState<SetupEnvironmentReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [pickedFolder, setPickedFolder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadProbe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ report: SetupEnvironmentReport }>('/api/setup/status');
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to probe host environment');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProbe();
  }, [loadProbe]);

  const handleToggleCompleted = async (completed: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest<{ report: SetupEnvironmentReport }>('/api/setup/complete', {
        method: 'POST',
        body: { completed },
      });
      setReport(res.report);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save setup status');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handlePickNativeFolder = async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.pickWorkspaceDirectory) return;
    try {
      const selected = await bridge.pickWorkspaceDirectory();
      if (selected) setPickedFolder(selected);
    } catch {
      // ignore cancelled dialog
    }
  };

  const readyCount = report ? report.dependencies.filter((d) => d.status === 'ready').length : 0;
  const totalCount = report ? report.dependencies.length : 0;
  const desktopBridge = getDesktopBridge();

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-base font-semibold text-white">
              First-Run Setup & Host Environment Verification
            </h1>
            {report && (
              <span className="text-[11px] font-mono text-slate-400">
                v{report.appVersion} · {report.platform}/{report.arch}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
            SmartCode verifies real tools installed on this machine—never fabricated connections.
            Missing tools show exact Windows installation commands so you can configure local
            execution step by step.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadProbe()}
            className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Re-scan Host</span>
          </button>

          {report && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleToggleCompleted(!report.setupCompleted)}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                report.setupCompleted
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  : 'bg-[#2563EB] hover:bg-[#3B82F6] text-white'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {saving
                  ? 'Saving...'
                  : report.setupCompleted
                    ? 'Setup Completed (Reopen)'
                    : 'Mark Setup Complete'}
              </span>
            </button>
          )}
        </div>
      </section>

      {error && (
        <div role="alert" className="p-3.5 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl">
          {error}
        </div>
      )}

      {/* Environment Summary Metrics */}
      {report && (
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl">
            <div className="text-xs text-slate-400">Host Readiness</div>
            <div className="mt-1.5 text-xl font-semibold text-white font-mono tabular-nums">
              {readyCount} / {totalCount} ready
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              {readyCount === totalCount
                ? 'All local development tools verified.'
                : `${totalCount - readyCount} tool(s) need installation or authentication.`}
            </div>
          </div>

          <div className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl">
            <div className="text-xs text-slate-400">Isolated App Data Directory</div>
            <div className="mt-1.5 text-xs font-mono text-slate-200 break-all">
              {report.dataDir}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              SQLite memory & backups stay outside project workspaces and survive upgrades.
            </div>
          </div>

          <div className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl">
            <div className="text-xs text-slate-400">Active Workspaces Root</div>
            <div className="mt-1.5 text-xs font-mono text-slate-200 break-all">
              {report.workspacesDir}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              Runtime: {desktopBridge?.isElectron ? 'Electron Desktop Shell' : 'Local Web Core'}
            </div>
          </div>
        </section>
      )}

      {/* Dependency Checklist */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#3B82F6]" />
            <h2 className="text-sm font-semibold text-white">Local Toolchain & Authentication Checks</h2>
          </div>
          {report && (
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Last checked {new Date(report.checkedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className="divide-y divide-slate-800/70">
          {loading && !report ? (
            <div className="p-6 text-xs text-slate-400">Probing local host binaries and authentication...</div>
          ) : (
            report?.dependencies.map((dep) => {
              const isReady = dep.status === 'ready';
              const isWarning = dep.status === 'outdated' || dep.status === 'unauthenticated';
              return (
                <div key={dep.id} className="p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      {isReady ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                      ) : isWarning ? (
                        <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">{dep.name}</span>
                          {dep.detectedVersion && (
                            <span className="text-xs font-mono text-slate-400">
                              ({dep.detectedVersion})
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-300 mt-1">{dep.details}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Required for: {dep.requiredFor}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`text-xs font-mono shrink-0 ${
                        isReady
                          ? 'text-emerald-400'
                          : isWarning
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      {dep.status}
                    </span>
                  </div>

                  {dep.installCommands.length > 0 && (
                    <div className="pl-7 space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-400">
                        {isReady ? 'Recommended next step:' : 'Install / Configure commands:'}
                      </div>
                      {dep.installCommands.map((cmd) => (
                        <div
                          key={cmd}
                          className="flex items-center justify-between gap-2 px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg"
                        >
                          <code className="text-xs font-mono text-slate-200 break-all">{cmd}</code>
                          <button
                            type="button"
                            onClick={() => void handleCopyCommand(cmd)}
                            aria-label={`Copy command ${cmd}`}
                            className="p-1 text-slate-400 hover:text-white shrink-0"
                          >
                            {copiedCmd === cmd ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Workspace Directories */}
      {report && (
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">Local Workspace Directories</h2>
            </div>

            <div className="flex items-center gap-2">
              {desktopBridge?.pickWorkspaceDirectory && (
                <button
                  type="button"
                  onClick={() => void handlePickNativeFolder()}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-lg"
                >
                  Browse Windows Folder
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="px-3 py-1.5 text-xs font-medium text-[#60A5FA] hover:text-white flex items-center gap-1"
              >
                <span>Open My Projects</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {pickedFolder && (
            <div className="px-5 py-3 bg-[#0E1420] border-b border-slate-800/70 text-xs text-emerald-300">
              Selected local folder: <code className="font-mono">{pickedFolder}</code> — open My Projects to attach it as a workspace.
            </div>
          )}

          <div className="divide-y divide-slate-800/70">
            {report.workspaceDirectories.map((dir) => (
              <div key={dir.path} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white">{dir.label}</div>
                  <div className="text-[11px] font-mono text-slate-400 break-all mt-0.5">
                    {dir.path}
                  </div>
                </div>
                <div className="flex items-center gap-3 text-xs font-mono shrink-0">
                  <span className={dir.writable ? 'text-emerald-400' : 'text-amber-400'}>
                    {dir.exists ? (dir.writable ? 'writable' : 'read-only') : 'not created yet'}
                  </span>
                  <span className="text-slate-500">
                    {dir.projectCount} project{dir.projectCount === 1 ? '' : 's'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
