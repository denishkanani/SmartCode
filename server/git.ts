import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createProjectRecord,
  getDataDir,
  getProjectById,
  getWorkspacesDir,
  logActivity,
} from './db.ts';
import { createBackupSnapshot } from './backups.ts';
import { refreshProjectFolderMemory } from './memory.ts';
import {
  assertNotInsideWorkspace,
  redactSecrets,
  sanitizeProjectSlug,
  validateGitHubCloneUrl,
} from './security.ts';
import { resolvePlatformBinary } from './windowsCompat.ts';
import type {
  GitHubIssueSummary,
  GitHubRepoSummary,
  GitLocalStatus,
  ProjectRecord,
} from '../src/types/smartcode.ts';

function runGit(cwd: string, args: string[]): string {
  return execFileSync(resolvePlatformBinary('git'), args, {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Clones an official https://github.com/<owner>/<repo> repository into a fresh local
 * SmartCode workspace directory. Passes OAuth credentials via transient HTTP header only
 * (never stored in .git/config or logs) and creates initial SQLite memory + backup snapshot.
 */
export function cloneGitHubRepoToWorkspace(input: {
  repoInput: string;
  accessToken?: string;
  projectName?: string;
}): ProjectRecord {
  const validated = validateGitHubCloneUrl(input.repoInput);
  const baseSlug = sanitizeProjectSlug(input.projectName?.trim() || validated.repoName);
  const workspacesRoot = getWorkspacesDir();

  let folderName = baseSlug;
  let counter = 1;
  while (fs.existsSync(path.join(workspacesRoot, folderName))) {
    folderName = `${baseSlug}-${counter++}`;
  }

  const targetDir = path.join(workspacesRoot, folderName);
  assertNotInsideWorkspace(getDataDir(), targetDir);

  const gitArgs: string[] = [];
  if (input.accessToken) {
    const basic = Buffer.from(`x-access-token:${input.accessToken}`, 'utf8').toString('base64');
    gitArgs.push('-c', `http.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  gitArgs.push('clone', '--depth', '50', '--', validated.cloneUrl, targetDir);

  try {
    execFileSync(resolvePlatformBinary('git'), gitArgs, {
      cwd: workspacesRoot,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
  } catch (err) {
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    const msg = err instanceof Error ? err.message : 'Git clone failed';
    throw new Error(`Failed to clone ${validated.ownerRepo}: ${redactSecrets(msg)}`);
  }

  const project = createProjectRecord({
    name: input.projectName?.trim() || validated.repoName,
    description: `Cloned locally from GitHub repository ${validated.ownerRepo}.`,
    techStack: ['Git', 'GitHub'],
    customPath: targetDir,
    overview: `Local workspace cloned from https://github.com/${validated.ownerRepo}.`,
  });

  refreshProjectFolderMemory(project.id);
  createBackupSnapshot(
    project.id,
    `Initial clone snapshot (${validated.ownerRepo})`,
    'auto_checkpoint',
    `Baseline snapshot captured right after cloning ${validated.ownerRepo}.`,
  );
  logActivity(project.id, 'github', `Cloned GitHub repository ${validated.ownerRepo} locally`, 'success');
  return project;
}

export function getLocalGitStatus(workspaceRoot: string): GitLocalStatus {
  if (!fs.existsSync(path.join(workspaceRoot, '.git'))) {
    return {
      isGitRepo: false,
      branch: null,
      branches: [],
      changedFiles: [],
      commits: [],
      remoteUrl: null,
    };
  }

  try {
    let branch: string;
    try {
      branch = runGit(workspaceRoot, ['symbolic-ref', '--short', 'HEAD']);
    } catch {
      branch = runGit(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    }
    const branchesRaw = runGit(workspaceRoot, ['branch', '--format=%(refname:short)']);
    const branches = branchesRaw ? branchesRaw.split(/\r?\n/).filter(Boolean) : [branch];

    const statusRaw = runGit(workspaceRoot, ['status', '--porcelain']);
    const changedFiles = statusRaw
      ? statusRaw
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => ({
            status: line.slice(0, 2).trim() || 'M',
            path: line.slice(3).trim(),
          }))
      : [];

    let commits: GitLocalStatus['commits'] = [];
    try {
      const logRaw = runGit(workspaceRoot, [
        'log',
        '-n',
        '15',
        '--pretty=format:%h|%s|%an|%aI',
      ]);
      commits = logRaw
        ? logRaw
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const [hash, message, author, date] = line.split('|');
              return { hash: hash || '', message: message || '', author: author || '', date: date || '' };
            })
        : [];
    } catch {
      commits = [];
    }

    let remoteUrl: string | null = null;
    try {
      remoteUrl = redactSecrets(runGit(workspaceRoot, ['remote', 'get-url', 'origin']));
    } catch {
      remoteUrl = null;
    }

    return {
      isGitRepo: true,
      branch,
      branches,
      changedFiles,
      commits,
      remoteUrl,
    };
  } catch {
    return {
      isGitRepo: false,
      branch: null,
      branches: [],
      changedFiles: [],
      commits: [],
      remoteUrl: null,
    };
  }
}

export function initLocalGitRepo(projectId: string): GitLocalStatus {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  runGit(project.rootPath, ['init', '-b', 'main']);
  runGit(project.rootPath, ['config', 'user.name', 'SmartCode Local']);
  runGit(project.rootPath, ['config', 'user.email', 'local@smartcode.dev']);
  logActivity(projectId, 'git', 'Initialized local Git repository', 'success');
  return getLocalGitStatus(project.rootPath);
}

export function createGitBranch(projectId: string, branchName: string): GitLocalStatus {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const clean = branchName.trim();
  if (!/^[a-zA-Z0-9._/-]+$/.test(clean) || clean.startsWith('-')) {
    throw new Error('Invalid Git branch name.');
  }
  runGit(project.rootPath, ['checkout', '-b', clean]);
  logActivity(projectId, 'git', `Created and checked out branch "${clean}"`, 'success');
  return getLocalGitStatus(project.rootPath);
}

export function checkoutGitBranch(projectId: string, branchName: string): GitLocalStatus {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const clean = branchName.trim();
  if (!/^[a-zA-Z0-9._/-]+$/.test(clean) || clean.startsWith('-')) {
    throw new Error('Invalid Git branch name.');
  }
  runGit(project.rootPath, ['checkout', clean]);
  logActivity(projectId, 'git', `Switched to branch "${clean}"`, 'info');
  return getLocalGitStatus(project.rootPath);
}

export function commitGitChanges(projectId: string, message: string): GitLocalStatus {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const cleanMsg = message.trim();
  if (cleanMsg.length < 3) {
    throw new Error('Commit message must be at least 3 characters.');
  }
  runGit(project.rootPath, ['add', '-A']);
  runGit(project.rootPath, ['commit', '-m', cleanMsg]);
  logActivity(projectId, 'git', `Committed changes: "${cleanMsg}"`, 'success');
  return getLocalGitStatus(project.rootPath);
}

export function executeApprovedGitPush(projectId: string, remote = 'origin', branch?: string): string {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const status = getLocalGitStatus(project.rootPath);
  const targetBranch = branch || status.branch || 'main';
  if (!/^[a-zA-Z0-9._/-]+$/.test(remote) || !/^[a-zA-Z0-9._/-]+$/.test(targetBranch)) {
    throw new Error('Invalid Git remote or branch name.');
  }
  const output = runGit(project.rootPath, ['push', '-u', remote, targetBranch]);
  logActivity(projectId, 'git', `Pushed branch "${targetBranch}" to ${remote}`, 'success');
  return redactSecrets(output || `Pushed ${targetBranch} to ${remote}`);
}

export function pullGitChanges(projectId: string): string {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const output = runGit(project.rootPath, ['pull']);
  logActivity(projectId, 'git', 'Pulled latest changes from remote', 'success');
  return redactSecrets(output || 'Already up to date.');
}

async function githubFetch<T>(accessToken: string, endpoint: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`https://api.github.com${endpoint}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'SmartCode-Desktop-Platform',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init?.headers || {}),
    },
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(String(data['message'] || `GitHub API error (${resp.status})`));
  }
  return data as T;
}

export async function fetchGitHubProfile(accessToken: string): Promise<{ login: string; name: string | null }> {
  const data = await githubFetch<{ login: string; name: string | null }>(accessToken, '/user');
  return { login: data.login, name: data.name };
}

export async function listGitHubRepos(accessToken: string): Promise<GitHubRepoSummary[]> {
  const repos = await githubFetch<Array<Record<string, unknown>>>(
    accessToken,
    '/user/repos?sort=updated&per_page=30',
  );
  return repos.map((r) => ({
    id: Number(r['id']),
    fullName: String(r['full_name']),
    name: String(r['name']),
    private: Boolean(r['private']),
    defaultBranch: String(r['default_branch'] || 'main'),
    htmlUrl: String(r['html_url']),
    cloneUrl: String(r['clone_url']),
    openIssuesCount: Number(r['open_issues_count'] ?? 0),
    updatedAt: String(r['updated_at']),
  }));
}

export async function createGitHubRepo(
  accessToken: string,
  input: { name: string; description?: string; isPrivate?: boolean },
): Promise<GitHubRepoSummary> {
  const r = await githubFetch<Record<string, unknown>>(accessToken, '/user/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: input.name,
      description: input.description || '',
      private: Boolean(input.isPrivate),
    }),
  });
  return {
    id: Number(r['id']),
    fullName: String(r['full_name']),
    name: String(r['name']),
    private: Boolean(r['private']),
    defaultBranch: String(r['default_branch'] || 'main'),
    htmlUrl: String(r['html_url']),
    cloneUrl: String(r['clone_url']),
    openIssuesCount: Number(r['open_issues_count'] ?? 0),
    updatedAt: String(r['updated_at']),
  };
}

export async function listGitHubIssues(
  accessToken: string,
  ownerRepo: string,
): Promise<GitHubIssueSummary[]> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ownerRepo)) {
    throw new Error('Repository must be formatted as owner/repo.');
  }
  const issues = await githubFetch<Array<Record<string, unknown>>>(
    accessToken,
    `/repos/${ownerRepo}/issues?state=open&per_page=30`,
  );
  return issues
    .filter((item) => !item['pull_request'])
    .map((item) => ({
      number: Number(item['number']),
      title: String(item['title']),
      state: String(item['state']),
      body: String(item['body'] || ''),
      labels: Array.isArray(item['labels'])
        ? item['labels'].map((l: Record<string, unknown>) => String(l['name'] || ''))
        : [],
      htmlUrl: String(item['html_url']),
      createdAt: String(item['created_at']),
    }));
}

export async function getGitHubIssue(
  accessToken: string,
  ownerRepo: string,
  issueNumber: number,
): Promise<GitHubIssueSummary> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ownerRepo)) {
    throw new Error('Repository must be formatted as owner/repo.');
  }
  const item = await githubFetch<Record<string, unknown>>(
    accessToken,
    `/repos/${ownerRepo}/issues/${issueNumber}`,
  );
  return {
    number: Number(item['number']),
    title: String(item['title']),
    state: String(item['state']),
    body: String(item['body'] || ''),
    labels: Array.isArray(item['labels'])
      ? item['labels'].map((l: Record<string, unknown>) => String(l['name'] || ''))
      : [],
    htmlUrl: String(item['html_url']),
    createdAt: String(item['created_at']),
  };
}

export async function createGitHubPullRequest(
  accessToken: string,
  ownerRepo: string,
  input: { title: string; body: string; head: string; base: string },
): Promise<{ number: number; htmlUrl: string; title: string }> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ownerRepo)) {
    throw new Error('Repository must be formatted as owner/repo.');
  }
  const pr = await githubFetch<Record<string, unknown>>(accessToken, `/repos/${ownerRepo}/pulls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return {
    number: Number(pr['number']),
    htmlUrl: String(pr['html_url']),
    title: String(pr['title']),
  };
}
