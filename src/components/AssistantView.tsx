import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Send,
  ShieldAlert,
  ShieldCheck,
  Check,
  X,
  FileCode2,
  Terminal,
  AlertCircle,
  AlertTriangle,
  BrainCircuit,
  Lock,
  Square,
  Activity,
  RotateCcw,
  Cpu,
  MessageSquare,
  GitBranch,
  FileText,
  ArrowRight,
  PanelLeft,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import { streamSseEndpoint, type SseConnectionState } from '../lib/sse';
import { MultiChatSidebar } from './MultiChatSidebar';
import type {
  AgentRunRecord,
  AgentRunState,
  AiProviderId,
  AiSessionRecord,
  ApprovalRecord,
  ConversationSummaryRecord,
  ExecutionPolicy,
  ProjectRecord,
  ProviderDescriptor,
  ProviderUsageMetadata,
  SessionContextHealth,
  SessionMessageRecord,
  StagedChangeRecord,
  StructuredProviderError,
  TaskRecord,
  TerminalLogRecord,
  TransmissionDisclosure,
  VSCodeInboundAction,
} from '../types/smartcode';

interface AssistantViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  selectedFilesFromWorkspace?: string[];
  onClearSelectedFiles?: () => void;
}

interface RetrievedContextPreview {
  matchedFiles: string[];
  activeTasks: string[];
  estimatedTokens: number;
  assembledPromptContext: string;
}

const RUN_STATE_LABELS: Record<AgentRunState, string> = {
  queued: 'Queued',
  analyzing: 'Analyzing Workspace',
  waiting_for_authorization: 'Waiting for Authorization',
  running: 'Streaming AI Provider',
  waiting_for_review: 'Waiting for Diff Review',
  applying_changes: 'Applying Changes',
  verifying: 'Verifying with Tests',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function runStateTone(state: AgentRunState): string {
  if (state === 'completed') return 'text-emerald-400';
  if (state === 'failed' || state === 'cancelled') return 'text-rose-400';
  if (state === 'waiting_for_review' || state === 'waiting_for_authorization') {
    return 'text-amber-400';
  }
  return 'text-[#60A5FA]';
}

export function AssistantView({
  project,
  onRefreshDashboard,
  selectedFilesFromWorkspace = [],
  onClearSelectedFiles,
}: AssistantViewProps) {
  const [sessions, setSessions] = useState<AiSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [messages, setMessages] = useState<SessionMessageRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [terminalLogs, setTerminalLogs] = useState<TerminalLogRecord[]>([]);
  const [recentRuns, setRecentRuns] = useState<AgentRunRecord[]>([]);
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [contextPreview, setContextPreview] = useState<RetrievedContextPreview | null>(null);
  const [executionPolicy, setExecutionPolicy] = useState<ExecutionPolicy | null>(null);
  const [disclosure, setDisclosure] = useState<TransmissionDisclosure | null>(null);
  const [updatingMode, setUpdatingMode] = useState(false);

  const [prompt, setPrompt] = useState('');
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState('');
  const [provider, setProvider] = useState<AiProviderId>('gemini');
  const [applyChanges, setApplyChanges] = useState(true);
  const [stageChanges, setStageChanges] = useState(true);
  const [runVerification, setRunVerification] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [structuredError, setStructuredError] = useState<StructuredProviderError | null>(null);
  const [lastOutcomeInfo, setLastOutcomeInfo] = useState<string | null>(null);

  // Genuine SSE live run state
  const [liveRunId, setLiveRunId] = useState<string | null>(null);
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [liveRunState, setLiveRunState] = useState<AgentRunState | null>(null);
  const [liveContextWarning, setLiveContextWarning] = useState<string | null>(null);
  const [liveUsage, setLiveUsage] = useState<ProviderUsageMetadata | null>(null);
  const [streamConnState, setStreamConnState] = useState<SseConnectionState>('closed');
  const [liveSteps, setLiveSteps] = useState<
    Array<{ id: string; step: string; status: string; detail?: string }>
  >([]);
  const [liveAiOutput, setLiveAiOutput] = useState('');
  const [liveModifiedFiles, setLiveModifiedFiles] = useState<string[]>([]);
  const [liveTerminalOutput, setLiveTerminalOutput] = useState('');
  const [cancellingRun, setCancellingRun] = useState(false);
  const streamAbortRef = useRef<AbortController | null>(null);

  // Phase 6 Multi-Chat & Continuation state
  const [showChatsSidebar, setShowChatsSidebar] = useState(false);
  const [sessionHealth, setSessionHealth] = useState<SessionContextHealth | null>(null);
  const [continuingSession, setContinuingSession] = useState(false);
  const [summarizingSession, setSummarizingSession] = useState(false);
  const [continuationNotice, setContinuationNotice] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    if (!project) return;
    try {
      const [
        sessRes,
        aprRes,
        stagedRes,
        taskRes,
        termRes,
        runsRes,
        provRes,
        ctxRes,
        modeRes,
        discRes,
      ] = await Promise.all([
        apiRequest<{ sessions: AiSessionRecord[] }>(`/api/projects/${project.id}/sessions`),
        apiRequest<{ approvals: ApprovalRecord[] }>(`/api/projects/${project.id}/approvals`),
        apiRequest<{ changes: StagedChangeRecord[] }>(
          `/api/projects/${project.id}/staged-changes?status=pending`,
        ),
        apiRequest<{ tasks: TaskRecord[] }>(`/api/projects/${project.id}/tasks`),
        apiRequest<{ logs: TerminalLogRecord[] }>(`/api/projects/${project.id}/terminal/logs`),
        apiRequest<{ runs: AgentRunRecord[] }>(`/api/projects/${project.id}/agent/runs?limit=8`),
        apiRequest<{ providers: ProviderDescriptor[] }>('/api/providers'),
        apiRequest<{ context: RetrievedContextPreview }>(
          `/api/projects/${project.id}/memory/retrieve`,
          {
            method: 'POST',
            body: { query: '' },
          },
        ),
        apiRequest<{ executionPolicy: ExecutionPolicy }>('/api/settings/execution-mode'),
        apiRequest<{ disclosure: TransmissionDisclosure }>(
          `/api/projects/${project.id}/agent/disclosure`,
          {
            method: 'POST',
            body: { prompt: '', provider, selectedFiles: selectedFilesFromWorkspace },
          },
        ),
      ]);
      setSessions(sessRes.sessions);
      setApprovals(aprRes.approvals);
      setStagedChanges(stagedRes.changes);
      setTasks(taskRes.tasks);
      setTerminalLogs(termRes.logs.slice(0, 6));
      setRecentRuns(runsRes.runs || []);
      setProviders(provRes.providers || []);
      setContextPreview(ctxRes.context);
      setExecutionPolicy(modeRes.executionPolicy);
      setDisclosure(discRes.disclosure);

      const chosenId =
        activeSessionId && sessRes.sessions.some((s) => s.id === activeSessionId)
          ? activeSessionId
          : project.activeSessionId || sessRes.sessions[0]?.id || '';
      setActiveSessionId(chosenId);

      if (chosenId) {
        const [msgRes, healthRes] = await Promise.all([
          apiRequest<{ messages: SessionMessageRecord[] }>(
            `/api/projects/${project.id}/sessions/${chosenId}/messages?limit=100`,
          ),
          apiRequest<{ health: SessionContextHealth }>(
            `/api/projects/${project.id}/sessions/${chosenId}/health`,
          ).catch(() => ({ health: null })),
        ]);
        setMessages(msgRes.messages);
        setSessionHealth(healthRes.health);
      } else {
        setMessages([]);
        setSessionHealth(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assistant state');
    }
  }, [project, activeSessionId, provider, selectedFilesFromWorkspace]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Listen for live inbound VS Code commands (Explain/Fix/Send Selection/Continue Task)
  useEffect(() => {
    if (!project) return;
    const ctrl = new AbortController();
    void streamSseEndpoint({
      url: `/api/projects/${project.id}/workspace/events`,
      signal: ctrl.signal,
      onEvent: (evt) => {
        if (evt.event === 'vscode_command' && evt.data['action']) {
          const action = evt.data['action'] as VSCodeInboundAction;
          if (
            action.command === 'explain_selection' ||
            action.command === 'fix_selection' ||
            action.command === 'send_selection_to_ai'
          ) {
            const verb =
              action.command === 'explain_selection'
                ? 'Explain this selected code'
                : action.command === 'fix_selection'
                  ? 'Fix issues in this selected code'
                  : 'Work on this selected code';
            const header = `${verb} from ${action.filePath || 'VS Code'}${
              action.startLine ? ` (lines ${action.startLine}-${action.endLine ?? action.startLine})` : ''
            }:`;
            const diagBlock = action.diagnosticsSummary
              ? `\n\nVS Code Diagnostics:\n${action.diagnosticsSummary}`
              : '';
            setPrompt(`${header}\n\n\`\`\`\n${action.selectionText || ''}\n\`\`\`${diagBlock}`);
            setLastOutcomeInfo(`Received selection from VS Code (${action.command}).`);
          } else if (action.command === 'continue_current_task') {
            setPrompt(`Continue current workspace task: ${action.summary}`);
            setLastOutcomeInfo(`Loaded current task from VS Code.`);
          }
        }
      },
    }).catch(() => {});

    return () => {
      ctrl.abort();
    };
  }, [project]);

  const handleToggleExecutionMode = async (targetMode: 'local' | 'cloud_ai') => {
    setError(null);
    setStructuredError(null);
    setUpdatingMode(true);
    try {
      const res = await apiRequest<{ executionPolicy: ExecutionPolicy }>(
        '/api/settings/execution-mode',
        {
          method: 'PUT',
          body: {
            executionMode: targetMode,
            cloudAiAuthorized: targetMode === 'cloud_ai',
            authorizedProvider: targetMode === 'cloud_ai' ? 'any' : null,
          },
        },
      );
      setExecutionPolicy(res.executionPolicy);
      await loadWorkspaceData();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update execution mode');
    } finally {
      setUpdatingMode(false);
    }
  };

  const handleSelectSession = async (sessionId: string) => {
    setActiveSessionId(sessionId);
    setContinuationNotice(null);
    if (!project) return;
    try {
      const [msgRes, healthRes] = await Promise.all([
        apiRequest<{ messages: SessionMessageRecord[] }>(
          `/api/projects/${project.id}/sessions/${sessionId}/messages?limit=100`,
        ),
        apiRequest<{ health: SessionContextHealth }>(
          `/api/projects/${project.id}/sessions/${sessionId}/health`,
        ).catch(() => ({ health: null })),
      ]);
      setMessages(msgRes.messages);
      setSessionHealth(healthRes.health);
    } catch {
      // ignore
    }
  };

  const handleSummarizeActiveSession = async () => {
    if (!project || !activeSessionId) return;
    setSummarizingSession(true);
    setError(null);
    setContinuationNotice(null);
    try {
      const res = await apiRequest<{ summary: ConversationSummaryRecord }>(
        `/api/projects/${project.id}/sessions/${activeSessionId}/summarize`,
        { method: 'POST', body: {} },
      );
      setContinuationNotice(
        `Saved structured summary: "${res.summary.objective}" (${res.summary.relatedFiles.length} related file(s), ${res.summary.pendingTasks.length} pending task(s)).`,
      );
      await loadWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to summarize conversation');
    } finally {
      setSummarizingSession(false);
    }
  };

  const handleContinueInNewSession = async () => {
    if (!project || !activeSessionId) return;
    setContinuingSession(true);
    setError(null);
    setContinuationNotice(null);
    try {
      const res = await apiRequest<{
        session: AiSessionRecord;
        summary: ConversationSummaryRecord;
        disclaimer: string;
      }>(`/api/projects/${project.id}/sessions/${activeSessionId}/continue`, {
        method: 'POST',
        body: { provider },
      });
      setActiveSessionId(res.session.id);
      setContinuationNotice(
        `Continued in "${res.session.title}" with local SQLite project memory and structured handoff. ${res.disclaimer}`,
      );
      await loadWorkspaceData();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to continue conversation');
    } finally {
      setContinuingSession(false);
    }
  };

  const executePrompt = async (promptText: string) => {
    if (!project || !promptText.trim()) return;
    setLastSubmittedPrompt(promptText.trim());
    setError(null);
    setStructuredError(null);
    setLastOutcomeInfo(null);
    setLiveContextWarning(null);
    setLiveUsage(null);
    setLiveRunState('queued');
    setRunning(true);
    setCancellingRun(false);
    setLiveSteps([]);
    setLiveAiOutput('');
    setLiveModifiedFiles([]);
    setLiveTerminalOutput('');

    streamAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    streamAbortRef.current = abortCtrl;

    try {
      const started = await apiRequest<{
        runId: string;
        sessionId: string;
        streamUrl: string;
        scopedStreamUrl?: string;
      }>(`/api/projects/${project.id}/agent/runs`, {
        method: 'POST',
        body: {
          sessionId: activeSessionId || undefined,
          prompt: promptText.trim(),
          provider,
          applyChanges,
          stageChanges,
          selectedFiles: selectedFilesFromWorkspace,
          runVerification,
        },
      });

      setLiveRunId(started.runId);
      setLiveSessionId(started.sessionId);
      setActiveSessionId(started.sessionId);

      await streamSseEndpoint({
        url: started.scopedStreamUrl || started.streamUrl,
        signal: abortCtrl.signal,
        terminalEvents: ['done', 'cancelled', 'error'],
        onConnectionStateChange: (state) => setStreamConnState(state),
        onEvent: (evt) => {
          if (evt.event === 'session') {
            if (typeof evt.data['sessionId'] === 'string') {
              setLiveSessionId(evt.data['sessionId']);
            }
          } else if (evt.event === 'status') {
            const st = evt.data['state'];
            if (typeof st === 'string') {
              setLiveRunState(st as AgentRunState);
            }
          } else if (evt.event === 'context_warning') {
            if (typeof evt.data['warning'] === 'string') {
              setLiveContextWarning(evt.data['warning']);
            }
          } else if (evt.event === 'usage') {
            if (evt.data['usage'] && typeof evt.data['usage'] === 'object') {
              setLiveUsage(evt.data['usage'] as ProviderUsageMetadata);
            }
          } else if (evt.event === 'step') {
            const phase = String(evt.data['phase'] || evt.data['step'] || 'step');
            const detail =
              typeof evt.data['step'] === 'string'
                ? evt.data['step']
                : typeof evt.data['detail'] === 'string'
                  ? evt.data['detail']
                  : '';
            const status =
              typeof evt.data['status'] === 'string' ? evt.data['status'] : 'completed';
            setLiveSteps((prev) => [
              ...prev,
              { id: `${prev.length}-${phase}`, step: phase, status, detail },
            ]);
          } else if (evt.event === 'ai_chunk') {
            const delta =
              typeof evt.data['delta'] === 'string'
                ? evt.data['delta']
                : typeof evt.data['chunk'] === 'string'
                  ? evt.data['chunk']
                  : '';
            if (delta) {
              setLiveAiOutput((prev) => (prev.length < 32000 ? prev + delta : prev));
            }
          } else if (evt.event === 'file_modified') {
            const filePath = typeof evt.data['path'] === 'string' ? evt.data['path'] : '';
            if (filePath) {
              setLiveModifiedFiles((prev) =>
                prev.includes(filePath) ? prev : [...prev, filePath],
              );
            }
          } else if (evt.event === 'file_staged') {
            const staged = evt.data['staged'] as StagedChangeRecord | undefined;
            if (staged?.path) {
              setLiveModifiedFiles((prev) =>
                prev.includes(`${staged.path} (staged)`)
                  ? prev
                  : [...prev, `${staged.path} (staged)`],
              );
            }
          } else if (evt.event === 'terminal_output') {
            const chunk = typeof evt.data['chunk'] === 'string' ? evt.data['chunk'] : '';
            if (chunk) {
              setLiveTerminalOutput((prev) => (prev.length < 32000 ? prev + chunk : prev));
            }
          } else if (evt.event === 'terminal_exit') {
            const code = evt.data['exitCode'];
            const dur = evt.data['durationMs'];
            setLiveTerminalOutput(
              (prev) =>
                `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}[Verification exited with code ${code ?? 'n/a'} in ${dur ?? 0}ms]\n`,
            );
          } else if (evt.event === 'error') {
            const se = evt.data['structuredError'] as StructuredProviderError | undefined;
            const message =
              se?.message ||
              (typeof evt.data['message'] === 'string'
                ? evt.data['message']
                : 'AI coding run failed.');
            setError(message);
            setStructuredError(se || null);
            setLiveRunState(se?.code === 'LOCAL_MODE_BLOCKED' ? 'waiting_for_authorization' : 'failed');
          } else if (evt.event === 'cancelled') {
            setLiveRunState('cancelled');
            setLastOutcomeInfo('Run cancelled by user. Partial state preserved in session history.');
          } else if (evt.event === 'done') {
            const outcome = evt.data['outcome'] as
              | {
                  runState?: AgentRunState;
                  appliedFiles?: string[];
                  stagedChanges?: StagedChangeRecord[];
                  verified?: boolean;
                  createdTasks?: TaskRecord[];
                }
              | undefined;
            setPrompt('');
            if (outcome) {
              setLiveRunState(outcome.runState || 'completed');
              setLastOutcomeInfo(
                `Created ${outcome.createdTasks?.length ?? 0} task(s), ${
                  outcome.stagedChanges?.length ?? 0
                } staged for diff review, ${outcome.appliedFiles?.length ?? 0} applied, verified: ${
                  outcome.verified ? 'Yes (tests passed)' : 'Pending review/tests'
                }.`,
              );
            }
          }
        },
      });

      await loadWorkspaceData();
      onRefreshDashboard();
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'AI coding turn failed');
        setLiveRunState('failed');
      }
    } finally {
      setRunning(false);
      setCancellingRun(false);
    }
  };

  const handleRunAgent = async (e: FormEvent) => {
    e.preventDefault();
    await executePrompt(prompt);
  };

  const handleCancelRun = async () => {
    if (!liveRunId || !project) return;
    setCancellingRun(true);
    try {
      await apiRequest(`/api/projects/${project.id}/agent/runs/${liveRunId}/cancel`, {
        method: 'POST',
      });
    } catch {
      // ignore cancel errors if already ended
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approved' | 'rejected') => {
    setError(null);
    try {
      await apiRequest(`/api/approvals/${id}/resolve`, {
        method: 'POST',
        body: { decision },
      });
      await loadWorkspaceData();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    }
  };

  const handleResolveStagedChange = async (
    changeId: string,
    action: 'accept' | 'reject',
  ) => {
    if (!project) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/staged-changes/${changeId}/${action}`, {
        method: 'POST',
        body: {},
      });
      setLastOutcomeInfo(
        action === 'accept'
          ? 'Applied staged edit with automatic backup and synced VS Code.'
          : 'Rejected staged AI edit.',
      );
      await loadWorkspaceData();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} staged change`);
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select or create a local workspace in My Projects first.
      </div>
    );
  }

  const activeProvider = providers.find((p) => p.id === provider) || null;
  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const failedLogs = terminalLogs.filter((l) => l.status === 'failed');
  const contextTokens = disclosure?.estimatedTokens ?? contextPreview?.estimatedTokens ?? 0;
  const contextLimit = disclosure?.contextLimit ?? activeProvider?.maxContextTokens ?? 64000;
  const contextPercent = Math.min(100, Math.round((contextTokens / Math.max(1, contextLimit)) * 100));

  const parentSession = activeSession?.parentSessionId
    ? sessions.find((s) => s.id === activeSession.parentSessionId) || null
    : null;

  return (
    <div className="space-y-4">
      {showChatsSidebar && (
        <div className="bg-[#0B0F17]/60 border border-slate-800/80 rounded-xl p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <MessageSquare className="w-3.5 h-3.5 text-[#3B82F6]" />
              <span>Multi-Chat Workspace Switcher ({project.name})</span>
            </div>
            <button
              type="button"
              onClick={() => setShowChatsSidebar(false)}
              className="text-[11px] text-slate-400 hover:text-white px-2 py-0.5 rounded bg-slate-800/70"
            >
              Hide Sidebar
            </button>
          </div>
          <MultiChatSidebar
            projectId={project.id}
            activeSessionId={activeSessionId}
            defaultProvider={provider}
            compact
            onSelectSession={(sess) => {
              void handleSelectSession(sess.id);
            }}
            onSessionsChanged={(next) => {
              setSessions(next);
            }}
          />
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Main Autonomous Coding Console */}
        <div className="xl:col-span-8 flex flex-col gap-6">
          {/* Project Context, Provider Status & Session Bar */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="space-y-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <BrainCircuit className="w-4 h-4 text-[#3B82F6] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    Project Context Loaded: {project.name}
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {contextPreview
                      ? `${contextPreview.matchedFiles.length} workspace files matched · ${contextPreview.activeTasks.length} active tasks · local SQLite project memory`
                      : 'Loading SQLite project memory...'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowChatsSidebar((prev) => !prev)}
                  aria-expanded={showChatsSidebar}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                    showChatsSidebar
                      ? 'bg-[#1B2538] border-[#3B82F6]/60 text-white'
                      : 'bg-[#0B0F17] border-slate-700/80 text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <PanelLeft className="w-3.5 h-3.5 text-[#3B82F6]" />
                  <span>Chats ({sessions.length})</span>
                </button>

                <label htmlFor="assistant-session" className="sr-only">
                  Active AI Session
                </label>
                <select
                  id="assistant-session"
                  value={activeSessionId}
                  onChange={(e) => void handleSelectSession(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6] max-w-[260px]"
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.pinned ? '★ ' : ''}
                      {s.title}
                    </option>
                  ))}
                </select>

                <label htmlFor="assistant-provider" className="sr-only">
                  AI Coding Provider
                </label>
                <select
                  id="assistant-provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as AiProviderId)}
                  className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
                >
                  <option value="gemini">Google Gemini (Built-in Engine)</option>
                  <option value="openai_codex">OpenAI Codex CLI (ChatGPT OAuth)</option>
                  <option value="openai_api">OpenAI API (Server API Key)</option>
                </select>
              </div>
            </div>

            {/* Active Provider & Context Budget Bar */}
            {activeProvider && (
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl grid grid-cols-1 md:grid-cols-12 gap-3 items-center text-xs">
                <div className="md:col-span-7 flex items-start gap-2.5 min-w-0">
                  <Cpu className="w-4 h-4 text-[#3B82F6] mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{activeProvider.name}</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {activeProvider.model}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          activeProvider.operational ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        · {activeProvider.statusLabel}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                      {activeProvider.authMethodLabel}
                      {activeSession?.providerThreadId ? ' · Provider thread active' : ''}
                    </div>
                  </div>
                </div>

                <div className="md:col-span-5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span className="whitespace-nowrap">Context Budget</span>
                    <span
                      className={`whitespace-nowrap ${
                        contextPercent >= 75 ? 'text-amber-400' : 'text-slate-300'
                      }`}
                    >
                      ~{contextTokens.toLocaleString()} / {Math.round(contextLimit / 1000)}k ({contextPercent}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        contextPercent >= 85
                          ? 'bg-rose-500'
                          : contextPercent >= 70
                            ? 'bg-amber-400'
                            : 'bg-[#3B82F6]'
                      }`}
                      style={{ width: `${Math.max(4, contextPercent)}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Phase 6: Conversation Continuation & Context Handoff Controls */}
            {activeSession && (
              <div className="p-3 bg-[#0B0F17] border border-slate-800/90 rounded-xl space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <GitBranch className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                    <span className="font-medium text-slate-200">
                      Session Context &amp; Continuation
                    </span>
                    {sessionHealth && (
                      <span
                        className={`font-mono text-[11px] ${
                          sessionHealth.approachingLimit ? 'text-amber-400' : 'text-slate-400'
                        }`}
                      >
                        · {sessionHealth.messageCount} msgs (~{sessionHealth.estimatedTokens.toLocaleString()} tok · {sessionHealth.usagePercent}%)
                      </span>
                    )}
                    {activeSession.parentSessionId && (
                      <button
                        type="button"
                        onClick={() => void handleSelectSession(activeSession.parentSessionId!)}
                        className="text-[11px] text-[#60A5FA] hover:text-blue-300 underline underline-offset-2"
                      >
                        Continued from: {parentSession?.title || activeSession.parentSessionId}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={summarizingSession || running}
                      onClick={() => void handleSummarizeActiveSession()}
                      className="px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-md flex items-center gap-1 whitespace-nowrap"
                    >
                      <FileText className="w-3 h-3" />
                      <span>{summarizingSession ? 'Summarizing...' : 'Summarize Chat'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={continuingSession || running}
                      onClick={() => void handleContinueInNewSession()}
                      className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-md flex items-center gap-1 whitespace-nowrap"
                    >
                      <span>{continuingSession ? 'Continuing...' : 'Continue in New Session'}</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-slate-400 leading-relaxed">
                  {sessionHealth?.approachingLimit
                    ? 'Conversation is approaching context limits. Generate a structured summary and continue in a linked session to keep prompts compact. '
                    : ''}
                  {sessionHealth?.limitDisclaimer ||
                    'Continuing in a new session preserves local project memory and structured context handoff; it does not reset external Codex or API usage limits.'}
                </div>

                {continuationNotice && (
                  <div className="p-2 text-[11px] text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
                    {continuationNotice}
                  </div>
                )}
              </div>
            )}

            {/* Context Warning Banner (Trimming / Near Limit / Thread Fallback) */}
            {(liveContextWarning || disclosure?.contextWarning) && (
              <div className="p-3 bg-amber-950/25 border border-amber-800/50 rounded-xl flex items-start gap-2 text-xs text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                <div className="leading-relaxed">
                  {liveContextWarning || disclosure?.contextWarning}
                </div>
              </div>
            )}

          {/* Strict Local-First Policy & Data Transmission Disclosure */}
          {executionPolicy && (
            <div
              className={`p-3.5 rounded-xl border text-xs ${
                executionPolicy.executionMode === 'local'
                  ? 'bg-emerald-950/20 border-emerald-800/50 text-emerald-200'
                  : 'bg-amber-950/20 border-amber-800/50 text-amber-200'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  {executionPolicy.executionMode === 'local' ? (
                    <Lock className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {executionPolicy.executionMode === 'local'
                        ? 'LOCAL MODE Active — External AI Code Transmission Blocked'
                        : 'CLOUD AI MODE Authorized — External Provider Disclosure'}
                    </div>
                    <p className="mt-0.5 text-[11px] opacity-85 leading-relaxed">
                      {disclosure
                        ? `${disclosure.policyNote} Destination: ${disclosure.destinationHost}. Files in context: ${
                            disclosure.filesIncluded.map((f) => f.path).join(', ') || 'none'
                          } (~${disclosure.estimatedTokens} tokens; ${disclosure.excludedSecretFilesCount ?? 0} secret file(s) excluded).`
                        : 'Project files remain on your computer and are never uploaded to SmartCode servers.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={updatingMode}
                  onClick={() =>
                    void handleToggleExecutionMode(
                      executionPolicy.executionMode === 'local' ? 'cloud_ai' : 'local',
                    )
                  }
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    executionPolicy.executionMode === 'local'
                      ? 'bg-[#2563EB] hover:bg-[#3B82F6] text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                  }`}
                >
                  {updatingMode
                    ? 'Updating...'
                    : executionPolicy.executionMode === 'local'
                      ? 'Authorize Cloud AI Mode'
                      : 'Switch to Local Mode'}
                </button>
              </div>
            </div>
          )}

          {/* Multi-file focus banner if sent from Workspace Explorer */}
          {selectedFilesFromWorkspace.length > 0 && (
            <div className="px-3 py-2 bg-[#0B0F17] border border-[#2563EB]/50 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-slate-200 min-w-0">
                <FileCode2 className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                <span className="truncate font-mono">
                  Focused files ({selectedFilesFromWorkspace.length}):{' '}
                  {selectedFilesFromWorkspace.join(', ')}
                </span>
              </div>
              {onClearSelectedFiles && (
                <button
                  type="button"
                  onClick={onClearSelectedFiles}
                  className="text-[11px] text-slate-400 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>
          )}

          {/* Prompt Composer */}
          <form onSubmit={handleRunAgent} className="space-y-3">
            <label htmlFor="agent-prompt-input" className="sr-only">
              Describe a software feature, bug fix, or GitHub issue
            </label>
            <textarea
              id="agent-prompt-input"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder='Describe what to build, debug, or refactor — e.g. "Add EUR and GBP support to src/formatter.mjs using Intl.NumberFormat and add unit tests in tests/invoice.test.mjs."'
              className="w-full p-3.5 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-xl text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6] resize-y"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyChanges}
                    onChange={(e) => setApplyChanges(e.target.checked)}
                    className="rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6]"
                  />
                  <span>Generate file edits</span>
                </label>
                {applyChanges && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={stageChanges}
                      onChange={(e) => setStageChanges(e.target.checked)}
                      className="rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6]"
                    />
                    <span>Inspect diffs before applying</span>
                  </label>
                )}
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runVerification}
                    onChange={(e) => setRunVerification(e.target.checked)}
                    className="rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6]"
                  />
                  <span>Run tests to verify</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                {running && liveRunId && (
                  <button
                    type="button"
                    disabled={cancellingRun}
                    onClick={() => void handleCancelRun()}
                    className="px-3.5 py-2 text-xs font-medium text-rose-200 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/70 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>{cancellingRun ? 'Cancelling...' : 'Cancel Run'}</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={running || !prompt.trim()}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{running ? 'Streaming Execution...' : 'Run Autonomous Agent'}</span>
                </button>
              </div>
            </div>
          </form>

          {/* Real-Time SSE Execution Progress Panel */}
          {(running || liveSteps.length > 0 || liveAiOutput || liveTerminalOutput || liveRunState) && (
            <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-xl space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-medium text-white">
                  <Activity
                    className={`w-3.5 h-3.5 ${running ? 'text-[#3B82F6] animate-pulse' : 'text-emerald-400'}`}
                  />
                  <span>Live Agent Stream (SSE)</span>
                  {liveRunState && (
                    <span className={`font-mono text-[11px] ${runStateTone(liveRunState)}`}>
                      · {RUN_STATE_LABELS[liveRunState]}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                  {liveRunId && <span>run: {liveRunId}</span>}
                  {liveSessionId && <span>session: {liveSessionId}</span>}
                  {liveUsage && (
                    <span className="text-slate-300">
                      {liveUsage.totalTokens ? `${liveUsage.totalTokens} tok` : ''} ({liveUsage.durationMs}ms)
                    </span>
                  )}
                  <span
                    className={
                      streamConnState === 'connected'
                        ? 'text-emerald-400'
                        : streamConnState === 'reconnecting'
                          ? 'text-amber-400'
                          : 'text-slate-500'
                    }
                  >
                    {streamConnState}
                  </span>
                </div>
              </div>

              {liveSteps.length > 0 && (
                <div className="space-y-1.5">
                  {liveSteps.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-start justify-between gap-2 text-xs px-2.5 py-1.5 bg-[#111827] rounded-lg"
                    >
                      <div className="min-w-0">
                        <span className="text-slate-200 font-medium">{s.step}</span>
                        {s.detail && <span className="text-slate-400 ml-2">{s.detail}</span>}
                      </div>
                      <span
                        className={`font-mono text-[11px] shrink-0 ${
                          s.status === 'completed'
                            ? 'text-emerald-400'
                            : s.status === 'failed'
                              ? 'text-rose-400'
                              : s.status === 'running'
                                ? 'text-[#60A5FA]'
                                : 'text-slate-500'
                        }`}
                      >
                        {s.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {liveModifiedFiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                  <FileCode2 className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                  <span className="text-slate-400">Files touched:</span>
                  <span className="font-mono text-emerald-300">{liveModifiedFiles.join(', ')}</span>
                </div>
              )}

              {liveAiOutput && (
                <div>
                  <div className="text-[11px] text-slate-500 mb-1">Provider Output Stream</div>
                  <pre className="p-2.5 text-[11px] font-mono bg-[#111827] border border-slate-800/80 rounded-lg text-slate-300 whitespace-pre-wrap overflow-x-auto max-h-40">
                    {liveAiOutput}
                  </pre>
                </div>
              )}

              {liveTerminalOutput && (
                <div>
                  <div className="text-[11px] text-slate-500 mb-1">Live Verification Terminal Output</div>
                  <pre className="p-2.5 text-[11px] font-mono bg-[#111827] border border-slate-800/80 rounded-lg text-slate-200 whitespace-pre-wrap overflow-x-auto max-h-40">
                    {liveTerminalOutput}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* Structured Provider Error & Recovery Steps */}
          {error && (
            <div
              role="alert"
              className="p-3.5 text-xs text-rose-200 bg-rose-950/40 border border-rose-800/60 rounded-xl space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-rose-300">
                  {structuredError ? `[${structuredError.code}] ` : ''}
                  {error}
                </div>
                {lastSubmittedPrompt && !running && (
                  <button
                    type="button"
                    onClick={() => void executePrompt(lastSubmittedPrompt)}
                    className="px-2.5 py-1 text-[11px] font-medium text-white bg-rose-800/80 hover:bg-rose-700 rounded-md flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
              {structuredError && structuredError.recoverySteps.length > 0 && (
                <div className="pt-1.5 border-t border-rose-800/40 space-y-1 text-[11px] text-rose-200/90">
                  <div className="font-medium text-rose-300">Recovery Steps:</div>
                  {structuredError.recoverySteps.map((step, i) => (
                    <div key={i} className="font-mono">
                      {i + 1}. {step}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {lastOutcomeInfo && (
            <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
              {lastOutcomeInfo}
            </div>
          )}
        </section>

        {/* Staged AI Changes Review (Inspect Before Accept) */}
        {stagedChanges.length > 0 && (
          <section className="bg-[#111827] border border-[#2563EB]/50 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Staged AI Changes — Inspect Before Applying
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Review proposed diffs before writing to disk with automatic backup and syncing to VS Code.
                </p>
              </div>
              <span className="text-xs font-mono text-[#60A5FA]">
                {stagedChanges.length} pending
              </span>
            </div>
            <div className="divide-y divide-slate-800/70">
              {stagedChanges.map((item) => (
                <div key={item.id} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs text-white">
                        [{item.action.toUpperCase()}] {item.path}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">{item.reason}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleResolveStagedChange(item.id, 'accept')}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-md flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Accept & Sync VS Code</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveStagedChange(item.id, 'reject')}
                        className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md flex items-center gap-1"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                  <div className="bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 font-mono text-[11px] max-h-44 overflow-auto space-y-0.5">
                    {item.diff.slice(0, 60).map((line, idx) => (
                      <div
                        key={idx}
                        className={`px-1.5 whitespace-pre ${
                          line.type === 'added'
                            ? 'bg-emerald-950/50 text-emerald-300'
                            : line.type === 'removed'
                              ? 'bg-rose-950/50 text-rose-300'
                              : 'text-slate-500'
                        }`}
                      >
                        {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}{' '}
                        {line.content}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Session Transcript */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Session Activity Transcript</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {messages.length} message{messages.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="divide-y divide-slate-800/70 max-h-[460px] overflow-y-auto">
            {messages.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No turns recorded in this session yet. Submit a requirement above to analyze the
                codebase, plan tasks, stage verified file proposals, and run tests.
              </div>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className="p-5">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span className="font-semibold text-slate-200 capitalize">
                      {msg.role === 'user' ? 'Developer Requirement' : 'SmartCode Agent'}
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatRelativeTime(msg.createdAt)}
                    </span>
                  </div>
                  <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {msg.content}
                  </div>
                  {msg.metadata &&
                    Array.isArray(msg.metadata['appliedFiles']) &&
                    (msg.metadata['appliedFiles'] as string[]).length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-slate-800/60 flex items-center gap-2 text-xs text-slate-400">
                        <FileCode2 className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                        <span className="font-mono">
                          {(msg.metadata['appliedFiles'] as string[]).join(', ')}
                        </span>
                      </div>
                    )}
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Right Operational Column: Persisted AI Runs, Approvals, Task Progress, Terminal */}
      <div className="xl:col-span-4 space-y-6">
        {/* Persisted AI Runs (SQLite) */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Persisted AI Runs</h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {recentRuns.length} tracked
            </span>
          </div>
          <div className="divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
            {recentRuns.length === 0 ? (
              <div className="p-4 text-xs text-slate-400">
                No AI coding runs persisted for this project yet.
              </div>
            ) : (
              recentRuns.map((run) => (
                <div key={run.id} className="px-4 py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-200 font-medium truncate">{run.prompt}</span>
                    <span className={`font-mono text-[11px] shrink-0 ${runStateTone(run.state)}`}>
                      {RUN_STATE_LABELS[run.state]}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono flex flex-wrap items-center gap-1.5">
                    <span>{run.provider}</span>
                    <span>·</span>
                    <span>{run.model}</span>
                    <span>·</span>
                    <span>{formatRelativeTime(run.startedAt)}</span>
                  </div>
                  {run.errorCode && (
                    <div className="text-[11px] text-rose-300 font-mono truncate">
                      {run.errorCode}: {run.errorMessage}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* Approval Requests */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-white">Approval Requests</h2>
            </div>
            <span className="text-xs font-mono tabular-nums text-amber-400">
              {pendingApprovals.length} pending
            </span>
          </div>

          <div className="divide-y divide-slate-800/70">
            {pendingApprovals.length === 0 ? (
              <div className="p-5 text-xs text-slate-400">
                No actions waiting for approval. Destructive commands, file deletions, Git pushes,
                and Pull Requests appear here before execution.
              </div>
            ) : (
              pendingApprovals.map((apr) => (
                <div key={apr.id} className="p-4 space-y-2.5">
                  <div>
                    <div className="text-xs font-semibold text-white">{apr.title}</div>
                    <p className="text-xs text-slate-400 mt-0.5">{apr.description}</p>
                    <div className="mt-1 text-[11px] text-amber-400 capitalize">
                      {apr.riskLevel} risk · {apr.actionType.replace('_', ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleResolveApproval(apr.id, 'approved')}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-md transition-colors flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResolveApproval(apr.id, 'rejected')}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Task Progress */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Task Progress</h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {tasks.filter((t) => t.status === 'completed').length}/{tasks.length} verified
            </span>
          </div>
          <div className="divide-y divide-slate-800/70 max-h-60 overflow-y-auto">
            {tasks.slice(0, 6).map((task) => (
              <div key={task.id} className="px-4 py-3">
                <div className="text-xs font-medium text-slate-200">{task.title}</div>
                <div className="mt-0.5 text-[11px] text-slate-400 capitalize">
                  <span
                    className={
                      task.status === 'completed'
                        ? 'text-emerald-400'
                        : task.status === 'failed' || task.status === 'cancelled'
                          ? 'text-rose-400'
                          : task.status === 'waiting_for_review'
                            ? 'text-amber-400'
                            : 'text-slate-400'
                    }
                  >
                    {task.status.replace(/_/g, ' ')}
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>{task.priority} priority</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Terminal & Error Reports */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-slate-400" />
              <h2 className="text-sm font-semibold text-white">Recent Terminal & Errors</h2>
            </div>
            {failedLogs.length > 0 && (
              <span className="text-xs text-rose-400 font-mono tabular-nums">
                {failedLogs.length} failed
              </span>
            )}
          </div>
          <div className="divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
            {terminalLogs.length === 0 ? (
              <div className="p-4 text-xs text-slate-400">No terminal runs recorded yet.</div>
            ) : (
              terminalLogs.map((log) => (
                <div key={log.id} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-xs text-slate-200 truncate">{log.command}</code>
                    <span
                      className={`text-[11px] font-mono shrink-0 ${
                        log.status === 'completed'
                          ? 'text-emerald-400'
                          : log.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {log.status}
                    </span>
                  </div>
                  {log.stderr && (
                    <div className="mt-1 flex items-start gap-1.5 text-[11px] text-rose-300 font-mono truncate">
                      <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
                      <span className="truncate">{log.stderr}</span>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
    </div>
  );
}
