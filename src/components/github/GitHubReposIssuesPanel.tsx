import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  GitCompare,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Unlock,
  Webhook,
  Wrench,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type {
  GitHubIssueComment,
  GitHubIssueSummary,
  GitHubRepoSummary,
  GitHubWebhookEventRecord,
  GitLocalStatus,
  ProjectRecord,
} from '../../types/smartcode';

interface GitHubReposIssuesPanelProps {
  project: ProjectRecord;
  gitStatus: GitLocalStatus | null;
  connected: boolean;
  repos: GitHubRepoSummary[];
  selectedRepo: string;
  onSelectRepo: (repo: string) => void;
  onReposUpdated: () => void;
  onGitUpdated: (git: GitLocalStatus) => void;
  onProjectCloned?: (projectId: string) => void;
  onSolveIssue: (issueNumber: number) => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

export function GitHubReposIssuesPanel({
  project,
  gitStatus,
  connected,
  repos,
  selectedRepo,
  onSelectRepo,
  onReposUpdated,
  onGitUpdated,
  onProjectCloned,
  onSolveIssue,
  onNotice,
  onError,
}: GitHubReposIssuesPanelProps) {
  const [repoSearch, setRepoSearch] = useState('');
  const [repoVisibility, setRepoVisibility] = useState<'all' | 'public' | 'private'>('all');
  const [filteredRepos, setFilteredRepos] = useState<GitHubRepoSummary[]>(repos);

  const [repoDetail, setRepoDetail] = useState<{
    repo: GitHubRepoSummary & {
      language?: string | null;
      archived?: boolean;
      fork?: boolean;
      permissions?: { admin: boolean; push: boolean; pull: boolean };
    };
    branches: Array<{ name: string; protected: boolean; commitSha: string }>;
  } | null>(null);

  const [compareBase, setCompareBase] = useState('main');
  const [compareHead, setCompareHead] = useState(gitStatus?.branch || 'main');
  const [ghComparison, setGhComparison] = useState<{
    status: string;
    aheadBy: number;
    behindBy: number;
    totalCommits: number;
    files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
  } | null>(null);

  const [cloneRepoInput, setCloneRepoInput] = useState('');
  const [cloneDirName, setCloneDirName] = useState('');
  const [clonePreview, setClonePreview] = useState<{
    ownerRepo: string;
    cloneUrl: string;
    targetPath: string;
    exists: boolean;
    nonEmpty: boolean;
  } | null>(null);
  const [cloning, setCloning] = useState(false);

  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState('');
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);

  const [issueState, setIssueState] = useState<'open' | 'closed' | 'all'>('open');
  const [issueLabels, setIssueLabels] = useState('');
  const [issueAssignee, setIssueAssignee] = useState('');
  const [issueQuery, setIssueQuery] = useState('');
  const [issues, setIssues] = useState<GitHubIssueSummary[]>([]);
  const [activeIssue, setActiveIssue] = useState<
    (GitHubIssueSummary & { comments: GitHubIssueComment[] }) | null
  >(null);

  const [showCreateIssue, setShowCreateIssue] = useState(false);
  const [newIssueTitle, setNewIssueTitle] = useState('');
  const [newIssueBody, setNewIssueBody] = useState('');
  const [newIssueLabels, setNewIssueLabels] = useState('');
  const [newIssueAssignees, setNewIssueAssignees] = useState('');
  const [confirmCreateIssue, setConfirmCreateIssue] = useState(false);

  const [commentText, setCommentText] = useState('');
  const [confirmComment, setConfirmComment] = useState(false);

  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editLabels, setEditLabels] = useState('');
  const [editAssignees, setEditAssignees] = useState('');
  const [confirmEditIssue, setConfirmEditIssue] = useState(false);
  const [confirmStateToggle, setConfirmStateToggle] = useState(false);

  const [webhooks, setWebhooks] = useState<{
    events: GitHubWebhookEventRecord[];
    webhookSecretConfigured: boolean;
    webhookEndpoint: string;
  } | null>(null);

  useEffect(() => {
    setFilteredRepos(repos);
  }, [repos]);

  const loadWebhooks = async () => {
    try {
      const res = await apiRequest<{
        events: GitHubWebhookEventRecord[];
        webhookSecretConfigured: boolean;
        webhookEndpoint: string;
      }>(`/api/projects/${project.id}/github/webhooks`);
      setWebhooks(res);
    } catch {
      setWebhooks(null);
    }
  };

  useEffect(() => {
    void loadWebhooks();
  }, [project.id]);

  const handleFilterRepos = async () => {
    if (!connected) return;
    try {
      const params = new URLSearchParams({ visibility: repoVisibility });
      if (repoSearch.trim()) params.set('query', repoSearch.trim());
      const res = await apiRequest<{ repos: GitHubRepoSummary[] }>(
        `/api/github/repos?${params.toString()}`,
      );
      setFilteredRepos(res.repos);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to filter repositories');
    }
  };

  const handleLoadRepoDetail = async (repoFullName: string) => {
    onSelectRepo(repoFullName);
    if (!repoFullName || !connected) return;
    try {
      const res = await apiRequest<{
        repo: GitHubRepoSummary & {
          language?: string | null;
          archived?: boolean;
          fork?: boolean;
          permissions?: { admin: boolean; push: boolean; pull: boolean };
        };
        branches: Array<{ name: string; protected: boolean; commitSha: string }>;
      }>(`/api/github/repo?repo=${encodeURIComponent(repoFullName)}`);
      setRepoDetail(res);
      setCompareBase(res.repo.defaultBranch || 'main');
      setCompareHead(gitStatus?.branch || res.repo.defaultBranch || 'main');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load repository details');
    }
  };

  const handleConnectWorkspaceToRepo = async (repoInfo: GitHubRepoSummary) => {
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${project.id}/git/remotes`,
        {
          method: 'POST',
          body: { name: 'origin', url: repoInfo.cloneUrl },
        },
      );
      onGitUpdated(res.git);
      onNotice(`Connected local repository remote "origin" to ${repoInfo.fullName}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to connect remote repository');
    }
  };

  const handleCompareRemote = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRepo || !compareHead.trim()) return;
    try {
      const params = new URLSearchParams({
        repo: selectedRepo,
        base: compareBase.trim() || 'main',
        head: compareHead.trim(),
      });
      const res = await apiRequest<{
        comparison: {
          status: string;
          aheadBy: number;
          behindBy: number;
          totalCommits: number;
          files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
        };
      }>(`/api/github/compare?${params.toString()}`);
      setGhComparison(res.comparison);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'GitHub branch compare failed');
    }
  };

  const handlePreviewClone = async () => {
    const repo = cloneRepoInput.trim() || selectedRepo.trim();
    if (!repo) return;
    try {
      const res = await apiRequest<{
        preview: {
          ownerRepo: string;
          cloneUrl: string;
          targetPath: string;
          exists: boolean;
          nonEmpty: boolean;
        };
      }>('/api/github/clone/preview', {
        method: 'POST',
        body: { repo, targetDirName: cloneDirName.trim() || undefined },
      });
      setClonePreview(res.preview);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Clone preview failed');
    }
  };

  const handleExecuteClone = async () => {
    const repo = clonePreview?.ownerRepo || cloneRepoInput.trim() || selectedRepo.trim();
    if (!repo) return;
    setCloning(true);
    try {
      const res = await apiRequest<{ project: ProjectRecord }>('/api/github/clone', {
        method: 'POST',
        body: { repo, targetDirName: cloneDirName.trim() || undefined },
      });
      setClonePreview(null);
      setCloneRepoInput('');
      setCloneDirName('');
      onNotice(`Cloned ${repo} into workspace "${res.project.name}".`);
      if (onProjectCloned) onProjectCloned(res.project.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Repository clone failed');
    } finally {
      setCloning(false);
    }
  };

  const handleLoadIssues = async (repoOverride?: string) => {
    const repo = repoOverride ?? selectedRepo;
    if (!repo || !connected) return;
    try {
      const params = new URLSearchParams({ repo, state: issueState });
      if (issueLabels.trim()) params.set('labels', issueLabels.trim());
      if (issueAssignee.trim()) params.set('assignee', issueAssignee.trim());
      if (issueQuery.trim()) params.set('query', issueQuery.trim());
      const res = await apiRequest<{ issues: GitHubIssueSummary[] }>(
        `/api/github/issues?${params.toString()}`,
      );
      setIssues(res.issues);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load GitHub issues');
    }
  };

  const handleInspectIssue = async (num: number) => {
    if (!selectedRepo) return;
    try {
      const res = await apiRequest<{ issue: GitHubIssueSummary & { comments: GitHubIssueComment[] } }>(
        `/api/github/issues/${num}?repo=${encodeURIComponent(selectedRepo)}`,
      );
      setActiveIssue(res.issue);
      setEditTitle(res.issue.title);
      setEditBody(res.issue.body);
      setEditLabels(res.issue.labels.join(', '));
      setEditAssignees((res.issue.assignees || []).join(', '));
      setConfirmEditIssue(false);
      setConfirmComment(false);
      setConfirmStateToggle(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load issue details');
    }
  };

  const handleCreateIssueConfirmed = async () => {
    if (!selectedRepo || !newIssueTitle.trim()) return;
    try {
      const res = await apiRequest<{ issue: GitHubIssueSummary }>('/api/github/issues/create', {
        method: 'POST',
        body: {
          ownerRepo: selectedRepo,
          title: newIssueTitle.trim(),
          body: newIssueBody,
          labels: newIssueLabels
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          assignees: newIssueAssignees
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          confirmed: true,
        },
      });
      setNewIssueTitle('');
      setNewIssueBody('');
      setNewIssueLabels('');
      setNewIssueAssignees('');
      setConfirmCreateIssue(false);
      setShowCreateIssue(false);
      onNotice(`Created GitHub Issue #${res.issue.number}.`);
      await handleLoadIssues();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to create issue');
    }
  };

  const handleCommentIssueConfirmed = async () => {
    if (!activeIssue || !selectedRepo || !commentText.trim()) return;
    try {
      await apiRequest(`/api/github/issues/${activeIssue.number}/comments`, {
        method: 'POST',
        body: { ownerRepo: selectedRepo, body: commentText.trim(), confirmed: true },
      });
      setCommentText('');
      setConfirmComment(false);
      onNotice(`Posted comment on Issue #${activeIssue.number}.`);
      await handleInspectIssue(activeIssue.number);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to post issue comment');
    }
  };

  const handleUpdateIssueConfirmed = async (nextState?: 'open' | 'closed') => {
    if (!activeIssue || !selectedRepo) return;
    try {
      await apiRequest(`/api/github/issues/${activeIssue.number}`, {
        method: 'PATCH',
        body: {
          ownerRepo: selectedRepo,
          title: editTitle.trim(),
          body: editBody,
          labels: editLabels
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          assignees: editAssignees
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          ...(nextState ? { state: nextState } : {}),
          confirmed: true,
        },
      });
      setConfirmEditIssue(false);
      setConfirmStateToggle(false);
      onNotice(
        nextState
          ? `${nextState === 'closed' ? 'Closed' : 'Reopened'} GitHub Issue #${activeIssue.number}.`
          : `Updated GitHub Issue #${activeIssue.number}.`,
      );
      await handleInspectIssue(activeIssue.number);
      await handleLoadIssues();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update issue');
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Repository Browser & Clone */}
        <section className="xl:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderGit2 className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">GitHub Repositories</h2>
            </div>
            {connected && (
              <button
                type="button"
                onClick={() => void handleFilterRepos()}
                className="text-xs text-[#60A5FA] hover:text-white flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Refresh</span>
              </button>
            )}
          </div>

          {!connected ? (
            <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400">
              Connect GitHub via official OAuth 2.0 above to browse accessible repositories, inspect permissions, and sync issues. Cloning public repositories by <code className="text-slate-200">owner/repo</code> still works below.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <div className="flex-1 flex items-center gap-1.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg px-2.5">
                  <Search className="w-3.5 h-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    placeholder="Filter repositories..."
                    className="w-full py-1.5 text-xs bg-transparent text-white focus:outline-none"
                  />
                </div>
                <select
                  aria-label="Repository visibility"
                  value={repoVisibility}
                  onChange={(e) => setRepoVisibility(e.target.value as 'all' | 'public' | 'private')}
                  className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
                >
                  <option value="all">All</option>
                  <option value="public">Public</option>
                  <option value="private">Private</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleFilterRepos()}
                  className="px-3 py-1.5 text-xs bg-[#1B2538] hover:bg-[#24324B] text-white rounded-lg"
                >
                  Search
                </button>
              </div>

              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
                {filteredRepos.length === 0 ? (
                  <div className="p-3 text-xs text-slate-500">No repositories matched.</div>
                ) : (
                  filteredRepos.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        void handleLoadRepoDetail(r.fullName);
                        void handleLoadIssues(r.fullName);
                      }}
                      className={`w-full px-3 py-2 text-left flex items-start justify-between gap-2 text-xs ${
                        selectedRepo === r.fullName ? 'bg-[#1B2538]' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-white flex items-center gap-1.5 truncate">
                          {r.private ? (
                            <Lock className="w-3 h-3 text-amber-400 shrink-0" />
                          ) : (
                            <Unlock className="w-3 h-3 text-emerald-400 shrink-0" />
                          )}
                          <span className="truncate">{r.fullName}</span>
                        </div>
                        {r.description && (
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{r.description}</div>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {r.defaultBranch}
                      </span>
                    </button>
                  ))
                )}
              </div>

              {repoDetail && (
                <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-white">{repoDetail.repo.fullName}</div>
                      <div className="text-[11px] text-slate-400">
                        {repoDetail.repo.private ? 'Private' : 'Public'} · Default branch:{' '}
                        <code className="text-slate-200">{repoDetail.repo.defaultBranch}</code>
                        {repoDetail.repo.language ? ` · ${repoDetail.repo.language}` : ''}
                      </div>
                      {repoDetail.repo.permissions && (
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Permissions: pull={String(repoDetail.repo.permissions.pull)}, push=
                          {String(repoDetail.repo.permissions.push)}, admin=
                          {String(repoDetail.repo.permissions.admin)}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleConnectWorkspaceToRepo(repoDetail.repo)}
                      className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded whitespace-nowrap"
                    >
                      Connect as Origin
                    </button>
                  </div>

                  {/* Compare local vs remote */}
                  <form onSubmit={handleCompareRemote} className="flex items-center gap-1.5 pt-1">
                    <GitCompare className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="text"
                      value={compareBase}
                      onChange={(e) => setCompareBase(e.target.value)}
                      className="w-24 px-2 py-1 text-[11px] font-mono bg-[#111827] border border-slate-700 rounded text-white"
                    />
                    <span className="text-slate-500">...</span>
                    <input
                      type="text"
                      value={compareHead}
                      onChange={(e) => setCompareHead(e.target.value)}
                      className="w-24 px-2 py-1 text-[11px] font-mono bg-[#111827] border border-slate-700 rounded text-white"
                    />
                    <button
                      type="submit"
                      className="px-2 py-1 text-[11px] bg-[#1B2538] text-slate-200 rounded"
                    >
                      Compare GitHub
                    </button>
                  </form>
                  {ghComparison && (
                    <div className="text-[11px] font-mono text-slate-300">
                      Status: {ghComparison.status} (+{ghComparison.aheadBy} / -{ghComparison.behindBy},{' '}
                      {ghComparison.files.length} files)
                    </div>
                  )}
                </div>
              )}

              {/* Create New GitHub Repository */}
              <details className="bg-[#0B0F17] border border-slate-800 rounded-lg p-3 text-xs">
                <summary className="cursor-pointer font-medium text-slate-300">
                  Create New GitHub Repository
                </summary>
                <div className="mt-3 space-y-2">
                  <input
                    type="text"
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    placeholder="Repository name (e.g. smartcode-app)"
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                  <input
                    type="text"
                    value={newRepoDesc}
                    onChange={(e) => setNewRepoDesc(e.target.value)}
                    placeholder="Description (optional)"
                    className="w-full px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <input
                        type="checkbox"
                        checked={newRepoPrivate}
                        onChange={(e) => setNewRepoPrivate(e.target.checked)}
                      />
                      <span>Private repository</span>
                    </label>
                    <button
                      type="button"
                      disabled={!newRepoName.trim()}
                      onClick={async () => {
                        try {
                          const res = await apiRequest<{ repo: GitHubRepoSummary }>(
                            '/api/github/repos',
                            {
                              method: 'POST',
                              body: {
                                name: newRepoName.trim(),
                                description: newRepoDesc.trim(),
                                isPrivate: newRepoPrivate,
                              },
                            },
                          );
                          setNewRepoName('');
                          setNewRepoDesc('');
                          onNotice(`Created GitHub repository ${res.repo.fullName}.`);
                          onReposUpdated();
                        } catch (err) {
                          onError(err instanceof Error ? err.message : 'Repo creation failed');
                        }
                      }}
                      className="px-3 py-1 bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded"
                    >
                      Create Repository
                    </button>
                  </div>
                </div>
              </details>
            </div>
          )}

          {/* Clone with Destination Preview */}
          <div className="border-t border-slate-800/80 pt-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-white">Clone Repository with Destination Preview</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={cloneRepoInput}
                onChange={(e) => {
                  setCloneRepoInput(e.target.value);
                  setClonePreview(null);
                }}
                placeholder={selectedRepo || 'owner/repo'}
                className="sm:col-span-2 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={cloneDirName}
                onChange={(e) => {
                  setCloneDirName(e.target.value);
                  setClonePreview(null);
                }}
                placeholder="Folder name (opt)"
                className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePreviewClone()}
                disabled={!cloneRepoInput.trim() && !selectedRepo.trim()}
                className="px-3 py-1.5 text-xs bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 text-white rounded-lg"
              >
                Preview Destination
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteClone()}
                disabled={
                  cloning ||
                  (!cloneRepoInput.trim() && !selectedRepo.trim()) ||
                  Boolean(clonePreview?.nonEmpty)
                }
                className="px-3 py-1.5 text-xs bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded-lg"
              >
                {cloning ? 'Cloning...' : 'Clone Repository'}
              </button>
            </div>
            {clonePreview && (
              <div
                className={`p-2.5 rounded-lg border text-[11px] font-mono ${
                  clonePreview.nonEmpty || clonePreview.exists
                    ? 'bg-rose-950/40 border-rose-800 text-rose-200'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-300'
                }`}
              >
                <div>Repo: {clonePreview.ownerRepo}</div>
                <div className="truncate">Target: {clonePreview.targetPath}</div>
                <div>
                  {clonePreview.nonEmpty || clonePreview.exists
                    ? 'Destination already exists — choose a different folder name to prevent overwrite.'
                    : 'Destination is clean and safe to clone.'}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* GitHub Issues & Webhooks */}
        <section className="xl:col-span-7 space-y-6">
          <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">
                GitHub Issues {selectedRepo ? `· ${selectedRepo}` : ''}
              </h2>
              {connected && selectedRepo && (
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateIssue(!showCreateIssue);
                    setConfirmCreateIssue(false);
                  }}
                  className="px-2.5 py-1 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Issue</span>
                </button>
              )}
            </div>

            {showCreateIssue && (
              <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2.5 text-xs">
                <div className="font-semibold text-white">Create GitHub Issue on {selectedRepo}</div>
                <input
                  type="text"
                  value={newIssueTitle}
                  onChange={(e) => setNewIssueTitle(e.target.value)}
                  placeholder="Issue title"
                  className="w-full px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                />
                <textarea
                  rows={3}
                  value={newIssueBody}
                  onChange={(e) => setNewIssueBody(e.target.value)}
                  placeholder="Issue description..."
                  className="w-full px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newIssueLabels}
                    onChange={(e) => setNewIssueLabels(e.target.value)}
                    placeholder="Labels (comma-separated)"
                    className="px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                  <input
                    type="text"
                    value={newIssueAssignees}
                    onChange={(e) => setNewIssueAssignees(e.target.value)}
                    placeholder="Assignees (comma-separated logins)"
                    className="px-2.5 py-1.5 bg-[#111827] border border-slate-700 rounded text-white"
                  />
                </div>
                {!confirmCreateIssue ? (
                  <button
                    type="button"
                    disabled={!newIssueTitle.trim()}
                    onClick={() => setConfirmCreateIssue(true)}
                    className="px-3 py-1.5 bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded"
                  >
                    Review & Create Issue
                  </button>
                ) : (
                  <div className="p-2.5 bg-amber-950/30 border border-amber-700/60 rounded flex items-center justify-between gap-2 text-amber-200">
                    <span>Confirm creating real GitHub issue on {selectedRepo}?</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmCreateIssue(false)}
                        className="px-2 py-1 bg-slate-800 rounded text-slate-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateIssueConfirmed()}
                        className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium"
                      >
                        Confirm Create
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Issue Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <select
                aria-label="Issue state"
                value={issueState}
                onChange={(e) => setIssueState(e.target.value as 'open' | 'closed' | 'all')}
                className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              >
                <option value="open">Open</option>
                <option value="closed">Closed</option>
                <option value="all">All States</option>
              </select>
              <input
                type="text"
                value={issueLabels}
                onChange={(e) => setIssueLabels(e.target.value)}
                placeholder="Labels (e.g. bug)"
                className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={issueAssignee}
                onChange={(e) => setIssueAssignee(e.target.value)}
                placeholder="Assignee login"
                className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <input
                type="text"
                value={issueQuery}
                onChange={(e) => setIssueQuery(e.target.value)}
                placeholder="Search title / #"
                className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
              />
              <button
                type="button"
                disabled={!connected || !selectedRepo}
                onClick={() => void handleLoadIssues()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 rounded-lg"
              >
                Load Issues
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
                {issues.length === 0 ? (
                  <p className="p-3 text-xs text-slate-500">
                    Select a repository and click Load Issues.
                  </p>
                ) : (
                  issues.map((issue) => (
                    <button
                      key={issue.number}
                      type="button"
                      onClick={() => void handleInspectIssue(issue.number)}
                      className={`w-full p-2.5 text-left text-xs ${
                        activeIssue?.number === issue.number ? 'bg-[#1B2538]' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[#60A5FA]">#{issue.number}</span>
                        <span
                          className={`text-[10px] capitalize ${
                            issue.state === 'open' ? 'text-emerald-400' : 'text-slate-400'
                          }`}
                        >
                          {issue.state}
                        </span>
                      </div>
                      <div className="text-slate-100 font-medium truncate mt-0.5">{issue.title}</div>
                      <div className="text-[10px] text-slate-500 truncate mt-0.5">
                        {issue.labels.join(', ') || 'no labels'}
                        {issue.assignees?.length ? ` · @${issue.assignees.join(', @')}` : ''}
                      </div>
                    </button>
                  ))
                )}
              </div>

              <div className="lg:col-span-7 bg-[#0B0F17] border border-slate-800 rounded-lg p-3.5 space-y-3 text-xs">
                {!activeIssue ? (
                  <p className="text-slate-500">
                    Select an issue to inspect details, comments, labels, assignees, or launch the AI Issue Solver.
                  </p>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-white">
                          #{activeIssue.number} · {activeIssue.title}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          State: {activeIssue.state} · Labels: {activeIssue.labels.join(', ') || 'none'} ·{' '}
                          Assignees: {activeIssue.assignees?.join(', ') || 'unassigned'}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSolveIssue(activeIssue.number)}
                          className="px-2.5 py-1 bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded flex items-center gap-1"
                        >
                          <Wrench className="w-3 h-3" />
                          <span>AI Solve</span>
                        </button>
                        <a
                          href={activeIssue.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1 text-slate-400 hover:text-white"
                          aria-label="View issue on GitHub"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </div>

                    <pre className="p-2.5 bg-[#111827] border border-slate-800 rounded text-[11px] text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto">
                      {activeIssue.body || '(No description)'}
                    </pre>

                    {/* Comments */}
                    <div className="space-y-1.5 max-h-28 overflow-y-auto">
                      {activeIssue.comments.map((c) => (
                        <div key={c.id} className="p-2 bg-[#111827] border border-slate-800/80 rounded">
                          <div className="text-[10px] text-slate-400 flex justify-between">
                            <span>@{c.author}</span>
                            <span>{formatRelativeTime(c.createdAt)}</span>
                          </div>
                          <div className="text-[11px] text-slate-200 mt-0.5 whitespace-pre-wrap">{c.body}</div>
                        </div>
                      ))}
                    </div>

                    {/* Add Comment (Confirmation-Gated) */}
                    <div className="space-y-1.5 border-t border-slate-800 pt-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={commentText}
                          onChange={(e) => {
                            setCommentText(e.target.value);
                            setConfirmComment(false);
                          }}
                          placeholder="Write comment on issue..."
                          className="flex-1 px-2.5 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                        />
                        {!confirmComment ? (
                          <button
                            type="button"
                            disabled={!commentText.trim()}
                            onClick={() => setConfirmComment(true)}
                            className="px-2.5 py-1 bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 text-white rounded flex items-center gap-1"
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span>Comment</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleCommentIssueConfirmed()}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium"
                          >
                            Confirm Post
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Edit / Close / Reopen (Confirmation-Gated) */}
                    <details className="border-t border-slate-800 pt-2">
                      <summary className="cursor-pointer text-slate-300 font-medium">
                        Edit Title, Body, Labels, Assignees or Close/Reopen
                      </summary>
                      <div className="mt-2 space-y-2">
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder="Title"
                          className="w-full px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                        />
                        <textarea
                          rows={2}
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          placeholder="Body"
                          className="w-full px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={editLabels}
                            onChange={(e) => setEditLabels(e.target.value)}
                            placeholder="Labels (comma-sep)"
                            className="px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                          />
                          <input
                            type="text"
                            value={editAssignees}
                            onChange={(e) => setEditAssignees(e.target.value)}
                            placeholder="Assignees (comma-sep)"
                            className="px-2 py-1 bg-[#111827] border border-slate-700 rounded text-white"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {!confirmEditIssue ? (
                            <button
                              type="button"
                              onClick={() => setConfirmEditIssue(true)}
                              className="px-2.5 py-1 bg-[#1B2538] text-white rounded"
                            >
                              Save Changes
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleUpdateIssueConfirmed()}
                              className="px-2.5 py-1 bg-emerald-600 text-white rounded font-medium"
                            >
                              Confirm Save Issue
                            </button>
                          )}

                          {!confirmStateToggle ? (
                            <button
                              type="button"
                              onClick={() => setConfirmStateToggle(true)}
                              className="px-2.5 py-1 bg-amber-950/60 border border-amber-700 text-amber-200 rounded"
                            >
                              {activeIssue.state === 'open' ? 'Close Issue' : 'Reopen Issue'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateIssueConfirmed(
                                  activeIssue.state === 'open' ? 'closed' : 'open',
                                )
                              }
                              className="px-2.5 py-1 bg-amber-600 text-white rounded font-medium"
                            >
                              Confirm {activeIssue.state === 'open' ? 'Close' : 'Reopen'}
                            </button>
                          )}
                        </div>
                      </div>
                    </details>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Webhooks & Remote Sync Log */}
          <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Webhook className="w-4 h-4 text-[#3B82F6]" />
                <h3 className="text-sm font-semibold text-white">GitHub Webhooks & Sync Events</h3>
              </div>
              <button
                type="button"
                onClick={() => void loadWebhooks()}
                className="text-xs text-[#60A5FA] hover:text-white"
              >
                Manual Refresh
              </button>
            </div>
            <div className="text-xs text-slate-400">
              {webhooks?.webhookSecretConfigured
                ? 'HMAC-SHA256 signature verification & replay protection active.'
                : 'GITHUB_WEBHOOK_SECRET is not configured locally. Use manual refresh to fetch live updates.'}{' '}
              Endpoint:{' '}
              <code className="text-slate-200">{webhooks?.webhookEndpoint || '/api/github/webhooks'}</code>
            </div>
            {(webhooks?.events.length ?? 0) > 0 && (
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-40 overflow-y-auto">
                {webhooks!.events.map((ev) => (
                  <div key={ev.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="truncate text-slate-200">{ev.summary}</span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {formatRelativeTime(ev.receivedAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
