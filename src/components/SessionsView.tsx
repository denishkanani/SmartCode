import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  FileCode2,
  GitBranch,
  Pause,
  Play,
  Save,
  Sparkles,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import { MultiChatSidebar } from './MultiChatSidebar';
import type {
  AiSessionRecord,
  ConversationSummaryRecord,
  NavSection,
  ProjectRecord,
  SessionContextHealth,
  SessionMessageRecord,
} from '../types/smartcode';

interface SessionsViewProps {
  project: ProjectRecord | null;
  onNavigate: (section: NavSection) => void;
  onRefreshDashboard: () => void;
}

export function SessionsView({ project, onNavigate, onRefreshDashboard }: SessionsViewProps) {
  const [sessions, setSessions] = useState<AiSessionRecord[]>([]);
  const [selected, setSelected] = useState<AiSessionRecord | null>(null);
  const [messages, setMessages] = useState<SessionMessageRecord[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [msgLimit, setMsgLimit] = useState(40);
  const [health, setHealth] = useState<SessionContextHealth | null>(null);
  const [summaries, setSummaries] = useState<ConversationSummaryRecord[]>([]);
  const [summaryDraft, setSummaryDraft] = useState('');

  const [savingSummary, setSavingSummary] = useState(false);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSelectedDetails = useCallback(
    async (session: AiSessionRecord | null) => {
      if (!project || !session) {
        setMessages([]);
        setTotalMessages(0);
        setHealth(null);
        setSummaries([]);
        return;
      }
      setSummaryDraft(session.summary || '');
      try {
        const [msgRes, healthRes, sumRes] = await Promise.all([
          apiRequest<{ messages: SessionMessageRecord[]; total: number }>(
            `/api/projects/${project.id}/sessions/${session.id}/messages?limit=${msgLimit}&offset=0`,
          ),
          apiRequest<{ health: SessionContextHealth }>(
            `/api/projects/${project.id}/sessions/${session.id}/health`,
          ),
          apiRequest<{ summaries: ConversationSummaryRecord[] }>(
            `/api/projects/${project.id}/sessions/${session.id}/summaries`,
          ),
        ]);
        setMessages(msgRes.messages || []);
        setTotalMessages(msgRes.total ?? msgRes.messages.length);
        setHealth(healthRes.health || null);
        setSummaries(sumRes.summaries || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load session details');
      }
    },
    [project, msgLimit],
  );

  useEffect(() => {
    void loadSelectedDetails(selected);
  }, [selected, loadSelectedDetails]);

  const handleSessionsChanged = useCallback(
    (nextList: AiSessionRecord[]) => {
      setSessions(nextList);
      setSelected((prev) => {
        if (prev && nextList.some((s) => s.id === prev.id)) {
          return nextList.find((s) => s.id === prev.id) || prev;
        }
        return nextList[0] || null;
      });
    },
    [],
  );

  const handleSaveSummary = async () => {
    if (!selected) return;
    setSavingSummary(true);
    setError(null);
    try {
      const res = await apiRequest<{ session: AiSessionRecord }>(`/api/sessions/${selected.id}`, {
        method: 'PATCH',
        body: { summary: summaryDraft },
      });
      setSelected(res.session);
      setNotice('Saved session handoff summary to SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save summary');
    } finally {
      setSavingSummary(false);
    }
  };

  const handleGenerateStructuredSummary = async () => {
    if (!project || !selected) return;
    setGeneratingSummary(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ summary: ConversationSummaryRecord }>(
        `/api/projects/${project.id}/sessions/${selected.id}/summarize`,
        { method: 'POST' },
      );
      setSummaryDraft(res.summary.summaryText);
      setNotice(
        `Generated structured summary (~${res.summary.estimatedTokens} tokens) and stored in SQLite.`,
      );
      await loadSelectedDetails(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate summary');
    } finally {
      setGeneratingSummary(false);
    }
  };

  const handleContinueInNewSession = async () => {
    if (!project || !selected) return;
    setContinuing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        newSession: AiSessionRecord;
        disclaimer: string;
      }>(`/api/projects/${project.id}/sessions/${selected.id}/continue`, {
        method: 'POST',
        body: {},
      });
      setSelected(res.newSession);
      setNotice(
        `Created linked continuation session "${res.newSession.title}". ${res.disclaimer}`,
      );
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to continue in new session');
    } finally {
      setContinuing(false);
    }
  };

  const handleToggleStatus = async (status: AiSessionRecord['status']) => {
    if (!selected) return;
    try {
      const res = await apiRequest<{ session: AiSessionRecord }>(`/api/sessions/${selected.id}`, {
        method: 'PATCH',
        body: { status },
      });
      setSelected(res.session);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to manage AI conversations.
      </div>
    );
  }

  const parentSession = selected?.parentSessionId
    ? sessions.find((s) => s.id === selected.parentSessionId) || null
    : null;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      <div className="xl:col-span-4">
        <MultiChatSidebar
          projectId={project.id}
          activeSessionId={selected?.id || ''}
          onSelectSession={(sess) => {
            setSelected(sess);
            setMsgLimit(40);
            setNotice(null);
          }}
          onSessionsChanged={handleSessionsChanged}
        />
      </div>

      <section className="xl:col-span-8 bg-[#111827] border border-slate-800/80 rounded-xl p-6 space-y-5">
        {!selected ? (
          <div className="text-xs text-slate-400">
            Select or create a conversation to inspect its context health, structured summaries,
            and message transcript.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-white truncate">{selected.title}</h1>
                <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    Status: <span className="capitalize text-slate-200">{selected.status}</span>
                  </span>
                  <span>
                    · Provider: <span className="font-mono text-slate-200">{selected.provider}</span>
                  </span>
                  {selected.model && (
                    <span>
                      · Model: <span className="font-mono text-slate-200">{selected.model}</span>
                    </span>
                  )}
                  <span>· Updated {formatRelativeTime(selected.updatedAt)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selected.status !== 'active' ? (
                  <button
                    type="button"
                    onClick={() => void handleToggleStatus('active')}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-lg flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Resume</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleToggleStatus('paused')}
                    className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg flex items-center gap-1.5"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={continuing}
                  onClick={() => void handleContinueInNewSession()}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B2538] hover:bg-[#24324B] border border-[#3B82F6]/40 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <GitBranch className="w-3.5 h-3.5 text-[#60A5FA]" />
                  <span>{continuing ? 'Continuing...' : 'Continue in New Session'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('assistant')}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg whitespace-nowrap"
                >
                  Open in Assistant
                </button>
              </div>
            </div>

            {/* Parent Session Reference Notice */}
            {selected.parentSessionId && (
              <div className="p-3 bg-[#0B0F17] border border-[#2563EB]/40 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-slate-200">
                  <GitBranch className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                  <span>
                    Continued from previous session:{' '}
                    <span className="font-semibold text-white">
                      {parentSession?.title || selected.parentSessionId}
                    </span>
                  </span>
                </div>
                {parentSession && (
                  <button
                    type="button"
                    onClick={() => setSelected(parentSession)}
                    className="text-[11px] font-medium text-[#60A5FA] hover:text-blue-300"
                  >
                    View Parent Session
                  </button>
                )}
              </div>
            )}

            {/* Context Health & Continuation Meter */}
            {health && (
              <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-xl space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-200">
                    Conversation Context Health ({health.provider})
                  </span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      health.needsContinuation
                        ? 'text-rose-400'
                        : health.approachingLimit
                          ? 'text-amber-400'
                          : 'text-slate-300'
                    }`}
                  >
                    ~{health.estimatedTokens.toLocaleString()} /{' '}
                    {health.contextLimit.toLocaleString()} tokens ({health.usagePercent}%)
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      health.needsContinuation
                        ? 'bg-rose-500'
                        : health.approachingLimit
                          ? 'bg-amber-400'
                          : 'bg-[#3B82F6]'
                    }`}
                    style={{ width: `${Math.max(4, health.usagePercent)}%` }}
                  />
                </div>
                {health.notice && (
                  <div className="flex items-start gap-2 text-amber-200 pt-1">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                    <span>{health.notice}</span>
                  </div>
                )}
                <div className="text-[11px] text-slate-500">{health.limitDisclaimer}</div>
              </div>
            )}

            {error && (
              <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
                {error}
              </div>
            )}
            {notice && (
              <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
                {notice}
              </div>
            )}

            {selected.relatedFiles && selected.relatedFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                <FileCode2 className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                <span className="text-slate-400">Related files:</span>
                <span className="font-mono text-slate-200">{selected.relatedFiles.join(', ')}</span>
              </div>
            )}

            {/* Structured Summary Editor & Generator */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="session-summary-input" className="text-xs font-medium text-slate-300">
                  Persistent Structured Summary (SQLite)
                </label>
                <button
                  type="button"
                  disabled={generatingSummary}
                  onClick={() => void handleGenerateStructuredSummary()}
                  className="px-2.5 py-1 text-[11px] font-medium text-[#60A5FA] bg-[#0B0F17] hover:bg-[#1B2538] border border-slate-800 rounded-md flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{generatingSummary ? 'Summarizing...' : 'Generate Structured Summary'}</span>
                </button>
              </div>
              <textarea
                id="session-summary-input"
                rows={4}
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                placeholder="Structured objective, user requirements, implementation decisions, completed/pending tasks, and unresolved questions..."
                className="w-full p-3 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
              />
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-500">
                  {summaries.length} persisted structured summary snapshot(s)
                </span>
                <button
                  type="button"
                  onClick={() => void handleSaveSummary()}
                  disabled={savingSummary}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingSummary ? 'Saving...' : 'Save Summary'}</span>
                </button>
              </div>
            </div>

            {/* Paginated Transcript */}
            <div className="border-t border-slate-800/80 pt-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">
                  Session Transcript ({messages.length} / {totalMessages})
                </span>
                {messages.length < totalMessages && (
                  <button
                    type="button"
                    onClick={() => setMsgLimit((prev) => prev + 40)}
                    className="text-[#60A5FA] hover:text-blue-300 font-medium"
                  >
                    Load more messages
                  </button>
                )}
              </div>
              {messages.length === 0 ? (
                <p className="text-xs text-slate-400">No messages in this conversation yet.</p>
              ) : (
                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                  {messages.map((m) => (
                    <div key={m.id} className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                      <div className="text-[11px] text-slate-400 mb-1 capitalize">
                        {m.role} · {formatRelativeTime(m.createdAt)}
                      </div>
                      <div className="text-xs text-slate-200 whitespace-pre-wrap">{m.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
