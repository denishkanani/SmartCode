import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, getProjectSettings, newId, nowIso } from './db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from './fileIndex.ts';
import { runDependencyAnalysis } from './intelligence/dependencyAnalyzer.ts';
import { runProjectMappingEngine } from './intelligence/projectMapper.ts';
import { tokenizeTs } from './intelligence/tsAst.ts';
import { resolveSafeWorkspacePath } from './security.ts';
import type { DiagnosticItem, WorkspaceDiagnosticsReport } from '../src/types/smartcode.ts';

const TS_JS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const LARGE_FILE_LINE_THRESHOLD = 650;
const LARGE_FILE_BYTES_THRESHOLD = 100 * 1024;
const MAX_DIAGNOSTIC_FILES = 600;

function checkBalancedDelimitersTsJs(
  relPath: string,
  content: string,
): Array<{ line: number; column: number; message: string; code: string }> {
  const issues: Array<{ line: number; column: number; message: string; code: string }> = [];
  const tokens = tokenizeTs(content);

  // Check unclosed strings/block comments
  for (const t of tokens) {
    if (t.kind === 'comment' && t.value.startsWith('/*') && !t.value.endsWith('*/')) {
      issues.push({
        line: t.line,
        column: t.column,
        message: 'Unterminated block comment (missing closing `*/`).',
        code: 'SYNTAX_UNCLOSED_COMMENT',
      });
    } else if (t.kind === 'string' && t.value.length >= 1) {
      const quote = t.value[0];
      const endsWithQuote = t.value.length >= 2 && t.value[t.value.length - 1] === quote;
      if (!endsWithQuote) {
        issues.push({
          line: t.line,
          column: t.column,
          message: `Unterminated string literal (${quote}).`,
          code: 'SYNTAX_UNCLOSED_STRING',
        });
      }
    }
  }

  const stack: Array<{ char: string; line: number; column: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const expectedOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  for (const t of tokens) {
    if (t.kind !== 'punct') continue;
    if (t.value === '(' || t.value === '[' || t.value === '{') {
      stack.push({ char: t.value, line: t.line, column: t.column });
    } else if (t.value === ')' || t.value === ']' || t.value === '}') {
      const top = stack[stack.length - 1];
      if (!top) {
        issues.push({
          line: t.line,
          column: t.column,
          message: `Unexpected closing "${t.value}" with no matching "${expectedOpen[t.value]}".`,
          code: 'SYNTAX_UNEXPECTED_CLOSING',
        });
      } else if (pairs[top.char] !== t.value) {
        issues.push({
          line: t.line,
          column: t.column,
          message: `Mismatched delimiter: expected "${pairs[top.char]}" to close "${top.char}" from line ${top.line}, found "${t.value}".`,
          code: 'SYNTAX_MISMATCHED_DELIMITER',
        });
        stack.pop();
      } else {
        stack.pop();
      }
    }
  }

  for (const unclosed of stack.slice(0, 3)) {
    issues.push({
      line: unclosed.line,
      column: unclosed.column,
      message: `Unclosed "${unclosed.char}" (missing "${pairs[unclosed.char]}").`,
      code: 'SYNTAX_UNCLOSED_DELIMITER',
    });
  }

  // Keep output clean and deduplicated per file
  void relPath;
  return issues.slice(0, 8);
}

function runOptionalBoundedTscCheck(workspaceRoot: string): {
  attempted: boolean;
  supported: boolean;
  note: string | null;
  items: DiagnosticItem[];
} {
  const tsconfigPath = path.join(workspaceRoot, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) {
    return {
      attempted: false,
      supported: false,
      note: 'No tsconfig.json found in workspace root; skipped tsc check.',
      items: [],
    };
  }

  const localTsc = path.join(workspaceRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const hostTsc = path.join(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const tscBin = fs.existsSync(localTsc) ? localTsc : fs.existsSync(hostTsc) ? hostTsc : null;
  if (!tscBin) {
    return {
      attempted: false,
      supported: false,
      note: 'Local TypeScript compiler binary not found; using built-in AST diagnostics.',
      items: [],
    };
  }

  try {
    execFileSync(tscBin, ['--noEmit', '--pretty', 'false'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
      attempted: true,
      supported: true,
      note: 'Local `tsc --noEmit` completed with 0 compiler errors.',
      items: [],
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout || ''}\n${e.stderr || ''}`;
    const items: DiagnosticItem[] = [];
    for (const line of combined.split(/\r?\n/)) {
      const m = line.match(/^([^(]+)\((\d+),(\d+)\):\s*(error|warning)\s+(TS\d+):\s*(.+)$/);
      if (!m) continue;
      const rel = m[1]!.replace(/\\/g, '/').replace(/^\.\//, '');
      if (isSensitiveSecretFile(rel)) continue;
      items.push({
        id: newId('diag'),
        severity: m[4] === 'warning' ? 'warning' : 'error',
        category: 'typescript',
        code: m[5]!,
        filePath: rel,
        line: Number(m[2]),
        column: Number(m[3]),
        message: m[6]!.trim(),
        source: 'tsc',
      });
      if (items.length >= 60) break;
    }
    return {
      attempted: true,
      supported: true,
      note: items.length > 0 ? `tsc reported ${items.length} issue(s).` : 'tsc check exited without parseable diagnostics.',
      items,
    };
  }
}

export async function runWorkspaceDiagnostics(
  projectId: string,
  opts?: { includeTypeCheck?: boolean },
): Promise<WorkspaceDiagnosticsReport> {
  const startedAt = Date.now();
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });

  const items: DiagnosticItem[] = [];
  let filesScanned = 0;

  // 1. Per-file syntax, JSON validation, and large-file checks
  for (const entry of index.files.values()) {
    if (filesScanned >= MAX_DIAGNOSTIC_FILES) break;
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
    if (entry.size > 512 * 1024) continue;

    let content = '';
    try {
      const abs = resolveSafeWorkspacePath(project.rootPath, entry.path);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    filesScanned++;

    const lineCount = content.split(/\r?\n/).length;
    if (TS_JS_EXTS.has(entry.ext)) {
      const syntaxIssues = checkBalancedDelimitersTsJs(entry.path, content);
      for (const issue of syntaxIssues) {
        items.push({
          id: newId('diag'),
          severity: 'error',
          category: 'syntax_error',
          code: issue.code,
          filePath: entry.path,
          line: issue.line,
          column: issue.column,
          message: issue.message,
          source: 'smartcode-ast',
        });
      }
    } else if (entry.ext === '.json' && !entry.path.endsWith('tsconfig.json')) {
      try {
        JSON.parse(content);
      } catch (err) {
        items.push({
          id: newId('diag'),
          severity: 'error',
          category: 'syntax_error',
          code: 'JSON_PARSE_ERROR',
          filePath: entry.path,
          line: 1,
          column: 1,
          message: `Invalid JSON syntax: ${err instanceof Error ? err.message : 'parse error'}`,
          source: 'json-validator',
        });
      }
    }

    if (
      (TS_JS_EXTS.has(entry.ext) || entry.ext === '.py') &&
      (lineCount > LARGE_FILE_LINE_THRESHOLD || entry.size > LARGE_FILE_BYTES_THRESHOLD)
    ) {
      items.push({
        id: newId('diag'),
        severity: 'warning',
        category: 'large_file',
        code: 'LARGE_MODULE',
        filePath: entry.path,
        line: 1,
        column: 1,
        message: `Large module (${lineCount} lines, ${Math.round(entry.size / 1024)} KB). Consider splitting responsibilities.`,
        source: 'smartcode-size',
      });
    }
  }

  // 2. Reuse Phase 11 Project Mapping & Dependency Analysis (no duplicate engines!)
  const [mapReport, depReport] = await Promise.all([
    runProjectMappingEngine({ projectId: project.id, persist: false }),
    runDependencyAnalysis({ projectId: project.id, persist: false }),
  ]);

  for (const missing of depReport.missingImports.slice(0, 40)) {
    if (isSensitiveSecretFile(missing.importedBy)) continue;
    items.push({
      id: newId('diag'),
      severity: 'error',
      category: 'broken_import',
      code: 'BROKEN_IMPORT',
      filePath: missing.importedBy,
      line: missing.line,
      column: 1,
      message: `Cannot resolve relative import "${missing.specifier}".`,
      source: 'dependency-analyzer',
    });
  }

  for (const item of depReport.items) {
    if (item.kind !== 'missing') continue;
    const firstFile = item.usedInFiles[0] || 'package.json';
    items.push({
      id: newId('diag'),
      severity: 'error',
      category: 'missing_dependency',
      code: 'MISSING_PACKAGE',
      filePath: firstFile,
      line: 1,
      column: 1,
      message: `Package "${item.name}" is imported in code but missing from package.json and node_modules.`,
      source: 'dependency-analyzer',
    });
  }

  for (const cycle of mapReport.circularDependencies.slice(0, 20)) {
    const first = cycle[0];
    if (!first || isSensitiveSecretFile(first)) continue;
    items.push({
      id: newId('diag'),
      severity: 'warning',
      category: 'circular_dependency',
      code: 'CIRCULAR_DEPENDENCY',
      filePath: first,
      line: 1,
      column: 1,
      message: `Circular module import cycle: ${cycle.join(' -> ')}`,
      source: 'project-mapper',
    });
  }

  for (const orphan of mapReport.orphanedFiles.slice(0, 25)) {
    if (isSensitiveSecretFile(orphan.path)) continue;
    items.push({
      id: newId('diag'),
      severity: 'info',
      category: 'unused_file',
      code: 'UNUSED_ORPHAN_FILE',
      filePath: orphan.path,
      line: 1,
      column: 1,
      message: orphan.reason,
      source: 'project-mapper',
    });
  }

  for (const dup of mapReport.duplicateBlocks.slice(0, 15)) {
    const occ = dup.occurrences[0];
    if (!occ || isSensitiveSecretFile(occ.filePath)) continue;
    items.push({
      id: newId('diag'),
      severity: 'info',
      category: 'duplicate_code',
      code: 'DUPLICATE_CODE',
      filePath: occ.filePath,
      line: occ.startLine,
      column: 1,
      message: `Duplicate logic block (${dup.lineCount} lines across ${dup.occurrences.length} locations: ${dup.occurrences.map((o) => `${o.filePath}:${o.startLine}`).join(', ')}).`,
      source: 'duplication-detector',
    });
  }

  // 3. Workspace configuration sanity warnings
  if (index.files.size > 0 && !index.files.has('.gitignore')) {
    items.push({
      id: newId('diag'),
      severity: 'info',
      category: 'workspace_config',
      code: 'MISSING_GITIGNORE',
      filePath: 'package.json',
      line: 1,
      column: 1,
      message: 'Workspace has no .gitignore file; node_modules, dist, or .env files risk accidental commits.',
      source: 'workspace-config',
    });
  }

  // 4. Optional bounded local tsc --noEmit check
  let typeCheckAttempted = false;
  let typeCheckSupported = false;
  let typeCheckNote: string | null = 'Skipped by request; AST & static diagnostics active.';
  if (opts?.includeTypeCheck) {
    const tscRes = runOptionalBoundedTscCheck(project.rootPath);
    typeCheckAttempted = tscRes.attempted;
    typeCheckSupported = tscRes.supported;
    typeCheckNote = tscRes.note;
    items.push(...tscRes.items);
  }

  const severityOrder = { error: 0, warning: 1, info: 2 };
  items.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || a.filePath.localeCompare(b.filePath) || a.line - b.line);

  const counts = {
    error: items.filter((d) => d.severity === 'error').length,
    warning: items.filter((d) => d.severity === 'warning').length,
    info: items.filter((d) => d.severity === 'info').length,
    total: items.length,
  };

  return {
    projectId: project.id,
    generatedAt: nowIso(),
    durationMs: Date.now() - startedAt,
    filesScanned,
    typeCheckAttempted,
    typeCheckSupported,
    typeCheckNote,
    counts,
    items,
    usesExternalAiApi: false,
  };
}
