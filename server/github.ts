import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  listProjects,
  logActivity,
  recordGitHubWebhookEvent,
} from './db.ts';
import { REQUIRED_GITHUB_SCOPES } from './oauthHelpers.ts';
import {
  redactSecrets,
  validateGitOwnerRepo,
  validateGitRefName,
} from './security.ts';
import { resolvePlatformBinary } from './windowsCompat.ts';
import type {
  GitHubIssueComment,
  GitHubIssueSummary,
  GitHubPullRequestDetail,
  GitHubPullRequestSummary,
  GitHubRepoSummary,
  GitHubWebhookEventRecord,
} from '../src/types/smartcode.ts';

export type GitHubErrorCode =
  | 'unauthenticated'
  | 'expired_or_revoked'
  | 'insufficient_permissions'
  | 'rate_limited'
  | 'not_found'
  | 'conflict'
  | 'validation_error'
  | 'network_error'
  | 'api_error';

export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: GitHubErrorCode;
  readonly rateLimitRemaining: number | null;
  readonly rateLimitReset: string | null;
  readonly requiredScopes: string[];
  readonly grantedScopes: string[];
  readonly documentationUrl: string | null;

  constructor(opts: {
    message: string;
    status: number;
    code: GitHubErrorCode;
    rateLimitRemaining?: number | null;
    rateLimitReset?: string | null;
    requiredScopes?: string[];
    grantedScopes?: string[];
    documentationUrl?: string | null;
  }) {
    super(redactSecrets(opts.message));
    this.name = 'GitHubApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.rateLimitRemaining = opts.rateLimitRemaining ?? null;
    this.rateLimitReset = opts.rateLimitReset ?? null;
    this.requiredScopes = opts.requiredScopes ?? [];
    this.grantedScopes = opts.grantedScopes ?? [];
    this.documentationUrl = opts.documentationUrl ?? null;
  }
}

export function getGitHubApiBaseUrl(): string {
  const raw = process.env['SMARTCODE_GITHUB_API_URL']?.trim() || 'https://api.github.com';
  return raw.replace(/\/+$/, '');
}

function parseScopeHeader(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseRateLimitReset(raw: string | null): string | null {
  if (!raw) return null;
  const epochSec = Number(raw);
  if (!Number.isFinite(epochSec) || epochSec <= 0) return null;
  return new Date(epochSec * 1000).toISOString();
}

export async function githubFetchWithMeta<T>(
  accessToken: string,
  endpoint: string,
  init?: RequestInit,
): Promise<{
  data: T;
  grantedScopes: string[];
  rateLimitRemaining: number | null;
  rateLimitReset: string | null;
}> {
  if (!accessToken || !accessToken.trim()) {
    throw new GitHubApiError({
      message: 'GitHub OAuth access token is missing. Connect your GitHub account first.',
      status: 401,
      code: 'unauthenticated',
      requiredScopes: REQUIRED_GITHUB_SCOPES,
    });
  }

  let resp: Response;
  try {
    resp = await fetch(`${getGitHubApiBaseUrl()}${endpoint}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'SmartCode-Desktop-Platform',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    throw new GitHubApiError({
      message: `Unable to reach GitHub API: ${err instanceof Error ? err.message : 'Network failure'}`,
      status: 503,
      code: 'network_error',
    });
  }

  const grantedScopes = parseScopeHeader(resp.headers.get('x-oauth-scopes'));
  const acceptedScopes = parseScopeHeader(resp.headers.get('x-accepted-oauth-scopes'));
  const remRaw = resp.headers.get('x-ratelimit-remaining');
  const rateLimitRemaining = remRaw !== null && remRaw !== '' ? Number(remRaw) : null;
  const rateLimitReset = parseRateLimitReset(resp.headers.get('x-ratelimit-reset'));

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;

  if (!resp.ok) {
    const apiMsg = String(data['message'] || `GitHub API error (${resp.status})`);
    const documentationUrl = data['documentation_url'] ? String(data['documentation_url']) : null;

    if (resp.status === 401) {
      throw new GitHubApiError({
        message: 'GitHub OAuth token is expired or revoked. Please reconnect your GitHub account.',
        status: 401,
        code: 'expired_or_revoked',
        rateLimitRemaining,
        rateLimitReset,
        grantedScopes,
        documentationUrl,
      });
    }

    if (
      resp.status === 403 &&
      (rateLimitRemaining === 0 || /rate limit|secondary rate limit|abuse/i.test(apiMsg))
    ) {
      throw new GitHubApiError({
        message: `GitHub API rate limit exceeded${rateLimitReset ? ` (resets at ${rateLimitReset})` : ''}. Wait and retry shortly.`,
        status: 429,
        code: 'rate_limited',
        rateLimitRemaining: 0,
        rateLimitReset,
        grantedScopes,
        documentationUrl,
      });
    }

    if (resp.status === 403) {
      throw new GitHubApiError({
        message: `Insufficient GitHub permissions: ${apiMsg}`,
        status: 403,
        code: 'insufficient_permissions',
        rateLimitRemaining,
        rateLimitReset,
        requiredScopes: acceptedScopes.length ? acceptedScopes : REQUIRED_GITHUB_SCOPES,
        grantedScopes,
        documentationUrl,
      });
    }

    if (resp.status === 404) {
      throw new GitHubApiError({
        message: `GitHub resource not found or inaccessible (${apiMsg}).`,
        status: 404,
        code: 'not_found',
        rateLimitRemaining,
        rateLimitReset,
        grantedScopes,
        documentationUrl,
      });
    }

    if (resp.status === 409 || resp.status === 405) {
      throw new GitHubApiError({
        message: `GitHub operation conflict: ${apiMsg}`,
        status: resp.status,
        code: 'conflict',
        rateLimitRemaining,
        rateLimitReset,
        grantedScopes,
        documentationUrl,
      });
    }

    if (resp.status === 422) {
      throw new GitHubApiError({
        message: `GitHub validation error: ${apiMsg}`,
        status: 422,
        code: 'validation_error',
        rateLimitRemaining,
        rateLimitReset,
        grantedScopes,
        documentationUrl,
      });
    }

    throw new GitHubApiError({
      message: apiMsg,
      status: resp.status,
      code: 'api_error',
      rateLimitRemaining,
      rateLimitReset,
      grantedScopes,
      documentationUrl,
    });
  }

  return {
    data: data as T,
    grantedScopes,
    rateLimitRemaining,
    rateLimitReset,
  };
}

export async function fetchGitHubProfile(
  accessToken: string,
): Promise<{ login: string; name: string | null; grantedScopes: string[] }> {
  const { data, grantedScopes } = await githubFetchWithMeta<{ login: string; name: string | null }>(
    accessToken,
    '/user',
  );
  return {
    login: data.login,
    name: data.name ?? null,
    grantedScopes,
  };
}

export async function verifyGitHubToken(accessToken: string): Promise<{
  valid: boolean;
  expiredOrRevoked: boolean;
  accountLogin: string | null;
  accountName: string | null;
  grantedScopes: string[];
  warning: string | null;
}> {
  try {
    const profile = await fetchGitHubProfile(accessToken);
    const missingScopes = REQUIRED_GITHUB_SCOPES.filter(
      (req) => profile.grantedScopes.length > 0 && !profile.grantedScopes.includes(req),
    );
    return {
      valid: true,
      expiredOrRevoked: false,
      accountLogin: profile.login,
      accountName: profile.name,
      grantedScopes: profile.grantedScopes,
      warning:
        missingScopes.length > 0
          ? `Connected token is missing recommended GitHub scopes: ${missingScopes.join(', ')}`
          : null,
    };
  } catch (err) {
    if (err instanceof GitHubApiError && err.code === 'expired_or_revoked') {
      return {
        valid: false,
        expiredOrRevoked: true,
        accountLogin: null,
        accountName: null,
        grantedScopes: [],
        warning: err.message,
      };
    }
    return {
      valid: false,
      expiredOrRevoked: false,
      accountLogin: null,
      accountName: null,
      grantedScopes: [],
      warning: err instanceof Error ? err.message : 'Unable to verify GitHub OAuth session.',
    };
  }
}

export async function revokeGitHubOAuthToken(accessToken: string): Promise<boolean> {
  const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
  const clientSecret = process.env['GITHUB_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret || !accessToken) return false;

  try {
    const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
    const resp = await fetch(`${getGitHubApiBaseUrl()}/applications/${clientId}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
        'User-Agent': 'SmartCode-Desktop-Platform',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
    return resp.ok || resp.status === 204 || resp.status === 404;
  } catch {
    return false;
  }
}

function mapRepo(r: Record<string, unknown>): GitHubRepoSummary {
  const ownerObj = (r['owner'] && typeof r['owner'] === 'object' ? r['owner'] : {}) as Record<
    string,
    unknown
  >;
  return {
    id: Number(r['id']),
    fullName: String(r['full_name']),
    name: String(r['name']),
    owner: ownerObj['login'] ? String(ownerObj['login']) : undefined,
    description: r['description'] ? String(r['description']) : null,
    private: Boolean(r['private']),
    defaultBranch: String(r['default_branch'] || 'main'),
    htmlUrl: String(r['html_url']),
    cloneUrl: String(r['clone_url']),
    openIssuesCount: Number(r['open_issues_count'] ?? 0),
    stargazersCount: Number(r['stargazers_count'] ?? 0),
    updatedAt: String(r['updated_at'] || ''),
  };
}

export async function listGitHubRepos(
  accessToken: string,
  opts?: {
    sort?: 'updated' | 'created' | 'pushed' | 'full_name';
    visibility?: 'all' | 'public' | 'private';
    query?: string;
    page?: number;
    perPage?: number;
  },
): Promise<GitHubRepoSummary[]> {
  const sort = opts?.sort || 'updated';
  const visibility = opts?.visibility || 'all';
  const page = Math.max(1, opts?.page ?? 1);
  const perPage = Math.max(1, Math.min(100, opts?.perPage ?? 40));

  const params = new URLSearchParams({
    sort,
    visibility,
    page: String(page),
    per_page: String(perPage),
  });

  const { data } = await githubFetchWithMeta<Array<Record<string, unknown>>>(
    accessToken,
    `/user/repos?${params.toString()}`,
  );
  let mapped = data.map(mapRepo);
  if (opts?.query?.trim()) {
    const q = opts.query.trim().toLowerCase();
    mapped = mapped.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q),
    );
  }
  return mapped;
}

export async function getGitHubRepo(
  accessToken: string,
  ownerRepoInput: string,
): Promise<
  GitHubRepoSummary & {
    permissions?: { admin: boolean; push: boolean; pull: boolean };
    language: string | null;
    archived: boolean;
    fork: boolean;
  }
> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}`,
  );
  const base = mapRepo(data);
  const perms =
    data['permissions'] && typeof data['permissions'] === 'object'
      ? (data['permissions'] as Record<string, unknown>)
      : null;
  return {
    ...base,
    permissions: perms
      ? {
          admin: Boolean(perms['admin']),
          push: Boolean(perms['push']),
          pull: Boolean(perms['pull']),
        }
      : undefined,
    language: data['language'] ? String(data['language']) : null,
    archived: Boolean(data['archived']),
    fork: Boolean(data['fork']),
  };
}

export async function listGitHubRepoBranches(
  accessToken: string,
  ownerRepoInput: string,
): Promise<Array<{ name: string; protected: boolean; commitSha: string }>> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const { data } = await githubFetchWithMeta<Array<Record<string, unknown>>>(
    accessToken,
    `/repos/${ownerRepo}/branches?per_page=100`,
  );
  return data.map((b) => {
    const commit = (b['commit'] && typeof b['commit'] === 'object' ? b['commit'] : {}) as Record<
      string,
      unknown
    >;
    return {
      name: String(b['name']),
      protected: Boolean(b['protected']),
      commitSha: String(commit['sha'] || ''),
    };
  });
}

export async function compareGitHubBranches(
  accessToken: string,
  ownerRepoInput: string,
  baseInput: string,
  headInput: string,
): Promise<{
  status: string;
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
}> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const base = validateGitRefName(baseInput, 'base branch');
  const head = validateGitRefName(headInput, 'head branch');
  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
  );
  const filesRaw = Array.isArray(data['files']) ? (data['files'] as Array<Record<string, unknown>>) : [];
  return {
    status: String(data['status'] || 'identical'),
    aheadBy: Number(data['ahead_by'] ?? 0),
    behindBy: Number(data['behind_by'] ?? 0),
    totalCommits: Number(data['total_commits'] ?? 0),
    files: filesRaw.map((f) => ({
      filename: String(f['filename']),
      status: String(f['status'] || 'modified'),
      additions: Number(f['additions'] ?? 0),
      deletions: Number(f['deletions'] ?? 0),
    })),
  };
}

export async function createGitHubRepo(
  accessToken: string,
  input: { name: string; description?: string; isPrivate?: boolean },
): Promise<GitHubRepoSummary> {
  const name = input.name.trim();
  if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error('Invalid GitHub repository name.');
  }
  const { data } = await githubFetchWithMeta<Record<string, unknown>>(accessToken, '/user/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      description: input.description || '',
      private: Boolean(input.isPrivate),
    }),
  });
  return mapRepo(data);
}

function mapIssue(item: Record<string, unknown>): GitHubIssueSummary {
  const user = (item['user'] && typeof item['user'] === 'object' ? item['user'] : {}) as Record<
    string,
    unknown
  >;
  const assignees = Array.isArray(item['assignees'])
    ? (item['assignees'] as Array<Record<string, unknown>>).map((a) => String(a['login'] || ''))
    : [];
  return {
    number: Number(item['number']),
    title: String(item['title']),
    state: String(item['state']),
    body: String(item['body'] || ''),
    labels: Array.isArray(item['labels'])
      ? (item['labels'] as Array<Record<string, unknown>>).map((l) => String(l['name'] || ''))
      : [],
    assignees: assignees.filter(Boolean),
    author: user['login'] ? String(user['login']) : undefined,
    commentsCount: Number(item['comments'] ?? 0),
    htmlUrl: String(item['html_url']),
    createdAt: String(item['created_at']),
    updatedAt: item['updated_at'] ? String(item['updated_at']) : undefined,
  };
}

function mapComment(c: Record<string, unknown>): GitHubIssueComment {
  const user = (c['user'] && typeof c['user'] === 'object' ? c['user'] : {}) as Record<
    string,
    unknown
  >;
  return {
    id: Number(c['id']),
    author: String(user['login'] || 'unknown'),
    body: String(c['body'] || ''),
    createdAt: String(c['created_at'] || ''),
    updatedAt: String(c['updated_at'] || c['created_at'] || ''),
    htmlUrl: String(c['html_url'] || ''),
  };
}

export async function listGitHubIssues(
  accessToken: string,
  ownerRepoInput: string,
  opts?: {
    state?: 'open' | 'closed' | 'all';
    labels?: string;
    assignee?: string;
    query?: string;
    perPage?: number;
  },
): Promise<GitHubIssueSummary[]> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const state = opts?.state || 'open';
  const perPage = Math.max(1, Math.min(100, opts?.perPage ?? 40));
  const params = new URLSearchParams({
    state,
    per_page: String(perPage),
  });
  if (opts?.labels?.trim()) {
    params.set('labels', opts.labels.trim());
  }
  if (opts?.assignee?.trim()) {
    params.set('assignee', opts.assignee.trim());
  }

  const { data } = await githubFetchWithMeta<Array<Record<string, unknown>>>(
    accessToken,
    `/repos/${ownerRepo}/issues?${params.toString()}`,
  );
  let issues = data.filter((item) => !item['pull_request']).map(mapIssue);
  if (opts?.assignee?.trim()) {
    const targetAssignee = opts.assignee.trim().toLowerCase();
    issues = issues.filter(
      (i) =>
        targetAssignee === '*'
          ? (i.assignees?.length ?? 0) > 0
          : targetAssignee === 'none'
            ? (i.assignees?.length ?? 0) === 0
            : (i.assignees || []).some((a) => a.toLowerCase() === targetAssignee),
    );
  }
  if (opts?.query?.trim()) {
    const q = opts.query.trim().toLowerCase();
    issues = issues.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.body.toLowerCase().includes(q) ||
        String(i.number) === q.replace(/^#/, '') ||
        i.labels.some((l) => l.toLowerCase().includes(q)),
    );
  }
  return issues;
}

export async function getGitHubIssue(
  accessToken: string,
  ownerRepoInput: string,
  issueNumber: number,
): Promise<GitHubIssueSummary & { comments: GitHubIssueComment[] }> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error('Valid positive issue number is required.');
  }
  const { data: item } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/issues/${issueNumber}`,
  );
  let comments: GitHubIssueComment[] = [];
  try {
    const commentsRes = await githubFetchWithMeta<Array<Record<string, unknown>>>(
      accessToken,
      `/repos/${ownerRepo}/issues/${issueNumber}/comments?per_page=50`,
    );
    comments = commentsRes.data.map(mapComment);
  } catch {
    comments = [];
  }
  return {
    ...mapIssue(item),
    comments,
  };
}

export async function createGitHubIssue(
  accessToken: string,
  ownerRepoInput: string,
  input: {
    title: string;
    body?: string;
    labels?: string[];
    assignees?: string[];
  },
): Promise<GitHubIssueSummary> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const title = input.title.trim();
  if (!title) throw new Error('Issue title is required.');
  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/issues`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        body: input.body || '',
        ...(input.labels?.length ? { labels: input.labels } : {}),
        ...(input.assignees?.length ? { assignees: input.assignees } : {}),
      }),
    },
  );
  return mapIssue(data);
}

export async function updateGitHubIssue(
  accessToken: string,
  ownerRepoInput: string,
  issueNumber: number,
  patch: {
    title?: string;
    body?: string;
    state?: 'open' | 'closed';
    labels?: string[];
    assignees?: string[];
  },
): Promise<GitHubIssueSummary> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error('Valid positive issue number is required.');
  }
  const payload: Record<string, unknown> = {};
  if (patch.title !== undefined) payload['title'] = patch.title.trim();
  if (patch.body !== undefined) payload['body'] = patch.body;
  if (patch.state === 'open' || patch.state === 'closed') payload['state'] = patch.state;
  if (patch.labels !== undefined) payload['labels'] = patch.labels;
  if (patch.assignees !== undefined) payload['assignees'] = patch.assignees;

  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/issues/${issueNumber}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return mapIssue(data);
}

export async function addGitHubIssueComment(
  accessToken: string,
  ownerRepoInput: string,
  issueNumber: number,
  bodyText: string,
): Promise<GitHubIssueComment> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error('Valid positive issue number is required.');
  }
  const body = bodyText.trim();
  if (!body) throw new Error('Comment body cannot be empty.');
  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/issues/${issueNumber}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    },
  );
  return mapComment(data);
}

function mapPullRequest(pr: Record<string, unknown>): GitHubPullRequestSummary {
  const head = (pr['head'] && typeof pr['head'] === 'object' ? pr['head'] : {}) as Record<
    string,
    unknown
  >;
  const base = (pr['base'] && typeof pr['base'] === 'object' ? pr['base'] : {}) as Record<
    string,
    unknown
  >;
  const user = (pr['user'] && typeof pr['user'] === 'object' ? pr['user'] : {}) as Record<
    string,
    unknown
  >;
  return {
    number: Number(pr['number']),
    title: String(pr['title']),
    state: String(pr['state'] || 'open'),
    draft: Boolean(pr['draft']),
    body: String(pr['body'] || ''),
    headRef: String(head['ref'] || ''),
    baseRef: String(base['ref'] || 'main'),
    author: String(user['login'] || 'unknown'),
    merged: Boolean(pr['merged']),
    mergeable: typeof pr['mergeable'] === 'boolean' ? pr['mergeable'] : null,
    mergeableState: pr['mergeable_state'] ? String(pr['mergeable_state']) : null,
    reviewState: null,
    ciState: null,
    changedFilesCount: Number(pr['changed_files'] ?? 0),
    commitsCount: Number(pr['commits'] ?? 0),
    additions: Number(pr['additions'] ?? 0),
    deletions: Number(pr['deletions'] ?? 0),
    htmlUrl: String(pr['html_url'] || ''),
    createdAt: String(pr['created_at'] || ''),
    updatedAt: String(pr['updated_at'] || ''),
  };
}

export async function listGitHubPullRequests(
  accessToken: string,
  ownerRepoInput: string,
  opts?: {
    state?: 'open' | 'closed' | 'all';
    query?: string;
    perPage?: number;
  },
): Promise<GitHubPullRequestSummary[]> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const state = opts?.state || 'open';
  const perPage = Math.max(1, Math.min(100, opts?.perPage ?? 30));
  const params = new URLSearchParams({
    state,
    per_page: String(perPage),
    sort: 'updated',
    direction: 'desc',
  });
  const { data } = await githubFetchWithMeta<Array<Record<string, unknown>>>(
    accessToken,
    `/repos/${ownerRepo}/pulls?${params.toString()}`,
  );
  let prs = data.map(mapPullRequest);
  if (opts?.query?.trim()) {
    const q = opts.query.trim().toLowerCase();
    prs = prs.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.headRef.toLowerCase().includes(q) ||
        String(p.number) === q.replace(/^#/, ''),
    );
  }
  return prs;
}

export async function getGitHubPullRequestDetail(
  accessToken: string,
  ownerRepoInput: string,
  prNumber: number,
): Promise<GitHubPullRequestDetail> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('Valid positive pull request number is required.');
  }

  const { data: prRaw } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/pulls/${prNumber}`,
  );
  const summary = mapPullRequest(prRaw);
  const headObj = (prRaw['head'] && typeof prRaw['head'] === 'object' ? prRaw['head'] : {}) as Record<
    string,
    unknown
  >;
  const headSha = headObj['sha'] ? String(headObj['sha']) : null;

  const [filesRes, commitsRes, commentsRes, reviewsRes] = await Promise.all([
    githubFetchWithMeta<Array<Record<string, unknown>>>(
      accessToken,
      `/repos/${ownerRepo}/pulls/${prNumber}/files?per_page=100`,
    ).catch(() => ({ data: [] as Array<Record<string, unknown>> })),
    githubFetchWithMeta<Array<Record<string, unknown>>>(
      accessToken,
      `/repos/${ownerRepo}/pulls/${prNumber}/commits?per_page=50`,
    ).catch(() => ({ data: [] as Array<Record<string, unknown>> })),
    githubFetchWithMeta<Array<Record<string, unknown>>>(
      accessToken,
      `/repos/${ownerRepo}/issues/${prNumber}/comments?per_page=50`,
    ).catch(() => ({ data: [] as Array<Record<string, unknown>> })),
    githubFetchWithMeta<Array<Record<string, unknown>>>(
      accessToken,
      `/repos/${ownerRepo}/pulls/${prNumber}/reviews?per_page=30`,
    ).catch(() => ({ data: [] as Array<Record<string, unknown>> })),
  ]);

  let checks: GitHubPullRequestDetail['checks'] = [];
  if (headSha) {
    try {
      const checkRes = await githubFetchWithMeta<Record<string, unknown>>(
        accessToken,
        `/repos/${ownerRepo}/commits/${headSha}/check-runs?per_page=30`,
      );
      const runs = Array.isArray(checkRes.data['check_runs'])
        ? (checkRes.data['check_runs'] as Array<Record<string, unknown>>)
        : [];
      checks = runs.map((cr) => ({
        name: String(cr['name'] || 'check'),
        status: String(cr['status'] || 'completed'),
        conclusion: cr['conclusion'] ? String(cr['conclusion']) : null,
        detailsUrl: cr['html_url'] ? String(cr['html_url']) : null,
      }));
    } catch {
      checks = [];
    }
  }

  const latestReview =
    reviewsRes.data.length > 0 ? reviewsRes.data[reviewsRes.data.length - 1] : null;
  const reviewState = latestReview?.['state'] ? String(latestReview['state']) : null;

  let ciState: string | null = null;
  if (checks.length > 0) {
    if (checks.some((c) => c.conclusion === 'failure' || c.conclusion === 'timed_out')) {
      ciState = 'failure';
    } else if (checks.some((c) => c.status !== 'completed')) {
      ciState = 'pending';
    } else if (checks.every((c) => c.conclusion === 'success' || c.conclusion === 'neutral' || c.conclusion === 'skipped')) {
      ciState = 'success';
    }
  }

  return {
    ...summary,
    reviewState,
    ciState,
    files: filesRes.data.map((f) => ({
      filename: String(f['filename']),
      status: String(f['status'] || 'modified'),
      additions: Number(f['additions'] ?? 0),
      deletions: Number(f['deletions'] ?? 0),
      patch: f['patch'] ? String(f['patch']).slice(0, 6000) : undefined,
    })),
    commits: commitsRes.data.map((c) => {
      const commitObj = (c['commit'] && typeof c['commit'] === 'object'
        ? c['commit']
        : {}) as Record<string, unknown>;
      const authorObj = (commitObj['author'] && typeof commitObj['author'] === 'object'
        ? commitObj['author']
        : {}) as Record<string, unknown>;
      return {
        sha: String(c['sha'] || '').slice(0, 7),
        message: String(commitObj['message'] || '').split('\n')[0] || '',
        author: String(authorObj['name'] || 'unknown'),
        date: String(authorObj['date'] || ''),
      };
    }),
    comments: commentsRes.data.map(mapComment),
    checks,
  };
}

export async function createGitHubPullRequest(
  accessToken: string,
  ownerRepoInput: string,
  input: { title: string; body: string; head: string; base: string; draft?: boolean },
): Promise<{ number: number; htmlUrl: string; title: string; state: string; draft: boolean }> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const head = validateGitRefName(input.head, 'head branch');
  const base = validateGitRefName(input.base, 'base branch');
  const title = input.title.trim();
  if (!title) throw new Error('Pull Request title is required.');

  const { data: pr } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/pulls`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        body: input.body || '',
        head,
        base,
        ...(input.draft !== undefined ? { draft: Boolean(input.draft) } : {}),
      }),
    },
  );
  return {
    number: Number(pr['number']),
    htmlUrl: String(pr['html_url']),
    title: String(pr['title']),
    state: String(pr['state'] || 'open'),
    draft: Boolean(pr['draft']),
  };
}

export async function updateGitHubPullRequest(
  accessToken: string,
  ownerRepoInput: string,
  prNumber: number,
  patch: { title?: string; body?: string; state?: 'open' | 'closed'; base?: string },
): Promise<GitHubPullRequestSummary> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('Valid positive pull request number is required.');
  }
  const payload: Record<string, unknown> = {};
  if (patch.title !== undefined) payload['title'] = patch.title.trim();
  if (patch.body !== undefined) payload['body'] = patch.body;
  if (patch.state === 'open' || patch.state === 'closed') payload['state'] = patch.state;
  if (patch.base !== undefined) payload['base'] = validateGitRefName(patch.base, 'base branch');

  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/pulls/${prNumber}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return mapPullRequest(data);
}

export async function requestGitHubPullRequestReviewers(
  accessToken: string,
  ownerRepoInput: string,
  prNumber: number,
  reviewers: string[],
): Promise<{ requested: string[] }> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  const cleanReviewers = reviewers.map((r) => r.trim()).filter(Boolean).slice(0, 15);
  if (cleanReviewers.length === 0) {
    throw new Error('At least one reviewer login is required.');
  }
  await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/pulls/${prNumber}/requested_reviewers`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewers: cleanReviewers }),
    },
  );
  return { requested: cleanReviewers };
}

export async function mergeGitHubPullRequest(
  accessToken: string,
  ownerRepoInput: string,
  prNumber: number,
  opts?: {
    mergeMethod?: 'merge' | 'squash' | 'rebase';
    commitTitle?: string;
    commitMessage?: string;
  },
): Promise<{ merged: boolean; sha: string | null; message: string }> {
  const ownerRepo = validateGitOwnerRepo(ownerRepoInput);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('Valid positive pull request number is required.');
  }
  const mergeMethod =
    opts?.mergeMethod === 'squash' || opts?.mergeMethod === 'rebase' ? opts.mergeMethod : 'merge';

  const { data } = await githubFetchWithMeta<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/pulls/${prNumber}/merge`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merge_method: mergeMethod,
        ...(opts?.commitTitle?.trim() ? { commit_title: opts.commitTitle.trim() } : {}),
        ...(opts?.commitMessage?.trim() ? { commit_message: opts.commitMessage.trim() } : {}),
      }),
    },
  );
  return {
    merged: Boolean(data['merged']),
    sha: data['sha'] ? String(data['sha']) : null,
    message: String(data['message'] || 'Pull Request merged'),
  };
}

export function verifyGitHubWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const digest = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const expectedBuf = Buffer.from(digest, 'utf8');
  const actualBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function findMatchingProjectIdForRepo(repoFullName: string): string | null {
  if (!repoFullName) return null;
  const targetLower = repoFullName.toLowerCase();
  const projects = listProjects();
  for (const project of projects) {
    try {
      const originUrl = execFileSync(
        resolvePlatformBinary('git'),
        ['remote', 'get-url', 'origin'],
        {
          cwd: project.rootPath,
          encoding: 'utf8',
          timeout: 4000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ).trim();
      const lowerUrl = originUrl.toLowerCase();
      if (
        lowerUrl.includes(`/${targetLower}.git`) ||
        lowerUrl.endsWith(`/${targetLower}`) ||
        lowerUrl.includes(`:${targetLower}.git`) ||
        lowerUrl.endsWith(`:${targetLower}`)
      ) {
        return project.id;
      }
    } catch {
      // project may not be a git repo or have origin remote
    }
  }
  return null;
}

export function processGitHubWebhookDelivery(input: {
  deliveryId?: string;
  eventType?: string;
  signatureHeader?: string;
  rawBody: Buffer | string;
  payload: Record<string, unknown>;
  webhookSecret?: string;
}): {
  statusCode: number;
  accepted: boolean;
  duplicate: boolean;
  event?: GitHubWebhookEventRecord;
  error?: string;
} {
  const secret = (input.webhookSecret ?? process.env['GITHUB_WEBHOOK_SECRET'] ?? '').trim();
  if (!secret) {
    return {
      statusCode: 503,
      accepted: false,
      duplicate: false,
      error:
        'GitHub webhook verification is disabled: GITHUB_WEBHOOK_SECRET is not configured on this server. Use manual refresh instead.',
    };
  }

  if (!verifyGitHubWebhookSignature(input.rawBody, input.signatureHeader, secret)) {
    return {
      statusCode: 401,
      accepted: false,
      duplicate: false,
      error: 'Invalid or missing X-Hub-Signature-256 webhook signature.',
    };
  }

  const eventType = String(input.eventType || 'ping').trim().slice(0, 64);
  const deliveryId = String(
    input.deliveryId || `gh_${crypto.createHash('sha256').update(input.rawBody).digest('hex').slice(0, 24)}`,
  ).slice(0, 120);

  const repoObj = (input.payload['repository'] && typeof input.payload['repository'] === 'object'
    ? input.payload['repository']
    : {}) as Record<string, unknown>;
  const repoFullName = String(repoObj['full_name'] || '');
  const action = input.payload['action'] ? String(input.payload['action']) : null;
  const projectId = findMatchingProjectIdForRepo(repoFullName);

  let summary = `${eventType}${action ? ` (${action})` : ''} on ${repoFullName || 'repository'}`;
  if (eventType === 'push') {
    const ref = String(input.payload['ref'] || '').replace('refs/heads/', '');
    const commits = Array.isArray(input.payload['commits']) ? input.payload['commits'].length : 0;
    summary = `Push to ${repoFullName || 'repo'} (${ref || 'branch'}, ${commits} commit${commits === 1 ? '' : 's'})`;
  } else if (eventType === 'pull_request') {
    const pr = (input.payload['pull_request'] || {}) as Record<string, unknown>;
    summary = `PR #${String(pr['number'] || '?')} ${action || 'updated'}: ${String(pr['title'] || '')}`;
  } else if (eventType === 'issues') {
    const issue = (input.payload['issue'] || {}) as Record<string, unknown>;
    summary = `Issue #${String(issue['number'] || '?')} ${action || 'updated'}: ${String(issue['title'] || '')}`;
  } else if (eventType === 'issue_comment') {
    const issue = (input.payload['issue'] || {}) as Record<string, unknown>;
    summary = `Comment ${action || 'created'} on #${String(issue['number'] || '?')}`;
  } else if (eventType === 'check_run' || eventType === 'workflow_run') {
    const cr = (input.payload[eventType] || {}) as Record<string, unknown>;
    summary = `${eventType} "${String(cr['name'] || 'CI')}": ${String(cr['conclusion'] || cr['status'] || action || 'updated')}`;
  }

  const recorded = recordGitHubWebhookEvent({
    deliveryId,
    projectId,
    eventType,
    repoFullName,
    action,
    summary: redactSecrets(summary).slice(0, 400),
    payloadSummary: {
      eventType,
      action,
      repoFullName,
    },
    verifiedSignature: true,
  });

  if (!recorded.duplicate && projectId) {
    logActivity(projectId, 'github', `Webhook: ${recorded.event.summary}`, 'info');
  }

  return {
    statusCode: 200,
    accepted: true,
    duplicate: recorded.duplicate,
    event: recorded.event,
  };
}
