import fs from 'node:fs';
import path from 'node:path';
import { resolveSafeWorkspacePath } from './security.ts';
import type { FileSearchMatch, FileTreeNode, RecentFileEntry } from '../src/types/smartcode.ts';

export const DEFAULT_EXCLUDED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-server',
  'dist-electron',
  'release',
  'build',
  '.next',
  'coverage',
  '.smartcode-appdata',
  '.smartcode-backups',
  '.venv',
  '__pycache__',
  'target',
]);

export interface IndexedFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  modifiedAt: string;
  excludedFromAi: boolean;
}

export interface IgnoreRule {
  raw: string;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

/**
 * Strictly identifies secret/credential files that must NEVER be automatically read
 * into AI context, context engine excerpts, or content search results for AI prompts.
 */
export function isSensitiveSecretFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const base = path.posix.basename(normalized).toLowerCase();

  // .env and .env.* (allow .env.example / .env.sample / .env.template as safe templates)
  if (
    base === '.env' ||
    (base.startsWith('.env.') &&
      !base.endsWith('.example') &&
      !base.endsWith('.sample') &&
      !base.endsWith('.template'))
  ) {
    return true;
  }

  // Private keys & keystores
  const secretExts = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ppk', '.secret'];
  if (secretExts.some((ext) => base.endsWith(ext))) {
    return true;
  }

  // SSH keys and known secret filenames
  if (
    base === 'id_rsa' ||
    base === 'id_ed25519' ||
    base === 'id_ecdsa' ||
    base === 'id_dsa' ||
    base.startsWith('id_rsa.') && !base.endsWith('.pub') ||
    base.startsWith('id_ed25519.') && !base.endsWith('.pub') ||
    base === 'credentials.json' ||
    base === 'secrets.json' ||
    base === 'secrets.yaml' ||
    base === 'secrets.yml' ||
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === '.netrc' ||
    base === 'service-account.json' ||
    base.includes('private_key') ||
    base.includes('private-key')
  ) {
    return true;
  }

  return false;
}

function globToRegexSource(glob: string): string {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    if ('\\^$+?.()|[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

export function compileIgnorePatterns(patterns: string[]): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of patterns) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    let pattern = trimmed;
    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1).trim();
      if (!pattern) continue;
    }

    const directoryOnly = pattern.endsWith('/');
    if (directoryOnly) {
      pattern = pattern.slice(0, -1);
    }

    const anchored = pattern.startsWith('/');
    if (anchored) {
      pattern = pattern.slice(1);
    }
    if (!pattern) continue;

    const hasSlash = pattern.includes('/');
    const globSrc = globToRegexSource(pattern);
    const regexStr =
      anchored || hasSlash
        ? `^${globSrc}(?:/.*)?$`
        : `(?:^|/)${globSrc}(?:/.*)?$`;

    try {
      rules.push({
        raw: rawLine,
        negated,
        directoryOnly,
        anchored,
        regex: new RegExp(regexStr),
      });
    } catch {
      // ignore invalid user regex patterns
    }
  }
  return rules;
}

export function loadWorkspaceIgnoreRules(
  workspaceRoot: string,
  extraPatterns: string[] = [],
): IgnoreRule[] {
  const lines: string[] = [];
  const gitignorePath = path.join(workspaceRoot, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    try {
      const content = fs.readFileSync(gitignorePath, 'utf8');
      lines.push(...content.split(/\r?\n/));
    } catch {
      // ignore unreadable .gitignore
    }
  }
  if (extraPatterns.length > 0) {
    lines.push(...extraPatterns);
  }
  return compileIgnorePatterns(lines);
}

export function isPathIgnored(
  relPath: string,
  isDirectory: boolean,
  rules: IgnoreRule[],
): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return false;

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (DEFAULT_EXCLUDED_SEGMENTS.has(seg)) {
      return true;
    }
  }

  let ignored = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) {
      // A directory-only rule like `logs/` still matches files inside `logs/app.log`
      // because our regex includes `(?:/.*)?$`, so only require `isDirectory` if exact match without trailing children.
      const matched = rule.regex.test(normalized);
      if (!matched) continue;
      // Only apply directoryOnly match when it's a directory OR inside that directory
      const exactBasename = segments[segments.length - 1] === rule.raw.replace(/^[!/]+|\/+$/g, '');
      if (exactBasename && !isDirectory && !normalized.includes('/')) continue;
      ignored = !rule.negated;
      continue;
    }
    if (rule.regex.test(normalized)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export interface WorkspaceIndexSnapshot {
  workspaceRoot: string;
  indexedAt: number;
  truncated: boolean;
  totalFiles: number;
  excludedSecretFilesCount: number;
  files: Map<string, IndexedFileEntry>;
  rules: IgnoreRule[];
  extraPatternsKey: string;
}

const indexCache = new Map<string, WorkspaceIndexSnapshot>();
const DEFAULT_MAX_INDEX_FILES = 12000;

function cacheKey(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Builds or refreshes a lightweight metadata-only file index for a workspace.
 * Never loads file contents into memory — supports repositories with thousands of files quickly.
 */
export function buildOrGetWorkspaceIndex(
  workspaceRoot: string,
  opts?: {
    extraPatterns?: string[];
    maxFiles?: number;
    forceRefresh?: boolean;
    maxAgeMs?: number;
  },
): WorkspaceIndexSnapshot {
  const resolvedRoot = path.resolve(workspaceRoot);
  const key = cacheKey(resolvedRoot);
  const extraPatterns = opts?.extraPatterns ?? [];
  const extraPatternsKey = extraPatterns.join('\n');
  const maxFiles = Math.max(100, Math.min(opts?.maxFiles ?? DEFAULT_MAX_INDEX_FILES, 50000));
  const maxAgeMs = opts?.maxAgeMs ?? 15000;

  const cached = indexCache.get(key);
  if (
    cached &&
    !opts?.forceRefresh &&
    cached.extraPatternsKey === extraPatternsKey &&
    Date.now() - cached.indexedAt < maxAgeMs
  ) {
    return cached;
  }

  const rules = loadWorkspaceIgnoreRules(resolvedRoot, extraPatterns);
  const files = new Map<string, IndexedFileEntry>();
  let truncated = false;
  let excludedSecretFilesCount = 0;

  if (fs.existsSync(resolvedRoot)) {
    const queue: Array<{ abs: string; rel: string }> = [{ abs: resolvedRoot, rel: '' }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        // Never follow symlinks during recursive indexing to avoid loops or boundary escapes
        if (entry.isSymbolicLink()) continue;
        const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
        const isDir = entry.isDirectory();

        if (isPathIgnored(rel, isDir, rules)) continue;

        const abs = path.join(current.abs, entry.name);
        if (isDir) {
          queue.push({ abs, rel });
        } else if (entry.isFile()) {
          if (files.size >= maxFiles) {
            truncated = true;
            break;
          }
          try {
            const stat = fs.statSync(abs);
            const excludedFromAi = isSensitiveSecretFile(rel);
            if (excludedFromAi) {
              excludedSecretFilesCount += 1;
            }
            files.set(rel, {
              path: rel,
              name: entry.name,
              ext: path.extname(entry.name).toLowerCase(),
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              modifiedAt: stat.mtime.toISOString(),
              excludedFromAi,
            });
          } catch {
            // file disappeared mid-scan
          }
        }
      }
      if (truncated) break;
    }
  }

  const snapshot: WorkspaceIndexSnapshot = {
    workspaceRoot: resolvedRoot,
    indexedAt: Date.now(),
    truncated,
    totalFiles: files.size,
    excludedSecretFilesCount,
    files,
    rules,
    extraPatternsKey,
  };
  indexCache.set(key, snapshot);
  return snapshot;
}

/**
 * Incrementally updates a single file path in the cached workspace index without rescanning the repo.
 */
export function updateIndexedFile(
  workspaceRoot: string,
  relPath: string,
  event: 'created' | 'modified' | 'deleted' | 'renamed' | 'folder_created',
  previousRelPath?: string,
): void {
  const key = cacheKey(workspaceRoot);
  const snapshot = indexCache.get(key);
  if (!snapshot) return;

  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');

  if (event === 'renamed' && previousRelPath) {
    const cleanPrev = previousRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const removed = snapshot.files.get(cleanPrev);
    if (removed) {
      if (removed.excludedFromAi) {
        snapshot.excludedSecretFilesCount = Math.max(0, snapshot.excludedSecretFilesCount - 1);
      }
      snapshot.files.delete(cleanPrev);
    }
  }

  if (event === 'deleted') {
    const existing = snapshot.files.get(cleanRel);
    if (existing) {
      if (existing.excludedFromAi) {
        snapshot.excludedSecretFilesCount = Math.max(0, snapshot.excludedSecretFilesCount - 1);
      }
      snapshot.files.delete(cleanRel);
    }
    // Also prune nested entries if a folder was deleted
    const prefix = `${cleanRel}/`;
    for (const [p, entry] of snapshot.files.entries()) {
      if (p.startsWith(prefix)) {
        if (entry.excludedFromAi) {
          snapshot.excludedSecretFilesCount = Math.max(0, snapshot.excludedSecretFilesCount - 1);
        }
        snapshot.files.delete(p);
      }
    }
    snapshot.totalFiles = snapshot.files.size;
    snapshot.indexedAt = Date.now();
    return;
  }

  if (event === 'folder_created') {
    snapshot.indexedAt = Date.now();
    return;
  }

  // If .gitignore changed, invalidate full cache
  if (cleanRel === '.gitignore') {
    indexCache.delete(key);
    return;
  }

  if (isPathIgnored(cleanRel, false, snapshot.rules)) {
    return;
  }

  try {
    const abs = resolveSafeWorkspacePath(snapshot.workspaceRoot, cleanRel);
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return;

    const prev = snapshot.files.get(cleanRel);
    const excludedFromAi = isSensitiveSecretFile(cleanRel);
    if (!prev && excludedFromAi) {
      snapshot.excludedSecretFilesCount += 1;
    }

    snapshot.files.set(cleanRel, {
      path: cleanRel,
      name: path.posix.basename(cleanRel),
      ext: path.extname(cleanRel).toLowerCase(),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      modifiedAt: stat.mtime.toISOString(),
      excludedFromAi,
    });
    snapshot.totalFiles = snapshot.files.size;
    snapshot.indexedAt = Date.now();
  } catch {
    // ignore missing or unsafe path
  }
}

export function invalidateWorkspaceIndex(workspaceRoot: string): void {
  indexCache.delete(cacheKey(workspaceRoot));
}

export function clearAllWorkspaceIndexesForTests(): void {
  indexCache.clear();
}

/**
 * Lazy single-directory listing for the Advanced Project Explorer.
 * Only reads one directory level at a time so huge repositories stay instant.
 */
export function listDirectoryLazy(
  workspaceRoot: string,
  relDir = '',
  opts?: { extraPatterns?: string[]; maxEntries?: number; showHidden?: boolean },
): FileTreeNode[] {
  const resolvedRoot = path.resolve(workspaceRoot);
  if (!fs.existsSync(resolvedRoot)) return [];

  const targetDir = relDir.trim()
    ? resolveSafeWorkspacePath(resolvedRoot, relDir.trim())
    : resolvedRoot;

  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    return [];
  }

  const rules = loadWorkspaceIgnoreRules(resolvedRoot, opts?.extraPatterns ?? []);
  const maxEntries = opts?.maxEntries ?? 600;
  const showHidden = opts?.showHidden ?? true;
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });

  entries.sort((a, b) => {
    if (a.isDirectory() && !b.isDirectory()) return -1;
    if (!a.isDirectory() && b.isDirectory()) return 1;
    return a.name.localeCompare(b.name);
  });

  const cleanBase = relDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const nodes: FileTreeNode[] = [];

  for (const entry of entries) {
    if (nodes.length >= maxEntries) break;
    if (entry.isSymbolicLink()) continue;
    if (!showHidden && entry.name.startsWith('.') && entry.name !== '.gitignore') continue;

    const rel = cleanBase ? `${cleanBase}/${entry.name}` : entry.name;
    const isDir = entry.isDirectory();
    if (isPathIgnored(rel, isDir, rules)) continue;

    const abs = path.join(targetDir, entry.name);
    if (isDir) {
      let hasChildren = false;
      try {
        const subEntries = fs.readdirSync(abs, { withFileTypes: true });
        for (const sub of subEntries) {
          if (sub.isSymbolicLink()) continue;
          const subRel = `${rel}/${sub.name}`;
          if (!isPathIgnored(subRel, sub.isDirectory(), rules)) {
            hasChildren = true;
            break;
          }
        }
      } catch {
        hasChildren = false;
      }

      nodes.push({
        name: entry.name,
        path: rel,
        type: 'directory',
        hasChildren,
        loaded: false,
        children: [],
      });
    } else if (entry.isFile()) {
      try {
        const stat = fs.statSync(abs);
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'file',
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          excludedFromAi: isSensitiveSecretFile(rel),
        });
      } catch {
        // skip vanished files
      }
    }
  }

  return nodes;
}

/**
 * Fast filename/path search using the incremental metadata index (no disk reads during query).
 */
export function searchIndexedFilenames(
  workspaceRoot: string,
  query: string,
  opts?: { extraPatterns?: string[]; maxResults?: number; maxIndexFiles?: number },
): IndexedFileEntry[] {
  const needle = query.trim().toLowerCase();
  const maxResults = opts?.maxResults ?? 80;
  const index = buildOrGetWorkspaceIndex(workspaceRoot, {
    extraPatterns: opts?.extraPatterns,
    maxFiles: opts?.maxIndexFiles,
  });

  const matches: Array<{ entry: IndexedFileEntry; score: number }> = [];
  for (const entry of index.files.values()) {
    if (!needle) {
      matches.push({ entry, score: 1 });
      continue;
    }
    const lowerPath = entry.path.toLowerCase();
    const lowerName = entry.name.toLowerCase();
    if (lowerName === needle) {
      matches.push({ entry, score: 100 });
    } else if (lowerName.startsWith(needle)) {
      matches.push({ entry, score: 70 });
    } else if (lowerName.includes(needle)) {
      matches.push({ entry, score: 50 });
    } else if (lowerPath.includes(needle)) {
      matches.push({ entry, score: 25 });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))
    .slice(0, maxResults)
    .map((m) => m.entry);
}

/**
 * Bounded content search over indexed files, skipping binary files, huge files,
 * `.gitignore`/excluded paths, and sensitive secret files (`.env`, private keys).
 */
export function searchIndexedContent(
  workspaceRoot: string,
  query: string,
  opts?: {
    extraPatterns?: string[];
    maxMatches?: number;
    maxFileBytes?: number;
    maxIndexFiles?: number;
    includeSecretFiles?: boolean;
  },
): FileSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const maxMatches = opts?.maxMatches ?? 80;
  const maxFileBytes = opts?.maxFileBytes ?? 256 * 1024;
  const includeSecrets = opts?.includeSecretFiles ?? false;

  const index = buildOrGetWorkspaceIndex(workspaceRoot, {
    extraPatterns: opts?.extraPatterns,
    maxFiles: opts?.maxIndexFiles,
  });

  const matches: FileSearchMatch[] = [];
  for (const entry of index.files.values()) {
    if (matches.length >= maxMatches) break;
    if (!includeSecrets && entry.excludedFromAi) continue;
    if (entry.size > maxFileBytes) continue;

    const abs = path.join(index.workspaceRoot, entry.path);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }

    // Skip binary files containing null bytes
    const sampleLen = Math.min(buf.length, 4096);
    let isBinary = false;
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) {
        isBinary = true;
        break;
      }
    }
    if (isBinary) continue;

    const text = buf.toString('utf8');
    if (!text.toLowerCase().includes(needle)) continue;

    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      if (matches.length >= maxMatches) break;
      if (lines[idx].toLowerCase().includes(needle)) {
        matches.push({
          path: entry.path,
          line: idx + 1,
          preview: lines[idx].trim().slice(0, 200),
        });
      }
    }
  }

  return matches;
}

export function getRecentlyModifiedFiles(
  workspaceRoot: string,
  opts?: { extraPatterns?: string[]; limit?: number; maxIndexFiles?: number },
): RecentFileEntry[] {
  const limit = opts?.limit ?? 15;
  const index = buildOrGetWorkspaceIndex(workspaceRoot, {
    extraPatterns: opts?.extraPatterns,
    maxFiles: opts?.maxIndexFiles,
  });

  return Array.from(index.files.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map((entry) => ({
      path: entry.path,
      size: entry.size,
      modifiedAt: entry.modifiedAt,
      excludedFromAi: entry.excludedFromAi,
    }));
}
