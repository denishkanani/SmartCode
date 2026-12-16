import { useState } from 'react';
import { Check, CheckSquare, Clock, ShieldAlert, X } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type {
  ApprovalRecord,
  MultiAgentWorkflowRecord,
  SecurityAuditReport,
  StagedChangeRecord,
} from '../../types/smartcode';

interface ExecutionHistoryAndApprovalsPanelProps {
  projectId: string;
  workflows: MultiAgentWorkflowRecord[];
  securityAudits: SecurityAuditReport[];
  stagedChanges: StagedChangeRecord[];
  approvals: ApprovalRecord[];
  onRefreshAll: () => void;
  onSelectWorkflow: (workflowId: string) => void;
}

export function ExecutionHistoryAndApprovalsPanel({
  projectId,
  workflows,
  securityAudits,
  stagedChanges,
  approvals,
  onRefreshAll,
  onSelectWorkflow,
}: ExecutionHistoryAndApprovalsPanelProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pendingStaged = stagedChanges.filter((c) => c.status === 'pending');
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  const handleStagedDecision = async (changeId: string, accept: boolean) => {
    setBusyId(changeId);
    setError(null);
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectId)}/staged-changes/${encodeURIComponent(changeId)}/${accept ? 'accept' : 'reject'}`,
        { method: 'POST', body: {} },
      );
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process staged change');
    } finally {
      setBusyId(null);
    }
  };

  const handleApprovalDecision = async (approvalId: string, decision: 'approved' | 'rejected') => {
    setBusyId(approvalId);
    setError(null);
    try {
      await apiRequest(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
        method: 'POST',
        body: { decision },
      });
      onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve approval');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      {error && (
        <div
          role="alert"
          className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
        >
          {error}
        </div>
      )}

      {/* Pending Staged File Diffs */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-white text-sm">
            <CheckSquare className="w-4 h-4 text-[#3B82F6]" />
            <span>Pending Staged File Diffs ({pendingStaged.length})</span>
          </div>
          <span className="text-[11px] text-slate-400">Workspace writes require explicit approval</span>
        </div>

        {pendingStaged.length === 0 ? (
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-400">
            No pending staged file modifications.
          </div>
        ) : (
          <div className="space-y-3">
            {pendingStaged.map((sc) => (
              <div
                key={sc.id}
                className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-[#60A5FA] font-semibold">
                      [{sc.action}] {sc.path}
                    </span>
                    <div className="text-slate-400 mt-0.5">{sc.reason}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === sc.id}
                      onClick={() => void handleStagedDecision(sc.id, true)}
                      className="px-3 py-1.5 font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Apply with Backup</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === sc.id}
                      onClick={() => void handleStagedDecision(sc.id, false)}
                      className="px-3 py-1.5 font-medium text-rose-300 bg-rose-950/30 hover:bg-rose-950/60 border border-rose-800/60 disabled:opacity-50 rounded-lg flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
                {sc.diff.length > 0 && (
                  <div className="p-2.5 bg-[#111827] border border-slate-800 rounded font-mono text-[11px] max-h-40 overflow-y-auto">
                    {sc.diff.slice(0, 45).map((line, i) => (
                      <div
                        key={i}
                        className={
                          line.type === 'added'
                            ? 'text-emerald-300'
                            : line.type === 'removed'
                              ? 'text-rose-300'
                              : 'text-slate-400'
                        }
                      >
                        {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                        {line.content}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pending Action Approvals */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
        <div className="flex items-center gap-2 font-semibold text-white text-sm">
          <ShieldAlert className="w-4 h-4 text-amber-400" />
          <span>Pending Command & Mutation Approvals ({pendingApprovals.length})</span>
        </div>
        {pendingApprovals.length === 0 ? (
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-400">
            No pending command or mutation approvals in the queue.
          </div>
        ) : (
          <div className="space-y-2">
            {pendingApprovals.map((ap) => (
              <div
                key={ap.id}
                className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium text-white">
                    {ap.title}{' '}
                    <span className="font-mono text-[10px] text-amber-300">({ap.riskLevel})</span>
                  </div>
                  <div className="text-slate-400">{ap.description}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === ap.id}
                    onClick={() => void handleApprovalDecision(ap.id, 'approved')}
                    className="px-3 py-1.5 font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busyId === ap.id}
                    onClick={() => void handleApprovalDecision(ap.id, 'rejected')}
                    className="px-3 py-1.5 font-medium text-rose-300 bg-rose-950/30 border border-rose-800/60 disabled:opacity-50 rounded-lg"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Workflow & Audit History */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Clock className="w-4 h-4 text-[#3B82F6]" />
            <span>Multi-Agent Workflow History ({workflows.length})</span>
          </div>
          {workflows.length === 0 ? (
            <div className="text-slate-400">No workflow runs recorded.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
              {workflows.map((wf) => (
                <div key={wf.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectWorkflow(wf.id)}
                      className="font-medium text-white hover:text-[#60A5FA] truncate block text-left"
                    >
                      {wf.title}
                    </button>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {wf.status} · {wf.iterationCount}/{wf.maxIterations} iter ·{' '}
                      {formatRelativeTime(wf.updatedAt)}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-300 shrink-0">
                    {wf.verificationPassed === true
                      ? 'Verified'
                      : wf.verificationPassed === false
                        ? 'Failed'
                        : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
          <div className="flex items-center gap-2 font-semibold text-white">
            <ShieldAlert className="w-4 h-4 text-emerald-400" />
            <span>Security Audit History ({securityAudits.length})</span>
          </div>
          {securityAudits.length === 0 ? (
            <div className="text-slate-400">No security audits recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
              {securityAudits.map((rep) => (
                <div key={rep.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-white tabular-nums">
                      Score {rep.score}/100 · {rep.findings.length} finding(s)
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">{rep.summary}</div>
                  </div>
                  <span className="text-[11px] text-slate-500 shrink-0">
                    {formatRelativeTime(rep.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
