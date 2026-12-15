import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { GitBranch, GitCommitHorizontal, UploadCloud, DownloadCloud, ExternalLink, Wrench } from 'lucide-react';
import { apiRequest, formatRelativeTime, isTrustedOAuthOrigin } from '../lib/api';
import type {
  GitHubIssueSummary,
  GitHubRepoSummary,
  GitLocalStatus,
  ProjectRecord,
} from '../types/smartcode';

interface GitHubViewProps {
  project: ProjectRecord | null;
  onProjectCloned?: (projectId: string) => void;
  onRefreshDashboard: () => void;
}

export function GitHubView({ project, onProjectCloned, onRefreshDashboard }: GitHubViewProps) {
  const [gitStatus, setGitStatus] = useState<GitLocalStatus | null>(null);
  const [ghStatus, setGhStatus] = useState<{
    connected: boolean;
    accountLogin: string | null;
    oauthConfigured: boolean;
    callbackUrl: string;
  } | null>(null);

  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [issues, setIssues] = useState<GitHubIssueSummary[]>([]);

  const [branchName, setBranchName] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [issueNumberInput, setIssueNumberInput] = useState('');
  const [cloneRepoInput, setCloneRepoInput] = useState('');
  const [cloning, setCloning] = useState(false);

  const [prRepoInput, setPrRepoInput] = useState('');
  const [prTitleInput, setPrTitleInput] = useState('');
  const [prBaseInput, setPrBaseInput] = useState('main');

  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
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

  const loadGitAndGitHub = useCallback(async () => {
    if (!project) return;
    try {
      const [localRes, statusRes] = await Promise.all([
        apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git`),
        apiRequest<{
          connected: boolean;
          accountLogin: string | null;
          oauthConfigured: boolean;
          callbackUrl: string;
        }>('/api/github/status'),
      ]);
      setGitStatus(localRes.git);
      setGhStatus(statusRes);

      if (statusRes.connected) {
        const repoRes = await apiRequest<{ repos: GitHubRepoSummary[] }>('/api/github/repos');
        setRepos(repoRes.repos);
        if (!selectedRepo && repoRes.repos[0]) {
          setSelectedRepo(repoRes.repos[0].fullName);
        }
      } else {
        setRepos([]);
        setIssues([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Git/GitHub status');
    }
  }, [project, selectedRepo]);

  useEffect(() => {
    void loadGitAndGitHub();
  }, [loadGitAndGitHub]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setNotice('GitHub account connected via official OAuth 2.0.');
        void loadGitAndGitHub();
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
  }, [loadGitAndGitHub, onRefreshDashboard]);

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
        await loadGitAndGitHub();
        onRefreshDashboard();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start GitHub OAuth');
    }
  };

  const handleDisconnectGitHub = async () => {
    setError(null);
    try {
      await apiRequest('/api/github/disconnect', { method: 'POST' });
      setNotice('Disconnected GitHub OAuth session.');
      await loadGitAndGitHub();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    }
  };

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !branchName.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git/branch`, {
        method: 'POST',
        body: { name: branchName.trim(), mode: 'create' },
      });
      setGitStatus(res.git);
      setBranchName('');
      setNotice(`Created and switched to branch "${res.git.branch}".`);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Branch creation failed');
    }
  };

  const handleCheckoutBranch = async (name: string) => {
    if (!project) return;
    setError(null);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git/branch`, {
        method: 'POST',
        body: { name, mode: 'checkout' },
      });
      setGitStatus(res.git);
      setNotice(`Checked out branch "${name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed');
    }
  };

  const handleCommit = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !commitMessage.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git/commit`, {
        method: 'POST',
        body: { message: commitMessage.trim() },
      });
      setGitStatus(res.git);
      setCommitMessage('');
      setNotice('Committed staged workspace changes locally.');
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Commit failed');
    }
  };

  const handleRequestPush = async () => {
    if (!project) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/git/push-request`, {
        method: 'POST',
        body: { remote: 'origin', branch: gitStatus?.branch || 'main' },
      });
      setNotice('Git push queued for explicit approval in AI Coding Assistant.');
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Push request failed');
    }
  };

  const handleLoadIssues = async (repoName: string) => {
    setSelectedRepo(repoName);
    if (!repoName) return;
    setError(null);
    try {
      const res = await apiRequest<{ issues: GitHubIssueSummary[] }>(
        `/api/github/issues?repo=${encodeURIComponent(repoName)}`,
      );
      setIssues(res.issues);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch GitHub issues');
    }
  };

  const handleFixIssue = async (issueNum: number) => {
    if (!project || !selectedRepo) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/github/fix-issue`, {
        method: 'POST',
        body: { ownerRepo: selectedRepo, issueNumber: issueNum },
      });
      setNotice(
        `Analyzed GitHub Issue #${issueNum}, applied fix with tests, and queued a Pull Request approval in AI Coding Assistant.`,
      );
      await loadGitAndGitHub();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Issue fix failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCloneRepository = async (e: FormEvent) => {
    e.preventDefault();
    const target = cloneRepoInput.trim() || selectedRepo.trim();
    if (!target) return;
    setCloning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ project: ProjectRecord }>('/api/github/clone', {
        method: 'POST',
        body: { repo: target },
      });
      setCloneRepoInput('');
      setNotice(`Cloned "${target}" into local workspace "${res.project.name}".`);
      onRefreshDashboard();
      if (onProjectCloned) {
        onProjectCloned(res.project.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Repository clone failed');
    } finally {
      setCloning(false);
    }
  };

  const handleQueuePullRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    const ownerRepo = prRepoInput.trim() || selectedRepo.trim();
    const title = prTitleInput.trim();
    const head = gitStatus?.branch || 'main';
    if (!ownerRepo || !title) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/github/pr-request`, {
        method: 'POST',
        body: {
          ownerRepo,
          title,
          head,
          base: prBaseInput.trim() || 'main',
          body: `Prepared from local branch \`${head}\` in SmartCode workspace "${project.name}".`,
        },
      });
      setPrTitleInput('');
      setNotice(`Pull Request "${title}" queued for explicit approval in AI Coding Assistant.`);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to queue Pull Request');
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
    <div className="space-y-6">
      {/* GitHub Official OAuth Header */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-white">Git & GitHub Integration</h1>
          <p className="text-xs text-slate-400 mt-1">
            {ghStatus?.connected
              ? `Connected to GitHub as @${ghStatus.accountLogin || 'authenticated-user'} via official OAuth 2.0.`
              : ghStatus?.oauthConfigured
                ? 'GitHub OAuth App is configured. Connect your account to list repositories, analyze issues, and prepare approval-gated Pull Requests.'
                : `GitHub OAuth App credentials are not configured yet. Register callback URL ${
                    ghStatus?.callbackUrl || `${window.location.origin}/auth/callback`
                  } and set GITHUB_CLIENT_ID & GITHUB_CLIENT_SECRET in server secrets.`}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {ghStatus?.connected ? (
            <button
              type="button"
              onClick={() => void handleDisconnectGitHub()}
              className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg whitespace-nowrap"
            >
              Disconnect GitHub
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectGitHub()}
              disabled={connecting}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {connecting ? 'Connecting...' : 'Connect GitHub'}
            </button>
          )}
        </div>
      </section>

      {error && (
        <div role="alert" className="p-3.5 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-xl">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-xl">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Local Git Operations */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">Local Workspace Git</h2>
            </div>
            {gitStatus?.isGitRepo && (
              <span className="text-xs font-mono text-emerald-400">
                Branch: {gitStatus.branch}
              </span>
            )}
          </div>

          {!gitStatus?.isGitRepo ? (
            <div className="p-6 space-y-3">
              <p className="text-xs text-slate-400">
                This local workspace does not have a Git repository initialized yet.
              </p>
              <button
                type="button"
                onClick={async () => {
                  const res = await apiRequest<{ git: GitLocalStatus }>(
                    `/api/projects/${project.id}/git/init`,
                    { method: 'POST' },
                  );
                  setGitStatus(res.git);
                  setNotice('Initialized local Git repository on branch main.');
                }}
                className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg"
              >
                Initialize Local Git Repo
              </button>
            </div>
          ) : (
            <div className="p-5 space-y-5">
              {/* Branches */}
              <div>
                <div className="text-xs font-medium text-slate-300 mb-2">
                  Branches ({gitStatus.branches.length})
                </div>
                <div className="flex flex-wrap items-center gap-2 mb-3">
                  {gitStatus.branches.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => void handleCheckoutBranch(b)}
                      className={`px-2.5 py-1 text-xs font-mono rounded-md transition-colors ${
                        b === gitStatus.branch
                          ? 'bg-[#1B2538] text-white border border-[#3B82F6]/60'
                          : 'bg-[#0B0F17] text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
                <form onSubmit={handleCreateBranch} className="flex items-center gap-2">
                  <label htmlFor="new-branch-input" className="sr-only">
                    New branch name
                  </label>
                  <input
                    id="new-branch-input"
                    type="text"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    placeholder="feature/fix-issue-102"
                    className="flex-1 px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg whitespace-nowrap"
                  >
                    Create Branch
                  </button>
                </form>
              </div>

              {/* Working Tree & Commit */}
              <div className="border-t border-slate-800/80 pt-4">
                <div className="text-xs font-medium text-slate-300 mb-2">
                  Uncommitted Changes ({gitStatus.changedFiles.length})
                </div>
                {gitStatus.changedFiles.length === 0 ? (
                  <p className="text-xs text-slate-500 mb-3">Working tree is clean.</p>
                ) : (
                  <div className="mb-3 space-y-1 font-mono text-xs bg-[#0B0F17] border border-slate-800 rounded-lg p-3 max-h-32 overflow-y-auto">
                    {gitStatus.changedFiles.map((f, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="text-amber-400 w-5">{f.status}</span>
                        <span className="text-slate-300">{f.path}</span>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleCommit} className="flex items-center gap-2">
                  <label htmlFor="commit-message-input" className="sr-only">
                    Commit message
                  </label>
                  <input
                    id="commit-message-input"
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="Commit message..."
                    className="flex-1 px-3 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="submit"
                    disabled={!commitMessage.trim() || gitStatus.changedFiles.length === 0}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center gap-1 whitespace-nowrap"
                  >
                    <GitCommitHorizontal className="w-3.5 h-3.5" />
                    <span>Commit</span>
                  </button>
                </form>

                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRequestPush()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Request Approved Push</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setError(null);
                      try {
                        const r = await apiRequest<{ output: string }>(
                          `/api/projects/${project.id}/git/pull`,
                          { method: 'POST' },
                        );
                        setNotice(r.output);
                        await loadGitAndGitHub();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Git pull failed');
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-300 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <DownloadCloud className="w-3.5 h-3.5" />
                    <span>Pull</span>
                  </button>
                </div>
              </div>

              {/* Recent Commits */}
              <div className="border-t border-slate-800/80 pt-4">
                <div className="text-xs font-medium text-slate-300 mb-2">Recent Commits</div>
                <div className="divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
                  {gitStatus.commits.map((c) => (
                    <div key={c.hash} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono text-[#60A5FA] mr-2">{c.hash}</span>
                        <span className="text-slate-200">{c.message}</span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                        {formatRelativeTime(c.date)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* GitHub Repositories & Issue Fix Automation */}
        <section className="xl:col-span-6 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-white">
            GitHub Repositories & Issue Fix Workflow
          </h2>

          {!ghStatus?.connected ? (
            <div className="p-5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2 text-xs text-slate-400">
              <div className="font-medium text-slate-200">GitHub OAuth Required</div>
              <p>
                Connect your GitHub account via official OAuth 2.0 above to browse real
                repositories, inspect open issues, run autonomous &ldquo;Fix GitHub Issue #N&rdquo;
                workflows, and create approval-gated Pull Requests.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="gh-repo-select" className="sr-only">
                  GitHub Repository
                </label>
                <select
                  id="gh-repo-select"
                  value={selectedRepo}
                  onChange={(e) => void handleLoadIssues(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
                >
                  <option value="">Select repository...</option>
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} ({r.openIssuesCount} open issues)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleLoadIssues(selectedRepo)}
                  disabled={!selectedRepo}
                  className="px-3 py-2 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 rounded-lg whitespace-nowrap"
                >
                  Load Issues
                </button>
              </div>

              {/* Direct Issue Number Fix Trigger */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(issueNumberInput);
                  if (num > 0) void handleFixIssue(num);
                }}
                className="flex items-center gap-2"
              >
                <label htmlFor="fix-issue-num" className="sr-only">
                  GitHub Issue Number
                </label>
                <input
                  id="fix-issue-num"
                  type="number"
                  min={1}
                  value={issueNumberInput}
                  onChange={(e) => setIssueNumberInput(e.target.value)}
                  placeholder="Issue # (e.g., 102)"
                  className="w-40 px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={busy || !selectedRepo || !issueNumberInput}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{busy ? 'Analyzing Issue...' : 'Fix GitHub Issue & Prepare PR'}</span>
                </button>
              </form>

              {/* Issue List */}
              <div className="divide-y divide-slate-800/70 max-h-60 overflow-y-auto">
                {issues.length === 0 ? (
                  <p className="text-xs text-slate-400 py-3">
                    Select a repository and click Load Issues to view open GitHub issues.
                  </p>
                ) : (
                  issues.map((issue) => (
                    <div key={issue.number} className="py-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white">
                          <span className="font-mono text-slate-400 mr-1.5">#{issue.number}</span>
                          {issue.title}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {issue.labels.join(', ') || 'No labels'} ·{' '}
                          {formatRelativeTime(issue.createdAt)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFixIssue(issue.number)}
                          className="px-2.5 py-1 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-md whitespace-nowrap"
                        >
                          Fix Issue
                        </button>
                        <a
                          href={issue.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open Issue #${issue.number} on GitHub`}
                          className="p-1.5 text-slate-400 hover:text-white"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {/* Clone GitHub Repository into Local Workspace */}
          <div className="border-t border-slate-800/80 pt-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-white">
              Clone GitHub Repository into Local Workspace
            </h3>
            <p className="text-[11px] text-slate-400">
              Only official <code className="text-slate-300">https://github.com/owner/repo</code>{' '}
              URLs or <code className="text-slate-300">owner/repo</code> identifiers are permitted.
              OAuth credentials are never written to <code className="text-slate-300">.git/config</code>.
            </p>
            <form onSubmit={handleCloneRepository} className="flex items-center gap-2">
              <label htmlFor="clone-repo-input" className="sr-only">
                GitHub repository to clone
              </label>
              <input
                id="clone-repo-input"
                type="text"
                value={cloneRepoInput}
                onChange={(e) => setCloneRepoInput(e.target.value)}
                placeholder={selectedRepo || 'owner/repository or https://github.com/owner/repo'}
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <button
                type="submit"
                disabled={cloning || (!cloneRepoInput.trim() && !selectedRepo.trim())}
                className="px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 rounded-lg whitespace-nowrap"
              >
                {cloning ? 'Cloning...' : 'Clone Locally'}
              </button>
            </form>
          </div>

          {/* Approval-Gated Pull Request Preparation */}
          <div className="border-t border-slate-800/80 pt-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-white">
              Prepare Pull Request (Requires Approval)
            </h3>
            <form onSubmit={handleQueuePullRequest} className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  aria-label="Target GitHub repository"
                  type="text"
                  value={prRepoInput}
                  onChange={(e) => setPrRepoInput(e.target.value)}
                  placeholder={selectedRepo || 'owner/repo'}
                  className="px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
                />
                <input
                  aria-label="Base branch"
                  type="text"
                  value={prBaseInput}
                  onChange={(e) => setPrBaseInput(e.target.value)}
                  placeholder="main"
                  className="px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  aria-label="Pull request title"
                  type="text"
                  value={prTitleInput}
                  onChange={(e) => setPrTitleInput(e.target.value)}
                  placeholder="PR title (queued for approval before publishing)"
                  className="flex-1 px-3 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={!prTitleInput.trim() || (!prRepoInput.trim() && !selectedRepo.trim())}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg whitespace-nowrap"
                >
                  Queue PR Approval
                </button>
              </div>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
