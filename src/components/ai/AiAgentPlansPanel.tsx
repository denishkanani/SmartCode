import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  MessageSquare,
  Play,
  Send,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import {
  apiRequest,
  formatRelativeTime,
  phase9Api,
  type ContextualChatResponsePayload,
} from '../../lib/api';
import type {
  AiExecutionCheckpointRecord,
  AiExecutionPlanRecord,
  ExecutionMode,
  StagedChangeRecord,
} from '../../types/smartcode';

interface AiAgentPlansPanelProps {
  projectId: string;
  activeSessionId: string | null;
  executionMode: ExecutionMode;
  onRefreshDashboard: () => void;
}

export function AiAgentPlansPanel({
  projectId,
  activeSessionId,
  executionMode,
  onRefreshDashboard,
}: AiAgentPlansPanelProps) {
  const [plans, setPlans] = useState<AiExecutionPlanRecord[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<AiExecutionCheckpointRecord[]>([]);
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);

  const [userRequest, setUserRequest] = useState('');
  const [maxIterations, setMaxIterations] = useState(3);
  const provider = 'gemini' as const;
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [executingPlan, setExecutingPlan] = useState(false);
  const [promptAlert, setPromptAlert] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Contextual Project Q&A
  const [chatQuery, setChatQuery] = useState('');
  const [chatAsking, setChatAsking] = useState(false);
  const [chatHistory, setChatHistory] = useState<
    Array<{ id: string; question: string; response: ContextualChatResponsePayload }>
  >([]);

  const loadAgentState = useCallback(async () => {
    try {
      const [plansRes, stagedRes] = await Promise.all([
        phase9Api.listAgentPlans(projectId),
        apiRequest<{ changes: StagedChangeRecord[] }>(
          `/api/projects/${projectId}/staged-changes?status=pending`,
        ).catch(() => ({ changes: [] })),
      ]);
      setPlans(plansRes.plans);
      setStagedChanges(stagedRes.changes);
      const chosenPlan =
        plansRes.plans.find((p) => p.id === selectedPlanId) || plansRes.plans[0] || null;
      if (chosenPlan) {
        setSelectedPlanId(chosenPlan.id);
        const cpRes = await phase9Api.listAgentCheckpoints(projectId, chosenPlan.id);
        setCheckpoints(cpRes.checkpoints);
      } else {
        setCheckpoints([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load coding agent plans');
    }
  }, [projectId, selectedPlanId]);

  useEffect(() => {
    void loadAgentState();
  }, [loadAgentState]);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) || plans[0] || null;

  const handleSelectPlan = async (planId: string) => {
    setSelectedPlanId(planId);
    try {
      const cpRes = await phase9Api.listAgentCheckpoints(projectId, planId);
      setCheckpoints(cpRes.checkpoints);
    } catch {
      setCheckpoints([]);
    }
  };

  const handleCreatePlan = async (e: FormEvent) => {
    e.preventDefault();
    if (!userRequest.trim()) return;
    setCreatingPlan(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase9Api.createAgentPlan(projectId, {
        sessionId: activeSessionId,
        userRequest: userRequest.trim(),
        maxIterations,
      });
      setUserRequest('');
      setPromptAlert(res.promptInjectionAlert);
      setSelectedPlanId(res.plan.id);
      setNotice(`Created multi-step execution plan "${res.plan.title}" (${res.plan.targetFiles.length} target files).`);
      await loadAgentState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Plan creation failed');
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleExecutePlan = async (opts: { applyApprovedChanges: boolean; verify: boolean }) => {
    if (!selectedPlan) return;
    setExecutingPlan(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase9Api.executeAgentPlan(projectId, selectedPlan.id, {
        sessionId: activeSessionId,
        provider,
        applyApprovedChanges: opts.applyApprovedChanges,
        verify: opts.verify,
      });
      setNotice(res.finalReport);
      setCheckpoints(res.checkpoints);
      await loadAgentState();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Execution step failed');
      await loadAgentState();
    } finally {
      setExecutingPlan(false);
    }
  };

  const handleAskContextChat = async (e: FormEvent) => {
    e.preventDefault();
    if (!chatQuery.trim()) return;
    const question = chatQuery.trim();
    setChatAsking(true);
    setError(null);
    try {
      const res = await phase9Api.runContextualChat(projectId, {
        sessionId: activeSessionId || undefined,
        message: question,
        preferredProvider: provider,
        includeGit: true,
        includeErrors: true,
      });
      setChatHistory((prev) => [
        { id: String(Date.now()), question, response: res.result },
        ...prev.slice(0, 5),
      ]);
      setChatQuery('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Contextual assistant query failed');
    } finally {
      setChatAsking(false);
    }
  };

  const matchingPendingStaged = selectedPlan
    ? stagedChanges.filter((c) => (selectedPlan.runId ? c.runId === selectedPlan.runId : true))
    : [];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left: Bounded Autonomous Coding Agent */}
      <div className="xl:col-span-7 space-y-6">
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-base font-semibold text-white">
                Multi-Step AI Coding Agent & Checkpoints
              </h2>
            </div>
            <span
              className={`text-xs font-mono ${
                executionMode === 'local' ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {executionMode === 'local' ? 'LOCAL MODE (planning only)' : 'CLOUD AI AUTHORIZED'}
            </span>
          </div>

          <form onSubmit={handleCreatePlan} className="space-y-3">
            <textarea
              aria-label="Coding task request"
              rows={3}
              value={userRequest}
              onChange={(e) => setUserRequest(e.target.value)}
              placeholder="Describe a feature or refactor — SmartCode analyzes project intelligence, creates a bounded plan (max 5 iterations), stages diffs for review, and verifies tests."
              className="w-full p-3 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-400">
                  <span>Max iterations</span>
                  <select
                    value={maxIterations}
                    onChange={(e) => setMaxIterations(Number(e.target.value))}
                    className="px-2 py-1 bg-[#0B0F17] border border-slate-700/80 rounded text-slate-200 font-mono"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="text-emerald-400 font-medium">Local Deterministic Mode</span>
              </div>
              <button
                type="submit"
                disabled={creatingPlan || !userRequest.trim()}
                className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>{creatingPlan ? 'Analyzing Context...' : 'Create Execution Plan'}</span>
              </button>
            </div>
          </form>

          {promptAlert && (
            <div className="p-3 text-xs text-amber-200 bg-amber-950/30 border border-amber-800/60 rounded-lg flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                Prompt injection heuristics flagged suspicious instruction patterns in input. Workspace safety isolation remains enforced.
              </span>
            </div>
          )}

          {notice && (
            <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-lg">
              {notice}
            </div>
          )}

          {error && (
            <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Active Plan Inspector & Steps */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">Execution Plans & Step Pipeline</h3>
            {plans.length > 0 && (
              <select
                aria-label="Select execution plan"
                value={selectedPlan?.id || ''}
                onChange={(e) => void handleSelectPlan(e.target.value)}
                className="px-2.5 py-1 text-xs bg-[#0B0F17] border border-slate-700/80 rounded text-slate-200 max-w-xs"
              >
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.iterationCount}/{p.maxIterations})
                  </option>
                ))}
              </select>
            )}
          </div>

          {!selectedPlan ? (
            <div className="p-5 text-xs text-slate-400">
              No execution plans created yet. Enter a coding task above to generate an architecture-aware step plan.
            </div>
          ) : (
            <div className="p-5 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">{selectedPlan.title}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Target files: {selectedPlan.targetFiles.join(', ') || 'auto-selected'}
                  </div>
                </div>
                <div className="font-mono text-[11px] tabular-nums space-x-2">
                  <span
                    className={
                      selectedPlan.status === 'completed'
                        ? 'text-emerald-400'
                        : selectedPlan.status === 'failed' || selectedPlan.status === 'interrupted'
                          ? 'text-rose-400'
                          : 'text-amber-400'
                    }
                  >
                    {selectedPlan.status.replace(/_/g, ' ')}
                  </span>
                  <span className="text-slate-500">·</span>
                  <span className="text-slate-300">
                    Iter {selectedPlan.iterationCount}/{selectedPlan.maxIterations}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                {selectedPlan.steps.map((st) => (
                  <div
                    key={st.id}
                    className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg flex items-start justify-between gap-3"
                  >
                    <div>
                      <div className="font-medium text-slate-100">
                        {st.order}. {st.title}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{st.description}</div>
                    </div>
                    <span
                      className={`font-mono text-[11px] shrink-0 ${
                        st.status === 'completed'
                          ? 'text-emerald-400'
                          : st.status === 'failed'
                            ? 'text-rose-400'
                            : st.status === 'waiting_for_approval'
                              ? 'text-amber-400'
                              : 'text-slate-400'
                      }`}
                    >
                      {st.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={executingPlan || selectedPlan.iterationCount >= selectedPlan.maxIterations}
                  onClick={() => void handleExecutePlan({ applyApprovedChanges: false, verify: false })}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{executingPlan ? 'Running...' : 'Run Bounded Iteration (Stage Diffs)'}</span>
                </button>
                {matchingPendingStaged.length > 0 && (
                  <button
                    type="button"
                    disabled={executingPlan}
                    onClick={() => void handleExecutePlan({ applyApprovedChanges: true, verify: true })}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Apply Approved Diffs ({matchingPendingStaged.length}) & Verify</span>
                  </button>
                )}
              </div>

              {selectedPlan.finalReport && (
                <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 whitespace-pre-wrap">
                  {selectedPlan.finalReport}
                </div>
              )}

              {checkpoints.length > 0 && (
                <div className="pt-2 border-t border-slate-800/80 space-y-2">
                  <div className="text-[11px] uppercase tracking-wide text-slate-500">
                    Execution Checkpoints ({checkpoints.length})
                  </div>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {checkpoints.map((cp) => (
                      <div
                        key={cp.id}
                        className="p-2.5 bg-[#0B0F17] border border-slate-800/80 rounded-lg flex items-start justify-between gap-2 text-[11px]"
                      >
                        <div className="text-slate-300">
                          <span className="font-mono text-[#60A5FA] mr-2">[{cp.phase}]</span>
                          <span>{cp.summary}</span>
                        </div>
                        <span className="font-mono text-slate-500 shrink-0 tabular-nums">
                          {formatRelativeTime(cp.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Right: Contextual Project Q&A */}
      <div className="xl:col-span-5 space-y-6">
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-[#3B82F6]" />
            <h3 className="text-sm font-semibold text-white">Contextual Codebase Q&A</h3>
          </div>
          <p className="text-xs text-slate-400">
            Queries combine Project Memory, Knowledge Graph relations, Git status, and recent terminal errors. In LOCAL MODE, responds deterministically without external calls.
          </p>

          <form onSubmit={handleAskContextChat} className="space-y-2.5">
            <textarea
              aria-label="Ask contextual codebase question"
              rows={3}
              value={chatQuery}
              onChange={(e) => setChatQuery(e.target.value)}
              placeholder="Ask about architecture, routes, recent errors, or how modules connect..."
              className="w-full p-3 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <button
              type="submit"
              disabled={chatAsking || !chatQuery.trim()}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{chatAsking ? 'Gathering Context...' : 'Ask Project Context'}</span>
            </button>
          </form>

          <div className="space-y-3">
            {chatHistory.length === 0 ? (
              <div className="p-4 text-xs text-slate-500 bg-[#0B0F17] border border-slate-800 rounded-lg">
                Ask any question about your workspace files, routes, memory, or errors.
              </div>
            ) : (
              chatHistory.map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2 text-xs"
                >
                  <div className="font-medium text-white">{item.question}</div>
                  <div className="text-[11px] font-mono text-slate-400 flex flex-wrap items-center gap-2">
                    <span>{item.response.providerUsed}</span>
                    <span>·</span>
                    <span>{item.response.modelUsed}</span>
                    <span>·</span>
                    <span className="tabular-nums">~{item.response.estimatedTokens} tok</span>
                    {item.response.promptInjectionDetected && (
                      <span className="text-amber-400">· injection guard active</span>
                    )}
                  </div>
                  <pre className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed font-sans max-h-64 overflow-y-auto">
                    {item.response.reply}
                  </pre>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
