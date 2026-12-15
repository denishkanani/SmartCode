import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  Play,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type {
  AiProviderId,
  GitHubIssueRunRecord,
  GitHubPrDraftRecord,
  GitHubPullRequestDetail,
  GitHubPullRequestSummary,
  GitLocalStatus,
  GitPrPreflight,
  ProjectRecord,
  StagedChangeRecord,
} from '../../types/smartcode';

interface PullRequestsSolverPanelProps {
  mode: 'prs' | 'solver';
  project: ProjectRecord;
  gitStatus: GitLocalStatus | null;
  connected: boolean;
  selectedRepo: string;
  initialIssueNumber?: number | null;
  onRefreshAll: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function PullRequestsSolverPanel({
  mode,
  project,
  gitStatus,
  connected,
  selectedRepo,
  initialIssueNumber,
  onRefreshAll,
  onNotice,
  onError,
}: PullRequestsSolverPanelProps) {
  // PR Browser & Detail state
  const [prStateFilter, setPrStateFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [prSearchQuery, setPrSearchQuery] = useState('');
  const [pulls, setPulls] = useState<GitHubPullRequestSummary[]>([]);
  const [activePr, setActivePr] = useState<GitHubPullRequestDetail | null>(null);
  const [prCommentText, setPrCommentText] = useState('');
  const [confirmPrComment, setConfirmPrComment] = useState(false);
  const [prReviewerInput, setPrReviewerInput] = useState('');
  const [confirmReviewers, setConfirmReviewers] = useState(false);
  const [prEditTitle, setPrEditTitle] = useState('');
  const [prEditBody, setPrEditBody] = useState('');
  const [confirmPrEdit, setConfirmPrEdit] = useState(false);
  const [confirmPrClose, setConfirmPrClose] = useState(false);
  const [mergeMethod, setMergeMethod] = useState<'merge' | 'squash' | 'rebase'>('merge');

  // PR Draft + Preflight state
  const [prDraftOwnerRepo, setPrDraftOwnerRepo] = useState(selectedRepo || gitStatus?.ownerRepo || '');
  const [prHeadBranch, setPrHeadBranch] = useState(gitStatus?.branch || 'main');
  const [prBaseBranch, setPrBaseBranch] = useState('main');
  const [prNotes, setPrNotes] = useState('');
  const [prIssuesInput, setPrIssuesInput] = useState('');
  const [prProvider, setPrProvider] = useState<AiProviderId>('gemini');
  const [preflight, setPreflight] = useState<GitPrPreflight | null>(null);
  const [drafts, setDrafts] = useState<GitHubPrDraftRecord[]>([]);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [draftTitleEdit, setDraftTitleEdit] = useState('');
  const [draftDescEdit, setDraftDescEdit] = useState('');
  const [generatingDraft, setGeneratingDraft] = useState(false);

  // AI Issue Solver state
  const [solverRepo, setSolverRepo] = useState(selectedRepo || gitStatus?.ownerRepo || '');
  const [solverIssueNum, setSolverIssueNum] = useState(
    initialIssueNumber ? String(initialIssueNumber) : '',
  );
  const [solverProvider, setSolverProvider] = useState<AiProviderId>('gemini');
  const [solving, setSolving] = useState(false);
  const [issueRuns, setIssueRuns] = useState<GitHubIssueRunRecord[]>([]);
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);
  const [verifyCmdInput, setVerifyCmdInput] = useState('');

  useEffect(() => {
    if (selectedRepo) {
      setPrDraftOwnerRepo((prev) => prev || selectedRepo);
      setSolverRepo((prev) => prev || selectedRepo);
    }
  }, [selectedRepo]);

  useEffect(() => {
    if (initialIssueNumber) {
      setSolverIssueNum(String(initialIssueNumber));
    }
  }, [initialIssueNumber]);

  const loadDraftsAndRuns = async () => {
    try {
      const [draftRes, runRes, stagedRes] = await Promise.all([
        apiRequest<{ drafts: GitHubPrDraftRecord[] }>(`/api/projects/${project.id}/github/pr-drafts`),
        apiRequest<{ runs: GitHubIssueRunRecord[] }>(`/api/projects/${project.id}/github/issue-runs`),
        apiRequest<{ changes: StagedChangeRecord[] }>(
          `/api/projects/${project.id}/staged-changes`,
        ),
      ]);
      setDrafts(draftRes.drafts);
      setIssueRuns(runRes.runs);
      setStagedChanges(stagedRes.changes || []);
    } catch {
      // ignore transient
    }
  };

  useEffect(() => {
    void loadDraftsAndRuns();
  }, [project.id]);

  const handleLoadPulls = async () => {
    const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
    if (!connected || !repo) return;
    try {
      const params = new URLSearchParams({ repo, state: prStateFilter });
      if (prSearchQuery.trim()) params.set('query', prSearchQuery.trim());
      const res = await apiRequest<{ pulls: GitHubPullRequestSummary[] }>(
        `/api/github/pulls?${params.toString()}`,
      );
      setPulls(res.pulls);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to fetch Pull Requests');
    }
  };

  const handleInspectPr = async (prNumber: number) => {
    const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
    if (!repo) return;
    try {
      const res = await apiRequest<{ pull: GitHubPullRequestDetail }>(
        `/api/github/pulls/${prNumber}?repo=${encodeURIComponent(repo)}`,
      );
      setActivePr(res.pull);
      setPrEditTitle(res.pull.title);
      setPrEditBody(res.pull.body);
      setConfirmPrComment(false);
      setConfirmReviewers(false);
      setConfirmPrEdit(false);
      setConfirmPrClose(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load Pull Request details');
    }
  };

  const handleRunPreflight = async () => {
    const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
    if (!repo) {
      onError('Provide target owner/repo for PR preflight inspection.');
      return;
    }
    try {
      const params = new URLSearchParams({
        ownerRepo: repo,
        head: prHeadBranch.trim() || gitStatus?.branch || 'main',
        base: prBaseBranch.trim() || 'main',
      });
      const res = await apiRequest<{ preflight: GitPrPreflight }>(
        `/api/projects/${project.id}/github/pr-preflight?${params.toString()}`,
      );
      setPreflight(res.preflight);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'PR preflight failed');
    }
  };

  const handleGeneratePrDraft = async (e: FormEvent) => {
    e.preventDefault();
    const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
    if (!repo) return;
    setGeneratingDraft(true);
    try {
      const linkedNums = prIssuesInput
        .split(',')
        .map((s) => Number(s.trim().replace(/^#/, '')))
        .filter((n) => Number.isInteger(n) && n > 0);
      await apiRequest<{ draft: GitHubPrDraftRecord }>(
        `/api/projects/${project.id}/github/pr-draft`,
        {
          method: 'POST',
          body: {
            ownerRepo: repo,
            headBranch: prHeadBranch.trim() || gitStatus?.branch || 'main',
            baseBranch: prBaseBranch.trim() || 'main',
            linkedIssueNumbers: linkedNums,
            customNotes: prNotes.trim() || undefined,
            provider: prProvider,
          },
        },
      );
      onNotice('Prepared AI Pull Request draft based on local commits and recorded tests.');
      await handleRunPreflight();
      await loadDraftsAndRuns();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to generate PR draft');
    } finally {
      setGeneratingDraft(false);
    }
  };

  const handleSolveIssueSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const repo = solverRepo.trim() || selectedRepo.trim();
    const num = Number(solverIssueNum);
    if (!repo || !num) return;
    setSolving(true);
    try {
      const res = await apiRequest<{ stagedChangesCount: number; run: GitHubIssueRunRecord }>(
        `/api/projects/${project.id}/github/fix-issue`,
        {
          method: 'POST',
          body: { ownerRepo: repo, issueNumber: num, provider: solverProvider },
        },
      );
      onNotice(
        `Analyzed Issue #${num} on ${repo} (${res.stagedChangesCount} staged file change(s) ready for review).`,
      );
      await loadDraftsAndRuns();
      onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Issue analysis failed');
    } finally {
      setSolving(false);
    }
  };

  const handleStagedDecision = async (changeId: string, decision: 'accept' | 'reject') => {
    try {
      await apiRequest(`/api/projects/${project.id}/staged-changes/${changeId}/${decision}`, {
        method: 'POST',
        body: { forceOverwrite: false },
      });
      onNotice(
        decision === 'accept'
          ? 'Applied staged change to workspace.'
          : 'Rejected staged change cleanly.',
      );
      await loadDraftsAndRuns();
      onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : `Failed to ${decision} staged change`);
    }
  };

  const handleVerifyIssueRun = async (run: GitHubIssueRunRecord) => {
    try {
      const res = await apiRequest<{ run: GitHubIssueRunRecord; verification: { passed: boolean; status?: string } }>(
        `/api/projects/${project.id}/github/issue-runs/${run.id}/verify`,
        {
          method: 'POST',
          body: {
            command: verifyCmdInput.trim() || run.verificationCommand || undefined,
          },
        },
      );
      if (res.verification.status === 'pending_approval') {
        onNotice('Verification command queued for explicit terminal approval.');
      } else if (res.verification.passed) {
        onNotice(`Verification passed for Issue #${run.issueNumber} and recorded as verified_fact.`);
      } else {
        onError(`Verification failed for Issue #${run.issueNumber}. Inspect output logs before closing or opening PR.`);
      }
      await loadDraftsAndRuns();
      onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Verification run failed');
    }
  };

  if (mode === 'solver') {
    return (
      <div className="space-y-6">
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-[#3B82F6]" />
            <h2 className="text-sm font-semibold text-white">AI-Assisted GitHub Issue Solver</h2>
          </div>
          <p className="text-xs text-slate-400">
            Retrieves real GitHub issue details & comments, combines Phase 6 Project Memory & Knowledge Graph, respects LOCAL MODE vs CLOUD AI MODE, stages proposed code changes for review, runs real Phase 7 tests, and never fakes verification or auto-closes issues.
          </p>

          <form onSubmit={handleSolveIssueSubmit} className="grid grid-cols-1 md:grid-cols-5 gap-2">
            <input
              type="text"
              value={solverRepo}
              onChange={(e) => setSolverRepo(e.target.value)}
              placeholder="owner/repo"
              className="md:col-span-2 px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <input
              type="number"
              min={1}
              value={solverIssueNum}
              onChange={(e) => setSolverIssueNum(e.target.value)}
              placeholder="Issue #"
              className="px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <select
              aria-label="Issue Solver AI Provider"
              value={solverProvider}
              onChange={(e) => setSolverProvider(e.target.value as AiProviderId)}
              className="px-3 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            >
              <option value="gemini">Gemini</option>
              <option value="openai_api">OpenAI API</option>
              <option value="openai_codex">Codex</option>
            </select>
            <button
              type="submit"
              disabled={solving || !connected || !solverRepo.trim() || !solverIssueNum}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center justify-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{solving ? 'Analyzing...' : 'Analyze & Stage Fix'}</span>
            </button>
          </form>
        </section>

        {/* Issue Runs & Staged Code Review */}
        {issueRuns.length === 0 ? (
          <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
            No GitHub Issue runs recorded yet for this project.
          </div>
        ) : (
          <div className="space-y-4">
            {issueRuns.map((run) => {
              const runChanges = stagedChanges.filter(
                (sc) => sc.runId === run.id || run.stagedChangeIds.includes(sc.id),
              );
              return (
                <section
                  key={run.id}
                  className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono text-[#60A5FA]">
                          {run.ownerRepo} #{run.issueNumber}
                        </span>
                        <span
                          className={`px-2 py-0.5 text-[10px] font-medium rounded ${
                            run.verificationPassed
                              ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800'
                              : run.status === 'failed'
                                ? 'bg-rose-950/60 text-rose-300 border border-rose-800'
                                : 'bg-amber-950/50 text-amber-300 border border-amber-800'
                          }`}
                        >
                          {run.verificationPassed ? 'Verified Passed' : run.status}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-white mt-1">{run.issueTitle}</h3>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={verifyCmdInput}
                        onChange={(e) => setVerifyCmdInput(e.target.value)}
                        placeholder={run.verificationCommand || 'Test command (auto)'}
                        className="w-44 px-2.5 py-1 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded text-white"
                      />
                      <button
                        type="button"
                        onClick={() => void handleVerifyIssueRun(run)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg flex items-center gap-1"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Run Verification</span>
                      </button>
                    </div>
                  </div>

                  <div className="text-xs text-slate-300 bg-[#0B0F17] border border-slate-800 rounded-lg p-3 whitespace-pre-wrap">
                    {run.analysis || 'No analysis text.'}
                  </div>

                  {run.plan.length > 0 && (
                    <div className="text-xs space-y-1">
                      <div className="font-medium text-slate-300">Implementation Plan</div>
                      <ul className="list-disc list-inside text-slate-400 space-y-0.5">
                        {run.plan.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {runChanges.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-slate-300">
                        Staged Code Changes ({runChanges.length})
                      </div>
                      {runChanges.map((sc) => (
                        <div
                          key={sc.id}
                          className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono text-white">
                              [{sc.action}] {sc.path} · <span className="text-slate-400">{sc.status}</span>
                            </span>
                            {sc.status === 'pending' && (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleStagedDecision(sc.id, 'accept')}
                                  className="px-2.5 py-1 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white rounded flex items-center gap-1"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Approve & Apply</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleStagedDecision(sc.id, 'reject')}
                                  className="px-2.5 py-1 text-[11px] bg-rose-900/70 hover:bg-rose-800 text-rose-100 rounded flex items-center gap-1"
                                >
                                  <X className="w-3 h-3" />
                                  <span>Reject</span>
                                </button>
                              </div>
                            )}
                          </div>
                          {sc.diff.length > 0 && (
                            <div className="font-mono text-[11px] max-h-40 overflow-auto bg-[#111827] p-2 rounded">
                              {sc.diff.slice(0, 60).map((d, idx) => (
                                <div
                                  key={idx}
                                  className={
                                    d.type === 'added'
                                      ? 'text-emerald-300'
                                      : d.type === 'removed'
                                        ? 'text-rose-300'
                                        : 'text-slate-400'
                                  }
                                >
                                  {d.type === 'added' ? '+' : d.type === 'removed' ? '-' : ' '} {d.content}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {run.verificationOutput && (
                    <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] font-mono text-slate-300 max-h-36 overflow-auto whitespace-pre-wrap">
                      {run.verificationOutput}
                    </pre>
                  )}

                  {run.prUrl && (
                    <div className="text-xs text-emerald-300">
                      Linked PR #{run.prNumber}:{' '}
                      <a href={run.prUrl} target="_blank" rel="noreferrer" className="underline">
                        {run.prUrl}
                      </a>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Pull Requests Browser & Inspection */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitPullRequest className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">GitHub Pull Requests</h2>
            </div>
            <button
              type="button"
              disabled={!connected || (!prDraftOwnerRepo.trim() && !selectedRepo.trim())}
              onClick={() => void handleLoadPulls()}
              className="px-3 py-1 text-xs font-medium text-white bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 rounded-lg"
            >
              Load Pull Requests
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={prDraftOwnerRepo}
              onChange={(e) => setPrDraftOwnerRepo(e.target.value)}
              placeholder="owner/repo"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <select
              aria-label="PR filter state"
              value={prStateFilter}
              onChange={(e) => setPrStateFilter(e.target.value as 'open' | 'closed' | 'all')}
              className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            >
              <option value="open">Open PRs</option>
              <option value="closed">Closed PRs</option>
              <option value="all">All PRs</option>
            </select>
            <input
              type="text"
              value={prSearchQuery}
              onChange={(e) => setPrSearchQuery(e.target.value)}
              placeholder="Search PR title / branch"
              className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
          </div>

          <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
            {pulls.length === 0 ? (
              <p className="p-3 text-xs text-slate-500">
                Click Load Pull Requests after connecting GitHub and choosing a repository.
              </p>
            ) : (
              pulls.map((pr) => (
                <button
                  key={pr.number}
                  type="button"
                  onClick={() => void handleInspectPr(pr.number)}
                  className={`w-full px-3 py-2 text-left text-xs ${
                    activePr?.number === pr.number ? 'bg-[#1B2538]' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[#60A5FA]">
                      #{pr.number} · {pr.headRef} → {pr.baseRef}
                    </span>
                    <span className="text-[10px] capitalize text-slate-400">
                      {pr.merged ? 'merged' : pr.draft ? 'draft' : pr.state}
                    </span>
                  </div>
                  <div className="text-slate-100 font-medium truncate mt-0.5">{pr.title}</div>
                </button>
              ))
            )}
          </div>

          {activePr && (
            <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-white">
                    PR #{activePr.number}: {activePr.title}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {activePr.headRef} → {activePr.baseRef} · by @{activePr.author} ·{' '}
                    {activePr.changedFilesCount} files (+{activePr.additions}/-{activePr.deletions})
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Review: {activePr.reviewState || 'pending'} · CI: {activePr.ciState || 'none'} ·{' '}
                    Mergeable: {activePr.mergeable === null ? 'checking' : String(activePr.mergeable)}
                  </div>
                </div>
                <a
                  href={activePr.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 text-slate-400 hover:text-white"
                  aria-label="Open PR on GitHub"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>

              {activePr.checks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activePr.checks.map((c) => (
                    <span
                      key={c.name}
                      className={`px-2 py-0.5 text-[10px] font-mono rounded border ${
                        c.conclusion === 'success'
                          ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                          : c.conclusion === 'failure'
                            ? 'bg-rose-950/50 border-rose-800 text-rose-300'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                      }`}
                    >
                      {c.name}: {c.conclusion || c.status}
                    </span>
                  ))}
                </div>
              )}

              {activePr.files.length > 0 && (
                <div className="max-h-28 overflow-y-auto bg-[#111827] border border-slate-800 rounded p-2 font-mono text-[11px] space-y-0.5">
                  {activePr.files.map((f) => (
                    <div key={f.filename} className="text-slate-300">
                      {f.status} {f.filename} (+{f.additions}/-{f.deletions})
                    </div>
                  ))}
                </div>
              )}

              {/* Merge PR via High-Risk Approval */}
              {activePr.state === 'open' && !activePr.merged && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2.5">
                  <select
                    aria-label="Merge strategy"
                    value={mergeMethod}
                    onChange={(e) => setMergeMethod(e.target.value as 'merge' | 'squash' | 'rebase')}
                    className="px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                  >
                    <option value="merge">Merge Commit</option>
                    <option value="squash">Squash & Merge</option>
                    <option value="rebase">Rebase & Merge</option>
                  </select>
                  <button
                    type="button"
                    onClick={async () => {
                      const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
                      try {
                        await apiRequest(`/api/projects/${project.id}/github/pr-merge-request`, {
                          method: 'POST',
                          body: {
                            ownerRepo: repo,
                            prNumber: activePr.number,
                            mergeMethod,
                          },
                        });
                        onNotice(`Queued PR #${activePr.number} merge approval (requires high-risk confirmation).`);
                        onRefreshAll();
                      } catch (err) {
                        onError(err instanceof Error ? err.message : 'PR merge request failed');
                      }
                    }}
                    className="px-3 py-1 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded"
                  >
                    Queue Merge Approval
                  </button>
                  {!confirmPrClose ? (
                    <button
                      type="button"
                      onClick={() => setConfirmPrClose(true)}
                      className="px-2.5 py-1 bg-rose-950/60 border border-rose-800 text-rose-200 rounded"
                    >
                      Close PR
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
                        try {
                          await apiRequest(`/api/github/pulls/${activePr.number}`, {
                            method: 'PATCH',
                            body: { ownerRepo: repo, state: 'closed', confirmed: true },
                          });
                          setConfirmPrClose(false);
                          onNotice(`Closed Pull Request #${activePr.number}.`);
                          await handleInspectPr(activePr.number);
                          await handleLoadPulls();
                        } catch (err) {
                          onError(err instanceof Error ? err.message : 'Close PR failed');
                        }
                      }}
                      className="px-2.5 py-1 bg-rose-600 text-white rounded font-medium"
                    >
                      Confirm Close PR
                    </button>
                  )}
                </div>
              )}

              {/* Comment & Request Reviewers (Confirmed) */}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={prCommentText}
                  onChange={(e) => {
                    setPrCommentText(e.target.value);
                    setConfirmPrComment(false);
                  }}
                  placeholder="Comment on PR..."
                  className="flex-1 px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                />
                {!confirmPrComment ? (
                  <button
                    type="button"
                    disabled={!prCommentText.trim()}
                    onClick={() => setConfirmPrComment(true)}
                    className="px-2.5 py-1 bg-[#1B2538] text-white rounded"
                  >
                    Comment
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
                      try {
                        await apiRequest(`/api/github/pulls/${activePr.number}/comments`, {
                          method: 'POST',
                          body: { ownerRepo: repo, body: prCommentText.trim(), confirmed: true },
                        });
                        setPrCommentText('');
                        setConfirmPrComment(false);
                        onNotice(`Posted comment on PR #${activePr.number}.`);
                        await handleInspectPr(activePr.number);
                      } catch (err) {
                        onError(err instanceof Error ? err.message : 'PR comment failed');
                      }
                    }}
                    className="px-2.5 py-1 bg-emerald-600 text-white rounded"
                  >
                    Confirm
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={prReviewerInput}
                  onChange={(e) => {
                    setPrReviewerInput(e.target.value);
                    setConfirmReviewers(false);
                  }}
                  placeholder="Request reviewers (comma-separated logins)"
                  className="flex-1 px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                />
                {!confirmReviewers ? (
                  <button
                    type="button"
                    disabled={!prReviewerInput.trim()}
                    onClick={() => setConfirmReviewers(true)}
                    className="px-2.5 py-1 bg-[#1B2538] text-white rounded"
                  >
                    Request Review
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
                      try {
                        await apiRequest(`/api/github/pulls/${activePr.number}/reviewers`, {
                          method: 'POST',
                          body: {
                            ownerRepo: repo,
                            reviewers: prReviewerInput
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean),
                            confirmed: true,
                          },
                        });
                        setPrReviewerInput('');
                        setConfirmReviewers(false);
                        onNotice(`Requested reviewers on PR #${activePr.number}.`);
                      } catch (err) {
                        onError(err instanceof Error ? err.message : 'Reviewer request failed');
                      }
                    }}
                    className="px-2.5 py-1 bg-emerald-600 text-white rounded"
                  >
                    Confirm
                  </button>
                )}
              </div>

              <details>
                <summary className="cursor-pointer text-slate-300">Edit PR Title / Description</summary>
                <div className="mt-2 space-y-2">
                  <input
                    type="text"
                    value={prEditTitle}
                    onChange={(e) => setPrEditTitle(e.target.value)}
                    className="w-full px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                  <textarea
                    rows={2}
                    value={prEditBody}
                    onChange={(e) => setPrEditBody(e.target.value)}
                    className="w-full px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                  {!confirmPrEdit ? (
                    <button
                      type="button"
                      onClick={() => setConfirmPrEdit(true)}
                      className="px-2.5 py-1 bg-[#1B2538] text-white rounded"
                    >
                      Save PR Edits
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        const repo = prDraftOwnerRepo.trim() || selectedRepo.trim();
                        try {
                          await apiRequest(`/api/github/pulls/${activePr.number}`, {
                            method: 'PATCH',
                            body: {
                              ownerRepo: repo,
                              title: prEditTitle.trim(),
                              body: prEditBody,
                              confirmed: true,
                            },
                          });
                          setConfirmPrEdit(false);
                          onNotice(`Updated PR #${activePr.number}.`);
                          await handleInspectPr(activePr.number);
                        } catch (err) {
                          onError(err instanceof Error ? err.message : 'Failed to update PR');
                        }
                      }}
                      className="px-2.5 py-1 bg-emerald-600 text-white rounded"
                    >
                      Confirm Save
                    </button>
                  )}
                </div>
              </details>
            </div>
          )}
        </section>

        {/* PR Preflight + AI PR Draft Preparation */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-white">Pre-PR Preflight & AI PR Review</h2>
            </div>
            <button
              type="button"
              onClick={() => void handleRunPreflight()}
              className="px-2.5 py-1 text-xs bg-[#1B2538] hover:bg-[#24324B] text-white rounded-lg"
            >
              Run Preflight Check
            </button>
          </div>

          <form onSubmit={handleGeneratePrDraft} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={prDraftOwnerRepo}
                onChange={(e) => setPrDraftOwnerRepo(e.target.value)}
                placeholder="owner/repo"
                className="px-2.5 py-1.5 font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={prHeadBranch}
                onChange={(e) => setPrHeadBranch(e.target.value)}
                placeholder="Head branch"
                className="px-2.5 py-1.5 font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={prBaseBranch}
                onChange={(e) => setPrBaseBranch(e.target.value)}
                placeholder="Base branch (main)"
                className="px-2.5 py-1.5 font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={prIssuesInput}
                onChange={(e) => setPrIssuesInput(e.target.value)}
                placeholder="Linked issues (e.g. 12, 18)"
                className="px-2.5 py-1.5 font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={prNotes}
                onChange={(e) => setPrNotes(e.target.value)}
                placeholder="Summary / reviewer notes (optional)"
                className="sm:col-span-2 px-2.5 py-1.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <select
                aria-label="PR Draft AI Provider"
                value={prProvider}
                onChange={(e) => setPrProvider(e.target.value as AiProviderId)}
                className="px-2.5 py-1.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              >
                <option value="gemini">Gemini</option>
                <option value="openai_api">OpenAI API</option>
                <option value="openai_codex">Codex</option>
              </select>
              <button
                type="submit"
                disabled={generatingDraft || !prDraftOwnerRepo.trim()}
                className="px-3.5 py-1.5 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{generatingDraft ? 'Preparing PR Draft...' : 'Prepare AI PR Draft'}</span>
              </button>
            </div>
          </form>

          {preflight && (
            <div
              className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                preflight.ready
                  ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                  : 'bg-amber-950/30 border-amber-800/60 text-amber-200'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {preflight.ready ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                )}
                <span>
                  Pre-PR Inspection ({preflight.headBranch} → {preflight.baseBranch})
                </span>
              </div>
              <div className="text-[11px] font-mono">
                Clean: {String(preflight.workingTreeClean)} · Staged: {preflight.stagedCount} ·
                Ahead of base: {preflight.aheadOfBase} · Remote branch pushed:{' '}
                {String(preflight.remoteBranchExists)}
              </div>
              {preflight.warnings.map((w, i) => (
                <div key={i} className="text-[11px]">
                  • {w}
                </div>
              ))}
            </div>
          )}

          {/* Prepared PR Drafts */}
          <div className="space-y-3 max-h-80 overflow-y-auto">
            {drafts.map((d) => (
              <div
                key={d.id}
                className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-white">{d.title}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {d.ownerRepo} · {d.headBranch} → {d.baseBranch} · {d.status} · Updated{' '}
                      {formatRelativeTime(d.updatedAt)}
                    </div>
                  </div>
                  {d.prUrl && (
                    <a
                      href={d.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#60A5FA] hover:underline shrink-0"
                    >
                      PR #{d.prNumber}
                    </a>
                  )}
                </div>

                {editingDraftId === d.id ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={draftTitleEdit}
                      onChange={(e) => setDraftTitleEdit(e.target.value)}
                      className="w-full px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                    />
                    <textarea
                      rows={4}
                      value={draftDescEdit}
                      onChange={(e) => setDraftDescEdit(e.target.value)}
                      className="w-full px-2 py-1 font-mono bg-[#111827] border border-slate-700 rounded text-white"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest(`/api/projects/${project.id}/github/pr-drafts/${d.id}`, {
                              method: 'PATCH',
                              body: { title: draftTitleEdit.trim(), description: draftDescEdit },
                            });
                            setEditingDraftId(null);
                            onNotice('Saved edits to PR draft.');
                            await loadDraftsAndRuns();
                          } catch (err) {
                            onError(err instanceof Error ? err.message : 'Update failed');
                          }
                        }}
                        className="px-2.5 py-1 bg-emerald-600 text-white rounded"
                      >
                        Save Draft
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDraftId(null)}
                        className="px-2.5 py-1 bg-slate-800 text-slate-200 rounded"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <pre className="p-2 bg-[#111827] border border-slate-800/80 rounded text-[11px] text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                    {d.description}
                  </pre>
                )}

                {d.status === 'draft' && editingDraftId !== d.id && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingDraftId(d.id);
                        setDraftTitleEdit(d.title);
                        setDraftDescEdit(d.description);
                      }}
                      className="px-2.5 py-1 bg-[#1B2538] text-slate-200 rounded"
                    >
                      Edit Draft
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(
                            `/api/projects/${project.id}/github/pr-drafts/${d.id}/request-publish`,
                            { method: 'POST', body: { isDraft: false } },
                          );
                          onNotice(`Queued PR "${d.title}" for explicit approval.`);
                          await loadDraftsAndRuns();
                          onRefreshAll();
                        } catch (err) {
                          onError(err instanceof Error ? err.message : 'Queue publish failed');
                        }
                      }}
                      className="px-2.5 py-1 bg-[#2563EB] hover:bg-[#3B82F6] text-white font-medium rounded"
                    >
                      Request Approval to Publish PR
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
