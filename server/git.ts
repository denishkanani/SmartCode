import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createBackupSnapshot } from './backups.ts';
import {
  createProjectRecord,
  getDataDir,
  getExecutionPolicy,
  getProjectById,
  getWorkspacesDir,
  listProjects,
  logActivity,
} from './db.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { computeLineDiff, writeWorkspaceFile } from './files.ts';
import {
  createGitHubPullRequest,
  createGitHubRepo,
  fetchGitHubProfile,
  getGitHubIssue,
  listGitHubIssues,
  listGitHubRepos,
} from './github.ts';
import { syncProjectKnowledgeGraph } from './knowledgeGraph.ts';
import { refreshProjectFolderMemory } from './memory.ts';
import { createMemoryEntry } from './memoryEngine.ts';
import { getProviderAdapter } from './providers.ts';
import {
  assertNotInsideWorkspace,
  redactSecrets,
  resolveSafeWorkspacePath,
  sanitizeProjectSlug,
  validateGitCommitHash,
  validateGitHubCloneUrl,
  validateGitRefName,
  validateGitRevisionSpec,
} from './security.ts';
import { isPathInsideBoundary, resolvePlatformBinary } from './windowsCompat.ts';
import type {
  AiProviderId,
  DiffLine,
  GitBranchDetail,
  GitChangedFileEntry,
  GitCommitDetail,
  GitConflictDetail,
  GitFileDiffResult,
  GitInstallationInfo,
  GitLocalStatus,
  GitPrPreflight,
  GitRemoteInfo,
  ProjectRecord,
} from '../src/types/smartcode.ts';

// Re-export legacy Phase 1-7 GitHub wrappers cleanly so existing callers stay unbroken
export {
  fetchGitHubProfile,
  listGitHubRepos,
  createGitHubRepo,
  listGitHubIssues,
  getGitHubIssue,
  createGitHubPullRequest,
};

function runGit(
  cwd: string,
  args: string[],
  opts?: { timeoutMs?: number; accessToken?: string; allowNonZero?: boolean },
): { stdout: string; stderr: string; exitCode: number } {
  const fullArgs: string[] = [];
  if (opts?.accessToken) {
    const basic = Buffer.from(`x-access-token:${opts.accessToken}`, 'utf8').toString('base64');
    fullArgs.push('-c', `http.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  fullArgs.push(...args);

  try {
    const stdout = execFileSync(resolvePlatformBinary('git'), fullArgs, {
      cwd,
      encoding: 'utf8',
      timeout: opts?.timeoutMs ?? 20000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { stdout: stdout.replace(/\s+$/, ''), stderr: '', exitCode: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string; message?: string };
    const exitCode = typeof e.status === 'number' ? e.status : 1;
    const stdout = typeof e.stdout === 'string' ? e.stdout : '';
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.message || 'Git command failed';
    if (opts?.allowNonZero) {
      return { stdout, stderr: redactSecrets(stderr), exitCode };
    }
    throw new Error(redactSecrets(stderr.trim() || e.message || 'Git command failed'));
  }
}

function runGitOut(cwd: string, args: string[]): string {
  return runGit(cwd, args).stdout.trim();
}

export function detectGitInstallation(): GitInstallationInfo {
  try {
    const out = execFileSync(resolvePlatformBinary('git'), ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const match = out.match(/(\d+\.\d+(?:\.\d+)?)/);
    return {
      installed: true,
      version: match ? match[1]! : out,
    };
  } catch {
    return {
      installed: false,
      version: null,
    };
  }
}

export function parseOwnerRepoFromRemoteUrl(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  const cleaned = remoteUrl.trim();
  const httpsMatch = cleaned.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  if (httpsMatch?.[1]) return httpsMatch[1];
  const sshMatch = cleaned.match(/^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (sshMatch?.[1]) return sshMatch[1];
  return null;
}

function isSmartCodeInternalOrSecretPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return true;
  if (norm === '.git' || norm.startsWith('.git/')) return true;
  if (norm.startsWith('.smartcode') || norm.includes('/.smartcode-appdata')) return true;
  return isSensitiveSecretFile(norm);
}

/**
 * Detects the true Git repository root for a workspace while strictly enforcing
 * project ownership isolation (never escapes into OS root, SmartCode internal appdata,
 * or another SmartCode project's root directory).
 */
export function detectGitRepositoryRoot(
  workspaceRoot: string,
  expectedProjectId?: string,
): {
  isGitRepo: boolean;
  gitRoot: string | null;
  isSubdirectoryOfRepo: boolean;
} {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
  }

  let topLevelRaw = '';
  try {
    topLevelRaw = runGitOut(workspaceRoot, ['rev-parse', '--show-toplevel']);
  } catch {
    return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
  }

  if (!topLevelRaw) {
    return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
  }

  const resolvedGitRoot = fs.existsSync(topLevelRaw)
    ? fs.realpathSync(topLevelRaw)
    : path.resolve(topLevelRaw);
  const resolvedWorkspace = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);

  // Never adopt filesystem root or SmartCode dataDir as repo root
  if (resolvedGitRoot === path.parse(resolvedGitRoot).root) {
    return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
  }
  const dataDir = path.resolve(getDataDir());
  if (
    isPathInsideBoundary(dataDir, resolvedGitRoot) ||
    isPathInsideBoundary(resolvedGitRoot, dataDir)
  ) {
    return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
  }

  // Enforce project ownership: if gitRoot equals or lives inside a DIFFERENT registered SmartCode project, refuse
  if (expectedProjectId) {
    const others = listProjects().filter((p) => p.id !== expectedProjectId);
    for (const other of others) {
      const otherRoot = fs.existsSync(other.rootPath)
        ? fs.realpathSync(other.rootPath)
        : path.resolve(other.rootPath);
      if (resolvedGitRoot === otherRoot || isPathInsideBoundary(otherRoot, resolvedGitRoot)) {
        if (!isPathInsideBoundary(resolvedWorkspace, resolvedGitRoot)) {
          return { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };
        }
      }
    }
  }

  return {
    isGitRepo: true,
    gitRoot: resolvedGitRoot,
    isSubdirectoryOfRepo: resolvedGitRoot !== resolvedWorkspace,
  };
}

function getRepoRootForProject(projectId: string): { project: ProjectRecord; gitRoot: string } {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const detected = detectGitRepositoryRoot(project.rootPath, project.id);
  if (!detected.isGitRepo || !detected.gitRoot) {
    throw new Error('This workspace is not inside an authorized Git repository.');
  }
  return { project, gitRoot: detected.gitRoot };
}

function parsePorcelainLine(line: string): GitChangedFileEntry | null {
  if (line.length < 4) return null;
  const x = line[0] || ' ';
  const y = line[1] || ' ';
  let rawPath = line.slice(3).trim();
  let previousPath: string | null = null;
  if (rawPath.includes(' -> ')) {
    const parts = rawPath.split(' -> ');
    previousPath = parts[0]?.replace(/^"|"$/g, '') || null;
    rawPath = parts[1]?.replace(/^"|"$/g, '') || rawPath;
  } else {
    rawPath = rawPath.replace(/^"|"$/g, '');
  }

  const untracked = x === '?' && y === '?';
  const conflicted =
    x === 'U' ||
    y === 'U' ||
    (x === 'A' && y === 'A') ||
    (x === 'D' && y === 'D');
  const staged = !untracked && !conflicted && x !== ' ' && x !== '?';
  const unstaged = !untracked && !conflicted && y !== ' ' && y !== '?';

  const statusCode = `${x}${y}`.trim() || 'M';
  return {
    status: statusCode,
    indexStatus: x,
    workTreeStatus: y,
    path: rawPath.replace(/\\/g, '/'),
    previousPath,
    staged,
    unstaged,
    untracked,
    conflicted,
  };
}

function parseShortStat(statOutput: string): { additions: number; deletions: number; filesChanged: number } {
  let additions = 0;
  let deletions = 0;
  let filesChanged = 0;
  const fMatch = statOutput.match(/(\d+)\s+files?\s+changed/);
  const aMatch = statOutput.match(/(\d+)\s+insertions?\(\+\)/);
  const dMatch = statOutput.match(/(\d+)\s+deletions?\(-\)/);
  if (fMatch) filesChanged = Number(fMatch[1]);
  if (aMatch) additions = Number(aMatch[1]);
  if (dMatch) deletions = Number(dMatch[1]);
  return { additions, deletions, filesChanged };
}

export function previewCloneDestination(
  repoInput: string,
  opts?: { customDirName?: string },
): { ownerRepo: string; cloneUrl: string; targetPath: string; exists: boolean; nonEmpty: boolean } {
  const validated = validateGitHubCloneUrl(repoInput);
  const workspacesRoot = getWorkspacesDir();
  const baseSlug = sanitizeProjectSlug(opts?.customDirName?.trim() || validated.repoName);

  let targetDir = path.join(workspacesRoot, baseSlug);
  if (!opts?.customDirName?.trim()) {
    let folderName = baseSlug;
    let counter = 1;
    while (fs.existsSync(path.join(workspacesRoot, folderName))) {
      folderName = `${baseSlug}-${counter++}`;
    }
    targetDir = path.join(workspacesRoot, folderName);
  } else {
    targetDir = resolveSafeWorkspacePath(workspacesRoot, baseSlug);
  }

  assertNotInsideWorkspace(getDataDir(), targetDir);
  const exists = fs.existsSync(targetDir);
  const nonEmpty = exists && fs.readdirSync(targetDir).length > 0;
  return {
    ownerRepo: validated.ownerRepo,
    cloneUrl: validated.cloneUrl,
    targetPath: targetDir,
    exists,
    nonEmpty,
  };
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
  targetDirName?: string;
}): ProjectRecord {
  const preview = previewCloneDestination(input.repoInput, {
    customDirName: input.targetDirName,
  });
  if (preview.nonEmpty) {
    throw new Error(`Destination directory "${preview.targetPath}" already exists and is not empty.`);
  }
  const workspacesRoot = getWorkspacesDir();
  const targetDir = preview.targetPath;
  const validated = validateGitHubCloneUrl(input.repoInput);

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

export function getLocalGitStatus(workspaceRoot: string, projectId?: string): GitLocalStatus {
  const install = detectGitInstallation();
  const detected = install.installed
    ? detectGitRepositoryRoot(workspaceRoot, projectId)
    : { isGitRepo: false, gitRoot: null, isSubdirectoryOfRepo: false };

  if (!detected.isGitRepo || !detected.gitRoot) {
    return {
      gitInstalled: install.installed,
      gitVersion: install.version,
      isGitRepo: false,
      gitRoot: null,
      isSubdirectoryOfRepo: false,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      branches: [],
      branchDetails: [],
      remotes: [],
      changedFiles: [],
      stagedFiles: [],
      unstagedFiles: [],
      untrackedFiles: [],
      conflictedFiles: [],
      inMergeConflict: false,
      diffStats: { additions: 0, deletions: 0, filesChanged: 0 },
      commits: [],
      remoteUrl: null,
      ownerRepo: null,
    };
  }

  const gitRoot = detected.gitRoot;

  try {
    let branch: string;
    try {
      branch = runGitOut(gitRoot, ['symbolic-ref', '--short', 'HEAD']);
    } catch {
      try {
        branch = runGitOut(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
      } catch {
        branch = 'main';
      }
    }

    // Branch details including upstream + ahead/behind
    const branchDetails: GitBranchDetail[] = [];
    const branches: string[] = [];
    let currentUpstream: string | null = null;
    let currentAhead = 0;
    let currentBehind = 0;

    try {
      const refRaw = runGitOut(gitRoot, [
        'for-each-ref',
        '--format=%(HEAD)|%(refname:short)|%(upstream:short)|%(upstream:track,nobracket)',
        'refs/heads',
      ]);
      for (const row of refRaw.split(/\r?\n/).filter(Boolean)) {
        const [headFlag, refName, upstream, track] = row.split('|');
        const name = (refName || '').trim();
        if (!name) continue;
        const isCurr = headFlag?.trim() === '*' || name === branch;
        let ahead = 0;
        let behind = 0;
        if (track) {
          const aMatch = track.match(/ahead\s+(\d+)/);
          const bMatch = track.match(/behind\s+(\d+)/);
          if (aMatch) ahead = Number(aMatch[1]);
          if (bMatch) behind = Number(bMatch[1]);
        }
        branches.push(name);
        branchDetails.push({
          name,
          current: isCurr,
          remote: false,
          upstream: upstream?.trim() || null,
          ahead,
          behind,
        });
        if (isCurr) {
          currentUpstream = upstream?.trim() || null;
          currentAhead = ahead;
          currentBehind = behind;
        }
      }
    } catch {
      const branchesRaw = runGitOut(gitRoot, ['branch', '--format=%(refname:short)']);
      for (const b of branchesRaw ? branchesRaw.split(/\r?\n/).filter(Boolean) : [branch]) {
        branches.push(b);
        branchDetails.push({
          name: b,
          current: b === branch,
          remote: false,
          upstream: null,
          ahead: 0,
          behind: 0,
        });
      }
    }

    // Include remote tracking branches in branchDetails
    try {
      const remoteRefsRaw = runGitOut(gitRoot, [
        'for-each-ref',
        '--format=%(refname:short)',
        'refs/remotes',
      ]);
      for (const rName of remoteRefsRaw.split(/\r?\n/).filter(Boolean)) {
        const trimmed = rName.trim();
        if (!trimmed || trimmed.endsWith('/HEAD')) continue;
        branchDetails.push({
          name: trimmed,
          current: false,
          remote: true,
          upstream: null,
          ahead: 0,
          behind: 0,
        });
      }
    } catch {
      // ignore if no remote refs
    }

    if (branches.length === 0) {
      branches.push(branch);
    }

    // Porcelain working tree parsing (no quotes corruption using -uall)
    const statusRaw = runGit(gitRoot, ['status', '--porcelain=v1', '-uall']).stdout;
    const entries = statusRaw
      ? statusRaw
          .split(/\r?\n/)
          .filter(Boolean)
          .map(parsePorcelainLine)
          .filter((e): e is GitChangedFileEntry => Boolean(e))
      : [];

    const changedFiles = entries.map((e) => ({ status: e.status, path: e.path }));
    const stagedFiles = entries.filter((e) => e.staged);
    const unstagedFiles = entries.filter((e) => e.unstaged);
    const untrackedFiles = entries.filter((e) => e.untracked);
    const conflictedFiles = entries.filter((e) => e.conflicted);

    const gitDirPath = runGit(gitRoot, ['rev-parse', '--git-dir']).stdout.trim();
    const absGitDir = path.isAbsolute(gitDirPath) ? gitDirPath : path.resolve(gitRoot, gitDirPath);
    const inMergeConflict =
      conflictedFiles.length > 0 ||
      fs.existsSync(path.join(absGitDir, 'MERGE_HEAD')) ||
      fs.existsSync(path.join(absGitDir, 'REBASE_HEAD')) ||
      fs.existsSync(path.join(absGitDir, 'CHERRY_PICK_HEAD'));

    // Diff stats (working + staged)
    const unstagedStat = parseShortStat(
      runGit(gitRoot, ['diff', '--shortstat'], { allowNonZero: true }).stdout,
    );
    const stagedStat = parseShortStat(
      runGit(gitRoot, ['diff', '--cached', '--shortstat'], { allowNonZero: true }).stdout,
    );
    const diffStats = {
      additions: unstagedStat.additions + stagedStat.additions,
      deletions: unstagedStat.deletions + stagedStat.deletions,
      filesChanged: Math.max(
        unstagedStat.filesChanged + stagedStat.filesChanged,
        entries.filter((e) => !e.untracked).length,
      ),
    };

    // Commits
    let commits: GitLocalStatus['commits'] = [];
    try {
      const logRaw = runGitOut(gitRoot, [
        'log',
        '-n',
        '25',
        '--pretty=format:%h%x1f%H%x1f%s%x1f%an%x1f%ae%x1f%aI',
      ]);
      commits = logRaw
        ? logRaw
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const [hash, fullHash, message, author, authorEmail, date] = line.split('\x1f');
              return {
                hash: hash || '',
                fullHash: fullHash || hash || '',
                message: message || '',
                author: author || '',
                authorEmail: authorEmail || '',
                date: date || '',
              };
            })
        : [];
    } catch {
      commits = [];
    }

    // Remotes
    const remoteMap = new Map<string, GitRemoteInfo>();
    try {
      const remoteRaw = runGitOut(gitRoot, ['remote', '-v']);
      for (const line of remoteRaw.split(/\r?\n/).filter(Boolean)) {
        const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
        if (!m) continue;
        const name = m[1]!;
        const url = redactSecrets(m[2]!);
        const kind = m[3]!;
        const existing = remoteMap.get(name) || { name, fetchUrl: url, pushUrl: url };
        if (kind === 'fetch') existing.fetchUrl = url;
        else existing.pushUrl = url;
        remoteMap.set(name, existing);
      }
    } catch {
      // ignore if no remotes
    }
    const remotes = Array.from(remoteMap.values());
    const origin = remotes.find((r) => r.name === 'origin') || remotes[0] || null;
    const remoteUrl = origin ? origin.fetchUrl : null;
    const ownerRepo = parseOwnerRepoFromRemoteUrl(remoteUrl);

    return {
      gitInstalled: install.installed,
      gitVersion: install.version,
      isGitRepo: true,
      gitRoot,
      isSubdirectoryOfRepo: detected.isSubdirectoryOfRepo,
      branch,
      upstream: currentUpstream,
      ahead: currentAhead,
      behind: currentBehind,
      branches,
      branchDetails,
      remotes,
      changedFiles,
      stagedFiles,
      unstagedFiles,
      untrackedFiles,
      conflictedFiles,
      inMergeConflict,
      diffStats,
      commits,
      remoteUrl,
      ownerRepo,
    };
  } catch {
    return {
      gitInstalled: install.installed,
      gitVersion: install.version,
      isGitRepo: false,
      gitRoot: null,
      isSubdirectoryOfRepo: false,
      branch: null,
      branches: [],
      changedFiles: [],
      commits: [],
      remoteUrl: null,
    };
  }
}

function parsePatchDiffLines(diffText: string): {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  truncated: boolean;
} {
  const rawLines = diffText.split(/\r?\n/);
  const maxLines = 2500;
  const truncated = rawLines.length > maxLines;
  const slice = truncated ? rawLines.slice(0, maxLines) : rawLines;
  const lines: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 0;
  let newLine = 0;

  for (const line of slice) {
    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      lines.push({ type: 'context', content: line });
      continue;
    }
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode')
    ) {
      lines.push({ type: 'context', content: line });
      continue;
    }
    if (line.startsWith('+')) {
      additions += 1;
      lines.push({ type: 'added', content: line.slice(1), newLine: newLine++ });
    } else if (line.startsWith('-')) {
      deletions += 1;
      lines.push({ type: 'removed', content: line.slice(1), oldLine: oldLine++ });
    } else if (line.startsWith(' ')) {
      lines.push({ type: 'context', content: line.slice(1), oldLine: oldLine++, newLine: newLine++ });
    } else if (line.length > 0) {
      lines.push({ type: 'context', content: line });
    }
  }

  return { lines, additions, deletions, truncated };
}

export function getGitFileDiff(
  projectId: string,
  opts: { filePath?: string; staged?: boolean; baseRef?: string; targetRef?: string },
): GitFileDiffResult {
  const { gitRoot } = getRepoRootForProject(projectId);
  const cleanFile = opts.filePath?.trim()
    ? path.relative(gitRoot, resolveSafeWorkspacePath(gitRoot, opts.filePath.trim())).replace(/\\/g, '/')
    : undefined;

  if (cleanFile && isSmartCodeInternalOrSecretPath(cleanFile)) {
    throw new Error('Secret or internal SmartCode files are excluded from Git diff preview for security.');
  }

  let diffText = '';
  if (opts.baseRef && opts.targetRef) {
    const base = validateGitRevisionSpec(opts.baseRef, 'base reference');
    const target = validateGitRevisionSpec(opts.targetRef, 'target reference');
    const args = ['diff', `${base}..${target}`];
    if (cleanFile) args.push('--', cleanFile);
    diffText = runGit(gitRoot, args, { allowNonZero: true }).stdout;
  } else if (opts.staged) {
    const args = ['diff', '--cached'];
    if (cleanFile) args.push('--', cleanFile);
    diffText = runGit(gitRoot, args, { allowNonZero: true }).stdout;
    if (!diffText && cleanFile) {
      // Check if file is newly staged in an unborn repo
      try {
        const content = runGitOut(gitRoot, ['show', `:${cleanFile}`]);
        diffText = content
          .split(/\r?\n/)
          .map((l) => `+${l}`)
          .join('\n');
      } catch {
        // ignore
      }
    }
  } else {
    const args = ['diff'];
    if (cleanFile) args.push('--', cleanFile);
    diffText = runGit(gitRoot, args, { allowNonZero: true }).stdout;
    if (!diffText && cleanFile) {
      // Check if untracked file exists on disk
      const absFile = resolveSafeWorkspacePath(gitRoot, cleanFile);
      if (fs.existsSync(absFile) && fs.statSync(absFile).isFile()) {
        const statusOut = runGitOut(gitRoot, ['status', '--porcelain=v1', '--', cleanFile]);
        if (statusOut.startsWith('??')) {
          const content = fs.readFileSync(absFile, 'utf8').slice(0, 64000);
          diffText = content
            .split(/\r?\n/)
            .map((l) => `+${l}`)
            .join('\n');
        }
      }
    }
  }

  const parsed = parsePatchDiffLines(diffText);
  return {
    filePath: cleanFile || '(all changed files)',
    staged: Boolean(opts.staged),
    baseRef: opts.baseRef ?? null,
    targetRef: opts.targetRef ?? null,
    additions: parsed.additions,
    deletions: parsed.deletions,
    diffText: redactSecrets(diffText),
    lines: parsed.lines,
    truncated: parsed.truncated,
  };
}

export function getGitFileAtRef(
  projectId: string,
  filePath: string,
  ref = 'HEAD',
): { filePath: string; ref: string; content: string } {
  const { gitRoot } = getRepoRootForProject(projectId);
  const absTarget = resolveSafeWorkspacePath(gitRoot, filePath.trim());
  const rel = path.relative(gitRoot, absTarget).replace(/\\/g, '/');
  if (!rel || isSensitiveSecretFile(rel)) {
    throw new Error('Cannot inspect historical version of sensitive or invalid path.');
  }
  const cleanRef = ref.trim() === 'HEAD' ? 'HEAD' : validateGitRevisionSpec(ref, 'Git reference');
  const content = runGit(gitRoot, ['show', `${cleanRef}:${rel}`]).stdout;
  return { filePath: rel, ref: cleanRef, content: redactSecrets(content) };
}

export function stageGitFiles(projectId: string, paths?: string[]): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);

  if (paths && paths.length > 0) {
    const safeRelPaths: string[] = [];
    for (const raw of paths) {
      const abs = resolveSafeWorkspacePath(gitRoot, raw.trim());
      const rel = path.relative(gitRoot, abs).replace(/\\/g, '/');
      if (isSmartCodeInternalOrSecretPath(rel)) {
        throw new Error(`Blocked staging secret or internal SmartCode file: "${rel}".`);
      }
      safeRelPaths.push(rel);
    }
    if (safeRelPaths.length > 0) {
      runGit(gitRoot, ['add', '--', ...safeRelPaths]);
      logActivity(projectId, 'git', `Staged ${safeRelPaths.length} file(s)`, 'info');
    }
    return getLocalGitStatus(project.rootPath, projectId);
  }

  // Stage all safe changed/untracked files while skipping sensitive secrets & internal files
  const statusRaw = runGit(gitRoot, ['status', '--porcelain=v1', '-uall']).stdout;
  const entries = statusRaw
    ? statusRaw
        .split(/\r?\n/)
        .filter(Boolean)
        .map(parsePorcelainLine)
        .filter((e): e is GitChangedFileEntry => Boolean(e))
    : [];

  const safeToStage: string[] = [];
  const skippedSecrets: string[] = [];
  for (const e of entries) {
    if (isSmartCodeInternalOrSecretPath(e.path)) {
      skippedSecrets.push(e.path);
    } else {
      safeToStage.push(e.path);
      if (e.previousPath && !isSmartCodeInternalOrSecretPath(e.previousPath)) {
        safeToStage.push(e.previousPath);
      }
    }
  }

  if (safeToStage.length > 0) {
    runGit(gitRoot, ['add', '-A', '--', ...Array.from(new Set(safeToStage))]);
  }
  if (skippedSecrets.length > 0) {
    logActivity(
      projectId,
      'security',
      `Skipped sensitive/internal files during git stage: ${skippedSecrets.join(', ')}`,
      'warning',
    );
  }
  return getLocalGitStatus(project.rootPath, projectId);
}

/**
 * Stages a specific unified diff patch/hunk into the Git index without modifying working tree files.
 */
export function stageGitPatch(
  projectId: string,
  filePath: string,
  patchText: string,
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const abs = resolveSafeWorkspacePath(gitRoot, filePath.trim());
  const rel = path.relative(gitRoot, abs).replace(/\\/g, '/');
  if (isSmartCodeInternalOrSecretPath(rel)) {
    throw new Error(`Blocked staging patch for secret or internal file: "${rel}".`);
  }
  const cleanPatch = patchText.replace(/\r\n/g, '\n');
  if (!cleanPatch.trim() || !cleanPatch.includes('@@')) {
    throw new Error('Valid unified diff patch with hunk header (@@) is required.');
  }
  const finalPatch = cleanPatch.endsWith('\n') ? cleanPatch : `${cleanPatch}\n`;
  try {
    execFileSync(resolvePlatformBinary('git'), ['apply', '--cached', '--unidiff-zero', '-'], {
      cwd: gitRoot,
      input: finalPatch,
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(redactSecrets((e.stderr || e.message || 'Failed to stage diff patch').trim()));
  }
  logActivity(projectId, 'git', `Staged selected diff hunk in ${rel}`, 'info');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function unstageGitFiles(projectId: string, paths?: string[]): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const hasHead = runGit(gitRoot, ['rev-parse', '--verify', 'HEAD'], { allowNonZero: true }).exitCode === 0;

  if (paths && paths.length > 0) {
    const safeRelPaths = paths.map((p) =>
      path.relative(gitRoot, resolveSafeWorkspacePath(gitRoot, p.trim())).replace(/\\/g, '/'),
    );
    if (hasHead) {
      runGit(gitRoot, ['reset', '-q', 'HEAD', '--', ...safeRelPaths]);
    } else {
      runGit(gitRoot, ['rm', '--cached', '-r', '-f', '--', ...safeRelPaths], { allowNonZero: true });
    }
    logActivity(projectId, 'git', `Unstaged ${safeRelPaths.length} file(s)`, 'info');
  } else {
    if (hasHead) {
      runGit(gitRoot, ['reset', '-q', 'HEAD']);
    } else {
      runGit(gitRoot, ['rm', '--cached', '-r', '-f', '.'], { allowNonZero: true });
    }
    logActivity(projectId, 'git', 'Unstaged all files', 'info');
  }
  return getLocalGitStatus(project.rootPath, projectId);
}

export function discardGitChanges(
  projectId: string,
  input: { paths: string[]; confirmDiscard?: boolean },
): GitLocalStatus {
  if (input.confirmDiscard !== true) {
    throw new Error('Discarding working tree changes requires explicit confirmation (confirmDiscard: true).');
  }
  if (!Array.isArray(input.paths) || input.paths.length === 0) {
    throw new Error('Select at least one file to discard.');
  }

  const { project, gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(project.rootPath, projectId);
  const untrackedSet = new Set((status.untrackedFiles || []).map((u) => u.path));

  createBackupSnapshot(
    project.id,
    `Before discarding ${input.paths.length} file(s)`,
    'before_change',
    `Automatic safety snapshot prior to discarding local Git edits: ${input.paths.slice(0, 5).join(', ')}`,
  );

  const trackedPaths: string[] = [];
  for (const raw of input.paths) {
    const abs = resolveSafeWorkspacePath(gitRoot, raw.trim());
    const rel = path.relative(gitRoot, abs).replace(/\\/g, '/');
    if (isSmartCodeInternalOrSecretPath(rel)) continue;
    if (untrackedSet.has(rel)) {
      if (fs.existsSync(abs)) {
        fs.rmSync(abs, { recursive: false, force: false });
      }
    } else {
      trackedPaths.push(rel);
    }
  }

  if (trackedPaths.length > 0) {
    runGit(gitRoot, ['checkout', '--', ...trackedPaths]);
  }

  logActivity(projectId, 'git', `Discarded working tree changes in ${input.paths.length} file(s) after backup`, 'warning');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function suggestCommitMessage(projectId: string): {
  suggestedMessage: string;
  usedCloudAi: boolean;
  filesAnalyzed: string[];
} {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(project.rootPath, projectId);
  const targetEntries =
    (status.stagedFiles?.length ?? 0) > 0
      ? status.stagedFiles!
      : [...(status.unstagedFiles || []), ...(status.untrackedFiles || [])];

  const filesAnalyzed = targetEntries
    .map((e) => e.path)
    .filter((p) => !isSensitiveSecretFile(p));

  if (filesAnalyzed.length === 0) {
    return {
      suggestedMessage: 'chore: update workspace state',
      usedCloudAi: false,
      filesAnalyzed: [],
    };
  }

  const onlyTests = filesAnalyzed.every(
    (p) => p.includes('.test.') || p.includes('.spec.') || p.startsWith('tests/'),
  );
  const onlyDocs = filesAnalyzed.every(
    (p) => p.toLowerCase().endsWith('.md') || p.startsWith('docs/'),
  );
  const hasNew = targetEntries.some((e) => e.untracked || e.indexStatus === 'A');
  const hasFixHint = filesAnalyzed.some((p) => /fix|error|bug|conflict|patch/i.test(p));

  const prefix = onlyTests ? 'test' : onlyDocs ? 'docs' : hasFixHint ? 'fix' : hasNew ? 'feat' : 'chore';
  const topNames = filesAnalyzed
    .slice(0, 3)
    .map((f) => path.basename(f))
    .join(', ');
  const extra = filesAnalyzed.length > 3 ? ` (+${filesAnalyzed.length - 3} more)` : '';

  const statOut = runGit(
    gitRoot,
    status.stagedFiles?.length ? ['diff', '--cached', '--shortstat'] : ['diff', '--shortstat'],
    { allowNonZero: true },
  ).stdout;
  const stats = parseShortStat(statOut);
  const statSuffix =
    stats.additions + stats.deletions > 0 ? ` [+${stats.additions}/-${stats.deletions}]` : '';

  return {
    suggestedMessage: `${prefix}: update ${topNames}${extra}${statSuffix}`,
    usedCloudAi: false,
    filesAnalyzed,
  };
}

export async function generateAiCommitMessage(
  projectId: string,
  provider?: AiProviderId,
): Promise<{ suggestedMessage: string; usedCloudAi: boolean; filesAnalyzed: string[] }> {
  const local = suggestCommitMessage(projectId);
  const policy = getExecutionPolicy();
  if (policy.executionMode !== 'cloud_ai' || !policy.cloudAiAuthorized) {
    return local;
  }

  const { gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(gitRoot, projectId);
  const diff = getGitFileDiff(projectId, {
    staged: (status.stagedFiles?.length ?? 0) > 0,
  });

  if (!diff.diffText && local.filesAnalyzed.length === 0) {
    return local;
  }

  try {
    const adapter = getProviderAdapter(provider || 'gemini');
    const resp = await adapter.executePlan({
      workspaceRoot: gitRoot,
      systemPrompt:
        'Generate one concise conventional commit message line (max 72 chars) in the `analysis` JSON field based ONLY on the supplied diff.',
      promptPayload: `Changed files: ${local.filesAnalyzed.join(', ')}\n\nDiff excerpt:\n${diff.diffText.slice(0, 3000)}`,
      timeoutMs: 12000,
    });
    const firstLine = (resp.plan.analysis || '').split('\n')[0]?.trim();
    if (firstLine && firstLine.length >= 5) {
      return {
        suggestedMessage: redactSecrets(firstLine).slice(0, 100),
        usedCloudAi: true,
        filesAnalyzed: local.filesAnalyzed,
      };
    }
  } catch {
    // Graceful fallback to local deterministic message
  }
  return local;
}

export function initLocalGitRepo(projectId: string): GitLocalStatus {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const existing = detectGitRepositoryRoot(project.rootPath, projectId);
  if (existing.isGitRepo) {
    return getLocalGitStatus(project.rootPath, projectId);
  }
  runGit(project.rootPath, ['init', '-b', 'main']);
  runGit(project.rootPath, ['config', 'user.name', 'SmartCode Local']);
  runGit(project.rootPath, ['config', 'user.email', 'local@smartcode.dev']);
  logActivity(projectId, 'git', 'Initialized local Git repository', 'success');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function createGitBranch(projectId: string, branchName: string): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const clean = validateGitRefName(branchName, 'branch');
  runGit(gitRoot, ['checkout', '-b', clean]);
  logActivity(projectId, 'git', `Created and checked out branch "${clean}"`, 'success');
  try {
    syncProjectKnowledgeGraph(project.id);
  } catch {
    // non-fatal
  }
  return getLocalGitStatus(project.rootPath, projectId);
}

export function checkoutGitBranch(
  projectId: string,
  branchName: string,
  opts?: { confirmWithUncommitted?: boolean },
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const clean = validateGitRefName(branchName, 'branch');
  const currentStatus = getLocalGitStatus(project.rootPath, projectId);

  if (currentStatus.branch !== clean) {
    const trackedDirtyCount =
      (currentStatus.stagedFiles?.length ?? 0) +
      (currentStatus.unstagedFiles?.length ?? 0) +
      (currentStatus.conflictedFiles?.length ?? 0);

    // Also inspect whether untracked files collide with files on target branch
    let untrackedCollision = false;
    if ((currentStatus.untrackedFiles?.length ?? 0) > 0) {
      try {
        const branchFiles = new Set(
          runGitOut(gitRoot, ['ls-tree', '-r', '--name-only', clean])
            .split(/\r?\n/)
            .filter(Boolean),
        );
        untrackedCollision = currentStatus.untrackedFiles!.some((u) => branchFiles.has(u.path));
      } catch {
        untrackedCollision = false;
      }
    }

    if ((trackedDirtyCount > 0 || untrackedCollision) && opts?.confirmWithUncommitted !== true) {
      throw new Error(
        `Cannot switch to "${clean}" with uncommitted local changes (${trackedDirtyCount} tracked edit(s)). Commit, discard, or explicitly confirm switching with uncommitted changes.`,
      );
    }
  }

  runGit(gitRoot, ['checkout', clean]);
  logActivity(projectId, 'git', `Switched to branch "${clean}"`, 'info');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function renameGitBranch(
  projectId: string,
  oldName: string,
  newName: string,
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const cleanOld = validateGitRefName(oldName, 'source branch');
  const cleanNew = validateGitRefName(newName, 'target branch');
  runGit(gitRoot, ['branch', '-m', cleanOld, cleanNew]);
  logActivity(projectId, 'git', `Renamed branch "${cleanOld}" to "${cleanNew}"`, 'info');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function setGitBranchUpstream(
  projectId: string,
  branchName: string,
  upstreamRef: string,
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const cleanBranch = validateGitRefName(branchName, 'branch');
  const cleanUpstream = validateGitRefName(upstreamRef, 'upstream branch');
  runGit(gitRoot, ['branch', `--set-upstream-to=${cleanUpstream}`, cleanBranch]);
  logActivity(projectId, 'git', `Set upstream for "${cleanBranch}" -> "${cleanUpstream}"`, 'info');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function deleteGitBranch(
  projectId: string,
  branchName: string,
  opts?: { confirmDelete?: boolean; force?: boolean },
): GitLocalStatus {
  if (opts?.confirmDelete !== true) {
    throw new Error('Deleting a local branch requires explicit confirmation (confirmDelete: true).');
  }
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const clean = validateGitRefName(branchName, 'branch');
  const status = getLocalGitStatus(project.rootPath, projectId);
  if (status.branch === clean) {
    throw new Error(`Cannot delete the currently checked-out branch "${clean}". Switch branches first.`);
  }
  runGit(gitRoot, ['branch', opts.force ? '-D' : '-d', clean]);
  logActivity(projectId, 'git', `Deleted local branch "${clean}"`, 'warning');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function commitGitChanges(
  projectId: string,
  message: string,
  opts?: {
    stageAll?: boolean;
    selectedPaths?: string[];
    amend?: boolean;
    confirmAmend?: boolean;
  },
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const cleanMsg = message.trim();
  if (cleanMsg.length < 3) {
    throw new Error('Commit message must be at least 3 characters.');
  }

  if (opts?.amend && opts?.confirmAmend !== true) {
    throw new Error('Amending the last commit requires explicit confirmation (confirmAmend: true).');
  }

  const beforeStatus = getLocalGitStatus(project.rootPath, projectId);
  if (beforeStatus.inMergeConflict || (beforeStatus.conflictedFiles?.length ?? 0) > 0) {
    throw new Error('Cannot commit while unresolved merge conflicts remain.');
  }

  // Ensure git author identity exists in isolated/fresh repos
  const userNameCheck = runGit(gitRoot, ['config', 'user.name'], { allowNonZero: true });
  if (!userNameCheck.stdout.trim()) {
    runGit(gitRoot, ['config', 'user.name', 'SmartCode Local']);
    runGit(gitRoot, ['config', 'user.email', 'local@smartcode.dev']);
  }

  if (opts?.selectedPaths && opts.selectedPaths.length > 0) {
    stageGitFiles(projectId, opts.selectedPaths);
  } else if (opts?.stageAll === true || (opts?.stageAll === undefined && (beforeStatus.stagedFiles?.length ?? 0) === 0)) {
    stageGitFiles(projectId);
  }

  const afterStageStatus = getLocalGitStatus(project.rootPath, projectId);
  if ((afterStageStatus.stagedFiles?.length ?? 0) === 0 && !opts?.amend) {
    throw new Error('No safe staged changes available to commit.');
  }

  // Safety net: ensure no sensitive file was staged beforehand either
  for (const s of afterStageStatus.stagedFiles || []) {
    if (isSmartCodeInternalOrSecretPath(s.path)) {
      throw new Error(`Refusing commit containing sensitive/internal file "${s.path}". Unstage it first.`);
    }
  }

  const args = ['commit', ...(opts?.amend ? ['--amend'] : []), '-m', cleanMsg];
  runGit(gitRoot, args);
  logActivity(projectId, 'git', `Committed changes: "${cleanMsg}"`, 'success');

  // Record milestone in Phase 6 structured memory + knowledge graph
  try {
    const post = getLocalGitStatus(project.rootPath, projectId);
    const latest = post.commits[0];
    if (latest) {
      createMemoryEntry({
        projectId,
        category: 'completed_features',
        title: `Git Commit ${latest.hash}: ${cleanMsg.slice(0, 80)}`,
        content: `Committed on branch ${post.branch || 'main'} by ${latest.author || 'local'}: ${cleanMsg}`,
        sourceReference: `git:commit:${latest.fullHash || latest.hash}`,
        importanceScore: 58,
        verificationStatus: 'verified_fact',
        relatedFiles: (afterStageStatus.stagedFiles || []).map((f) => f.path).slice(0, 15),
        changedBy: 'git_commit',
        changeReason: 'Recorded local Git commit milestone',
      });
    }
    syncProjectKnowledgeGraph(projectId);
  } catch {
    // Non-fatal if memory sync hits duplicate or optional edge cases
  }

  return getLocalGitStatus(project.rootPath, projectId);
}

export function getGitCommitDetail(projectId: string, rawHash: string): GitCommitDetail {
  const { gitRoot } = getRepoRootForProject(projectId);
  const hash = validateGitCommitHash(rawHash);
  const headerRaw = runGitOut(gitRoot, [
    'show',
    '--no-patch',
    '--pretty=format:%h%x1f%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b',
    hash,
  ]);
  const [shortHash, fullHash, author, authorEmail, date, subject, ...bodyParts] = headerRaw.split('\x1f');

  const numstatRaw = runGit(gitRoot, ['show', '--numstat', '--pretty=format:', hash], {
    allowNonZero: true,
  }).stdout;
  const files = numstatRaw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [addRaw, delRaw, filePath] = line.split('\t');
      return {
        status: 'M',
        path: filePath || '',
        additions: Number.isFinite(Number(addRaw)) ? Number(addRaw) : 0,
        deletions: Number.isFinite(Number(delRaw)) ? Number(delRaw) : 0,
      };
    })
    .filter((f) => Boolean(f.path) && !isSmartCodeInternalOrSecretPath(f.path));

  const patchText = runGit(gitRoot, ['show', '--pretty=format:', hash], {
    allowNonZero: true,
  }).stdout;

  return {
    hash: shortHash || hash,
    fullHash: fullHash || hash,
    author: author || '',
    authorEmail: authorEmail || '',
    date: date || '',
    subject: subject || '',
    body: bodyParts.join('\n').trim(),
    files,
    diffText: redactSecrets(patchText).slice(0, 60000),
  };
}

export function compareGitRefs(
  projectId: string,
  baseRefInput: string,
  targetRefInput: string,
): {
  baseRef: string;
  targetRef: string;
  commits: GitLocalStatus['commits'];
  diff: GitFileDiffResult;
} {
  const { gitRoot } = getRepoRootForProject(projectId);
  const baseRef = validateGitRevisionSpec(baseRefInput, 'base reference');
  const targetRef = validateGitRevisionSpec(targetRefInput, 'target reference');

  const logRaw = runGit(
    gitRoot,
    ['log', '--pretty=format:%h%x1f%H%x1f%s%x1f%an%x1f%ae%x1f%aI', `${baseRef}..${targetRef}`, '-n', '30'],
    { allowNonZero: true },
  ).stdout;

  const commits = logRaw
    ? logRaw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, fullHash, message, author, authorEmail, date] = line.split('\x1f');
          return {
            hash: hash || '',
            fullHash: fullHash || hash || '',
            message: message || '',
            author: author || '',
            authorEmail: authorEmail || '',
            date: date || '',
          };
        })
    : [];

  const diff = getGitFileDiff(projectId, { baseRef, targetRef });
  return { baseRef, targetRef, commits, diff };
}

export function revertGitCommit(
  projectId: string,
  rawHash: string,
  opts?: { confirmRevert?: boolean },
): GitLocalStatus {
  if (opts?.confirmRevert !== true) {
    throw new Error('Reverting a commit requires explicit confirmation (confirmRevert: true).');
  }
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const hash = validateGitCommitHash(rawHash);
  const status = getLocalGitStatus(project.rootPath, projectId);
  if ((status.stagedFiles?.length ?? 0) > 0 || (status.unstagedFiles?.length ?? 0) > 0) {
    throw new Error('Commit or stash working tree changes before reverting a commit.');
  }
  createBackupSnapshot(projectId, `Before reverting ${hash}`, 'before_change');
  runGit(gitRoot, ['revert', '--no-edit', hash]);
  logActivity(projectId, 'git', `Reverted commit ${hash}`, 'warning');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function connectGitRemote(
  projectId: string,
  input: { name?: string; url: string },
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const remoteName = validateGitRefName(input.name || 'origin', 'remote');
  const validated = validateGitHubCloneUrl(input.url);

  const existingRemotes = runGit(gitRoot, ['remote'], { allowNonZero: true })
    .stdout.split(/\r?\n/)
    .filter(Boolean);
  if (existingRemotes.includes(remoteName)) {
    runGit(gitRoot, ['remote', 'set-url', remoteName, validated.cloneUrl]);
  } else {
    runGit(gitRoot, ['remote', 'add', remoteName, validated.cloneUrl]);
  }
  logActivity(projectId, 'git', `Connected remote "${remoteName}" -> ${validated.ownerRepo}`, 'success');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function fetchGitRemote(
  projectId: string,
  remote = 'origin',
  accessToken?: string,
): { output: string; git: GitLocalStatus } {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const cleanRemote = validateGitRefName(remote, 'remote');
  const res = runGit(gitRoot, ['fetch', cleanRemote, '--prune'], { accessToken });
  logActivity(projectId, 'git', `Fetched remote "${cleanRemote}" updates`, 'info');
  return {
    output: redactSecrets(res.stdout || res.stderr || `Fetched updates from ${cleanRemote}.`),
    git: getLocalGitStatus(project.rootPath, projectId),
  };
}

export function pullGitChanges(
  projectId: string,
  opts?: {
    remote?: string;
    branch?: string;
    accessToken?: string;
    confirmWithUncommitted?: boolean;
  },
): string {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(project.rootPath, projectId);
  const dirtyCount = (status.stagedFiles?.length ?? 0) + (status.unstagedFiles?.length ?? 0);
  if (dirtyCount > 0 && opts?.confirmWithUncommitted !== true) {
    throw new Error(
      `Cannot pull while ${dirtyCount} tracked/staged file(s) have uncommitted local changes. Commit, discard, or confirm pulling with uncommitted changes.`,
    );
  }

  const args = ['pull', '--no-rebase'];
  if (opts?.remote) {
    args.push(validateGitRefName(opts.remote, 'remote'));
    if (opts?.branch) {
      args.push(validateGitRefName(opts.branch, 'branch'));
    }
  }

  const res = runGit(gitRoot, args, {
    accessToken: opts?.accessToken,
    allowNonZero: true,
  });

  if (res.exitCode !== 0) {
    const post = getLocalGitStatus(project.rootPath, projectId);
    if (post.inMergeConflict || (post.conflictedFiles?.length ?? 0) > 0) {
      logActivity(
        projectId,
        'git',
        `Pull triggered ${post.conflictedFiles?.length || 1} merge conflict(s) requiring resolution`,
        'warning',
      );
      throw new Error(
        `Git pull encountered merge conflicts in ${(post.conflictedFiles || []).map((c) => c.path).join(', ')}. Use the Conflict Resolver to inspect ours/theirs and resolve safely.`,
      );
    }
    throw new Error(redactSecrets(res.stderr || res.stdout || 'Git pull failed'));
  }

  logActivity(projectId, 'git', 'Pulled latest changes from remote', 'success');
  return redactSecrets(res.stdout || 'Already up to date.');
}

export function executeApprovedGitPush(
  projectId: string,
  remote = 'origin',
  branch?: string,
  opts?: { force?: boolean; confirmForcePush?: boolean; accessToken?: string },
): string {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(project.rootPath, projectId);
  const cleanRemote = validateGitRefName(remote, 'remote');
  const targetBranch = validateGitRefName(branch || status.branch || 'main', 'branch');

  if (opts?.force && opts?.confirmForcePush !== true) {
    throw new Error('Force push requires explicit confirmation (confirmForcePush: true).');
  }

  const args = ['push', '-u', ...(opts?.force ? ['--force-with-lease'] : []), cleanRemote, targetBranch];
  const res = runGit(gitRoot, args, { accessToken: opts?.accessToken });
  logActivity(
    projectId,
    'git',
    `Pushed branch "${targetBranch}" to ${cleanRemote}${opts?.force ? ' (force-with-lease)' : ''}`,
    'success',
  );
  return redactSecrets(res.stdout || `Pushed ${targetBranch} to ${cleanRemote}`);
}

function readGitIndexStage(gitRoot: string, stage: 1 | 2 | 3, relPath: string): string | null {
  const res = runGit(gitRoot, ['show', `:${stage}:${relPath}`], { allowNonZero: true });
  return res.exitCode === 0 ? res.stdout : null;
}

export function listGitConflicts(projectId: string): GitConflictDetail[] {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const status = getLocalGitStatus(project.rootPath, projectId);
  const conflicts: GitConflictDetail[] = [];

  for (const entry of status.conflictedFiles || []) {
    if (isSensitiveSecretFile(entry.path)) continue;
    let workingContent = '';
    try {
      const abs = resolveSafeWorkspacePath(gitRoot, entry.path);
      if (fs.existsSync(abs)) {
        workingContent = fs.readFileSync(abs, 'utf8');
      }
    } catch {
      workingContent = '';
    }
    const blocks = (workingContent.match(/^<{7}\s/gm) || []).length;
    conflicts.push({
      path: entry.path,
      workingContent,
      oursContent: readGitIndexStage(gitRoot, 2, entry.path),
      theirsContent: readGitIndexStage(gitRoot, 3, entry.path),
      baseContent: readGitIndexStage(gitRoot, 1, entry.path),
      conflictBlockCount: blocks,
    });
  }

  return conflicts;
}

export function resolveGitConflictFile(
  projectId: string,
  input: {
    filePath: string;
    strategy: 'ours' | 'theirs' | 'custom';
    content?: string;
    stageAfter?: boolean;
  },
): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const absTarget = resolveSafeWorkspacePath(gitRoot, input.filePath.trim());
  const rel = path.relative(gitRoot, absTarget).replace(/\\/g, '/');
  if (isSmartCodeInternalOrSecretPath(rel)) {
    throw new Error('Blocked resolving sensitive or internal path.');
  }

  createBackupSnapshot(
    projectId,
    `Before conflict resolution: ${rel}`,
    'before_change',
    `Automatic snapshot prior to resolving merge conflict in ${rel} (${input.strategy})`,
  );

  if (input.strategy === 'ours') {
    const ours = readGitIndexStage(gitRoot, 2, rel);
    if (ours === null) throw new Error(`Ours (HEAD) version not available for "${rel}".`);
    writeWorkspaceFile(gitRoot, rel, ours, { forceOverwrite: true });
  } else if (input.strategy === 'theirs') {
    const theirs = readGitIndexStage(gitRoot, 3, rel);
    if (theirs === null) throw new Error(`Theirs (incoming) version not available for "${rel}".`);
    writeWorkspaceFile(gitRoot, rel, theirs, { forceOverwrite: true });
  } else {
    const merged = input.content ?? '';
    if (/^(?:<<<<<<<|=======|>>>>>>>)/m.test(merged)) {
      throw new Error('Conflict markers remain in custom resolution content. Remove all markers before saving.');
    }
    writeWorkspaceFile(gitRoot, rel, merged, { forceOverwrite: true });
  }

  if (input.stageAfter !== false) {
    runGit(gitRoot, ['add', '--', rel]);
  }
  logActivity(projectId, 'git', `Resolved merge conflict in ${rel} using "${input.strategy}"`, 'success');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function abortGitMerge(projectId: string): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const gitDirRaw = runGitOut(gitRoot, ['rev-parse', '--git-dir']);
  const absGitDir = path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(gitRoot, gitDirRaw);
  if (fs.existsSync(path.join(absGitDir, 'REBASE_HEAD'))) {
    runGit(gitRoot, ['rebase', '--abort']);
  } else if (fs.existsSync(path.join(absGitDir, 'CHERRY_PICK_HEAD'))) {
    runGit(gitRoot, ['cherry-pick', '--abort']);
  } else {
    runGit(gitRoot, ['merge', '--abort']);
  }
  logActivity(projectId, 'git', 'Aborted in-progress Git merge/rebase safely', 'warning');
  return getLocalGitStatus(project.rootPath, projectId);
}

export function continueGitMerge(projectId: string, commitMessage?: string): GitLocalStatus {
  const { project, gitRoot } = getRepoRootForProject(projectId);
  const remaining = listGitConflicts(projectId);
  if (remaining.length > 0) {
    throw new Error(
      `Cannot complete merge: ${remaining.length} file(s) still have unresolved conflicts (${remaining.map((c) => c.path).join(', ')}).`,
    );
  }
  if (commitMessage?.trim()) {
    runGit(gitRoot, ['commit', '-m', commitMessage.trim()]);
  } else {
    runGit(gitRoot, ['commit', '--no-edit']);
  }
  logActivity(projectId, 'git', 'Completed Git merge commit', 'success');
  const post = getLocalGitStatus(project.rootPath, projectId);
  try {
    const latest = post.commits[0];
    if (latest) {
      createMemoryEntry({
        projectId,
        category: 'completed_features',
        title: `Completed Git Merge ${latest.hash}`,
        content: `Completed merge on branch ${post.branch || 'main'}: ${latest.message}`,
        sourceReference: `git:merge:${latest.fullHash || latest.hash}`,
        importanceScore: 60,
        verificationStatus: 'verified_fact',
        changedBy: 'git_merge',
        changeReason: 'Recorded completed Git merge commit',
      });
    }
    syncProjectKnowledgeGraph(projectId);
  } catch {
    // non-fatal
  }
  return post;
}

/**
 * Inspects working tree, branch state, staged changes, and commit history before PR creation.
 */
export function getPullRequestPreflight(
  projectId: string,
  ownerRepo: string,
  headBranchInput?: string,
  baseBranchInput = 'main',
): GitPrPreflight {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const status = getLocalGitStatus(project.rootPath, project.id);
  const headBranch = validateGitRefName(headBranchInput || status.branch || 'main', 'head branch');
  const baseBranch = validateGitRefName(baseBranchInput || 'main', 'base branch');

  const stagedCount = status.stagedFiles?.length ?? 0;
  const unstagedCount = status.unstagedFiles?.length ?? 0;
  const untrackedCount = status.untrackedFiles?.length ?? 0;
  const workingTreeClean = status.changedFiles.length === 0;
  const inMergeConflict = Boolean(status.inMergeConflict);
  const commitsCount = status.commits.length;
  const hasRemote = (status.remotes?.length ?? 0) > 0;
  const remoteBranchExists = Boolean(
    status.branchDetails?.some((b) => b.remote && b.name.endsWith(`/${headBranch}`)),
  );

  let aheadOfBase = commitsCount;
  if (status.isGitRepo && status.gitRoot) {
    try {
      const cnt = runGitOut(status.gitRoot, ['rev-list', '--count', `${baseBranch}..${headBranch}`]);
      const parsed = Number(cnt);
      if (Number.isFinite(parsed)) aheadOfBase = parsed;
    } catch {
      aheadOfBase = commitsCount;
    }
  }

  const warnings: string[] = [];
  if (!status.isGitRepo) {
    warnings.push('Workspace is not a local Git repository yet.');
  }
  if (inMergeConflict) {
    warnings.push('Unresolved merge conflicts exist in the repository.');
  }
  if (!workingTreeClean) {
    warnings.push(
      `Working tree has ${stagedCount} staged, ${unstagedCount} unstaged, and ${untrackedCount} untracked change(s) not yet committed.`,
    );
  }
  if (commitsCount === 0) {
    warnings.push('No commits exist in the local repository yet. Commit changes before creating a PR.');
  } else if (headBranch === baseBranch) {
    warnings.push(`Head branch "${headBranch}" matches base branch "${baseBranch}". Create a feature branch first.`);
  } else if (aheadOfBase === 0) {
    warnings.push(`Branch "${headBranch}" has 0 commits ahead of "${baseBranch}".`);
  }
  if (hasRemote && !remoteBranchExists) {
    warnings.push(`Remote tracking branch for "${headBranch}" has not been pushed yet.`);
  }

  return {
    isGitRepo: status.isGitRepo,
    ownerRepo,
    currentBranch: status.branch,
    headBranch,
    baseBranch,
    workingTreeClean,
    stagedCount,
    unstagedCount,
    untrackedCount,
    inMergeConflict,
    commitsCount,
    aheadOfBase,
    hasRemote,
    remoteBranchExists,
    warnings,
    ready: status.isGitRepo && !inMergeConflict && commitsCount > 0 && headBranch !== baseBranch,
  };
}

/**
 * Stages an AI-assisted merge conflict resolution for explicit diff inspection (never overwrites
 * workspace files automatically). Respects LOCAL MODE when cloud AI is disabled.
 */
export async function proposeAiConflictResolution(
  projectId: string,
  filePath: string,
  provider?: AiProviderId,
): Promise<{
  filePath: string;
  proposedContent: string;
  usedCloudAi: boolean;
  diff: DiffLine[];
  notes: string;
}> {
  const { gitRoot } = getRepoRootForProject(projectId);
  const abs = resolveSafeWorkspacePath(gitRoot, filePath.trim());
  const rel = path.relative(gitRoot, abs).replace(/\\/g, '/');
  if (isSmartCodeInternalOrSecretPath(rel)) {
    throw new Error('Secret files cannot be processed by AI conflict resolution.');
  }

  const conflict = listGitConflicts(projectId).find((c) => c.path === rel);
  if (!conflict) {
    throw new Error(`No active merge conflict found for "${rel}".`);
  }

  const policy = getExecutionPolicy();
  let proposedContent = conflict.oursContent ?? '';
  let usedCloudAi = false;
  let notes =
    'LOCAL MODE deterministic merge preview (no source code transmitted externally). Inspect carefully before resolving.';

  if (policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) {
    try {
      const adapter = getProviderAdapter(provider || 'gemini');
      const resp = await adapter.executePlan({
        workspaceRoot: gitRoot,
        systemPrompt:
          'Resolve the Git merge conflict cleanly preserving valid code from both sides. Return complete merged file content inside fileOperations[0].content with no conflict markers.',
        promptPayload: [
          `File: ${rel}`,
          conflict.baseContent ? `=== BASE ===\n${conflict.baseContent.slice(0, 3000)}` : '',
          conflict.oursContent ? `=== OURS ===\n${conflict.oursContent.slice(0, 3000)}` : '',
          conflict.theirsContent ? `=== THEIRS ===\n${conflict.theirsContent.slice(0, 3000)}` : '',
          `=== MARKERS ===\n${conflict.workingContent.slice(0, 4000)}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        timeoutMs: 25000,
      });
      const op = resp.plan.fileOperations?.[0];
      if (op?.content && !/^(?:<<<<<<<|=======|>>>>>>>)/m.test(op.content)) {
        proposedContent = op.content;
        usedCloudAi = true;
        notes = resp.plan.analysis || 'AI-proposed merge resolution ready for explicit review.';
      }
    } catch {
      // Fallback to local preview if cloud request fails
    }
  }

  if (!usedCloudAi) {
    // Clean local conflict synthesis: strip conflict markers preferring combined unique non-empty lines when distinct
    const lines = conflict.workingContent.split(/\r?\n/);
    const out: string[] = [];
    let state: 'normal' | 'ours' | 'theirs' = 'normal';
    let oursBuf: string[] = [];
    let theirsBuf: string[] = [];

    for (const line of lines) {
      if (line.startsWith('<<<<<<<')) {
        state = 'ours';
        oursBuf = [];
        theirsBuf = [];
      } else if (line.startsWith('=======') && state === 'ours') {
        state = 'theirs';
      } else if (line.startsWith('>>>>>>>') && state === 'theirs') {
        // Keep ours + any non-duplicate theirs lines when blocks are additive; otherwise keep ours
        const combined = [...oursBuf];
        const oursJoined = oursBuf.join('\n');
        for (const tl of theirsBuf) {
          if (tl.trim() && !oursJoined.includes(tl.trim())) {
            combined.push(tl);
          }
        }
        out.push(...combined);
        state = 'normal';
      } else if (state === 'ours') {
        oursBuf.push(line);
      } else if (state === 'theirs') {
        theirsBuf.push(line);
      } else {
        out.push(line);
      }
    }
    proposedContent = out.join('\n');
  }

  return {
    filePath: rel,
    proposedContent,
    usedCloudAi,
    diff: computeLineDiff(conflict.workingContent, proposedContent),
    notes,
  };
}
