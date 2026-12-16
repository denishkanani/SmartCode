import { useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  MessageSquareText,
  PauseCircle,
  Play,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { formatRelativeTime, phase10Api } from '../../lib/api';
import type {
  LocalAgentProfile,
  LocalAgentRole,
  MultiAgentStepStatus,
  MultiAgentWorkflowRecord,
  MultiAgentWorkflowStatus,
} from '../../types/smartcode';

interface AgentMonitorPanelProps {
  projectId: string;
  agents: LocalAgentProfile[];
  workflows: MultiAgentWorkflowRecord[];
  activeWorkflowId: string | null;
  onSelectWorkflow: (workflowId: string) => void;
  onWorkflowChanged: (workflow: MultiAgentWorkflowRecord) => void;
  onOpenBridgeSession: (sessionId: string) => void;
}

function workflowStatusStyle(status: MultiAgentWorkflowStatus): { label: string; cls: string } {
  switch (status) {
    case 'completed':
      return { label: 'Completed', cls: 'bg-emerald-950/50 border-emerald-800/70 text-emerald-300' };
    case 'waiting_for_review':
      return { label: 'Waiting for Review', cls: 'bg-amber-950/50 border-amber-800/70 text-amber-300' };
    case 'awaiting_chatgpt':
      return { label: 'Awaiting ChatGPT Free', cls: 'bg-sky-950/50 border-sky-800/70 text-sky-300' };
    case 'running':
      return { label: 'Running', cls: 'bg-blue-950/50 border-blue-800/70 text-blue-300' };
    case 'failed':
      return { label: 'Failed', cls: 'bg-rose-950/50 border-rose-800/70 text-rose-300' };
    case 'cancelled':
      return { label: 'Cancelled', cls: 'bg-slate-900 border-slate-700 text-slate-400' };
    case 'interrupted':
      return { label: 'Interrupted', cls: 'bg-amber-950/50 border-amber-700 text-amber-200' };
    default:
      return { label: 'Pending', cls: 'bg-slate-900 border-slate-700 text-slate-300' };
  }
}

function stepStatusStyle(status: MultiAgentStepStatus): { label: string; cls: string } {
  switch (status) {
    case 'completed':
      return { label: 'Completed', cls: 'text-emerald-400' };
    case 'in_progress':
      return { label: 'In Progress', cls: 'text-blue-400' };
    case 'waiting_for_review':
      return { label: 'Human Gate', cls: 'text-amber-400' };
    case 'awaiting_chatgpt':
      return { label: 'ChatGPT Gate', cls: 'text-sky-400' };
    case 'failed':
      return { label: 'Failed', cls: 'text-rose-400' };
    case 'interrupted':
      return { label: 'Interrupted', cls: 'text-amber-300' };
    case 'skipped':
      return { label: 'Skipped', cls: 'text-slate-500' };
    default:
      return { label: 'Pending', cls: 'text-slate-400' };
  }
}

function roleLabel(role: LocalAgentRole | 'orchestrator' | 'user'): string {
  switch (role) {
    case 'architect':
      return 'Architect';
    case 'developer':
      return 'Developer';
    case 'tester':
      return 'Tester';
    case 'security_auditor':
      return 'Security Auditor';
    case 'code_reviewer':
      return 'Code Reviewer';
    case 'orchestrator':
      return 'Orchestrator';
    default:
      return 'User';
  }
}

export function AgentMonitorPanel({
  projectId,
  agents,
  workflows,
  activeWorkflowId,
  onSelectWorkflow,
  onWorkflowChanged,
  onOpenBridgeSession,
}: AgentMonitorPanelProps) {
  const [title, setTitle] = useState('');
  const [userRequest, setUserRequest] = useState('');
  const [targetFilesInput, setTargetFilesInput] = useState('');
  const [templateKind, setTemplateKind] = useState<'module' | 'route' | 'service' | 'test'>('module');
  const [maxIterations, setMaxIterations] = useState(5);
  const [useChatGptBridge, setUseChatGptBridge] = useState(false);
  const [requiresHumanReview, setRequiresHumanReview] = useState(true);
  const [executeApprovedTests, setExecuteApprovedTests] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedWorkflow =
    workflows.find((w) => w.id === activeWorkflowId) || workflows[0] || null;

  const handleLaunch = async (e: FormEvent, autoStart: boolean) => {
    e.preventDefault();
    if (!userRequest.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const targetFiles = targetFilesInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.createWorkflow(projectId, {
        title: title.trim() || undefined,
        userRequest: userRequest.trim(),
        targetFiles: targetFiles.length > 0 ? targetFiles : undefined,
        templateKind,
        maxIterations: Math.max(1, Math.min(5, maxIterations)),
        requiresHumanReview,
        useChatGptBridge,
        executeApprovedTests,
        approvedCommandExecution: executeApprovedTests,
        autoStart,
      });
      onWorkflowChanged(res.workflow);
      onSelectWorkflow(res.workflow.id);
      setTitle('');
      setUserRequest('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start multi-agent workflow');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdvance = async (bypassReviewGate = false) => {
    if (!selectedWorkflow) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await phase10Api.advanceWorkflow(projectId, selectedWorkflow.id, {
        useChatGptBridge,
        templateKind,
        executeApprovedTests,
        approvedCommandExecution: executeApprovedTests,
        bypassReviewGate,
      });
      onWorkflowChanged(res.workflow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to advance workflow');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!selectedWorkflow) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await phase10Api.cancelWorkflow(projectId, selectedWorkflow.id);
      onWorkflowChanged(res.workflow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel workflow');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRecover = async () => {
    if (!selectedWorkflow) return;
    setActionBusy(true);
    setError(null);
    try {
      const res = await phase10Api.recoverWorkflow(projectId, selectedWorkflow.id);
      onWorkflowChanged(res.workflow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to recover workflow');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 5 Local Specialist Agents Registry */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
        {agents.map((agent) => (
          <div
            key={agent.role}
            className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-col justify-between gap-3"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Bot className="w-4 h-4 text-[#3B82F6] shrink-0" />
                  <h3 className="text-xs font-semibold text-white truncate">{agent.name}</h3>
                </div>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed line-clamp-3">
                {agent.description}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-800/70 text-[10px] font-mono">
              <span className="px-1.5 py-0.5 rounded bg-[#0B0F17] border border-slate-800 text-slate-300">
                {agent.mode.replace('_', ' ')}
              </span>
              <span className="text-emerald-400">Zero-API</span>
            </div>
          </div>
        ))}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: Launch Controlled Multi-Agent Workflow + Workflow Switcher */}
        <div className="xl:col-span-5 space-y-5">
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#3B82F6]" />
                <h2 className="text-sm font-semibold text-white">Launch Multi-Agent Pipeline</h2>
              </div>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                Max 5 iterations
              </span>
            </div>

            <form onSubmit={(e) => void handleLaunch(e, true)} className="space-y-3 text-xs">
              <input
                aria-label="Workflow title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Optional workflow title (e.g., Audit & Harden API Routes)"
                className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <textarea
                aria-label="Engineering task description"
                rows={4}
                required
                value={userRequest}
                onChange={(e) => setUserRequest(e.target.value)}
                placeholder="Describe the engineering goal (e.g., Analyze module dependencies, stage a clean service helper, run security & code review, and prepare test coverage)..."
                className="w-full p-3 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <div className="space-y-2.5">
                <input
                  aria-label="Target file paths"
                  type="text"
                  value={targetFilesInput}
                  onChange={(e) => setTargetFilesInput(e.target.value)}
                  placeholder="Target files (comma-separated)"
                  className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                />
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Developer template style"
                    value={templateKind}
                    onChange={(e) =>
                      setTemplateKind(e.target.value as 'module' | 'route' | 'service' | 'test')
                    }
                    className="flex-1 px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
                  >
                    <option value="module">Module Template</option>
                    <option value="service">Service Template</option>
                    <option value="route">Route Template</option>
                    <option value="test">Test Template</option>
                  </select>
                  <select
                    aria-label="Iteration cap"
                    value={maxIterations}
                    onChange={(e) => setMaxIterations(Number(e.target.value))}
                    className="w-28 px-2.5 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 tabular-nums focus:outline-none focus:border-[#3B82F6]"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n} iter
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2 pt-1 text-[11px] text-slate-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requiresHumanReview}
                    onChange={(e) => setRequiresHumanReview(e.target.checked)}
                    className="accent-[#2563EB]"
                  />
                  <span>Pause for human review before final verification</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useChatGptBridge}
                    onChange={(e) => setUseChatGptBridge(e.target.checked)}
                    className="accent-[#2563EB]"
                  />
                  <span>Pause developer step for Manual ChatGPT Free prompt/response bridge</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={executeApprovedTests}
                    onChange={(e) => setExecuteApprovedTests(e.target.checked)}
                    className="accent-[#2563EB]"
                  />
                  <span>Approve executing local test workflow at verification step</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={submitting || !userRequest.trim()}
                  className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Running Pipeline...' : 'Create & Run Pipeline'}</span>
                </button>
                <button
                  type="button"
                  disabled={submitting || !userRequest.trim()}
                  onClick={(e) => void handleLaunch(e, false)}
                  className="px-3.5 py-2 font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-900 border border-slate-700/80 disabled:opacity-50 rounded-lg"
                >
                  Create Draft Only
                </button>
              </div>
            </form>

            {error && (
              <div
                role="alert"
                className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
              >
                {error}
              </div>
            )}
          </section>

          {/* Workflow Selector List */}
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between text-xs font-semibold text-white">
              <span>Project Workflows ({workflows.length})</span>
              <span className="text-[11px] font-normal text-slate-400">SQLite Checkpointed</span>
            </div>
            {workflows.length === 0 ? (
              <div className="p-5 text-xs text-slate-400">
                No multi-agent workflows created yet for this project.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
                {workflows.map((wf) => {
                  const st = workflowStatusStyle(wf.status);
                  const active = selectedWorkflow?.id === wf.id;
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() => onSelectWorkflow(wf.id)}
                      className={`w-full text-left p-3.5 transition-colors flex items-start justify-between gap-3 ${
                        active ? 'bg-[#0E1420]' : 'hover:bg-[#0E1420]/60'
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-medium text-white truncate">{wf.title}</div>
                        <div className="text-[11px] text-slate-400 truncate">{wf.userRequest}</div>
                        <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                          Iter {wf.iterationCount}/{wf.maxIterations} · Updated{' '}
                          {formatRelativeTime(wf.updatedAt)}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-medium rounded border shrink-0 ${st.cls}`}
                      >
                        {st.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right: Active Workflow DAG Pipeline + Inter-Agent Message Timeline */}
        <div className="xl:col-span-7 space-y-5">
          {!selectedWorkflow ? (
            <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
              Select or launch a local multi-agent workflow to inspect its DAG execution stages,
              inter-agent handoffs, and human approval checkpoints.
            </div>
          ) : (
            <>
              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-white">
                        {selectedWorkflow.title}
                      </h3>
                      <span
                        className={`px-2 py-0.5 text-[11px] font-medium rounded border ${
                          workflowStatusStyle(selectedWorkflow.status).cls
                        }`}
                      >
                        {workflowStatusStyle(selectedWorkflow.status).label}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{selectedWorkflow.userRequest}</p>
                  </div>
                  <div className="text-right text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                    <div>
                      Iteration {selectedWorkflow.iterationCount} / {selectedWorkflow.maxIterations}
                    </div>
                    <div
                      className={
                        selectedWorkflow.verificationPassed === true
                          ? 'text-emerald-400'
                          : selectedWorkflow.verificationPassed === false
                            ? 'text-rose-400'
                            : 'text-slate-500'
                      }
                    >
                      {selectedWorkflow.verificationPassed === true
                        ? 'Verification: PASSED'
                        : selectedWorkflow.verificationPassed === false
                          ? 'Verification: FAILED'
                          : 'Verification: Pending'}
                    </div>
                  </div>
                </div>

                {/* Progress Bar */}
                {(() => {
                  const total = selectedWorkflow.steps.length || 1;
                  const done = selectedWorkflow.steps.filter(
                    (s) => s.status === 'completed' || s.status === 'skipped',
                  ).length;
                  const pct = Math.round((done / total) * 100);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                        <span>
                          DAG Progress: {done}/{total} stages
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-2 bg-[#0B0F17] rounded overflow-hidden border border-slate-800/80">
                        <div
                          className="h-full bg-[#2563EB] transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* Action Controls */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {selectedWorkflow.status !== 'completed' &&
                    selectedWorkflow.status !== 'cancelled' &&
                    selectedWorkflow.status !== 'interrupted' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleAdvance(false)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>
                          {selectedWorkflow.status === 'pending'
                            ? 'Run Pipeline'
                            : 'Advance / Resume'}
                        </span>
                      </button>
                    )}

                  {selectedWorkflow.status === 'waiting_for_review' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleAdvance(true)}
                      className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-950/50 hover:bg-amber-950/80 border border-amber-700/70 rounded-lg flex items-center gap-1.5"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Approve Gate & Continue</span>
                    </button>
                  )}

                  {selectedWorkflow.bridgeSessionId && (
                    <button
                      type="button"
                      onClick={() => onOpenBridgeSession(selectedWorkflow.bridgeSessionId!)}
                      className="px-3 py-1.5 text-xs font-medium text-sky-200 bg-sky-950/50 hover:bg-sky-950/80 border border-sky-800/70 rounded-lg flex items-center gap-1.5"
                    >
                      <MessageSquareText className="w-3.5 h-3.5" />
                      <span>Open ChatGPT Free Bridge</span>
                    </button>
                  )}

                  {selectedWorkflow.status === 'interrupted' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleRecover()}
                      className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-950/50 hover:bg-amber-950/80 border border-amber-700/70 rounded-lg flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Recover Interrupted State</span>
                    </button>
                  )}

                  {selectedWorkflow.status !== 'completed' &&
                    selectedWorkflow.status !== 'cancelled' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleCancel()}
                        className="px-3 py-1.5 text-xs font-medium text-rose-300 bg-rose-950/30 hover:bg-rose-950/60 border border-rose-800/60 rounded-lg flex items-center gap-1.5"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Cancel</span>
                      </button>
                    )}
                </div>
              </section>

              {/* DAG Steps */}
              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
                <h4 className="text-xs font-semibold text-white uppercase tracking-wide">
                  Agent DAG Stages
                </h4>
                <div className="space-y-2.5">
                  {selectedWorkflow.steps.map((step) => {
                    const st = stepStatusStyle(step.status);
                    return (
                      <div
                        key={step.id}
                        className="p-3.5 bg-[#0B0F17] border border-slate-800/90 rounded-lg space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-1.5 py-0.5 text-[10px] font-mono bg-[#111827] border border-slate-700 rounded text-slate-300 tabular-nums">
                              #{step.stepOrder} · {roleLabel(step.agentRole)}
                            </span>
                            <span className="font-medium text-white">{step.title}</span>
                          </div>
                          <span className={`text-[11px] font-mono ${st.cls} flex items-center gap-1`}>
                            {step.status === 'completed' && <CheckCircle2 className="w-3 h-3" />}
                            {step.status === 'waiting_for_review' && (
                              <PauseCircle className="w-3 h-3" />
                            )}
                            {st.label}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">{step.instruction}</p>
                        {step.outputSummary && (
                          <div className="p-2 bg-[#111827] border border-slate-800 rounded text-[11px] text-slate-200 font-mono whitespace-pre-wrap">
                            {step.outputSummary}
                          </div>
                        )}
                        {step.stagedChangeIds.length > 0 && (
                          <div className="text-[11px] text-amber-300 tabular-nums">
                            Staged diffs linked: {step.stagedChangeIds.length}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Inter-Agent Message Timeline */}
              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
                <h4 className="text-xs font-semibold text-white uppercase tracking-wide">
                  Structured Agent Message Bus ({selectedWorkflow.messages.length})
                </h4>
                {selectedWorkflow.messages.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No inter-agent messages emitted yet. Run or advance the pipeline.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {selectedWorkflow.messages.map((msg) => (
                      <div
                        key={msg.id}
                        className="p-3 bg-[#0B0F17] border border-slate-800/80 rounded-lg text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 font-mono text-slate-200">
                            <span className="text-[#60A5FA]">{roleLabel(msg.fromAgent)}</span>
                            <ArrowRight className="w-3 h-3 text-slate-500" />
                            <span className="text-emerald-400">{roleLabel(msg.toAgent)}</span>
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-[#111827] border border-slate-800 text-slate-400">
                              {msg.messageType}
                            </span>
                          </div>
                          <span className="text-slate-500">{formatRelativeTime(msg.createdAt)}</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed">{msg.content}</p>
                      </div>
                    ))}
                  </div>
                )}

                {selectedWorkflow.finalReport && (
                  <div className="mt-3 p-3.5 bg-[#0E1420] border border-slate-700/80 rounded-lg space-y-1">
                    <div className="text-[11px] font-semibold text-emerald-400 uppercase tracking-wide">
                      Final Workflow Report
                    </div>
                    <pre className="text-[11px] text-slate-200 font-mono whitespace-pre-wrap">
                      {selectedWorkflow.finalReport}
                    </pre>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
