import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isPathIgnored,
  isSensitiveSecretFile,
  loadWorkspaceIgnoreRules,
  searchIndexedContent,
} from './fileIndex.ts';
import { resolveSafeWorkspacePath } from './security.ts';
import type {
  DiffLine,
  FileConflictDetail,
  FileSearchMatch,
  FileTreeNode,
} from '../src/types/smartcode.ts';

const MAX_READ_BYTES = 512 * 1024; // 512 KB safe code preview limit

export function computeContentHash(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export class FileConflictError extends Error {
  readonly statusCode = 409;
  readonly conflict: FileConflictDetail;

  constructor(conflict: FileConflictDetail) {
    super(conflict.message);
    this.name = 'FileConflictError';
    this.conflict = conflict;
  }
}

function assertNonProtectedFilePath(relPath: string, actionLabel: string): string {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleanRel === '.git' || cleanRel.startsWith('.git/') || cleanRel.includes('/.git/')) {
    throw new Error(`Access denied: cannot ${actionLabel} internal .git files.`);
  }
  if (isSensitiveSecretFile(cleanRel)) {
    throw new Error(
      `Access denied: sensitive secret file "${cleanRel}" is protected and cannot be ${actionLabel}.`,
    );
  }
  return cleanRel;
}

export function buildFileTree(
  workspaceRoot: string,
  relDir = '',
  opts?: { extraPatterns?: string[]; maxDepth?: number; showHidden?: boolean },
): FileTreeNode[] {
  const absDir = resolveSafeWorkspacePath(workspaceRoot, relDir);
  if (!fs.existsSync(absDir)) return [];

  const rules = loadWorkspaceIgnoreRules(workspaceRoot, opts?.extraPatterns ?? []);
  const maxDepth = opts?.maxDepth ?? 12;
  const showHidden = opts?.showHidden ?? true;

  function walk(currentAbs: string, currentRel: string, depth: number): FileTreeNode[] {
    if (depth > maxDepth) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    } catch {
      return [];
    }

    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    const nodes: FileTreeNode[] = [];
    for (const entry of entries) {
      if (!showHidden && entry.name.startsWith('.') && entry.name !== '.gitignore') continue;
      const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      const absPath = path.join(currentAbs, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(absPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;

      const isDir = entry.isDirectory();
      if (isPathIgnored(relPath, isDir, rules)) continue;

      if (isDir) {
        const children = depth < maxDepth ? walk(absPath, relPath, depth + 1) : [];
        nodes.push({
          name: entry.name,
          path: relPath,
          type: 'directory',
          modifiedAt: stat.mtime.toISOString(),
          hasChildren: children.length > 0,
          loaded: depth < maxDepth,
          children,
        });
      } else {
        nodes.push({
          name: entry.name,
          path: relPath,
          type: 'file',
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          excludedFromAi: isSensitiveSecretFile(relPath),
        });
      }
    }

    return nodes;
  }

  return walk(absDir, relDir, 0);
}

export function readWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
): {
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
  hash: string;
  excludedFromAi: boolean;
} {
  const absPath = resolveSafeWorkspacePath(workspaceRoot, relPath);
  const cleanRel = assertNonProtectedFilePath(relPath, 'read');
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(absPath);
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory: ${relPath}`);
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`File exceeds 512 KB preview limit (${stat.size} bytes)`);
  }
  const content = fs.readFileSync(absPath, 'utf8');
  return {
    path: cleanRel,
    content,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    hash: computeContentHash(content),
    excludedFromAi: isSensitiveSecretFile(cleanRel),
  };
}

export function writeWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  content: string,
  opts?: { expectedHash?: string; forceOverwrite?: boolean },
): { path: string; size: number; modifiedAt: string; hash: string; created: boolean } {
  const absPath = resolveSafeWorkspacePath(workspaceRoot, relPath);
  const cleanRel = assertNonProtectedFilePath(relPath, 'modified');
  const existed = fs.existsSync(absPath);

  if (existed && opts?.expectedHash && !opts.forceOverwrite) {
    const stat = fs.statSync(absPath);
    if (!stat.isDirectory()) {
      const diskContent = fs.readFileSync(absPath, 'utf8');
      const currentHash = computeContentHash(diskContent);
      if (currentHash !== opts.expectedHash) {
        throw new FileConflictError({
          path: cleanRel,
          expectedHash: opts.expectedHash,
          currentHash,
          currentModifiedAt: stat.mtime.toISOString(),
          diskContent,
          diff: computeLineDiff(diskContent, content),
          message: `Sync conflict detected on "${cleanRel}": file was modified externally (e.g. in VS Code) since you opened it. Review the diff or explicitly approve overwriting disk changes.`,
        });
      }
    }
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');
  const stat = fs.statSync(absPath);
  return {
    path: cleanRel,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    hash: computeContentHash(content),
    created: !existed,
  };
}

export function createWorkspaceFolder(workspaceRoot: string, relPath: string): string {
  const absPath = resolveSafeWorkspacePath(workspaceRoot, relPath);
  const cleanRel = assertNonProtectedFilePath(relPath, 'created');
  fs.mkdirSync(absPath, { recursive: true });
  return cleanRel;
}

export function renameWorkspacePath(
  workspaceRoot: string,
  fromRelPath: string,
  toRelPath: string,
): { from: string; to: string } {
  const absFrom = resolveSafeWorkspacePath(workspaceRoot, fromRelPath);
  const absTo = resolveSafeWorkspacePath(workspaceRoot, toRelPath);
  const cleanFrom = assertNonProtectedFilePath(fromRelPath, 'renamed');
  const cleanTo = assertNonProtectedFilePath(toRelPath, 'overwritten');
  if (!fs.existsSync(absFrom)) {
    throw new Error(`Source path not found: ${fromRelPath}`);
  }
  if (fs.existsSync(absTo)) {
    throw new Error(`Destination path already exists: ${toRelPath}`);
  }
  if (absTo.startsWith(absFrom + path.sep)) {
    throw new Error('Cannot move a folder inside itself.');
  }
  fs.mkdirSync(path.dirname(absTo), { recursive: true });
  fs.renameSync(absFrom, absTo);
  return {
    from: cleanFrom,
    to: cleanTo,
  };
}

export function moveWorkspacePath(
  workspaceRoot: string,
  fromRelPath: string,
  toRelPath: string,
): { from: string; to: string } {
  return renameWorkspacePath(workspaceRoot, fromRelPath, toRelPath);
}

function copySafeRecursive(srcAbs: string, destAbs: string, rootAbs: string): number {
  const stat = fs.lstatSync(srcAbs);
  if (stat.isSymbolicLink()) {
    throw new Error('Access denied: copying symbolic links is blocked.');
  }
  const realRoot = fs.existsSync(rootAbs) ? fs.realpathSync(rootAbs) : path.resolve(rootAbs);
  const realSrc = fs.realpathSync(srcAbs);
  if (realSrc !== realRoot && !realSrc.startsWith(realRoot + path.sep)) {
    throw new Error('Access denied: source escapes workspace root.');
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(destAbs, { recursive: true });
    let count = 0;
    for (const entry of fs.readdirSync(srcAbs, { withFileTypes: true })) {
      const childRel = path.relative(rootAbs, path.join(srcAbs, entry.name)).replace(/\\/g, '/');
      if (isSensitiveSecretFile(childRel) || entry.name === '.git') continue;
      if (entry.isSymbolicLink()) continue;
      count += copySafeRecursive(
        path.join(srcAbs, entry.name),
        path.join(destAbs, entry.name),
        rootAbs,
      );
    }
    return count;
  }
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  fs.copyFileSync(srcAbs, destAbs);
  return 1;
}

export function copyWorkspacePath(
  workspaceRoot: string,
  fromRelPath: string,
  toRelPath: string,
): { from: string; to: string; copiedFiles: number } {
  const absFrom = resolveSafeWorkspacePath(workspaceRoot, fromRelPath);
  const absTo = resolveSafeWorkspacePath(workspaceRoot, toRelPath);
  const cleanFrom = assertNonProtectedFilePath(fromRelPath, 'copied');
  const cleanTo = assertNonProtectedFilePath(toRelPath, 'written');

  if (!fs.existsSync(absFrom)) {
    throw new Error(`Source path not found: ${fromRelPath}`);
  }
  if (fs.existsSync(absTo)) {
    throw new Error(`Destination path already exists: ${toRelPath}`);
  }
  if (absTo === absFrom || absTo.startsWith(absFrom + path.sep)) {
    throw new Error('Cannot copy a folder into itself.');
  }

  const copiedFiles = copySafeRecursive(absFrom, absTo, path.resolve(workspaceRoot));
  return { from: cleanFrom, to: cleanTo, copiedFiles };
}

export function deleteWorkspacePath(workspaceRoot: string, relPath: string): void {
  const absPath = resolveSafeWorkspacePath(workspaceRoot, relPath);
  assertNonProtectedFilePath(relPath, 'deleted');
  if (absPath === path.resolve(workspaceRoot)) {
    throw new Error('Cannot delete workspace root directory');
  }
  if (!fs.existsSync(absPath)) {
    throw new Error(`Path not found: ${relPath}`);
  }
  fs.rmSync(absPath, { recursive: true, force: false });
}

export function compareWorkspaceFiles(
  workspaceRoot: string,
  leftPath: string,
  rightPath: string,
): {
  leftPath: string;
  rightPath: string;
  identical: boolean;
  diff: DiffLine[];
} {
  const left = readWorkspaceFile(workspaceRoot, leftPath);
  const right = readWorkspaceFile(workspaceRoot, rightPath);
  return {
    leftPath: left.path,
    rightPath: right.path,
    identical: left.hash === right.hash,
    diff: computeLineDiff(left.content, right.content),
  };
}

export function searchWorkspaceFiles(
  workspaceRoot: string,
  query: string,
  maxMatches = 80,
  extraPatterns: string[] = [],
): FileSearchMatch[] {
  return searchIndexedContent(workspaceRoot, query, {
    extraPatterns,
    maxMatches,
    includeSecretFiles: false,
  });
}

/**
 * Clean line-by-line LCS diff for file comparison and backup inspection.
 */
export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText === '' ? [] : beforeText.split(/\r?\n/);
  const b = afterText === '' ? [] : afterText.split(/\r?\n/);

  const m = a.length;
  const n = b.length;

  // Guard very large files with simple fallback
  if (m * n > 250000) {
    const out: DiffLine[] = [];
    const maxLen = Math.max(m, n);
    for (let i = 0; i < maxLen; i++) {
      if (a[i] === b[i]) {
        out.push({ type: 'context', content: a[i], oldLine: i + 1, newLine: i + 1 });
      } else {
        if (i < m) out.push({ type: 'removed', content: a[i], oldLine: i + 1 });
        if (i < n) out.push({ type: 'added', content: b[i], newLine: i + 1 });
      }
    }
    return out;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      diff.push({ type: 'context', content: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: 'removed', content: a[i], oldLine: i + 1 });
      i++;
    } else {
      diff.push({ type: 'added', content: b[j], newLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    diff.push({ type: 'removed', content: a[i], oldLine: i + 1 });
    i++;
  }
  while (j < n) {
    diff.push({ type: 'added', content: b[j], newLine: j + 1 });
    j++;
  }

  return diff;
}
