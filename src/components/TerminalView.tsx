import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  Bug,
  Check,
  Copy,
  Edit3,
  FolderOpen,
  History,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Square,
  TerminalSquare,
  Trash2,
  Wrench,
  X,
  Sparkles,
} from 'lucide-react';
import { apiRequest, formatRelativeTime, phase9Api, phase12Api } from '../lib/api';
import { streamSseEndpoint, type SseConnectionState } from '../lib/sse';
import type {
  AdvancedDebugInvestigation,
  ApprovalRecord,
  CommandClassification,
  DebuggingIncidentRecord,
  DetectedVerificationWorkflow,
  ProjectRecord,
  StagedChangeRecord,
  TerminalLogRecord,
  TerminalSessionRecord,
  VerificationRunResult,
} from '../types/smartcode';

interface TerminalViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  onOpenWorkbench?: () => void;
}

interface ShellCapabilities {
  platform: string;
  defaultShell: string;
  availableShells: Array<{ id: string; label: string; available: boolean }>;
  windowsTerminalAvailable: boolean;
}

interface LiveTerminalStream {
  logId: string;
  terminalSessionId: string | null;
  command: string;
  shell: string;
  cwd: string;
  pid: number | null;
  classification: CommandClassification;
  status: TerminalLogRecord['status'];
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  stdoutTotalBytes: number;
  stderrTotalBytes: number;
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

function formatClassificationBadge(c: CommandClassification | undefined): {
  label: string;
  cls: string;
} {
  if (c === 'high_risk') {
    return {
      label: 'high risk',
      cls: 'text-rose-300 bg-rose-950/60 border-rose-800/70',
    };
  }
  if (c === 'review_required') {
    return {
      label: 'review required',
      cls: 'text-amber-300 bg-amber-950/60 border-amber-800/70',
    };
  }
  return {
    label: 'safe',
    cls: 'text-emerald-300 bg-emerald-950/50 border-emerald-800/60',
  };
}

export function TerminalView({ project, onRefreshDashboard, onOpenWorkbench }: TerminalViewProps) {
  const [sessions, setSessions] = useState<TerminalSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [cwdInput, setCwdInput] = useState('');

  const [logs, setLogs] = useState<TerminalLogRecord[]>([]);
  const [runningProcesses, setRunningProcesses] = useState<
    Array<{ logId: string; command: string; startedAt: string; pid?: number | null; cwd?: string }>
  >([]);
  const [capabilities, setCapabilities] = useState<ShellCapabilities | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [workflows, setWorkflows] = useState<DetectedVerificationWorkflow[]>([]);

  const [incidents, setIncidents] = useState<DebuggingIncidentRecord[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [deepInvestigation, setDeepInvestigation] = useState<AdvancedDebugInvestigation | null>(null);
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<string>('all');

  const [command, setCommand] = useState('');
  const [shell, setShell] = useState('');
  const [executing, setExecuting] = useState(false);
  const [runningVerificationId, setRunningVerificationId] = useState<string | null>(null);
  const [diagnosingId, setDiagnosingId] = useState<string | null>(null);
  const [busyIncidentAction, setBusyIncidentAction] = useState<string | null>(null);

  const [liveStream, setLiveStream] = useState<LiveTerminalStream | null>(null);
  const [extraStdout, setExtraStdout] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Phase 12 terminal productivity state
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [scrollbackLimit, setScrollbackLimit] = useState<number>(500);
  const [clearedBeforeIso, setClearedBeforeIso] = useState<string | null>(null);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const [commandHistorySearch, setCommandHistorySearch] = useState('');
  const [commandHistoryItems, setCommandHistoryItems] = useState<
    Array<{
      command: string;
      shell: string;
      cwd: string;
      status: string;
      startedAt: string;
      exitCode: number | null;
    }>
  >([]);
  const [historyNavIdx, setHistoryNavIdx] = useState<number>(-1);

  const streamAbortRef = useRef<AbortController | null>(null);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0] || null;
  const selectedIncident =
    incidents.find((inc) => inc.id === selectedIncidentId) || incidents[0] || null;

  const loadTerminalState = useCallback(async () => {
    if (!project) return;
    try {
      const searchQ = historySearch.trim() ? `&search=${encodeURIComponent(historySearch.trim())}` : '';
      const statusQ = historyFilter !== 'all' ? `&status=${encodeURIComponent(historyFilter)}` : '';

      const [sessRes, termRes, aprRes, wfRes, dbgRes, stgRes] = await Promise.all([
        apiRequest<{ sessions: TerminalSessionRecord[]; capabilities: ShellCapabilities }>(
          `/api/projects/${project.id}/terminal/sessions`,
        ),
        apiRequest<{
          logs: TerminalLogRecord[];
          running: Array<{ logId: string; command: string; startedAt: string; pid?: number | null; cwd?: string }>;
          capabilities: ShellCapabilities;
        }>(`/api/projects/${project.id}/terminal/logs?limit=40`),
        apiRequest<{ approvals: ApprovalRecord[] }>(`/api/projects/${project.id}/approvals`),
        apiRequest<{ workflows: DetectedVerificationWorkflow[] }>(
          `/api/projects/${project.id}/verification/workflows`,
        ).catch(() => ({ workflows: [] })),
        apiRequest<{ incidents: DebuggingIncidentRecord[] }>(
          `/api/projects/${project.id}/debugging/incidents?limit=40${searchQ}${statusQ}`,
        ).catch(() => ({ incidents: [] })),
        apiRequest<{ changes: StagedChangeRecord[] }>(
          `/api/projects/${project.id}/staged-changes`,
        ).catch(() => ({ changes: [] })),
      ]);

      let nextSessions = sessRes.sessions;
      if (nextSessions.length === 0) {
        const created = await apiRequest<{ session: TerminalSessionRecord }>(
          `/api/projects/${project.id}/terminal/sessions`,
          {
            method: 'POST',
            body: { title: 'Terminal 1' },
          },
        );
        nextSessions = [created.session];
      }

      setSessions(nextSessions);
      setActiveSessionId((prev) => {
        const chosen = nextSessions.find((s) => s.id === prev) || nextSessions[0]!;
        setCwdInput(chosen.cwd);
        return chosen.id;
      });

      setLogs(termRes.logs);
      setRunningProcesses(termRes.running);
      setCapabilities(termRes.capabilities);
      if (!shell && termRes.capabilities.defaultShell) {
        setShell(termRes.capabilities.defaultShell);
      }
      setApprovals(
        aprRes.approvals.filter((a) => a.actionType === 'terminal_command' && a.status === 'pending'),
      );
      setWorkflows(wfRes.workflows);
      setIncidents(dbgRes.incidents);
      setStagedChanges(stgRes.changes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load terminal workspace state');
    }
  }, [project, shell, historySearch, historyFilter]);

  useEffect(() => {
    void loadTerminalState();
  }, [loadTerminalState]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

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

  const handleSelectSession = (session: TerminalSessionRecord) => {
    setActiveSessionId(session.id);
    setShell(session.shell);
    setCwdInput(session.cwd);
    setNotice(null);
  };

  const handleCreateSession = async () => {
    if (!project) return;
    setError(null);
    try {
      const res = await apiRequest<{ session: TerminalSessionRecord }>(
        `/api/projects/${project.id}/terminal/sessions`,
        {
          method: 'POST',
          body: { shell: shell || capabilities?.defaultShell },
        },
      );
      setSessions((prev) => [...prev, res.session]);
      handleSelectSession(res.session);
      setNotice(`Opened terminal session "${res.session.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create terminal session');
    }
  };

  const handleRestartSession = async (sessionId: string) => {
    if (!project) return;
    setError(null);
    try {
      const res = await apiRequest<{ session: TerminalSessionRecord }>(
        `/api/projects/${project.id}/terminal/sessions/${sessionId}/restart`,
        { method: 'POST', body: { shell: shell || undefined } },
      );
      setNotice(`Restarted "${res.session.title}".`);
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restart session');
    }
  };

  const handleCloseSession = async (sessionId: string) => {
    if (!project) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/terminal/sessions/${sessionId}/close`, {
        method: 'POST',
      });
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to close session');
    }
  };

  const handleUpdateCwd = async () => {
    if (!project || !activeSession || !cwdInput.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ session: TerminalSessionRecord }>(
        `/api/projects/${project.id}/terminal/sessions/${activeSession.id}/cwd`,
        { method: 'POST', body: { cwd: cwdInput.trim() } },
      );
      setCwdInput(res.session.cwd);
      setNotice(`Working directory updated to ${res.session.cwd}`);
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change working directory');
    }
  };

  const handleRenameSession = async (sessionId: string) => {
    if (!project || !editingTitle.trim()) return;
    setError(null);
    try {
      const res = await phase12Api.updateTerminalSession(project.id, sessionId, {
        title: editingTitle.trim(),
      });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? res.session : s)));
      setEditingSessionId(null);
      setNotice(`Renamed session to "${res.session.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename terminal session');
    }
  };

  const handleResizeSession = async (cols: number, rows: number) => {
    if (!project || !activeSession) return;
    setError(null);
    try {
      const res = await phase12Api.updateTerminalSession(project.id, activeSession.id, {
        cols,
        rows,
      });
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setNotice(`Resized terminal session to ${res.session.cols}x${res.session.rows}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resize terminal');
    }
  };

  const loadCommandHistory = useCallback(
    async (searchTerm = commandHistorySearch) => {
      if (!project) return;
      try {
        const res = await phase12Api.getTerminalHistory(project.id, {
          terminalSessionId: activeSession?.id,
          search: searchTerm.trim() || undefined,
          limit: 60,
        });
        setCommandHistoryItems(res.history);
      } catch {
        // ignore transient errors
      }
    },
    [project, activeSession?.id, commandHistorySearch],
  );

  useEffect(() => {
    void loadCommandHistory('');
  }, [project?.id, activeSession?.id, loadCommandHistory]);

  const handleCopyOutput = async (text: string, label = 'Terminal output') => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied to clipboard.`);
    } catch {
      setError('Clipboard copy permission unavailable in this browser context.');
    }
  };

  const clampScrollback = (text: string): string => {
    if (!text) return '';
    const lines = text.split(/\r?\n/);
    if (lines.length <= scrollbackLimit) return text;
    return `... (${lines.length - scrollbackLimit} earlier lines trimmed by ${scrollbackLimit}-line scrollback)\n${lines
      .slice(-scrollbackLimit)
      .join('\n')}`;
  };

  const streamCommandExecution = async (
    started: {
      log: TerminalLogRecord;
      approval?: ApprovalRecord;
      terminalSessionId?: string | null;
      cwd?: string;
      classification?: CommandClassification;
      streamUrl: string;
      scopedStreamUrl?: string;
    },
    abortSignal: AbortSignal,
  ) => {
    setExtraStdout('');

    if (started.approval || started.log.status === 'pending_approval') {
      setLiveStream({
        logId: started.log.id,
        terminalSessionId: started.terminalSessionId ?? activeSession?.id ?? null,
        command: started.log.command,
        shell: started.log.shell,
        cwd: started.cwd || started.log.cwd || project!.rootPath,
        pid: null,
        classification: started.classification || started.log.classification || 'review_required',
        status: 'pending_approval',
        stdout: '',
        stderr: started.log.stderr,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutTotalBytes: 0,
        stderrTotalBytes: started.log.stderr.length,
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
      terminalSessionId: started.terminalSessionId ?? activeSession?.id ?? null,
      command: started.log.command,
      shell: started.log.shell,
      cwd: started.cwd || started.log.cwd || project!.rootPath,
      pid: started.log.pid ?? null,
      classification: started.classification || started.log.classification || 'safe',
      status: 'running',
      stdout: '',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutTotalBytes: 0,
      stderrTotalBytes: 0,
      exitCode: null,
      startedAtMs,
      durationMs: 0,
      connState: 'connecting',
    });

    await streamSseEndpoint({
      url: started.scopedStreamUrl || started.streamUrl,
      signal: abortSignal,
      terminalEvents: ['exit', 'cancelled'],
      onConnectionStateChange: (connState) => {
        setLiveStream((prev) => (prev ? { ...prev, connState } : prev));
      },
      onEvent: (evt) => {
        if (evt.event === 'command_started') {
          const pid = typeof evt.data['pid'] === 'number' ? evt.data['pid'] : null;
          setLiveStream((prev) => (prev ? { ...prev, pid } : prev));
        } else if (evt.event === 'stdout') {
          const chunk = typeof evt.data['chunk'] === 'string' ? evt.data['chunk'] : '';
          const elapsedMs = typeof evt.data['elapsedMs'] === 'number' ? evt.data['elapsedMs'] : undefined;
          const truncated = Boolean(evt.data['truncated']);
          const totalBytes = typeof evt.data['totalBytes'] === 'number' ? evt.data['totalBytes'] : undefined;
          setLiveStream((prev) =>
            prev
              ? {
                  ...prev,
                  stdout: prev.stdout.length < 128000 ? prev.stdout + chunk : prev.stdout,
                  stdoutTruncated: prev.stdoutTruncated || truncated,
                  stdoutTotalBytes: totalBytes ?? prev.stdoutTotalBytes + chunk.length,
                  durationMs: elapsedMs ?? Math.max(0, Date.now() - prev.startedAtMs),
                }
              : prev,
          );
        } else if (evt.event === 'stderr') {
          const chunk = typeof evt.data['chunk'] === 'string' ? evt.data['chunk'] : '';
          const elapsedMs = typeof evt.data['elapsedMs'] === 'number' ? evt.data['elapsedMs'] : undefined;
          const truncated = Boolean(evt.data['truncated']);
          const totalBytes = typeof evt.data['totalBytes'] === 'number' ? evt.data['totalBytes'] : undefined;
          setLiveStream((prev) =>
            prev
              ? {
                  ...prev,
                  stderr: prev.stderr.length < 128000 ? prev.stderr + chunk : prev.stderr,
                  stderrTruncated: prev.stderrTruncated || truncated,
                  stderrTotalBytes: totalBytes ?? prev.stderrTotalBytes + chunk.length,
                  durationMs: elapsedMs ?? Math.max(0, Date.now() - prev.startedAtMs),
                }
              : prev,
          );
        } else if (evt.event === 'exit') {
          const status = String(evt.data['status'] || 'completed') as TerminalLogRecord['status'];
          const exitCode = typeof evt.data['exitCode'] === 'number' ? evt.data['exitCode'] : null;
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
            prev ? { ...prev, status: 'cancelled', exitCode: null, durationMs, connState: 'closed' } : prev,
          );
        }
      },
    });

    await loadTerminalState();
    onRefreshDashboard();
  };

  const handleRunCommand = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !command.trim()) return;
    setExecuting(true);
    setError(null);
    setNotice(null);

    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl;

    try {
      const started = await apiRequest<{
        log: TerminalLogRecord;
        approval?: ApprovalRecord;
        terminalSessionId?: string | null;
        cwd?: string;
        classification?: CommandClassification;
        streamUrl: string;
        scopedStreamUrl?: string;
      }>(`/api/projects/${project.id}/terminal/start`, {
        method: 'POST',
        body: {
          command: command.trim(),
          shell: shell || activeSession?.shell,
          terminalSessionId: activeSession?.id ?? null,
          cwd: activeSession?.cwd,
        },
      });
      setCommand('');
      setHistoryNavIdx(-1);
      await streamCommandExecution(started, abortCtrl.signal);
      void loadCommandHistory(commandHistorySearch);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Command execution failed');
      }
    } finally {
      setExecuting(false);
    }
  };

  const handleRunWorkflow = async (wf: DetectedVerificationWorkflow) => {
    if (!project) return;
    setRunningVerificationId(wf.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ result: VerificationRunResult }>(
        `/api/projects/${project.id}/verification/run`,
        {
          method: 'POST',
          body: {
            workflowId: wf.id,
            terminalSessionId: activeSession?.id ?? null,
          },
        },
      );
      const r = res.result;
      setLiveStream({
        logId: r.log.id,
        terminalSessionId: activeSession?.id ?? null,
        command: r.command,
        shell: r.log.shell,
        cwd: r.cwd,
        pid: null,
        classification: r.log.classification || wf.classification,
        status: r.status,
        stdout: r.output,
        stderr: r.stderr,
        stdoutTruncated: Boolean(r.log.stdoutTruncated),
        stderrTruncated: Boolean(r.log.stderrTruncated),
        stdoutTotalBytes: r.log.stdoutTotalBytes || r.output.length,
        stderrTotalBytes: r.log.stderrTotalBytes || r.stderr.length,
        exitCode: r.exitCode,
        startedAtMs: Date.now() - r.durationMs,
        durationMs: r.durationMs,
        connState: 'closed',
      });
      setNotice(
        r.approval
          ? `Verification "${wf.label}" queued for approval.`
          : r.passed
            ? `Verification "${wf.label}" passed (exit 0 in ${formatDurationMs(r.durationMs)}).`
            : `Verification "${wf.label}" failed (exit ${r.exitCode ?? -1}) — ready to diagnose.`,
      );
      await loadTerminalState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setRunningVerificationId(null);
    }
  };

  const handleLoadMoreStdout = async (logId: string, currentLen: number) => {
    if (!project) return;
    try {
      const page = await apiRequest<{ content: string; hasMore: boolean; totalBytes: number }>(
        `/api/projects/${project.id}/terminal/logs/${logId}/output?stream=stdout&offset=${currentLen}&limit=64000`,
      );
      setExtraStdout((prev) => prev + page.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load additional output');
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approved' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        approval: ApprovalRecord;
        executionResult: TerminalLogRecord | null;
      }>(`/api/approvals/${id}/resolve`, {
        method: 'POST',
        body: { decision },
      });
      if (decision === 'approved' && res.executionResult) {
        const execLog = res.executionResult;
        setLiveStream({
          logId: execLog.id,
          terminalSessionId: execLog.terminalSessionId ?? null,
          command: execLog.command,
          shell: execLog.shell,
          cwd: execLog.cwd || project!.rootPath,
          pid: null,
          classification: execLog.classification || 'review_required',
          status: execLog.status,
          stdout: execLog.stdout,
          stderr: execLog.stderr,
          stdoutTruncated: Boolean(execLog.stdoutTruncated),
          stderrTruncated: Boolean(execLog.stderrTruncated),
          stdoutTotalBytes: execLog.stdoutTotalBytes || execLog.stdout.length,
          stderrTotalBytes: execLog.stderrTotalBytes || execLog.stderr.length,
          exitCode: execLog.exitCode,
          startedAtMs: Date.now() - (execLog.durationMs || 0),
          durationMs: execLog.durationMs || 0,
          connState: 'closed',
        });
      }
      await loadTerminalState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    }
  };

  const handleCancelProcess = async (logId: string) => {
    if (!project) return;
    try {
      await apiRequest(`/api/projects/${project.id}/terminal/logs/${logId}/cancel`, {
        method: 'POST',
      });
      await loadTerminalState();
      onRefreshDashboard();
    } catch {
      // ignore
    }
  };

  const handleDiagnoseFailure = async (opts: {
    terminalLogId?: string;
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number | null;
  }) => {
    if (!project) return;
    setDiagnosingId(opts.terminalLogId || opts.command);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ incident: DebuggingIncidentRecord }>(
        `/api/projects/${project.id}/debugging/incidents`,
        {
          method: 'POST',
          body: {
            terminalLogId: opts.terminalLogId ?? null,
            command: opts.command,
            stdout: opts.stdout,
            stderr: opts.stderr,
            exitCode: opts.exitCode,
            terminalSessionId: activeSession?.id ?? null,
          },
        },
      );
      setSelectedIncidentId(res.incident.id);
      setNotice(
        `Diagnosed failure (${res.incident.errorCategory}). Review root cause and any staged patches below.`,
      );
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Debugging diagnosis failed');
    } finally {
      setDiagnosingId(null);
    }
  };

  const handleDeepInvestigate = async (opts: {
    terminalLogId?: string;
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number | null;
  }) => {
    if (!project) return;
    setDiagnosingId(`ai:${opts.terminalLogId || opts.command}`);
    setError(null);
    setNotice(null);
    try {
      const res = await phase9Api.investigateDebugError(project.id, {
        terminalLogId: opts.terminalLogId ?? null,
        command: opts.command,
        stdout: opts.stdout,
        stderr: opts.stderr,
        exitCode: opts.exitCode,
      });
      setDeepInvestigation(res.investigation);
      setSelectedIncidentId(res.investigation.incident.id);
      setNotice(
        `AI Deep Investigation captured ${res.investigation.hypotheses.length} ranked root-cause hypothesis(es).`,
      );
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI root-cause investigation failed');
    } finally {
      setDiagnosingId(null);
    }
  };

  const handleAcceptStaged = async (changeId: string) => {
    if (!project) return;
    setBusyIncidentAction(changeId);
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/staged-changes/${changeId}/accept`, {
        method: 'POST',
        body: {},
      });
      await loadTerminalState();
      setNotice('Applied staged repair patch with automatic backup.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply staged patch');
    } finally {
      setBusyIncidentAction(null);
    }
  };

  const handleRejectStaged = async (changeId: string) => {
    if (!project) return;
    setBusyIncidentAction(changeId);
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/staged-changes/${changeId}/reject`, {
        method: 'POST',
        body: {},
      });
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject staged patch');
    } finally {
      setBusyIncidentAction(null);
    }
  };

  const handleApplyIncidentFixes = async (incidentId: string) => {
    if (!project) return;
    setBusyIncidentAction(`apply:${incidentId}`);
    setError(null);
    try {
      const res = await apiRequest<{ incident: DebuggingIncidentRecord; appliedPaths: string[] }>(
        `/api/projects/${project.id}/debugging/incidents/${incidentId}/apply`,
        { method: 'POST', body: {} },
      );
      setNotice(
        res.appliedPaths.length > 0
          ? `Applied staged patches (${res.appliedPaths.join(', ')}) after backup.`
          : 'No pending staged patches to apply.',
      );
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply incident fix');
    } finally {
      setBusyIncidentAction(null);
    }
  };

  const handleVerifyIncident = async (incidentId: string) => {
    if (!project) return;
    setBusyIncidentAction(`verify:${incidentId}`);
    setError(null);
    try {
      const res = await apiRequest<{
        incident: DebuggingIncidentRecord;
        retryLimitReached: boolean;
      }>(`/api/projects/${project.id}/debugging/incidents/${incidentId}/verify`, {
        method: 'POST',
        body: {},
      });
      setNotice(
        res.incident.resolutionStatus === 'resolved'
          ? 'Verification passed (exit 0) — incident resolved and saved to Project Memory.'
          : res.retryLimitReached
            ? 'Retry limit reached. Inspect diagnostic details manually before further retries.'
            : `Verification status: ${res.incident.resolutionStatus.replace(/_/g, ' ')}.`,
      );
      await loadTerminalState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setBusyIncidentAction(null);
    }
  };

  const handleRetryIncident = async (incidentId: string) => {
    if (!project) return;
    setBusyIncidentAction(`retry:${incidentId}`);
    setError(null);
    try {
      const res = await apiRequest<{ incident: DebuggingIncidentRecord }>(
        `/api/projects/${project.id}/debugging/incidents/${incidentId}/retry`,
        { method: 'POST', body: {} },
      );
      setSelectedIncidentId(res.incident.id);
      setNotice(`Created refreshed diagnostic pass (${res.incident.id}).`);
      await loadTerminalState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setBusyIncidentAction(null);
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to use the Terminal Agent & Autonomous Debugger.
      </div>
    );
  }

  const incidentStagedChanges = selectedIncident
    ? stagedChanges.filter((c) => selectedIncident.stagedChangeIds.includes(c.id))
    : [];

  return (
    <div className="space-y-6">
      {/* Terminal Sessions Tabs + Command Bar */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-white">Terminal & Autonomous Debugging</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Workspace <span className="font-mono text-slate-300">{project.rootPath}</span> · Host:{' '}
              <span className="font-mono">{capabilities?.platform || 'detecting'}</span>
              {capabilities?.windowsTerminalAvailable ? ' · Windows Terminal detected' : ''}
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
            <button
              type="button"
              onClick={() => void handleCreateSession()}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-lg flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Session</span>
            </button>
          </div>
        </div>

        {/* Multi-Session Tab Strip */}
        <div className="flex flex-wrap items-center gap-2 pb-1 border-b border-slate-800/80">
          {sessions.map((sess) => {
            const isActive = activeSession?.id === sess.id;
            return (
              <div
                key={sess.id}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border ${
                  isActive
                    ? 'bg-[#1E293B] border-[#3B82F6]/60 text-white'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {editingSessionId === sess.id ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRenameSession(sess.id);
                        if (e.key === 'Escape') setEditingSessionId(null);
                      }}
                      className="w-28 px-1.5 py-0.5 text-xs bg-[#0B0F17] border border-slate-600 rounded text-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handleRenameSession(sess.id)}
                      className="text-emerald-400 hover:text-emerald-300"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSelectSession(sess)}
                    className="flex items-center gap-1.5 font-medium"
                  >
                    <TerminalSquare className="w-3.5 h-3.5 text-[#3B82F6]" />
                    <span>{sess.title}</span>
                    <span className="text-[10px] font-mono text-slate-400">
                      ({sess.shell} · {sess.cols ?? 120}×{sess.rows ?? 32})
                    </span>
                    {sess.status === 'running' && (
                      <span className="text-[10px] text-amber-400">running</span>
                    )}
                    {sess.status === 'crashed' && (
                      <span className="text-[10px] text-rose-400">crashed</span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  title="Rename session"
                  onClick={() => {
                    setEditingSessionId(sess.id);
                    setEditingTitle(sess.title);
                  }}
                  className="p-0.5 text-slate-400 hover:text-white"
                >
                  <Edit3 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  title="Restart session"
                  onClick={() => void handleRestartSession(sess.id)}
                  className="p-0.5 text-slate-400 hover:text-white"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    title="Close session"
                    onClick={() => void handleCloseSession(sess.id)}
                    className="p-0.5 text-slate-400 hover:text-rose-400"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Working Directory + Resize / Scrollback / Clear / History Controls */}
        {activeSession && (
          <div className="flex flex-col xl:flex-row xl:items-center gap-2 text-xs">
            <div className="flex flex-1 items-center gap-2">
              <div className="flex items-center gap-1.5 text-slate-400 shrink-0">
                <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                <span>CWD:</span>
              </div>
              <input
                aria-label="Session working directory"
                type="text"
                value={cwdInput}
                onChange={(e) => setCwdInput(e.target.value)}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-md text-slate-300"
              />
              <button
                type="button"
                onClick={() => void handleUpdateCwd()}
                className="px-2.5 py-1.5 text-xs text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-md shrink-0"
              >
                Set CWD
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <label className="text-[11px] text-slate-400 flex items-center gap-1">
                <span>Size:</span>
                <select
                  aria-label="Terminal size"
                  value={`${activeSession.cols ?? 120}x${activeSession.rows ?? 32}`}
                  onChange={(e) => {
                    const [c, r] = e.target.value.split('x').map(Number);
                    if (c && r) void handleResizeSession(c, r);
                  }}
                  className="px-2 py-1 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded text-slate-200"
                >
                  <option value="80x24">80×24</option>
                  <option value="120x32">120×32</option>
                  <option value="160x48">160×48</option>
                </select>
              </label>

              <label className="text-[11px] text-slate-400 flex items-center gap-1">
                <span>Scrollback:</span>
                <select
                  aria-label="Terminal scrollback limit"
                  value={scrollbackLimit}
                  onChange={(e) => setScrollbackLimit(Number(e.target.value))}
                  className="px-2 py-1 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded text-slate-200"
                >
                  <option value={200}>200 lines</option>
                  <option value={500}>500 lines</option>
                  <option value={2000}>2000 lines</option>
                </select>
              </label>

              <button
                type="button"
                onClick={() => {
                  setHistoryDrawerOpen((v) => !v);
                  void loadCommandHistory(commandHistorySearch);
                }}
                className={`px-2.5 py-1 text-[11px] rounded border flex items-center gap-1 ${
                  historyDrawerOpen
                    ? 'bg-[#2563EB]/20 border-[#3B82F6]/60 text-white'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:text-white'
                }`}
              >
                <History className="w-3 h-3" />
                <span>History ({commandHistoryItems.length})</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setLiveStream(null);
                  setExtraStdout('');
                  setClearedBeforeIso(new Date().toISOString());
                  setNotice('Cleared terminal viewport buffer (audit history preserved on disk).');
                }}
                className="px-2.5 py-1 text-[11px] bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 text-slate-300 rounded flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear Terminal</span>
              </button>
            </div>
          </div>
        )}

        {historyDrawerOpen && (
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2 text-xs">
            <div className="flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input
                type="text"
                value={commandHistorySearch}
                onChange={(e) => {
                  setCommandHistorySearch(e.target.value);
                  void loadCommandHistory(e.target.value);
                }}
                placeholder="Search executed command history..."
                className="flex-1 bg-transparent text-white placeholder:text-slate-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setHistoryDrawerOpen(false)}
                className="text-slate-400 hover:text-white text-[11px]"
              >
                Close
              </button>
            </div>
            <div className="max-h-36 overflow-y-auto divide-y divide-slate-800/60">
              {commandHistoryItems.length === 0 ? (
                <div className="py-2 text-slate-500">No matching commands in history.</div>
              ) : (
                commandHistoryItems.map((item, idx) => (
                  <button
                    key={`${item.command}-${idx}`}
                    type="button"
                    onClick={() => {
                      setCommand(item.command);
                      setHistoryDrawerOpen(false);
                    }}
                    className="w-full py-1.5 px-2 text-left flex items-center justify-between gap-2 hover:bg-slate-800/50 rounded"
                  >
                    <code className="font-mono text-slate-200 truncate">{item.command}</code>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {item.status} · {formatRelativeTime(item.startedAt)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleRunCommand} className="flex flex-col sm:flex-row gap-2">
          <label htmlFor="terminal-command-input" className="sr-only">
            Terminal command
          </label>
          <input
            id="terminal-command-input"
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' && commandHistoryItems.length > 0) {
                e.preventDefault();
                const nextIdx = Math.min(commandHistoryItems.length - 1, historyNavIdx + 1);
                setHistoryNavIdx(nextIdx);
                const item = commandHistoryItems[nextIdx];
                if (item) setCommand(item.command);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (historyNavIdx <= 0) {
                  setHistoryNavIdx(-1);
                  setCommand('');
                } else {
                  const nextIdx = historyNavIdx - 1;
                  setHistoryNavIdx(nextIdx);
                  const item = commandHistoryItems[nextIdx];
                  if (item) setCommand(item.command);
                }
              }
            }}
            placeholder="Run a command in active session (ArrowUp/Down for history, e.g., node --test tests/*.test.mjs)"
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

        {/* Detected Project Verification Workflows */}
        {workflows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs pt-1">
            <span className="text-slate-500">Detected checks:</span>
            {workflows.map((wf) => (
              <button
                key={wf.id}
                type="button"
                disabled={runningVerificationId === wf.id}
                onClick={() => void handleRunWorkflow(wf)}
                title={`${wf.command} (from ${wf.sourceManifest})`}
                className="px-2.5 py-1 font-mono text-[11px] text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-md flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Play className="w-3 h-3 text-emerald-400" />
                <span>{runningVerificationId === wf.id ? 'Running...' : wf.command}</span>
                <span className="text-[10px] text-slate-500">({wf.sourceManifest})</span>
              </button>
            ))}
          </div>
        )}

        {notice && (
          <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-lg">
            {notice}
          </div>
        )}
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
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono min-w-0">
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
              <span
                className={`px-1.5 py-0.5 text-[10px] rounded border ${
                  formatClassificationBadge(liveStream.classification).cls
                }`}
              >
                {formatClassificationBadge(liveStream.classification).label}
              </span>
              {liveStream.pid && (
                <span className="text-[11px] text-slate-500">PID {liveStream.pid}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono tabular-nums shrink-0">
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
                  <span>Stop</span>
                </button>
              )}

              {liveStream.status === 'failed' && (
                <button
                  type="button"
                  disabled={diagnosingId === liveStream.logId}
                  onClick={() =>
                    void handleDiagnoseFailure({
                      terminalLogId: liveStream.logId,
                      command: liveStream.command,
                      stdout: liveStream.stdout,
                      stderr: liveStream.stderr,
                      exitCode: liveStream.exitCode,
                    })
                  }
                  className="px-2.5 py-1 text-xs font-sans font-medium text-amber-100 bg-amber-950/60 hover:bg-amber-900/70 border border-amber-700/60 rounded flex items-center gap-1 disabled:opacity-50"
                >
                  <Bug className="w-3 h-3" />
                  <span>
                    {diagnosingId === liveStream.logId ? 'Analyzing...' : 'Diagnose Failure'}
                  </span>
                </button>
              )}

              {liveStream.status !== 'running' && (
                <button
                  type="button"
                  onClick={() => {
                    setLiveStream(null);
                    setExtraStdout('');
                  }}
                  className="px-2 py-1 text-xs font-sans text-slate-400 hover:text-white bg-[#0B0F17] border border-slate-800 rounded flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-500">cwd: {liveStream.cwd}</div>

          {(liveStream.stdout || extraStdout) && (
            <div>
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1">
                <span>stdout</span>
                <div className="flex items-center gap-2">
                  {liveStream.stdoutTruncated && (
                    <span className="text-amber-400">
                      Output truncated at 128KB inline ({liveStream.stdoutTotalBytes.toLocaleString()} bytes total)
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyOutput(
                        `${liveStream.stdout}${extraStdout}${liveStream.stderr ? `\n${liveStream.stderr}` : ''}`,
                      )
                    }
                    className="px-2 py-0.5 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded text-slate-300 flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy Output</span>
                  </button>
                </div>
              </div>
              <pre className="p-3 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 whitespace-pre-wrap overflow-x-auto max-h-64">
                {clampScrollback(liveStream.stdout + extraStdout)}
              </pre>
              {liveStream.stdoutTruncated &&
                liveStream.stdout.length + extraStdout.length < liveStream.stdoutTotalBytes && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleLoadMoreStdout(
                        liveStream.logId,
                        liveStream.stdout.length + extraStdout.length,
                      )
                    }
                    className="mt-1.5 px-2.5 py-1 text-[11px] text-[#60A5FA] bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded"
                  >
                    Load more output (paged)
                  </button>
                )}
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
                {clampScrollback(liveStream.stderr)}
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

      {/* Pending Command Approvals */}
      {approvals.length > 0 && (
        <section className="p-5 bg-amber-950/25 border border-amber-800/60 rounded-xl space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            <span>Commands Requiring Explicit Approval ({approvals.length})</span>
          </div>
          <div className="divide-y divide-amber-900/50">
            {approvals.map((apr) => (
              <div key={apr.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="text-xs text-amber-100 break-all">
                      {String(apr.payload['command'] || apr.title)}
                    </code>
                    {Boolean(apr.payload['classification']) && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-amber-900/60 border border-amber-700/70 text-amber-200">
                        {String(apr.payload['classification'])}
                      </span>
                    )}
                  </div>
                  {Boolean(apr.payload['cwd']) && (
                    <div className="text-[11px] font-mono text-amber-200/70">
                      Working directory: {String(apr.payload['cwd'])}
                    </div>
                  )}
                  <p className="text-xs text-amber-300/80">{apr.description}</p>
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
              <div className="flex items-center gap-2 min-w-0">
                {proc.pid && <span className="font-mono text-slate-500">PID {proc.pid}</span>}
                <code className="text-slate-200 truncate">{proc.command}</code>
              </div>
              <button
                type="button"
                onClick={() => void handleCancelProcess(proc.logId)}
                className="px-2.5 py-1 text-xs text-rose-300 bg-rose-950/40 hover:bg-rose-950/70 border border-rose-800/60 rounded flex items-center gap-1 shrink-0"
              >
                <Square className="w-3 h-3" />
                <span>Stop</span>
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Autonomous Debugging Panel + Searchable Debugging History */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* History List */}
        <div className="lg:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <History className="w-4 h-4 text-[#3B82F6]" />
                <span>Debugging History</span>
              </div>
              <span className="text-xs font-mono text-slate-500">{incidents.length}</span>
            </div>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search errors, commands..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-md text-slate-200 placeholder:text-slate-600"
                />
              </div>
              <select
                aria-label="Filter debugging history status"
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
                className="px-2 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-md text-slate-300"
              >
                <option value="all">All</option>
                <option value="resolved">Resolved</option>
                <option value="partially_resolved">Partial</option>
                <option value="staged">Staged</option>
                <option value="unresolved">Unresolved</option>
                <option value="retry_limit_reached">Retry Limit</option>
              </select>
            </div>
          </div>

          <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
            {incidents.length === 0 ? (
              <div className="p-5 text-xs text-slate-400">
                No debugging incidents recorded yet. Failed terminal commands can be diagnosed with 1
                click.
              </div>
            ) : (
              incidents.map((inc) => (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => setSelectedIncidentId(inc.id)}
                  className={`w-full text-left p-3.5 space-y-1 transition-colors ${
                    selectedIncident?.id === inc.id ? 'bg-[#1E293B]/70' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-200 truncate">{inc.errorCategory}</span>
                    <span
                      className={`text-[11px] font-mono shrink-0 ${
                        inc.resolutionStatus === 'resolved'
                          ? 'text-emerald-400'
                          : inc.resolutionStatus === 'retry_limit_reached' ||
                              inc.resolutionStatus === 'failed'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {inc.resolutionStatus.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">
                    {inc.commandExecuted}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    Attempts {inc.attemptCount}/{inc.maxRetries} · {formatRelativeTime(inc.updatedAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Selected Incident Inspector */}
        <div className="lg:col-span-7 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Wrench className="w-4 h-4 text-[#3B82F6]" />
              <span>Autonomous Debugging Workbench</span>
            </div>
            <div className="flex items-center gap-2">
              {selectedIncident && (
                <span className="text-xs font-mono text-slate-400">
                  {selectedIncident.id} · Attempts {selectedIncident.attemptCount}/
                  {selectedIncident.maxRetries}
                </span>
              )}
              {onOpenWorkbench && (
                <button
                  type="button"
                  onClick={onOpenWorkbench}
                  className="px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3 text-[#3B82F6]" />
                  <span>Full AI Debugger</span>
                </button>
              )}
            </div>
          </div>

          {deepInvestigation && (
            <div className="p-3.5 bg-[#0B0F17] border border-[#2563EB]/40 rounded-lg space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">
                  Ranked AI Root-Cause Hypotheses ({deepInvestigation.hypotheses.length})
                </span>
                <span className="font-mono text-[11px] text-amber-400">
                  {deepInvestigation.verificationStatus}
                </span>
              </div>
              {deepInvestigation.hypotheses.slice(0, 3).map((hyp) => (
                <div key={hyp.id} className="pt-2 border-t border-slate-800/80 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">{hyp.title}</span>
                    <span className="font-mono text-[11px] text-[#60A5FA] tabular-nums">
                      {hyp.certainty.replace(/_/g, ' ')} · {Math.round(hyp.confidence * 100)}%
                    </span>
                  </div>
                  <div className="text-slate-400">{hyp.explanation}</div>
                </div>
              ))}
            </div>
          )}

          {!selectedIncident ? (
            <div className="p-4 text-xs text-slate-400 bg-[#0B0F17] border border-slate-800 rounded-lg">
              Select a debugging incident from history or click &ldquo;Diagnose Failure&rdquo; on any
              failed command below.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-white">
                    {selectedIncident.errorCategory} — {selectedIncident.commandExecuted}
                  </span>
                  <span
                    className={`font-mono text-[11px] ${
                      selectedIncident.resolutionStatus === 'resolved'
                        ? 'text-emerald-400'
                        : selectedIncident.resolutionStatus === 'retry_limit_reached'
                          ? 'text-rose-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {selectedIncident.resolutionStatus.replace(/_/g, ' ')}
                  </span>
                </div>
                {selectedIncident.errorDetails.slice(0, 3).map((errItem) => (
                  <div key={errItem.id} className="text-[11px] font-mono text-rose-300 space-y-0.5">
                    <div>
                      {errItem.filePath
                        ? `${errItem.filePath}${errItem.line ? `:${errItem.line}` : ''}${
                            errItem.column ? `:${errItem.column}` : ''
                          } — `
                        : ''}
                      {errItem.message}
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1">
                  Root Cause Analysis
                </div>
                <pre className="p-3 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 whitespace-pre-wrap max-h-44 overflow-y-auto">
                  {selectedIncident.rootCauseAnalysis || 'No root-cause summary captured.'}
                </pre>
              </div>

              {selectedIncident.repairPlan.length > 0 && (
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1">
                    Repair Plan
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-slate-300">
                    {selectedIncident.repairPlan.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Staged Diffs for this Debugging Incident */}
              {incidentStagedChanges.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] uppercase tracking-wide text-slate-500">
                    Proposed Repair Diffs ({incidentStagedChanges.length})
                  </div>
                  {incidentStagedChanges.map((chg) => (
                    <div
                      key={chg.id}
                      className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-slate-200">{chg.path}</span>
                        <span className="text-[11px] font-mono text-slate-400">{chg.status}</span>
                      </div>
                      <pre className="p-2 text-[11px] font-mono bg-slate-950 rounded max-h-40 overflow-auto">
                        {chg.diff.slice(0, 60).map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.type === 'added'
                                ? 'text-emerald-300 bg-emerald-950/30'
                                : line.type === 'removed'
                                  ? 'text-rose-300 bg-rose-950/30'
                                  : 'text-slate-400'
                            }
                          >
                            {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                            {line.content}
                          </div>
                        ))}
                      </pre>
                      {chg.status === 'pending' && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyIncidentAction === chg.id}
                            onClick={() => void handleAcceptStaged(chg.id)}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" />
                            <span>Accept Patch</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyIncidentAction === chg.id}
                            onClick={() => void handleRejectStaged(chg.id)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 rounded flex items-center gap-1"
                          >
                            <X className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Action Controls */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {incidentStagedChanges.some((s) => s.status === 'pending') && (
                  <button
                    type="button"
                    disabled={busyIncidentAction === `apply:${selectedIncident.id}`}
                    onClick={() => void handleApplyIncidentFixes(selectedIncident.id)}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-lg flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Apply All Patches (with Backup)</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={
                    busyIncidentAction === `verify:${selectedIncident.id}` ||
                    selectedIncident.attemptCount >= selectedIncident.maxRetries
                  }
                  onClick={() => void handleVerifyIncident(selectedIncident.id)}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {busyIncidentAction === `verify:${selectedIncident.id}`
                      ? 'Verifying...'
                      : `Verify Fix (${selectedIncident.verificationCommand || 'run check'})`}
                  </span>
                </button>

                {selectedIncident.resolutionStatus !== 'resolved' &&
                  selectedIncident.attemptCount < selectedIncident.maxRetries && (
                    <button
                      type="button"
                      disabled={busyIncidentAction === `retry:${selectedIncident.id}`}
                      onClick={() => void handleRetryIncident(selectedIncident.id)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Retry Diagnosis</span>
                    </button>
                  )}
              </div>

              {selectedIncident.verificationResult && (
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1">
                    Latest Verification Output (exit {selectedIncident.verificationExitCode ?? 'n/a'})
                  </div>
                  <pre className="p-2.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto">
                    {selectedIncident.verificationResult}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Command Output & History */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">Command Output &amp; History</h2>
          <div className="flex items-center gap-2 text-xs">
            {clearedBeforeIso && (
              <button
                type="button"
                onClick={() => setClearedBeforeIso(null)}
                className="text-[11px] text-[#60A5FA] hover:underline"
              >
                Show cleared history
              </button>
            )}
            <span className="font-mono tabular-nums text-slate-500">
              {logs.filter((l) => !clearedBeforeIso || l.startedAt >= clearedBeforeIso).length} execution
              {logs.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div className="divide-y divide-slate-800/70">
          {logs.filter((l) => !clearedBeforeIso || l.startedAt >= clearedBeforeIso).length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              {clearedBeforeIso
                ? 'Terminal output buffer cleared locally. Click "Show cleared history" to inspect audit logs.'
                : 'No commands executed in this workspace yet. Try running node --test tests/*.test.mjs above.'}
            </div>
          ) : (
            logs
              .filter((l) => !clearedBeforeIso || l.startedAt >= clearedBeforeIso)
              .map((log) => (
              <div key={log.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 font-mono">
                    <span className="text-slate-500">{log.shell}</span>
                    <span className="text-white font-medium">{log.command}</span>
                    {log.classification && (
                      <span
                        className={`px-1.5 py-0.5 text-[10px] rounded border ${
                          formatClassificationBadge(log.classification).cls
                        }`}
                      >
                        {formatClassificationBadge(log.classification).label}
                      </span>
                    )}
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
                    {log.status === 'failed' && (
                      <>
                        <button
                          type="button"
                          disabled={diagnosingId === log.id}
                          onClick={() =>
                            void handleDiagnoseFailure({
                              terminalLogId: log.id,
                              command: log.command,
                              stdout: log.stdout,
                              stderr: log.stderr,
                              exitCode: log.exitCode,
                            })
                          }
                          className="px-2 py-0.5 text-[11px] font-sans text-amber-200 bg-amber-950/60 hover:bg-amber-900/70 border border-amber-800/60 rounded flex items-center gap-1"
                        >
                          <Bug className="w-3 h-3" />
                          <span>Diagnose</span>
                        </button>
                        <button
                          type="button"
                          disabled={diagnosingId === `ai:${log.id}`}
                          onClick={() =>
                            void handleDeepInvestigate({
                              terminalLogId: log.id,
                              command: log.command,
                              stdout: log.stdout,
                              stderr: log.stderr,
                              exitCode: log.exitCode,
                            })
                          }
                          className="px-2 py-0.5 text-[11px] font-sans text-[#93C5FD] bg-[#0B0F17] hover:bg-slate-800 border border-[#2563EB]/50 rounded flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>AI Investigate</span>
                        </button>
                      </>
                    )}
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
