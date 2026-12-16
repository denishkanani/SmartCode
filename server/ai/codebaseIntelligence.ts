import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeProjectContext } from '../contextEngine.ts';
import { getProjectById, getProjectSettings } from '../db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile, type IndexedFileEntry } from '../fileIndex.ts';
import { syncCodebaseIntelligenceToKnowledgeGraph } from '../knowledgeGraph.ts';
import type {
  ApiRouteInfo,
  ArchitecturalProblem,
  CodebaseIntelligenceReport,
  CodeSymbolInfo,
  DatabaseModelInfo,
  DatabaseRelationInfo,
  DuplicateCodeCluster,
  FileDependencyEdge,
} from '../../src/types/smartcode.ts';

interface CachedFileAnalysis {
  path: string;
  size: number;
  mtimeMs: number;
  lineCount: number;
  symbols: CodeSymbolInfo[];
  apiRoutes: ApiRouteInfo[];
  databaseModels: DatabaseModelInfo[];
  databaseRelations: DatabaseRelationInfo[];
  normalizedLines: Array<{ lineNum: number; norm: string; raw: string }>;
  imports: string[];
  hasSecuritySmell: boolean;
}

const fileAnalysisCache = new Map<string, CachedFileAnalysis>();
const reportCache = new Map<string, { signature: string; report: CodebaseIntelligenceReport }>();

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.sql',
]);

function isTestPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/') ||
    lower.endsWith('_test.go') ||
    lower.endsWith('_test.py')
  );
}

function analyzeSingleCodeFile(workspaceRoot: string, entry: IndexedFileEntry): CachedFileAnalysis | null {
  if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) return null;
  if (!CODE_EXTENSIONS.has(entry.ext)) return null;
  if (entry.size > 384 * 1024) return null;

  const abs = path.join(workspaceRoot, entry.path);
  let raw = '';
  try {
    raw = fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  const symbols: CodeSymbolInfo[] = [];
  const apiRoutes: ApiRouteInfo[] = [];
  const databaseModels: DatabaseModelInfo[] = [];
  const databaseRelations: DatabaseRelationInfo[] = [];
  const normalizedLines: Array<{ lineNum: number; norm: string; raw: string }> = [];
  const importSet = new Set<string>();
  let hasSecuritySmell = false;
  let activeTableName: string | null = null;

  const isPython = entry.ext === '.py';
  const isGo = entry.ext === '.go';
  const isSql = entry.ext === '.sql';

  // Detect Next.js App Router API routes by path
  const nextRouteMatch = entry.path.match(/^(?:src\/)?app\/(api\/.+)\/route\.(?:ts|js|tsx|jsx)$/i);
  if (nextRouteMatch) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i]!.match(/^\s*export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/);
      if (m) {
        apiRoutes.push({
          method: m[1]!,
          path: `/${nextRouteMatch[1]}`,
          filePath: entry.path,
          line: i + 1,
          framework: 'Next.js App Router',
        });
      }
    }
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const lineNum = idx + 1;

    // Security hygiene check (static heuristic only)
    if (
      /\beval\s*\(|new\s+Function\s*\(|dangerouslySetInnerHTML\b|child_process.*exec\(/i.test(line)
    ) {
      hasSecuritySmell = true;
    }

    if (isSql) {
      const tbl = line.match(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"']?([a-zA-Z0-9_]+)/i);
      if (tbl?.[1]) {
        activeTableName = tbl[1];
        databaseModels.push({
          name: tbl[1],
          kind: 'sql_table',
          filePath: entry.path,
          line: lineNum,
          fields: [],
        });
      }
      const fk = line.match(/\bREFERENCES\s+[`"']?([a-zA-Z0-9_]+)[`"']?\s*\(/i);
      if (fk?.[1] && activeTableName && fk[1] !== activeTableName) {
        databaseRelations.push({
          fromTable: activeTableName,
          toTable: fk[1],
          filePath: entry.path,
          line: lineNum,
          kind: 'foreign_key',
        });
      }
      if (/^\s*\)\s*;/.test(line)) {
        activeTableName = null;
      }
      continue;
    }

    if (isPython) {
      const imp = line.match(/^\s*(?:from\s+([a-zA-Z0-9_.]+)\s+import|import\s+([a-zA-Z0-9_.]+))/);
      if (imp) {
        importSet.add((imp[1] || imp[2])!);
      }
      const cls = line.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?:/);
      if (cls?.[1]) {
        symbols.push({
          name: cls[1],
          kind: 'class',
          filePath: entry.path,
          line: lineNum,
          exported: !cls[1].startsWith('_'),
        });
        if (cls[2] && /(?:Model|Base|SQLModel|Document)/i.test(cls[2])) {
          databaseModels.push({
            name: cls[1],
            kind: 'orm_model',
            filePath: entry.path,
            line: lineNum,
            fields: [],
          });
        }
      }
      const fn = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fn?.[1]) {
        symbols.push({
          name: fn[1],
          kind: 'function',
          filePath: entry.path,
          line: lineNum,
          exported: !fn[1].startsWith('_'),
        });
      }
      const pyRoute = line.match(/^\s*@(?:app|router|bp)\.(get|post|put|patch|delete|route)\s*\(\s*['"]([^'"]+)['"]/i);
      if (pyRoute) {
        apiRoutes.push({
          method: pyRoute[1] === 'route' ? 'ANY' : pyRoute[1]!.toUpperCase(),
          path: pyRoute[2]!,
          filePath: entry.path,
          line: lineNum,
          framework: 'FastAPI/Flask',
        });
      }
      continue;
    }

    if (isGo) {
      const goFn = line.match(/^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (goFn?.[1]) {
        symbols.push({
          name: goFn[1],
          kind: 'function',
          filePath: entry.path,
          line: lineNum,
          exported: /^[A-Z]/.test(goFn[1]),
        });
      }
      const goStruct = line.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\b/);
      if (goStruct?.[1]) {
        symbols.push({
          name: goStruct[1],
          kind: 'interface',
          filePath: entry.path,
          line: lineNum,
          exported: /^[A-Z]/.test(goStruct[1]),
        });
      }
      continue;
    }

    // JS / TS imports
    const esImport = line.match(/^\s*import\s+(?:type\s+)?(?:[^'"]*\s+from\s+)?['"]([^'"]+)['"]/);
    if (esImport?.[1]) {
      importSet.add(esImport[1]);
    }
    const reExport = line.match(/^\s*export\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/);
    if (reExport?.[1]) {
      importSet.add(reExport[1]);
    }
    const cjsReq = line.match(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/);
    if (cjsReq?.[1]) {
      importSet.add(cjsReq[1]);
    }

    // JS / TS symbols
    const fnMatch = line.match(
      /^\s*(export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/,
    );
    if (fnMatch?.[2]) {
      symbols.push({
        name: fnMatch[2],
        kind: 'function',
        filePath: entry.path,
        line: lineNum,
        exported: Boolean(fnMatch[1]),
      });
    }

    const clsMatch = line.match(
      /^\s*(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
    );
    if (clsMatch?.[2]) {
      symbols.push({
        name: clsMatch[2],
        kind: 'class',
        filePath: entry.path,
        line: lineNum,
        exported: Boolean(clsMatch[1]),
      });
    }

    const ifaceMatch = line.match(/^\s*(export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (ifaceMatch?.[2]) {
      symbols.push({
        name: ifaceMatch[2],
        kind: 'interface',
        filePath: entry.path,
        line: lineNum,
        exported: Boolean(ifaceMatch[1]),
      });
    }

    const typeMatch = line.match(/^\s*(export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:=|<)/);
    if (typeMatch?.[2]) {
      symbols.push({
        name: typeMatch[2],
        kind: 'type',
        filePath: entry.path,
        line: lineNum,
        exported: Boolean(typeMatch[1]),
      });
    }

    const constFnMatch = line.match(
      /^\s*(export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>/,
    );
    if (constFnMatch?.[2]) {
      symbols.push({
        name: constFnMatch[2],
        kind: 'function',
        filePath: entry.path,
        line: lineNum,
        exported: Boolean(constFnMatch[1]),
      });
    } else {
      const exportedConstMatch = line.match(/^\s*export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
      if (exportedConstMatch?.[1]) {
        symbols.push({
          name: exportedConstMatch[1],
          kind: 'const',
          filePath: entry.path,
          line: lineNum,
          exported: true,
        });
      }
    }

    // Express / Fastify API routes
    const routeMatch = line.match(
      /\b(?:app|router|fastify|server)\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/i,
    );
    if (routeMatch?.[2]?.startsWith('/')) {
      apiRoutes.push({
        method: routeMatch[1]!.toUpperCase(),
        path: routeMatch[2],
        filePath: entry.path,
        line: lineNum,
        framework: 'Express/Fastify',
      });
    }

    // SQL CREATE TABLE embedded in template strings (like SQLite schemas)
    const sqlCreate = line.match(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"']?([a-zA-Z0-9_]+)/i);
    if (sqlCreate?.[1]) {
      activeTableName = sqlCreate[1];
      databaseModels.push({
        name: sqlCreate[1],
        kind: 'sql_table',
        filePath: entry.path,
        line: lineNum,
        fields: [],
      });
    }

    const fkEmbedded = line.match(/\bREFERENCES\s+[`"']?([a-zA-Z0-9_]+)[`"']?\s*\(/i);
    if (fkEmbedded?.[1] && activeTableName && fkEmbedded[1] !== activeTableName) {
      databaseRelations.push({
        fromTable: activeTableName,
        toTable: fkEmbedded[1],
        filePath: entry.path,
        line: lineNum,
        kind: 'foreign_key',
      });
    }
    if (/^\s*\)\s*;/.test(line)) {
      activeTableName = null;
    }

    // Drizzle pgTable / sqliteTable / mysqlTable
    const drizzleTbl = line.match(
      /\b(?:const|export\s+const)\s+([A-Za-z0-9_]+)\s*=\s*(?:pgTable|sqliteTable|mysqlTable)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/,
    );
    if (drizzleTbl) {
      activeTableName = drizzleTbl[2] || drizzleTbl[1]!;
      databaseModels.push({
        name: activeTableName,
        kind: 'schema',
        filePath: entry.path,
        line: lineNum,
        fields: [],
      });
    }
    const ormRef = line.match(/\.references\s*\(\s*\(\)\s*=>\s*([A-Za-z0-9_]+)\./);
    if (ormRef?.[1] && activeTableName && ormRef[1] !== activeTableName) {
      databaseRelations.push({
        fromTable: activeTableName,
        toTable: ormRef[1],
        filePath: entry.path,
        line: lineNum,
        kind: 'orm_reference',
      });
    }

    // Collect meaningful normalized lines for cross-file duplicate code block detection
    if (!isTestPath(entry.path)) {
      const trimmed = line.trim();
      if (
        trimmed.length >= 12 &&
        !trimmed.startsWith('//') &&
        !trimmed.startsWith('/*') &&
        !trimmed.startsWith('*') &&
        !trimmed.startsWith('#') &&
        !trimmed.startsWith('import ') &&
        !trimmed.startsWith('export {')
      ) {
        normalizedLines.push({
          lineNum,
          norm: trimmed.replace(/\s+/g, ' '),
          raw: trimmed,
        });
      }
    }
  }

  return {
    path: entry.path,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    lineCount: lines.length,
    symbols: symbols.slice(0, 60),
    apiRoutes: apiRoutes.slice(0, 80),
    databaseModels: databaseModels.slice(0, 40),
    databaseRelations: databaseRelations.slice(0, 60),
    normalizedLines: normalizedLines.slice(0, 1200),
    imports: Array.from(importSet),
    hasSecuritySmell,
  };
}

function detectDuplicateCodeBlocks(analyzedList: CachedFileAnalysis[]): DuplicateCodeCluster[] {
  const WINDOW = 5;
  const buckets = new Map<
    string,
    { snippet: string; lineCount: number; occurrences: Array<{ filePath: string; startLine: number; endLine: number }> }
  >();

  for (const file of analyzedList) {
    if (isTestPath(file.path) || file.normalizedLines.length < WINDOW) continue;
    const seenInFile = new Set<string>();
    for (let i = 0; i <= file.normalizedLines.length - WINDOW; i++) {
      const slice = file.normalizedLines.slice(i, i + WINDOW);
      const joined = slice.map((l) => l.norm).join('\n');
      if (joined.length < 90) continue;
      const fp = crypto.createHash('sha1').update(joined).digest('hex').slice(0, 12);
      if (seenInFile.has(fp)) continue;
      seenInFile.add(fp);

      const entry = buckets.get(fp) || {
        snippet: slice.map((l) => l.raw).join('\n').slice(0, 260),
        lineCount: WINDOW,
        occurrences: [],
      };
      entry.occurrences.push({
        filePath: file.path,
        startLine: slice[0]!.lineNum,
        endLine: slice[WINDOW - 1]!.lineNum,
      });
      buckets.set(fp, entry);
    }
  }

  const clusters: DuplicateCodeCluster[] = [];
  const coveredPairs = new Set<string>();
  for (const [fp, data] of buckets.entries()) {
    const distinctFiles = new Set(data.occurrences.map((o) => o.filePath));
    if (distinctFiles.size < 2) continue;
    const pairKey = Array.from(distinctFiles).sort().join('|');
    if (coveredPairs.has(pairKey)) continue;
    coveredPairs.add(pairKey);

    clusters.push({
      id: `dup-${clusters.length + 1}`,
      fingerprint: fp,
      lineCount: data.lineCount,
      snippetPreview: data.snippet,
      occurrences: data.occurrences.slice(0, 8),
    });
    if (clusters.length >= 12) break;
  }

  return clusters;
}

function resolveInternalImport(
  fromFile: string,
  rawTarget: string,
  indexedPaths: Set<string>,
): string | null {
  if (!rawTarget.startsWith('.')) return null;
  const fromDir = path.posix.dirname(fromFile.replace(/\\/g, '/'));
  const joined = path.posix.normalize(fromDir === '.' ? rawTarget : `${fromDir}/${rawTarget}`);

  const candidates = [
    joined,
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.js`,
    `${joined}.jsx`,
    `${joined}.mjs`,
    `${joined}.cjs`,
    `${joined}.py`,
    `${joined}/index.ts`,
    `${joined}/index.tsx`,
    `${joined}/index.js`,
  ];

  // Handle TypeScript ESM `.ts` written as `.js`
  if (joined.endsWith('.js')) {
    candidates.unshift(joined.replace(/\.js$/, '.ts'), joined.replace(/\.js$/, '.tsx'));
  }

  for (const c of candidates) {
    if (indexedPaths.has(c)) return c;
  }
  return null;
}

function findCircularDependencies(adjacency: Map<string, string[]>): string[][] {
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenSignatures = new Set<string>();

  const dfs = (node: string) => {
    visited.add(node);
    onStack.add(node);
    stack.push(node);

    const neighbors = adjacency.get(node) || [];
    for (const next of neighbors) {
      if (cycles.length >= 12) break;
      if (!visited.has(next)) {
        dfs(next);
      } else if (onStack.has(next)) {
        const idx = stack.indexOf(next);
        if (idx !== -1) {
          const cycle = [...stack.slice(idx), next];
          const canonical = [...cycle.slice(0, -1)].sort().join('->');
          if (!seenSignatures.has(canonical)) {
            seenSignatures.add(canonical);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    onStack.delete(node);
  };

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) dfs(node);
  }

  return cycles;
}

/**
 * Runs incremental, AST/regex-backed codebase intelligence across the project workspace,
 * identifying symbols, API routes, DB models, dependency graphs, circular imports, and
 * architectural risks, then synchronizes structural insights into the SQLite Knowledge Graph.
 */
export function analyzeCodebaseIntelligence(
  projectId: string,
  opts?: { forceRefresh?: boolean; syncKnowledgeGraph?: boolean },
): CodebaseIntelligenceReport {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const settings = getProjectSettings(projectId);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
    forceRefresh: opts?.forceRefresh ?? false,
  });

  // Quick signature check across indexed code files
  const sigParts: string[] = [];
  for (const entry of index.files.values()) {
    if (!entry.excludedFromAi && CODE_EXTENSIONS.has(entry.ext)) {
      sigParts.push(`${entry.path}:${entry.size}:${Math.round(entry.mtimeMs)}`);
    }
  }
  const signature = `${sigParts.length}:${sigParts.slice(0, 200).join('|')}`;
  const existingCached = reportCache.get(projectId);
  if (existingCached && !opts?.forceRefresh && existingCached.signature === signature) {
    return {
      ...existingCached.report,
      generatedAt: new Date().toISOString(),
      incrementalCacheHits: existingCached.report.filesAnalyzed,
    };
  }

  const overview = analyzeProjectContext(projectId, { forceRefresh: opts?.forceRefresh });
  const indexedPaths = new Set(index.files.keys());

  let incrementalCacheHits = 0;
  let filesAnalyzed = 0;
  let totalLinesOfCode = 0;
  const allSymbols: CodeSymbolInfo[] = [];
  const allRoutes: ApiRouteInfo[] = [];
  const allModels: DatabaseModelInfo[] = [];
  const allDbRelations: DatabaseRelationInfo[] = [];
  const analyzedList: CachedFileAnalysis[] = [];

  for (const entry of index.files.values()) {
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
    if (!CODE_EXTENSIONS.has(entry.ext)) continue;

    const cacheKey = `${projectId}:${entry.path}`;
    const prev = fileAnalysisCache.get(cacheKey);
    let analysis: CachedFileAnalysis | null = null;
    if (prev && !opts?.forceRefresh && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs) {
      analysis = prev;
      incrementalCacheHits += 1;
    } else {
      analysis = analyzeSingleCodeFile(project.rootPath, entry);
      if (analysis) {
        fileAnalysisCache.set(cacheKey, analysis);
      }
    }

    if (!analysis) continue;
    filesAnalyzed += 1;
    totalLinesOfCode += analysis.lineCount;
    analyzedList.push(analysis);
    allSymbols.push(...analysis.symbols);
    allRoutes.push(...analysis.apiRoutes);
    allModels.push(...analysis.databaseModels);
    allDbRelations.push(...analysis.databaseRelations);
  }

  // Dependency graph & circular dependency detection
  const dependencies: FileDependencyEdge[] = [];
  const internalAdj = new Map<string, string[]>();
  const fanInCount = new Map<string, number>();

  for (const item of analyzedList) {
    const internalTargets: string[] = [];
    for (const target of item.imports) {
      const resolved = resolveInternalImport(item.path, target, indexedPaths);
      dependencies.push({
        fromFile: item.path,
        toTarget: target,
        resolvedFile: resolved,
        kind: resolved || target.startsWith('.') ? 'internal' : 'external',
      });
      if (resolved && resolved !== item.path) {
        internalTargets.push(resolved);
        fanInCount.set(resolved, (fanInCount.get(resolved) ?? 0) + 1);
      }
    }
    if (internalTargets.length > 0) {
      internalAdj.set(item.path, Array.from(new Set(internalTargets)));
    }
  }

  const circularDependencies = findCircularDependencies(internalAdj);
  const architecturalProblems: ArchitecturalProblem[] = [];

  for (const cycle of circularDependencies.slice(0, 6)) {
    architecturalProblems.push({
      id: `arch-cycle-${architecturalProblems.length + 1}`,
      severity: 'high',
      category: 'circular_dependency',
      title: `Circular dependency detected (${cycle.length - 1} modules)`,
      description: `Import cycle: ${cycle.join(' -> ')}`,
      affectedFiles: Array.from(new Set(cycle)),
      recommendation: 'Extract shared types/interfaces or helper utilities into a lower-level module to break the cycle.',
    });
  }

  // Oversized source modules
  for (const item of analyzedList) {
    if (!isTestPath(item.path) && item.lineCount > 650) {
      architecturalProblems.push({
        id: `arch-size-${architecturalProblems.length + 1}`,
        severity: item.lineCount > 1200 ? 'high' : 'medium',
        category: 'oversized_module',
        title: `Large module (${item.lineCount} lines): ${item.path}`,
        description: `${item.path} contains ${item.lineCount} lines and ${item.symbols.length} top-level symbol(s), which increases cognitive load and merge conflict risk.`,
        affectedFiles: [item.path],
        recommendation: 'Split cohesive responsibilities into smaller focused modules with clear interfaces.',
      });
    }
    if (item.hasSecuritySmell && !isTestPath(item.path)) {
      architecturalProblems.push({
        id: `arch-sec-${architecturalProblems.length + 1}`,
        severity: 'high',
        category: 'security_hygiene',
        title: `Dynamic evaluation or unsafe sink pattern in ${item.path}`,
        description: `Detected patterns like eval(), new Function(), dangerouslySetInnerHTML, or shell exec() inside ${item.path}.`,
        affectedFiles: [item.path],
        recommendation: 'Replace dynamic execution with safe parameterized APIs and sanitized bindings.',
      });
    }
  }

  // High coupling check
  for (const [file, targets] of internalAdj.entries()) {
    if (!isTestPath(file) && targets.length >= 12) {
      architecturalProblems.push({
        id: `arch-coupling-${architecturalProblems.length + 1}`,
        severity: 'medium',
        category: 'high_coupling',
        title: `High fan-out coupling (${targets.length} internal imports) in ${file}`,
        description: `${file} directly depends on ${targets.length} internal modules.`,
        affectedFiles: [file],
        recommendation: 'Consider introducing a facade or domain service layer to narrow dependencies.',
      });
    }
  }

  // Missing tests check for core modules
  const sourceModules = analyzedList.filter(
    (f) =>
      !isTestPath(f.path) &&
      (f.path.startsWith('src/') || f.path.startsWith('server/') || f.path.startsWith('lib/')) &&
      f.symbols.some((s) => s.exported),
  );
  if (sourceModules.length > 0 && overview.testFiles.length === 0) {
    architecturalProblems.push({
      id: `arch-tests-${architecturalProblems.length + 1}`,
      severity: 'medium',
      category: 'missing_tests',
      title: 'No automated test suite detected',
      description: `Analyzed ${sourceModules.length} exported source module(s) with zero automated test files present.`,
      affectedFiles: sourceModules.slice(0, 5).map((s) => s.path),
      recommendation: 'Use SmartCode AI Test Generator to stage unit tests for critical modules.',
    });
  }

  const duplicateBlocks = detectDuplicateCodeBlocks(analyzedList);
  for (const dup of duplicateBlocks.slice(0, 5)) {
    architecturalProblems.push({
      id: `arch-dup-${architecturalProblems.length + 1}`,
      severity: 'low',
      category: 'duplication',
      title: `Repeated ${dup.lineCount}-line code block across ${dup.occurrences.length} files`,
      description: `Identical normalized implementation found at ${dup.occurrences
        .map((o) => `${o.filePath}:${o.startLine}`)
        .join(', ')}.`,
      affectedFiles: Array.from(new Set(dup.occurrences.map((o) => o.filePath))),
      recommendation: 'Extract the shared logic into a reusable helper module.',
    });
  }

  const architectureSummary = [
    `Analyzed ${filesAnalyzed} code file(s) (${totalLinesOfCode.toLocaleString()} LOC, ${incrementalCacheHits} cached).`,
    overview.frameworks.length ? `Stack: ${overview.frameworks.join(', ')}.` : '',
    `Indexed ${allSymbols.length} symbol(s), ${allRoutes.length} API route(s), ${allModels.length} database model(s) (${allDbRelations.length} relation(s)), and ${dependencies.filter((d) => d.kind === 'internal').length} internal dependency edge(s).`,
    duplicateBlocks.length > 0 ? `Detected ${duplicateBlocks.length} cross-file duplicate code cluster(s).` : '',
    circularDependencies.length
      ? `Warning: ${circularDependencies.length} circular dependency chain(s) detected.`
      : 'No circular internal dependencies detected.',
  ]
    .filter(Boolean)
    .join(' ');

  const report: CodebaseIntelligenceReport = {
    projectId,
    generatedAt: new Date().toISOString(),
    incrementalCacheHits,
    filesAnalyzed,
    totalLinesOfCode,
    languages: overview.languages,
    frameworks: overview.frameworks,
    entryPoints: overview.entryPoints,
    symbols: allSymbols.slice(0, 500),
    apiRoutes: allRoutes.slice(0, 200),
    databaseModels: allModels.slice(0, 100),
    databaseRelations: allDbRelations.slice(0, 120),
    duplicateBlocks,
    dependencies: dependencies.slice(0, 600),
    circularDependencies,
    architecturalProblems: architecturalProblems.slice(0, 30),
    architectureSummary,
    knowledgeGraphSynced: null,
  };

  if (opts?.syncKnowledgeGraph !== false) {
    try {
      report.knowledgeGraphSynced = syncCodebaseIntelligenceToKnowledgeGraph(projectId, report);
    } catch {
      report.knowledgeGraphSynced = null;
    }
  }

  reportCache.set(projectId, { signature, report });
  return report;
}

export function clearCodebaseIntelligenceCacheForTests(): void {
  fileAnalysisCache.clear();
  reportCache.clear();
}
