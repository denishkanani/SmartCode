import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Play, Square, ShieldAlert, Check, X, Activity } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import { streamSseEndpoint, type SseConnectionState } from '../lib/sse';
import type { ApprovalRecord, ProjectRecord, TerminalLogRecord } from '../types/smartcode';

interface TerminalViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
}

interface ShellCapabilities {
  platform: string;
  defaultShell: string;
  availableShells: Array<{ id: string; label: string; available: boolean }>;
  windowsTerminalAvailable: boolean;
}

interface LiveTerminalStream {
  logId: string;
  command: string;
  shell: string;
  status: TerminalLogRecord['status'];
  stdout: string;
  stderr: string;
  exitCode: number | null;
  startedAtMs: number;
  durationMs: number;
  connState: SseConnectionState;
}

function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function TerminalView({ project, onRefreshDashboard }: TerminalViewProps) {
  const [logs, setLogs] = useState<TerminalLogRecord[]>([]);
  const [runningProcesses, setRunningProcesses] = useState<
    Array<{ logId: string; command: string; startedAt: string }>
  >([]);
  const [capabilities, setCapabilities] = useState<ShellCapabilities | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);

  const [command, setCommand] = useState('');
  const [shell, setShell] = useState('');
  const [executing, setExecuting] = useState(false);
  const [liveStream, setLiveStream] = useState<LiveTerminalStream | null>(null);
  const [error, setError] = useState<string | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);

  const loadTerminalState = useCallback(async () => {
    if (!project) return;
    try {
      const [termRes, aprRes] = await Promise.all([
        apiRequest<{
          logs: TerminalLogRecord[];
          running: Array<{ logId: string; command: string; startedAt: string }>;
          capabilities: ShellCapabilities;
        }>(`/api/projects/${project.id}/terminal/logs`),
        apiRequest<{ approvals: ApprovalRecord[] }>(`/api/projects/${project.id}/approvals`),
      ]);
      setLogs(termRes.logs);
      setRunningProcesses(termRes.running);
      setCapabilities(termRes.capabilities);
      if (!shell && termRes.capabilities.defaultShell) {
        setShell(termRes.capabilities.defaultShell);
      }
      setApprovals(
        aprRes.approvals.filter((a) => a.actionType === 'terminal_command' && a.status === 'pending'),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load terminal logs');
    }
  }, [project, shell]);

  useEffect(() => {
    void loadTerminalState();
  }, [loadTerminalState]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  // Tick elapsed execution duration smoothly while a process is actively running
  useEffect(() => {
    if (!liveStream || liveStream.status !== 'running') return;
    const timer = setInterval(() => {
      setLiveStream((prev) =>
        prev && prev.status === 'running'
          ? { ...prev, durationMs: Math.max(0, Date.now() - prev.startedAtMs) }
          : prev,
      );
    }, 200);
    return () => clearInterval(timer);
  }, [liveStream?.logId, liveStream?.status]);

  const handleRunCommand = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !command.trim()) return;
    setExecuting(true);
    setError(null);

    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl;

    try {
      const started = await apiRequest<{
        log: TerminalLogRecord;
        approval?: ApprovalRecord;
        streamUrl: string;
      }>(`/api/projects/${project.id}/terminal/start`, {
        method: 'POST',
        body: { command: command.trim(), shell },
      });

      setCommand('');

      if (started.approval || started.log.status === 'pending_approval') {
        setLiveStream({
          logId: started.log.id,
          command: started.log.command,
          shell: started.log.shell,
          status: 'pending_approval',
          stdout: '',
          stderr: started.log.stderr,
          exitCode: null,
          startedAtMs: Date.now(),
          durationMs: 0,
          connState: 'closed',
        });
        await loadTerminalState();
        onRefreshDashboard();
        return;
      }

      const startedAtMs = Date.now();
      setLiveStream({
        logId: started.log.id,
        command: started.log.command,
        shell: started.log.shell,
        status: 'running',
        stdout: '',
        stderr: '',
        exitCode: null,
        startedAtMs,
        durationMs: 0,
        connState: 'connecting',
      });

      await streamSseEndpoint({
        url: started.streamUrl,
        signal: abortCtrl.signal,
        terminalEvents: ['exit', 'cancelled'],
        onConnectionStateChange: (connState) => {
          setLiveStream((prev) => (prev ? { ...prev, connState } : prev));
        },
        onEvent: (evt) => {
          if (evt.event === 'stdout') {
            const chunk = typeof evt.data['chunk'] === 'string' ? evt.data['chunk'] : '';
            const elapsedMs = typeof evt.data['elapsedMs'] === 'number' ? evt.data['elapsedMs'] : undefined;
            setLiveStream((prev) =>
              prev
                ? {
                    ...prev,
                    stdout: prev.stdout.length < 128000 ? prev.stdout + chunk : prev.stdout,
                    durationMs: elapsedMs ?? Math.max(0, Date.now() - prev.startedAtMs),
                  }
                : prev,
            );
          } else if (evt.event === 'stderr') {
            const chunk = typeof evt.data['chunk'] === 'string' ? evt.data['chunk'] : '';
            const elapsedMs = typeof evt.data['elapsedMs'] === 'number' ? evt.data['elapsedMs'] : undefined;
            setLiveStream((prev) =>
              prev
                ? {
                    ...prev,
                    stderr: prev.stderr.length < 128000 ? prev.stderr + chunk : prev.stderr,
                    durationMs: elapsedMs ?? Math.max(0, Date.now() - prev.startedAtMs),
                  }
                : prev,
            );
          } else if (evt.event === 'exit') {
            const status = String(evt.data['status'] || 'completed') as TerminalLogRecord['status'];
            const exitCode =
              typeof evt.data['exitCode'] === 'number' ? evt.data['exitCode'] : null;
            const durationMs =
              typeof evt.data['durationMs'] === 'number'
                ? evt.data['durationMs']
                : Math.max(0, Date.now() - startedAtMs);
            setLiveStream((prev) =>
              prev ? { ...prev, status, exitCode, durationMs, connState: 'closed' } : prev,
            );
          } else if (evt.event === 'cancelled') {
            const durationMs =
              typeof evt.data['durationMs'] === 'number'
                ? evt.data['durationMs']
                : Math.max(0, Date.now() - startedAtMs);
            setLiveStream((prev) =>
              prev
                ? { ...prev, status: 'cancelled', exitCode: null, durationMs, connState: 'closed' }
                : prev,
            );
          }
        },
      });

      await loadTerminalState();
      onRefreshDashboard();
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Command execution failed');
      }
    } finally {
      setExecuting(false);
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approved' | 'rejected') => {
    setError(null);
    try {
      await apiRequest(`/api/approvals/${id}/resolve`, {
        method: 'POST',
        body: { decision },
      });
      await loadTerminalState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    }
  };

  const handleCancelProcess = async (logId: string) => {
    try {
      await apiRequest(`/api/terminal/${logId}/cancel`, { method: 'POST' });
      await loadTerminalState();
    } catch {
      // ignore
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to use the Terminal Agent.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Command Bar */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-white">Terminal Agent (Live SSE)</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Scoped to <span className="font-mono text-slate-300">{project.rootPath}</span> · Host:{' '}
              <span className="font-mono">{capabilities?.platform || 'detecting'}</span>
              {capabilities?.windowsTerminalAvailable ? ' · Windows Terminal available' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="terminal-shell-select" className="text-xs text-slate-400">
              Shell
            </label>
            <select
              id="terminal-shell-select"
              value={shell}
              onChange={(e) => setShell(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
            >
              {(capabilities?.availableShells || [{ id: 'bash', label: 'Bash', available: true }]).map(
                (sh) => (
                  <option key={sh.id} value={sh.id} disabled={!sh.available}>
                    {sh.label} {!sh.available ? '(Unavailable on host)' : ''}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>

        <form onSubmit={handleRunCommand} className="flex flex-col sm:flex-row gap-2">
          <label htmlFor="terminal-command-input" className="sr-only">
            Terminal command
          </label>
          <input
            id="terminal-command-input"
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="Run a workspace command (e.g., node --test tests/*.test.mjs)"
            className="flex-1 px-3.5 py-2.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
          />
          <button
            type="submit"
            disabled={executing || !command.trim()}
            className="px-4 py-2.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{executing ? 'Streaming...' : 'Run Command'}</span>
          </button>
        </form>

        {/* Quick safe command shortcuts */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Quick run:</span>
          {['node --test tests/*.test.mjs', 'git status', 'ls -la'].map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => setCommand(cmd)}
              className="px-2.5 py-1 font-mono text-[11px] text-slate-300 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-md transition-colors"
            >
              {cmd}
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
      </section>

      {/* Live Streaming Terminal Output Console */}
      {liveStream && (
        <section
          aria-label="Live Terminal Output Stream"
          className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-mono min-w-0">
              <Activity
                className={`w-3.5 h-3.5 shrink-0 ${
                  liveStream.status === 'running'
                    ? 'text-[#3B82F6] animate-pulse'
                    : liveStream.status === 'completed'
                      ? 'text-emerald-400'
                      : liveStream.status === 'cancelled'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                }`}
              />
              <span className="text-slate-500">{liveStream.shell}</span>
              <span className="text-white font-semibold truncate">{liveStream.command}</span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums shrink-0">
              <span
                className={
                  liveStream.status === 'completed'
                    ? 'text-emerald-400'
                    : liveStream.status === 'running'
                      ? 'text-[#60A5FA]'
                      : liveStream.status === 'cancelled'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                }
              >
                {liveStream.status}
                {liveStream.exitCode !== null ? ` (exit ${liveStream.exitCode})` : ''}
              </span>
              <span className="text-slate-400">{formatDurationMs(liveStream.durationMs)}</span>

              {liveStream.status === 'running' && (
                <button
                  type="button"
                  onClick={() => void handleCancelProcess(liveStream.logId)}
                  className="px-2.5 py-1 text-xs font-sans font-medium text-rose-200 bg-rose-950/50 hover:bg-rose-900/60 border border-rose-800/60 rounded flex items-center gap-1"
                >
                  <Square className="w-3 h-3" />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>

          {liveStream.stdout && (
            <div>
              <div className="text-[11px] font-mono text-slate-500 mb-1">stdout</div>
              <pre className="p-3 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 whitespace-pre-wrap overflow-x-auto max-h-64">
                {liveStream.stdout}
              </pre>
            </div>
          )}

          {liveStream.stderr && (
            <div>
              <div className="text-[11px] font-mono text-rose-400/80 mb-1">stderr</div>
              <pre
                className={`p-3 text-xs font-mono rounded-lg whitespace-pre-wrap overflow-x-auto max-h-48 ${
                  liveStream.status === 'pending_approval'
                    ? 'bg-amber-950/20 border border-amber-800/50 text-amber-200'
                    : 'bg-rose-950/25 border border-rose-900/50 text-rose-300'
                }`}
              >
                {liveStream.stderr}
              </pre>
            </div>
          )}

          {liveStream.status === 'running' && !liveStream.stdout && !liveStream.stderr && (
            <div className="p-3 text-xs font-mono text-slate-500 bg-[#0B0F17] border border-slate-800 rounded-lg">
              Waiting for process output...
            </div>
          )}
        </section>
      )}

      {/* Pending Dangerous Command Approvals */}
      {approvals.length > 0 && (
        <section className="p-5 bg-amber-950/25 border border-amber-800/60 rounded-xl space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            <span>Commands Requiring Explicit Approval ({approvals.length})</span>
          </div>
          <div className="divide-y divide-amber-900/50">
            {approvals.map((apr) => (
              <div key={apr.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <code className="text-xs text-amber-100">
                    {String(apr.payload['command'] || apr.title)}
                  </code>
                  <p className="text-xs text-amber-300/80 mt-0.5">{apr.description}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleResolveApproval(apr.id, 'approved')}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-md flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Approve & Run</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResolveApproval(apr.id, 'rejected')}
                    className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Running Processes */}
      {runningProcesses.length > 0 && (
        <section className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl space-y-2">
          <h2 className="text-xs font-semibold text-white">Active Processes</h2>
          {runningProcesses.map((proc) => (
            <div key={proc.logId} className="flex items-center justify-between gap-3 text-xs">
              <code className="text-slate-200">{proc.command}</code>
              <button
                type="button"
                onClick={() => void handleCancelProcess(proc.logId)}
                className="px-2.5 py-1 text-xs text-rose-300 bg-rose-950/40 hover:bg-rose-950/70 border border-rose-800/60 rounded flex items-center gap-1"
              >
                <Square className="w-3 h-3" />
                <span>Cancel</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Command Output & History */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Command Output & History</h2>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {logs.length} execution{logs.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="divide-y divide-slate-800/70">
          {logs.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              No commands executed in this workspace yet. Try running{' '}
              <code className="text-slate-200">node --test tests/*.test.mjs</code> above.
            </div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-slate-500">{log.shell}</span>
                    <span className="text-white font-medium">{log.command}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                    <span
                      className={
                        log.status === 'completed'
                          ? 'text-emerald-400'
                          : log.status === 'failed' || log.status === 'rejected'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                      }
                    >
                      {log.status}
                      {log.exitCode !== null ? ` (exit ${log.exitCode})` : ''}
                    </span>
                    {log.durationMs !== null && log.durationMs !== undefined && (
                      <span className="text-slate-400">· {formatDurationMs(log.durationMs)}</span>
                    )}
                    <span className="text-slate-500">· {formatRelativeTime(log.startedAt)}</span>
                  </div>
                </div>

                {log.stdout && (
                  <pre className="p-3 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 whitespace-pre-wrap overflow-x-auto max-h-60">
                    {log.stdout}
                  </pre>
                )}

                {log.stderr && (
                  <pre
                    className={`p-3 text-xs font-mono rounded-lg whitespace-pre-wrap overflow-x-auto max-h-48 ${
                      log.status === 'pending_approval' || log.status === 'rejected'
                        ? 'bg-amber-950/20 border border-amber-800/50 text-amber-200'
                        : 'bg-rose-950/25 border border-rose-900/50 text-rose-300'
                    }`}
                  >
                    {log.stderr}
                  </pre>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
