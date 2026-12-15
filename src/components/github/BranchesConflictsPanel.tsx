import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  DownloadCloud,
  GitBranch,
  GitMerge,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  AiProviderId,
  GitConflictDetail,
  GitFileDiffResult,
  GitLocalStatus,
} from '../../types/smartcode';

interface BranchesConflictsPanelProps {
  projectId: string;
  gitStatus: GitLocalStatus;
  onGitUpdated: (git: GitLocalStatus) => void;
  onRefreshAll: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function BranchesConflictsPanel({
  projectId,
  gitStatus,
  onGitUpdated,
  onRefreshAll,
  onNotice,
  onError,
}: BranchesConflictsPanelProps) {
  const [newBranchName, setNewBranchName] = useState('');
  const [renameOld, setRenameOld] = useState(gitStatus.branch || '');
  const [renameNew, setRenameNew] = useState('');
  const [upstreamBranch, setUpstreamBranch] = useState(gitStatus.branch || '');
  const [upstreamTarget, setUpstreamTarget] = useState(
    gitStatus.branch ? `origin/${gitStatus.branch}` : 'origin/main',
  );

  const [pendingSwitchBranch, setPendingSwitchBranch] = useState<string | null>(null);
  const [confirmDeleteBranch, setConfirmDeleteBranch] = useState<string | null>(null);

  const [remoteName, setRemoteName] = useState('origin');
  const [remoteUrlInput, setRemoteUrlInput] = useState(gitStatus.remoteUrl || '');
  const [pendingPullConfirm, setPendingPullConfirm] = useState(false);

  const [forcePushRequested, setForcePushRequested] = useState(false);
  const [confirmForcePush, setConfirmForcePush] = useState(false);

  const [compareBase, setCompareBase] = useState(gitStatus.branch || 'main');
  const [compareTarget, setCompareTarget] = useState('HEAD');
  const [compareResult, setCompareResult] = useState<{
    baseRef: string;
    targetRef: string;
    commits: GitLocalStatus['commits'];
    diff: GitFileDiffResult;
  } | null>(null);

  const [conflicts, setConflicts] = useState<GitConflictDetail[]>([]);
  const [selectedConflictPath, setSelectedConflictPath] = useState<string>('');
  const [conflictViewTab, setConflictViewTab] = useState<'working' | 'ours' | 'theirs' | 'base'>('working');
  const [customContent, setCustomContent] = useState('');
  const [aiProposal, setAiProposal] = useState<{
    explanation: string;
    proposedContent: string;
    source: string;
  } | null>(null);
  const [aiProvider, setAiProvider] = useState<AiProviderId>('gemini');
  const [confirmAbortMerge, setConfirmAbortMerge] = useState(false);

  const loadConflicts = async () => {
    try {
      const res = await apiRequest<{ conflicts: GitConflictDetail[] }>(
        `/api/projects/${projectId}/git/conflicts`,
      );
      setConflicts(res.conflicts);
      if (res.conflicts[0] && !res.conflicts.some((c) => c.path === selectedConflictPath)) {
        setSelectedConflictPath(res.conflicts[0].path);
        setCustomContent(res.conflicts[0].workingContent);
      } else {
        const active = res.conflicts.find((c) => c.path === selectedConflictPath);
        if (active) setCustomContent(active.workingContent);
      }
    } catch {
      setConflicts([]);
    }
  };

  useEffect(() => {
    if (gitStatus.inMergeConflict || (gitStatus.conflictedFiles?.length ?? 0) > 0) {
      void loadConflicts();
    } else {
      setConflicts([]);
    }
  }, [gitStatus.inMergeConflict, gitStatus.conflictedFiles?.length, projectId]);

  const localBranches = (gitStatus.branchDetails || []).filter((b) => !b.remote);
  const remoteBranches = (gitStatus.branchDetails || []).filter((b) => b.remote);
  const hasDirtyTree = gitStatus.changedFiles.length > 0;

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!newBranchName.trim()) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${projectId}/git/branch`, {
        method: 'POST',
        body: { name: newBranchName.trim(), mode: 'create' },
      });
      onGitUpdated(res.git);
      setNewBranchName('');
      onNotice(`Created and checked out branch "${res.git.branch}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Branch creation failed');
    }
  };

  const handleCheckout = async (name: string, forceConfirm = false) => {
    if (hasDirtyTree && !forceConfirm) {
      setPendingSwitchBranch(name);
      return;
    }
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${projectId}/git/branch`, {
        method: 'POST',
        body: { name, mode: 'checkout', confirmWithUncommitted: forceConfirm },
      });
      onGitUpdated(res.git);
      setPendingSwitchBranch(null);
      onNotice(`Switched to branch "${res.git.branch}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Checkout failed');
    }
  };

  const handleRenameBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!renameOld.trim() || !renameNew.trim()) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/branch/rename`,
        {
          method: 'POST',
          body: { oldName: renameOld.trim(), newName: renameNew.trim() },
        },
      );
      onGitUpdated(res.git);
      setRenameNew('');
      onNotice(`Renamed branch "${renameOld.trim()}" to "${renameNew.trim()}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Branch rename failed');
    }
  };

  const handleSetUpstream = async (e: FormEvent) => {
    e.preventDefault();
    if (!upstreamBranch.trim() || !upstreamTarget.trim()) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/branch/upstream`,
        {
          method: 'POST',
          body: { branch: upstreamBranch.trim(), upstream: upstreamTarget.trim() },
        },
      );
      onGitUpdated(res.git);
      onNotice(`Set upstream of "${upstreamBranch.trim()}" to "${upstreamTarget.trim()}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Set upstream failed');
    }
  };

  const handleDeleteBranch = async (name: string, queueApproval = false) => {
    try {
      if (queueApproval) {
        await apiRequest(`/api/projects/${projectId}/git/branch/delete`, {
          method: 'POST',
          body: { name, queueApproval: true },
        });
        setConfirmDeleteBranch(null);
        onNotice(`Queued branch deletion approval for "${name}".`);
        onRefreshAll();
      } else {
        const res = await apiRequest<{ git: GitLocalStatus }>(
          `/api/projects/${projectId}/git/branch/delete`,
          {
            method: 'POST',
            body: { name, confirmDelete: true },
          },
        );
        onGitUpdated(res.git);
        setConfirmDeleteBranch(null);
        onNotice(`Deleted local branch "${name}".`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Delete branch failed');
    }
  };

  const handleSaveRemote = async (e: FormEvent) => {
    e.preventDefault();
    if (!remoteUrlInput.trim()) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/remotes`,
        {
          method: 'POST',
          body: { name: remoteName.trim() || 'origin', url: remoteUrlInput.trim() },
        },
      );
      onGitUpdated(res.git);
      onNotice(`Configured remote "${remoteName.trim() || 'origin'}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Remote setup failed');
    }
  };

  const handleFetch = async () => {
    try {
      const res = await apiRequest<{ output: string; git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/fetch`,
        { method: 'POST', body: { remote: remoteName || 'origin' } },
      );
      onGitUpdated(res.git);
      onNotice(res.output || 'Fetched remote updates.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Fetch failed');
    }
  };

  const handlePull = async (confirmWithUncommitted = false) => {
    if (hasDirtyTree && !confirmWithUncommitted) {
      setPendingPullConfirm(true);
      return;
    }
    try {
      const res = await apiRequest<{ output: string }>(`/api/projects/${projectId}/git/pull`, {
        method: 'POST',
        body: { remote: remoteName || 'origin', branch: gitStatus.branch, confirmWithUncommitted },
      });
      setPendingPullConfirm(false);
      onNotice(res.output || 'Pulled remote updates.');
      onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Pull failed');
    }
  };

  const handleRequestPush = async () => {
    try {
      await apiRequest(`/api/projects/${projectId}/git/push-request`, {
        method: 'POST',
        body: {
          remote: remoteName || 'origin',
          branch: gitStatus.branch || 'main',
          force: forcePushRequested,
          confirmForcePush: forcePushRequested ? confirmForcePush : false,
        },
      });
      setForcePushRequested(false);
      setConfirmForcePush(false);
      onNotice('Queued Git push for explicit user approval.');
      onRefreshAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Push approval request failed');
    }
  };

  const handleCompareBranches = async (e: FormEvent) => {
    e.preventDefault();
    if (!compareBase.trim() || !compareTarget.trim()) return;
    try {
      const res = await apiRequest<{
        baseRef: string;
        targetRef: string;
        commits: GitLocalStatus['commits'];
        diff: GitFileDiffResult;
      }>(
        `/api/projects/${projectId}/git/compare?base=${encodeURIComponent(compareBase)}&target=${encodeURIComponent(compareTarget)}`,
      );
      setCompareResult(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Branch comparison failed');
    }
  };

  const activeConflict = conflicts.find((c) => c.path === selectedConflictPath) || conflicts[0] || null;

  const handleResolveConflict = async (strategy: 'ours' | 'theirs' | 'custom') => {
    if (!activeConflict) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/conflicts/resolve`,
        {
          method: 'POST',
          body: {
            filePath: activeConflict.path,
            strategy,
            content: strategy === 'custom' ? customContent : undefined,
            stageAfter: true,
          },
        },
      );
      onGitUpdated(res.git);
      setAiProposal(null);
      onNotice(`Resolved & staged "${activeConflict.path}" using ${strategy}.`);
      await loadConflicts();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Conflict resolution failed');
    }
  };

  const handleAiProposeConflict = async () => {
    if (!activeConflict) return;
    try {
      const res = await apiRequest<{
        proposal: { explanation: string; proposedContent: string; source: string };
      }>(`/api/projects/${projectId}/git/conflicts/ai-propose`, {
        method: 'POST',
        body: { filePath: activeConflict.path, provider: aiProvider },
      });
      setAiProposal(res.proposal);
      setCustomContent(res.proposal.proposedContent);
      setConflictViewTab('working');
      onNotice('Loaded AI conflict resolution proposal into editor for inspection.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'AI conflict preview failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Branch Management */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">Local & Remote Branches</h2>
            </div>
            {gitStatus.upstream && (
              <span className="text-[11px] font-mono text-slate-400">
                Upstream: {gitStatus.upstream} (↑{gitStatus.ahead ?? 0} ↓{gitStatus.behind ?? 0})
              </span>
            )}
          </div>

          {pendingSwitchBranch && (
            <div className="p-3 bg-amber-950/40 border border-amber-700/60 rounded-lg text-xs text-amber-200 space-y-2">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Uncommitted changes ({gitStatus.changedFiles.length} file(s)) detected before switching to &ldquo;
                  {pendingSwitchBranch}&rdquo;.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPendingSwitchBranch(null)}
                  className="px-2.5 py-1 bg-slate-800 text-slate-200 rounded"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleCheckout(pendingSwitchBranch, true)}
                  className="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded"
                >
                  Switch Anyway
                </button>
              </div>
            </div>
          )}

          {/* Local Branch List */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-300">Local Branches</div>
            <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
              {(localBranches.length > 0
                ? localBranches
                : gitStatus.branches.map((name) => ({
                    name,
                    current: name === gitStatus.branch,
                    remote: false,
                    upstream: null,
                    ahead: 0,
                    behind: 0,
                  }))
              ).map((b) => (
                <div key={b.name} className="px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`font-mono truncate ${
                          b.current ? 'text-emerald-400 font-semibold' : 'text-slate-200'
                        }`}
                      >
                        {b.current ? `* ${b.name}` : b.name}
                      </span>
                      {b.upstream && (
                        <span className="text-[10px] font-mono text-slate-500">
                          → {b.upstream} (↑{b.ahead} ↓{b.behind})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!b.current && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCheckout(b.name)}
                            className="px-2 py-0.5 text-[11px] bg-[#1B2538] hover:bg-[#24324B] text-slate-200 rounded"
                          >
                            Switch
                          </button>
                          <button
                            type="button"
                            title="Delete branch"
                            onClick={() =>
                              setConfirmDeleteBranch(confirmDeleteBranch === b.name ? null : b.name)
                            }
                            className="p-1 text-slate-400 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {confirmDeleteBranch === b.name && (
                    <div className="p-2 bg-rose-950/40 border border-rose-800/60 rounded text-[11px] text-rose-200 flex flex-wrap items-center justify-between gap-2">
                      <span>Delete local branch &ldquo;{b.name}&rdquo;?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteBranch(null)}
                          className="px-2 py-0.5 bg-slate-800 rounded"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBranch(b.name, true)}
                          className="px-2 py-0.5 bg-amber-700 hover:bg-amber-600 text-white rounded"
                        >
                          Queue Approval
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBranch(b.name, false)}
                          className="px-2 py-0.5 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
                        >
                          Confirm Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {remoteBranches.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-400">
                Remote Tracking Branches ({remoteBranches.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {remoteBranches.map((rb) => (
                  <span
                    key={rb.name}
                    className="px-2 py-0.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded text-slate-400"
                  >
                    {rb.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Create / Rename / Upstream Forms */}
          <form onSubmit={handleCreateBranch} className="flex items-center gap-2">
            <input
              type="text"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              placeholder="New branch (e.g. feature/auth-fix)"
              className="flex-1 px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg whitespace-nowrap"
            >
              Create Branch
            </button>
          </form>

          <form onSubmit={handleRenameBranch} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={renameOld}
              onChange={(e) => setRenameOld(e.target.value)}
              placeholder="Current name"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <input
              type="text"
              value={renameNew}
              onChange={(e) => setRenameNew(e.target.value)}
              placeholder="New branch name"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
            >
              Rename Branch
            </button>
          </form>

          <form onSubmit={handleSetUpstream} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={upstreamBranch}
              onChange={(e) => setUpstreamBranch(e.target.value)}
              placeholder="Local branch"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <input
              type="text"
              value={upstreamTarget}
              onChange={(e) => setUpstreamTarget(e.target.value)}
              placeholder="origin/main"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
            >
              Set Upstream
            </button>
          </form>
        </section>

        {/* Remotes, Sync & Branch Comparison */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-5">
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-white">Remotes & Remote Sync</h2>
            <form onSubmit={handleSaveRemote} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                value={remoteName}
                onChange={(e) => setRemoteName(e.target.value)}
                placeholder="origin"
                className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={remoteUrlInput}
                onChange={(e) => setRemoteUrlInput(e.target.value)}
                placeholder="https://github.com/owner/repo.git"
                className="sm:col-span-2 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
              >
                Save Remote
              </button>
            </form>

            {(gitStatus.remotes || []).length > 0 && (
              <div className="text-[11px] font-mono text-slate-400 space-y-1 bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5">
                {gitStatus.remotes!.map((r) => (
                  <div key={r.name} className="truncate">
                    <span className="text-slate-200 mr-2">{r.name}</span>
                    {r.fetchUrl}
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleFetch()}
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-lg flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Fetch</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePull(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-lg flex items-center gap-1.5"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                <span>Pull</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRequestPush()}
                disabled={forcePushRequested && !confirmForcePush}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center gap-1.5"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                <span>{forcePushRequested ? 'Queue Force Push Approval' : 'Queue Push Approval'}</span>
              </button>
            </div>

            {pendingPullConfirm && (
              <div className="p-3 bg-amber-950/40 border border-amber-700/60 rounded-lg text-xs text-amber-200 flex items-center justify-between gap-3">
                <span>Uncommitted local changes exist. Pull anyway?</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPendingPullConfirm(false)}
                    className="px-2 py-1 bg-slate-800 rounded"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePull(true)}
                    className="px-2 py-1 bg-amber-600 text-white rounded font-medium"
                  >
                    Pull Anyway
                  </button>
                </div>
              </div>
            )}

            <div className="pt-2 space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  checked={forcePushRequested}
                  onChange={(e) => {
                    setForcePushRequested(e.target.checked);
                    if (!e.target.checked) setConfirmForcePush(false);
                  }}
                />
                <span>Use force push (--force-with-lease)</span>
              </label>
              {forcePushRequested && (
                <label className="flex items-center gap-2 p-2.5 bg-rose-950/40 border border-rose-800/60 rounded-lg text-xs text-rose-200">
                  <input
                    type="checkbox"
                    checked={confirmForcePush}
                    onChange={(e) => setConfirmForcePush(e.target.checked)}
                  />
                  <span>
                    High-Risk Confirmation: Force pushing can overwrite remote commit history.
                  </span>
                </label>
              )}
            </div>
          </div>

          {/* Compare Branches */}
          <div className="border-t border-slate-800/80 pt-4 space-y-3">
            <h3 className="text-xs font-semibold text-white">Compare Branches / Refs</h3>
            <form onSubmit={handleCompareBranches} className="flex items-center gap-2">
              <input
                type="text"
                value={compareBase}
                onChange={(e) => setCompareBase(e.target.value)}
                placeholder="main"
                className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <span className="text-xs text-slate-500">vs</span>
              <input
                type="text"
                value={compareTarget}
                onChange={(e) => setCompareTarget(e.target.value)}
                placeholder="HEAD"
                className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
              >
                Compare
              </button>
            </form>
            {compareResult && (
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs space-y-2">
                <div className="font-mono text-slate-300">
                  {compareResult.baseRef}..{compareResult.targetRef} · Commits:{' '}
                  <span className="text-[#60A5FA]">{compareResult.commits.length}</span> ·{' '}
                  <span className="text-emerald-400">+{compareResult.diff.additions}</span>{' '}
                  <span className="text-rose-400">-{compareResult.diff.deletions}</span>
                </div>
                {compareResult.commits.slice(0, 6).map((c) => (
                  <div key={c.fullHash || c.hash} className="font-mono text-[11px] text-slate-400 truncate">
                    <span className="text-[#60A5FA]">{c.hash}</span> {c.message}
                  </div>
                ))}
                {compareResult.diff.diffText && (
                  <pre className="p-2 bg-[#111827] border border-slate-800 rounded text-[11px] font-mono text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap">
                    {compareResult.diff.diffText}
                  </pre>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Git Merge Conflict Resolver */}
      {(gitStatus.inMergeConflict || conflicts.length > 0) && (
        <section className="bg-[#111827] border border-rose-800/70 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-rose-300">
              <ShieldAlert className="w-5 h-5" />
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Merge Conflict Resolver ({conflicts.length} conflicted file(s))
                </h2>
                <p className="text-xs text-slate-400">
                  Inspect Ours / Theirs / Base revisions, resolve conflicts, stage each file, then continue or abort the merge.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmAbortMerge(true)}
                className="px-3 py-1.5 text-xs font-medium text-rose-200 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800 rounded-lg"
              >
                Abort Merge
              </button>
              <button
                type="button"
                disabled={conflicts.length > 0}
                onClick={async () => {
                  try {
                    const res = await apiRequest<{ git: GitLocalStatus }>(
                      `/api/projects/${projectId}/git/merge/continue`,
                      { method: 'POST', body: {} },
                    );
                    onGitUpdated(res.git);
                    onNotice('Merge completed and recorded in Project Memory.');
                  } catch (err) {
                    onError(err instanceof Error ? err.message : 'Continue merge failed');
                  }
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded-lg flex items-center gap-1.5"
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>Continue Merge</span>
              </button>
            </div>
          </div>

          {confirmAbortMerge && (
            <div className="p-3 bg-rose-950/50 border border-rose-700 rounded-lg flex items-center justify-between text-xs text-rose-200">
              <span>Aborting merge will discard the in-progress merge state.</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAbortMerge(false)}
                  className="px-2.5 py-1 bg-slate-800 rounded"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await apiRequest<{ git: GitLocalStatus }>(
                        `/api/projects/${projectId}/git/merge/abort`,
                        { method: 'POST' },
                      );
                      setConfirmAbortMerge(false);
                      onGitUpdated(res.git);
                      onNotice('Aborted merge cleanly.');
                    } catch (err) {
                      onError(err instanceof Error ? err.message : 'Abort merge failed');
                    }
                  }}
                  className="px-2.5 py-1 bg-rose-600 text-white rounded font-medium"
                >
                  Confirm Abort
                </button>
              </div>
            </div>
          )}

          {activeConflict && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-3 space-y-1.5">
                {conflicts.map((c) => (
                  <button
                    key={c.path}
                    type="button"
                    onClick={() => {
                      setSelectedConflictPath(c.path);
                      setCustomContent(c.workingContent);
                      setAiProposal(null);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs font-mono rounded-lg border ${
                      c.path === activeConflict.path
                        ? 'bg-[#1B2538] border-[#3B82F6] text-white'
                        : 'bg-[#0B0F17] border-slate-800 text-slate-300'
                    }`}
                  >
                    <div>{c.path}</div>
                    <div className="text-[10px] text-rose-400">
                      {c.conflictBlockCount} conflict marker(s)
                    </div>
                  </button>
                ))}
              </div>

              <div className="lg:col-span-9 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {(['working', 'ours', 'theirs', 'base'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setConflictViewTab(tab)}
                        className={`px-2.5 py-1 text-xs rounded-md capitalize ${
                          conflictViewTab === tab
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-[#0B0F17] text-slate-300 border border-slate-800'
                        }`}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleResolveConflict('ours')}
                      className="px-2.5 py-1 text-xs bg-[#1B2538] hover:bg-[#24324B] text-white rounded"
                    >
                      Accept Ours
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResolveConflict('theirs')}
                      className="px-2.5 py-1 text-xs bg-[#1B2538] hover:bg-[#24324B] text-white rounded"
                    >
                      Accept Theirs
                    </button>
                    <select
                      aria-label="Conflict AI provider"
                      value={aiProvider}
                      onChange={(e) => setAiProvider(e.target.value as AiProviderId)}
                      className="px-2 py-1 text-xs bg-[#0B0F17] border border-slate-700 rounded text-slate-300"
                    >
                      <option value="gemini">Gemini</option>
                      <option value="openai_api">OpenAI API</option>
                      <option value="openai_codex">Codex</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleAiProposeConflict()}
                      className="px-2.5 py-1 text-xs bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded flex items-center gap-1"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>AI Propose</span>
                    </button>
                  </div>
                </div>

                {aiProposal && (
                  <div className="p-2.5 bg-sky-950/40 border border-sky-800/60 rounded-lg text-xs text-sky-200">
                    {aiProposal.explanation} (Review in editor below before saving.)
                  </div>
                )}

                {conflictViewTab === 'working' ? (
                  <div className="space-y-2">
                    <textarea
                      aria-label="Resolved file content"
                      rows={12}
                      value={customContent}
                      onChange={(e) => setCustomContent(e.target.value)}
                      className="w-full p-3 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded-lg text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => void handleResolveConflict('custom')}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg"
                    >
                      Save Custom Resolution & Stage File
                    </button>
                  </div>
                ) : (
                  <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono text-slate-200 max-h-72 overflow-auto whitespace-pre">
                    {conflictViewTab === 'ours'
                      ? activeConflict.oursContent || '(No ours version available)'
                      : conflictViewTab === 'theirs'
                        ? activeConflict.theirsContent || '(No theirs version available)'
                        : activeConflict.baseContent || '(No common base version available)'}
                  </pre>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
