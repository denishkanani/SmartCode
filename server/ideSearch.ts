import fs from 'node:fs';
import path from 'node:path';
import { createBackupSnapshot } from './backups.ts';
import { getProjectById, getProjectSettings, logActivity } from './db.ts';
import {
  buildOrGetWorkspaceIndex,
  compileIgnorePatterns,
  isPathIgnored,
  isSensitiveSecretFile,
  updateIndexedFile,
} from './fileIndex.ts';
import { writeWorkspaceFile } from './files.ts';
import { refreshProjectFolderMemory } from './memory.ts';
import { resolveSafeWorkspacePath } from './security.ts';
import { broadcastWorkspaceFileChange } from './workspaceSync.ts';
import type {
  WorkspaceReplacePreviewItem,
  WorkspaceReplaceResult,
  WorkspaceSearchMatchLine,
  WorkspaceSearchResult,
} from '../src/types/smartcode.ts';

const MAX_REGEX_LENGTH = 200;
const MAX_SEARCH_FILES = 3000;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_SEARCH_MATCHES = 400;

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svgz',
  '.pdf', '.zip', '.tar', '.gz', '.7z', '.vsix', '.exe', '.dll', '.so', '.dylib',
  '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.wav', '.sqlite', '.db',
]);

export interface SearchOptionsInput {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  isRegex?: boolean;
  extensions?: string[];
  excludePatterns?: string[];
  maxMatches?: number;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rejects regex patterns prone to catastrophic backtracking (ReDoS).
 */
export function assertSafeSearchRegex(pattern: string): void {
  if (!pattern || pattern.length > MAX_REGEX_LENGTH) {
    throw new Error(`Search regex must be between 1 and ${MAX_REGEX_LENGTH} characters.`);
  }
  // Reject nested quantifiers such as (a+)+, (.*)*, ([a-z]+)*, (a|aa)+, .{1,99999}
  if (
    /\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern) ||
    /\(\?:[^)]*[+*][^)]*\)\s*[+*{]/.test(pattern) ||
    /[+*]\s*[+*{]/.test(pattern) ||
    /\{\d{4,}/.test(pattern) ||
    /,\s*\d{4,}\}/.test(pattern)
  ) {
    throw new Error('Unsafe regular expression rejected to prevent ReDoS backtracking.');
  }
}

function buildSearchMatcher(opts: SearchOptionsInput): RegExp {
  const raw = opts.query;
  if (!raw || !raw.length) {
    throw new Error('Search query cannot be empty.');
  }
  let source: string;
  if (opts.isRegex) {
    assertSafeSearchRegex(raw);
    source = raw;
  } else {
    source = escapeRegExp(raw);
  }
  if (opts.wholeWord) {
    source = `\\b(?:${source})\\b`;
  }
  const flags = opts.caseSensitive ? 'g' : 'gi';
  try {
    return new RegExp(source, flags);
  } catch (err) {
    throw new Error(`Invalid search regular expression: ${err instanceof Error ? err.message : 'syntax error'}`);
  }
}

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function normalizeExtensionsFilter(extensions?: string[]): Set<string> | null {
  if (!extensions || extensions.length === 0) return null;
  const set = new Set<string>();
  for (const ext of extensions) {
    const clean = ext.trim().toLowerCase();
    if (!clean) continue;
    set.add(clean.startsWith('.') ? clean : `.${clean}`);
  }
  return set.size > 0 ? set : null;
}

export function searchWorkspaceAdvanced(
  projectId: string,
  opts: SearchOptionsInput,
): WorkspaceSearchResult {
  const startedAt = Date.now();
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const matcher = buildSearchMatcher(opts);
  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });

  const extFilter = normalizeExtensionsFilter(opts.extensions);
  const extraExcludeRules = compileIgnorePatterns(opts.excludePatterns ?? []);
  const maxMatches = Math.max(1, Math.min(MAX_SEARCH_MATCHES, opts.maxMatches ?? 250));

  const matches: WorkspaceSearchMatchLine[] = [];
  let filesSearched = 0;
  let truncated = false;

  for (const entry of index.files.values()) {
    if (filesSearched >= MAX_SEARCH_FILES || matches.length >= maxMatches) {
      truncated = true;
      break;
    }
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
    if (entry.size > MAX_SEARCH_FILE_BYTES) continue;
    if (BINARY_EXTENSIONS.has(entry.ext)) continue;
    if (extFilter && !extFilter.has(entry.ext)) continue;
    if (extraExcludeRules.length > 0 && isPathIgnored(entry.path, false, extraExcludeRules)) continue;

    let abs: string;
    let buf: Buffer;
    try {
      abs = resolveSafeWorkspacePath(project.rootPath, entry.path);
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (isLikelyBinaryBuffer(buf)) continue;

    filesSearched++;
    const content = buf.toString('utf8');
    const lines = content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx]!;
      matcher.lastIndex = 0;
      const m = matcher.exec(lineText);
      if (!m || m[0].length === 0) continue;

      matches.push({
        path: entry.path,
        line: idx + 1,
        column: m.index + 1,
        lineText: lineText.slice(0, 300),
        matchText: m[0].slice(0, 120),
        beforeContext: idx > 0 ? [lines[idx - 1]!.slice(0, 220)] : [],
        afterContext: idx + 1 < lines.length ? [lines[idx + 1]!.slice(0, 220)] : [],
      });
      if (matches.length >= maxMatches) {
        truncated = true;
        break;
      }
    }
  }

  return {
    query: opts.query,
    isRegex: Boolean(opts.isRegex),
    caseSensitive: Boolean(opts.caseSensitive),
    wholeWord: Boolean(opts.wholeWord),
    filesSearched,
    totalMatches: matches.length,
    truncated,
    durationMs: Date.now() - startedAt,
    matches,
  };
}

export interface ReplaceWorkspaceInput extends SearchOptionsInput {
  replacement: string;
  targetPath?: string;
  targetLine?: number;
  targetColumn?: number;
}

function collectReplaceTargets(
  projectId: string,
  input: ReplaceWorkspaceInput,
): Array<{
  relPath: string;
  beforeContent: string;
  afterContent: string;
  occurrences: number;
  beforeSnippet: string;
  afterSnippet: string;
}> {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const matcher = buildSearchMatcher(input);
  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });

  const extFilter = normalizeExtensionsFilter(input.extensions);
  const extraExcludeRules = compileIgnorePatterns(input.excludePatterns ?? []);

  const candidatePaths: string[] = [];
  if (input.targetPath) {
    const cleanTarget = input.targetPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (isSensitiveSecretFile(cleanTarget)) {
      throw new Error('Access denied: cannot perform replace inside sensitive secret files.');
    }
    resolveSafeWorkspacePath(project.rootPath, cleanTarget);
    candidatePaths.push(cleanTarget);
  } else {
    for (const entry of index.files.values()) {
      if (candidatePaths.length >= MAX_SEARCH_FILES) break;
      if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
      if (entry.size > MAX_SEARCH_FILE_BYTES) continue;
      if (BINARY_EXTENSIONS.has(entry.ext)) continue;
      if (extFilter && !extFilter.has(entry.ext)) continue;
      if (extraExcludeRules.length > 0 && isPathIgnored(entry.path, false, extraExcludeRules)) continue;
      candidatePaths.push(entry.path);
    }
  }

  const results: Array<{
    relPath: string;
    beforeContent: string;
    afterContent: string;
    occurrences: number;
    beforeSnippet: string;
    afterSnippet: string;
  }> = [];

  for (const relPath of candidatePaths) {
    let abs: string;
    let buf: Buffer;
    try {
      abs = resolveSafeWorkspacePath(project.rootPath, relPath);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (isLikelyBinaryBuffer(buf)) continue;

    const beforeContent = buf.toString('utf8');
    const lines = beforeContent.split(/\r?\n/);

    if (input.targetPath && typeof input.targetLine === 'number' && input.targetLine >= 1) {
      const lineIdx = input.targetLine - 1;
      if (lineIdx >= lines.length) continue;
      const line = lines[lineIdx]!;
      matcher.lastIndex = 0;
      let match: RegExpExecArray | null = null;
      let chosen: RegExpExecArray | null = null;
      while ((match = matcher.exec(line)) !== null) {
        if (match[0].length === 0) {
          matcher.lastIndex++;
          continue;
        }
        if (typeof input.targetColumn === 'number' && input.targetColumn >= 1) {
          if (match.index + 1 === input.targetColumn) {
            chosen = match;
            break;
          }
        } else {
          chosen = match;
          break;
        }
      }
      if (!chosen) continue;

      const updatedLine =
        line.slice(0, chosen.index) +
        chosen[0].replace(new RegExp(matcher.source, matcher.flags.replace('g', '')), input.replacement) +
        line.slice(chosen.index + chosen[0].length);
      const nextLines = [...lines];
      nextLines[lineIdx] = updatedLine;
      results.push({
        relPath,
        beforeContent,
        afterContent: nextLines.join('\n'),
        occurrences: 1,
        beforeSnippet: line.trim().slice(0, 220),
        afterSnippet: updatedLine.trim().slice(0, 220),
      });
      continue;
    }

    let occurrences = 0;
    let firstChangedLineBefore = '';
    let firstChangedLineAfter = '';
    const nextLines = lines.map((line) => {
      matcher.lastIndex = 0;
      if (!matcher.test(line)) return line;
      matcher.lastIndex = 0;
      const updated = line.replace(matcher, (m) => {
        if (m.length === 0) return m;
        occurrences++;
        return input.replacement;
      });
      if (!firstChangedLineBefore && updated !== line) {
        firstChangedLineBefore = line.trim().slice(0, 220);
        firstChangedLineAfter = updated.trim().slice(0, 220);
      }
      return updated;
    });

    if (occurrences > 0) {
      results.push({
        relPath,
        beforeContent,
        afterContent: nextLines.join('\n'),
        occurrences,
        beforeSnippet: firstChangedLineBefore,
        afterSnippet: firstChangedLineAfter,
      });
    }
  }

  return results;
}

export function previewWorkspaceReplace(
  projectId: string,
  input: ReplaceWorkspaceInput,
): WorkspaceReplaceResult {
  const targets = collectReplaceTargets(projectId, input);
  const previews: WorkspaceReplacePreviewItem[] = targets.slice(0, 120).map((t) => ({
    path: t.relPath,
    occurrences: t.occurrences,
    beforeSnippet: t.beforeSnippet,
    afterSnippet: t.afterSnippet,
  }));
  const totalReplacements = targets.reduce((sum, t) => sum + t.occurrences, 0);
  return {
    backupId: null,
    filesModified: targets.map((t) => t.relPath),
    totalReplacements,
    previews,
  };
}

export function executeWorkspaceReplace(
  projectId: string,
  input: ReplaceWorkspaceInput,
): WorkspaceReplaceResult {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const targets = collectReplaceTargets(projectId, input);
  if (targets.length === 0) {
    return { backupId: null, filesModified: [], totalReplacements: 0, previews: [] };
  }

  // Always create a safety checkpoint before applying workspace replacements
  const backup = createBackupSnapshot(
    project.id,
    `Before search & replace (${targets.length} file${targets.length === 1 ? '' : 's'})`,
    'before_change',
    `Replace "${input.query.slice(0, 60)}" across ${targets.length} file(s)`,
  );

  const modifiedPaths: string[] = [];
  let totalReplacements = 0;

  for (const t of targets) {
    const written = writeWorkspaceFile(project.rootPath, t.relPath, t.afterContent, {
      forceOverwrite: true,
    });
    updateIndexedFile(project.rootPath, written.path, 'modified');
    broadcastWorkspaceFileChange({
      projectId: project.id,
      path: written.path,
      eventType: 'modified',
      source: 'smartcode',
      contentHash: written.hash,
      sizeBytes: written.size,
    });
    modifiedPaths.push(written.path);
    totalReplacements += t.occurrences;
  }

  refreshProjectFolderMemory(project.id);
  logActivity(
    project.id,
    'files',
    `Replaced ${totalReplacements} occurrence(s) across ${modifiedPaths.length} file(s) (backup ${backup.id})`,
    'info',
  );

  return {
    backupId: backup.id,
    filesModified: modifiedPaths,
    totalReplacements,
    previews: targets.slice(0, 120).map((t) => ({
      path: t.relPath,
      occurrences: t.occurrences,
      beforeSnippet: t.beforeSnippet,
      afterSnippet: t.afterSnippet,
    })),
  };
}
