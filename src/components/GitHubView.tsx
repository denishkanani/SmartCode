import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  Globe,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import { apiRequest, isTrustedOAuthOrigin } from '../lib/api';
import { SourceControlPanel } from './github/SourceControlPanel';
import { BranchesConflictsPanel } from './github/BranchesConflictsPanel';
import { GitHubReposIssuesPanel } from './github/GitHubReposIssuesPanel';
import { PullRequestsSolverPanel } from './github/PullRequestsSolverPanel';
import type {
  ApprovalRecord,
  GitHubAuthStatus,
  GitHubRepoSummary,
  GitLocalStatus,
  ProjectRecord,
} from '../types/smartcode';

interface GitHubViewProps {
  project: ProjectRecord | null;
  onProjectCloned?: (projectId: string) => void;
  onRefreshDashboard: () => void;
}

type GitHubWorkbenchTab =
  | 'source'
  | 'branches'
  | 'repos_issues'
  | 'pull_requests'
  | 'issue_solver';

const GIT_APPROVAL_TYPES = new Set([
  'git_push',
  'git_push_force',
  'git_branch_delete',
  'github_issue_write',
  'github_pr',
  'github_pr_merge',
]);

export function GitHubView({ project, onProjectCloned, onRefreshDashboard }: GitHubViewProps) {
  const [activeTab, setActiveTab] = useState<GitHubWorkbenchTab>('source');
  const [gitStatus, setGitStatus] = useState<GitLocalStatus | null>(null);
  const [ghStatus, setGhStatus] = useState<GitHubAuthStatus | null>(null);
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRecord[]>([]);
  const [solverIssueTarget, setSolverIssueTarget] = useState<number | null>(null);

  const [connecting, setConnecting] = useState(false);
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);
  const [quickBranchOpen, setQuickBranchOpen] = useState(false);
  const [quickBranchName, setQuickBranchName] = useState('');
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const loadAll = useCallback(
    async (verifyRemoteToken = false) => {
      if (!project) return;
      try {
        const statusPath = verifyRemoteToken ? '/api/github/status?verify=true' : '/api/github/status';
        const [localRes, statusRes, approvalsRes] = await Promise.all([
          apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git`),
          apiRequest<GitHubAuthStatus>(statusPath),
          apiRequest<{ approvals: ApprovalRecord[] }>(`/api/projects/${project.id}/approvals`),
        ]);

        setGitStatus(localRes.git);
        setGhStatus(statusRes);
        setPendingApprovals(
          approvalsRes.approvals.filter(
            (a) => a.status === 'pending' && GIT_APPROVAL_TYPES.has(a.actionType),
          ),
        );

        if (localRes.git.ownerRepo && !selectedRepo) {
          setSelectedRepo(localRes.git.ownerRepo);
        }

        if (statusRes.connected) {
          try {
            const repoRes = await apiRequest<{ repos: GitHubRepoSummary[] }>('/api/github/repos');
            setRepos(repoRes.repos);
            if (!selectedRepo && !localRes.git.ownerRepo && repoRes.repos[0]) {
              setSelectedRepo(repoRes.repos[0].fullName);
            }
          } catch {
            // Token rate limit or scope notice surfaced via ghStatus
          }
        } else {
          setRepos([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Git & GitHub state');
      }
    },
    [project, selectedRepo],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(null);
        setNotice('GitHub account connected via official OAuth 2.0 (PKCE).');
        void loadAll(true);
        onRefreshDashboard();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(event.data.error || 'GitHub OAuth failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [loadAll, onRefreshDashboard]);

  const handleConnectGitHub = async () => {
    setError(null);
    setNotice(null);
    setConnecting(true);
    try {
      const { url } = await apiRequest<{ url: string }>('/api/github/auth/url');
      const popup = window.open(url, 'smartcode_github_oauth', 'width=640,height=740');
      if (!popup) {
        setConnecting(false);
        setError('Please allow popups for this site to complete GitHub OAuth.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        await loadAll(false);
        onRefreshDashboard();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start GitHub OAuth');
    }
  };

  const handleVerifyToken = async () => {
    setVerifyingToken(true);
    setError(null);
    try {
      await loadAll(true);
      setNotice('Verified live GitHub OAuth session status.');
    } finally {
      setVerifyingToken(false);
    }
  };

  const handleDisconnectGitHub = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; remoteRevoked: boolean }>(
        '/api/github/disconnect',
        { method: 'POST' },
      );
      setNotice(
        res.remoteRevoked
          ? 'Disconnected GitHub OAuth session and revoked remote OAuth token.'
          : 'Disconnected local GitHub OAuth session.',
      );
      await loadAll(false);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'approved' | 'rejected',
  ) => {
    setResolvingApprovalId(approvalId);
    setError(null);
    try {
      await apiRequest(`/api/approvals/${approvalId}/resolve`, {
        method: 'POST',
        body: { decision },
      });
      setNotice(
        decision === 'approved'
          ? 'Approved and executed queued Git / GitHub operation.'
          : 'Rejected queued Git / GitHub operation.',
      );
      await loadAll(false);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    } finally {
      setResolvingApprovalId(null);
    }
  };

  const handleQuickCheckoutBranch = async (branchName: string) => {
    if (!project || !branchName || branchName === gitStatus?.branch) return;
    setSwitchingBranch(true);
    setError(null);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${project.id}/git/branch`,
        {
          method: 'POST',
          body: { name: branchName, mode: 'checkout', confirmWithUncommitted: false },
        },
      );
      setGitStatus(res.git);
      setNotice(`Switched to branch "${res.git.branch}".`);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch branch (check uncommitted changes in Branches tab).');
    } finally {
      setSwitchingBranch(false);
    }
  };

  const handleQuickCreateBranch = async () => {
    if (!project || !quickBranchName.trim()) return;
    setSwitchingBranch(true);
    setError(null);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${project.id}/git/branch`,
        {
          method: 'POST',
          body: { name: quickBranchName.trim(), mode: 'create' },
        },
      );
      setGitStatus(res.git);
      setQuickBranchName('');
      setQuickBranchOpen(false);
      setNotice(`Created and checked out branch "${res.git.branch}".`);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create branch');
    } finally {
      setSwitchingBranch(false);
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to manage Git and GitHub workflows.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Official GitHub OAuth & Identity Header */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold text-white">Git & GitHub Workbench</h1>
              {ghStatus?.connected ? (
                <span className="px-2 py-0.5 text-[11px] font-medium bg-emerald-950/50 text-emerald-300 border border-emerald-800/60 rounded">
                  OAuth Connected (@{ghStatus.accountLogin || 'github-user'})
                </span>
              ) : ghStatus?.tokenState === 'expired_or_revoked' ? (
                <span className="px-2 py-0.5 text-[11px] font-medium bg-rose-950/50 text-rose-300 border border-rose-800/60 rounded">
                  Token Expired / Revoked
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[11px] font-medium bg-slate-800 text-slate-300 rounded">
                  {ghStatus?.oauthConfigured ? 'Not Connected' : 'OAuth App Unconfigured'}
                </span>
              )}
              {gitStatus?.gitInstalled && (
                <span className="px-2 py-0.5 text-[11px] font-mono bg-[#0B0F17] text-slate-400 border border-slate-800 rounded">
                  {gitStatus.gitVersion || 'git installed'}
                </span>
              )}
            </div>

            <p className="text-xs text-slate-400">
              {ghStatus?.connected
                ? `Authenticated${ghStatus.accountName ? ` as ${ghStatus.accountName}` : ''} via official OAuth 2.0 + PKCE. Granted scopes: ${
                    ghStatus.grantedScopes.length ? ghStatus.grantedScopes.join(', ') : 'default'
                  }.`
                : ghStatus?.oauthConfigured
                  ? `Official GitHub OAuth 2.0 (PKCE) ready. Required scopes: ${ghStatus.requiredScopes.join(', ')}.`
                  : `Missing server GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET. Register OAuth App callback URL ${
                      ghStatus?.callbackUrl || `${window.location.origin}/auth/callback`
                    } in server secrets to enable GitHub login.`}
            </p>
            {ghStatus?.warning && (
              <p className="text-xs text-amber-300">{ghStatus.warning}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadAll(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-lg flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            {ghStatus?.connected ? (
              <>
                <button
                  type="button"
                  disabled={verifyingToken}
                  onClick={() => void handleVerifyToken()}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
                >
                  {verifyingToken ? 'Verifying...' : 'Verify Session'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnectGitHub()}
                  className="px-3.5 py-1.5 text-xs font-medium text-rose-200 bg-rose-950/50 hover:bg-rose-900/60 border border-rose-800/60 rounded-lg"
                >
                  Disconnect & Revoke
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnectGitHub()}
                disabled={connecting}
                className="px-4 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
              >
                {connecting ? 'Connecting...' : 'Connect GitHub'}
              </button>
            )}
          </div>
        </div>

        {/* Git Dashboard Summary Metrics */}
        {gitStatus?.isGitRepo ? (
          <div className="space-y-3 pt-4 border-t border-slate-800/80 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
              <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>Active Branch</span>
                  <button
                    type="button"
                    onClick={() => setQuickBranchOpen((v) => !v)}
                    className="text-[10px] text-[#60A5FA] hover:underline"
                  >
                    + New
                  </button>
                </div>
                <select
                  aria-label="Switch active Git branch"
                  disabled={switchingBranch}
                  value={gitStatus.branch || ''}
                  onChange={(e) => void handleQuickCheckoutBranch(e.target.value)}
                  className="mt-1 w-full bg-[#111827] border border-slate-700/80 rounded px-1.5 py-0.5 font-mono text-emerald-400 font-semibold focus:outline-none"
                >
                  {(gitStatus.branchDetails || []).filter((b) => !b.remote).length > 0 ? (
                    (gitStatus.branchDetails || [])
                      .filter((b) => !b.remote)
                      .map((b) => (
                        <option key={b.name} value={b.name}>
                          {b.name}
                        </option>
                      ))
                  ) : (
                    <option value={gitStatus.branch || 'HEAD'}>{gitStatus.branch || 'HEAD'}</option>
                  )}
                </select>
              </div>
            <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Upstream Sync</div>
              <div className="mt-0.5 font-mono text-slate-200 truncate">
                {gitStatus.upstream
                  ? `↑${gitStatus.ahead ?? 0} ↓${gitStatus.behind ?? 0}`
                  : 'No upstream'}
              </div>
            </div>
            <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Working Tree</div>
              <div className="mt-0.5 font-mono text-slate-200">
                {gitStatus.changedFiles.length} changed ({gitStatus.stagedFiles?.length ?? 0} staged)
              </div>
            </div>
            <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Diff Stats</div>
              <div className="mt-0.5 font-mono">
                <span className="text-emerald-400">+{gitStatus.diffStats?.additions ?? 0}</span>{' '}
                <span className="text-rose-400">-{gitStatus.diffStats?.deletions ?? 0}</span>
              </div>
            </div>
            <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Latest Commit</div>
              <div className="mt-0.5 font-mono text-slate-200 truncate">
                {gitStatus.commits[0] ? `${gitStatus.commits[0].hash} ${gitStatus.commits[0].message}` : 'None'}
              </div>
            </div>
              <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-[11px] text-slate-400">Remote Repository</div>
                <div className="mt-0.5 font-mono text-slate-200 truncate">
                  {gitStatus.ownerRepo || (gitStatus.remoteUrl ? 'Custom remote' : 'Local only')}
                </div>
              </div>
            </div>
            {quickBranchOpen && (
              <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center gap-2">
                <span className="text-slate-400">Create branch from {gitStatus.branch || 'HEAD'}:</span>
                <input
                  type="text"
                  value={quickBranchName}
                  onChange={(e) => setQuickBranchName(e.target.value)}
                  placeholder="feature/my-change"
                  className="px-2.5 py-1 bg-[#111827] border border-slate-700 rounded font-mono text-white"
                />
                <button
                  type="button"
                  disabled={switchingBranch || !quickBranchName.trim()}
                  onClick={() => void handleQuickCreateBranch()}
                  className="px-3 py-1 bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded font-medium"
                >
                  Create &amp; Checkout
                </button>
                <button
                  type="button"
                  onClick={() => setQuickBranchOpen(false)}
                  className="px-2 py-1 text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-300">
              {gitStatus?.gitInstalled === false
                ? 'Git binary was not detected on PATH. Install Git to enable repository operations.'
                : 'This workspace is not yet a Git repository.'}
            </div>
            <button
              type="button"
              onClick={async () => {
                setError(null);
                try {
                  const res = await apiRequest<{ git: GitLocalStatus }>(
                    `/api/projects/${project.id}/git/init`,
                    { method: 'POST' },
                  );
                  setGitStatus(res.git);
                  setNotice('Initialized local Git repository on branch main.');
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Git init failed');
                }
              }}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg"
            >
              Initialize Git Repository
            </button>
          </div>
        )}

        {gitStatus?.isSubdirectoryOfRepo && (
          <div className="p-2.5 bg-amber-950/30 border border-amber-800/50 rounded-lg text-xs text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Project workspace resides inside a subdirectory of Git root <code className="font-mono">{gitStatus.gitRoot}</code>. Operations execute safely within detected repository root.
            </span>
          </div>
        )}
      </section>

      {/* Merge Conflict Alert */}
      {gitStatus?.inMergeConflict && (
        <div className="p-3.5 bg-rose-950/40 border border-rose-800/70 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <GitMerge className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              Unresolved merge conflicts detected in {gitStatus.conflictedFiles?.length ?? 0} file(s). Open Branches & Conflicts to resolve before committing or pushing.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('branches')}
            className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white font-medium rounded-lg"
          >
            Open Conflict Resolver
          </button>
        </div>
      )}

      {/* Pending Git & GitHub Approvals */}
      {pendingApprovals.length > 0 && (
        <section className="p-4 bg-amber-950/25 border border-amber-800/60 rounded-xl space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            <span>Pending Git & GitHub Approvals ({pendingApprovals.length})</span>
          </div>
          <div className="space-y-2">
            {pendingApprovals.map((app) => (
              <div
                key={app.id}
                className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-white">
                    {app.title}{' '}
                    <span className="ml-1.5 text-[10px] font-mono uppercase text-amber-400">
                      [{app.riskLevel} risk]
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{app.description}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={resolvingApprovalId === app.id}
                    onClick={() => void handleResolveApproval(app.id, 'rejected')}
                    className="px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                  <button
                    type="button"
                    disabled={resolvingApprovalId === app.id}
                    onClick={() => void handleResolveApproval(app.id, 'approved')}
                    className="px-3 py-1 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Approve & Execute</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {error && (
        <div role="alert" className="p-3.5 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-xl flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <nav aria-label="Git and GitHub sections" className="flex flex-wrap gap-2 border-b border-slate-800/80 pb-3">
        {(
          [
            { id: 'source', label: 'Source Control & Diffs', icon: GitCommitHorizontal },
            { id: 'branches', label: 'Branches, Remotes & Conflicts', icon: GitBranch },
            { id: 'repos_issues', label: 'GitHub Repos, Issues & Webhooks', icon: Globe },
            { id: 'pull_requests', label: 'Pull Requests & Preflight', icon: GitPullRequest },
            { id: 'issue_solver', label: 'AI Issue Solver', icon: Wrench },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg flex items-center gap-2 transition-colors ${
                active
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-[#111827] text-slate-300 hover:text-white border border-slate-800/80'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Active Tab Content */}
      {activeTab === 'source' &&
        (gitStatus?.isGitRepo ? (
          <SourceControlPanel
            projectId={project.id}
            gitStatus={gitStatus}
            onGitUpdated={(git) => {
              setGitStatus(git);
              onRefreshDashboard();
            }}
            onNotice={(msg) => {
              setError(null);
              setNotice(msg);
            }}
            onError={(msg) => setError(msg)}
          />
        ) : (
          <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
            Initialize a local Git repository above to inspect diffs, stage hunks, and commit changes.
          </div>
        ))}

      {activeTab === 'branches' &&
        (gitStatus?.isGitRepo ? (
          <BranchesConflictsPanel
            projectId={project.id}
            gitStatus={gitStatus}
            onGitUpdated={(git) => {
              setGitStatus(git);
              onRefreshDashboard();
            }}
            onRefreshAll={() => {
              void loadAll(false);
              onRefreshDashboard();
            }}
            onNotice={(msg) => {
              setError(null);
              setNotice(msg);
            }}
            onError={(msg) => setError(msg)}
          />
        ) : (
          <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
            Initialize a local Git repository above to manage branches, remotes, and merge conflicts.
          </div>
        ))}

      {activeTab === 'repos_issues' && (
        <GitHubReposIssuesPanel
          project={project}
          gitStatus={gitStatus}
          connected={Boolean(ghStatus?.connected)}
          repos={repos}
          selectedRepo={selectedRepo}
          onSelectRepo={setSelectedRepo}
          onReposUpdated={() => void loadAll(false)}
          onGitUpdated={(git) => {
            setGitStatus(git);
            onRefreshDashboard();
          }}
          onProjectCloned={onProjectCloned}
          onSolveIssue={(issueNum) => {
            setSolverIssueTarget(issueNum);
            setActiveTab('issue_solver');
          }}
          onNotice={(msg) => {
            setError(null);
            setNotice(msg);
          }}
          onError={(msg) => setError(msg)}
        />
      )}

      {(activeTab === 'pull_requests' || activeTab === 'issue_solver') && (
        <PullRequestsSolverPanel
          mode={activeTab === 'pull_requests' ? 'prs' : 'solver'}
          project={project}
          gitStatus={gitStatus}
          connected={Boolean(ghStatus?.connected)}
          selectedRepo={selectedRepo}
          initialIssueNumber={solverIssueTarget}
          onRefreshAll={() => {
            void loadAll(false);
            onRefreshDashboard();
          }}
          onNotice={(msg) => {
            setError(null);
            setNotice(msg);
          }}
          onError={(msg) => setError(msg)}
        />
      )}
    </div>
  );
}
