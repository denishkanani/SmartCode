import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, newId, nowIso, savePerformanceReport } from '../db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from '../fileIndex.ts';
import type {
  BundleAssetStat,
  PerformanceFinding,
  PerformanceReportRecord,
} from '../../src/types/smartcode.ts';
import { analyzeTsModule } from './tsAst.ts';

function collectBundleAssets(workspaceRoot: string): {
  inspected: boolean;
  totalBytes: number;
  assets: BundleAssetStat[];
} {
  const candidates = ['dist', 'dist/assets', 'build', '.next/static'];
  const assets: BundleAssetStat[] = [];
  let inspected = false;
  let totalBytes = 0;

  const walk = (absDir: string, relPrefix: string, depth = 0) => {
    if (depth > 3 || assets.length >= 60) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(absDir, entry.name);
      const rel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        const size = fs.statSync(full).size;
        totalBytes += size;
        const ext = path.extname(entry.name).toLowerCase();
        const kind: BundleAssetStat['kind'] =
          ext === '.js' || ext === '.mjs' || ext === '.cjs'
            ? 'js'
            : ext === '.css'
              ? 'css'
              : /\.(?:png|jpg|jpeg|svg|webp|woff2?|ttf|wasm)$/i.test(ext)
                ? 'asset'
                : 'other';
        assets.push({ filePath: rel, sizeBytes: size, kind });
      }
    }
  };

  for (const dir of candidates) {
    const abs = path.join(workspaceRoot, dir);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      inspected = true;
      walk(abs, dir);
      break;
    }
  }

  assets.sort((a, b) => b.sizeBytes - a.sizeBytes);
  return { inspected, totalBytes, assets: assets.slice(0, 40) };
}

export function runPerformanceAnalysis(options: {
  projectId: string;
  persist?: boolean;
}): PerformanceReportRecord {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const index = buildOrGetWorkspaceIndex(project.rootPath);
  const measuredIssues: PerformanceFinding[] = [];
  const staticWarnings: PerformanceFinding[] = [];
  const optimizationSuggestions: PerformanceFinding[] = [];
  const hotspots: PerformanceReportRecord['hotspots'] = [];

  const codeFiles = Array.from(index.files.values()).filter(
    (f) =>
      !f.excludedFromAi &&
      !isSensitiveSecretFile(f.path) &&
      /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(f.ext) &&
      f.size <= 512 * 1024,
  );

  for (const file of codeFiles) {
    const abs = path.join(project.rootPath, file.path);
    let content = '';
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    const ast = analyzeTsModule(file.path, content);
    hotspots.push({
      filePath: file.path,
      lines: ast.lineCount,
      maxComplexity: ast.maxComplexity,
      maxNesting: ast.maxNestingDepth,
    });

    if (ast.lineCount >= 550) {
      measuredIssues.push({
        id: newId('perf'),
        kind: 'measured_issue',
        severity: ast.lineCount >= 1200 ? 'high' : 'medium',
        category: 'oversized_module',
        filePath: file.path,
        line: 1,
        metricLabel: 'Line Count',
        metricValue: `${ast.lineCount} lines (${Math.round(file.size / 1024)} KB)`,
        title: `Oversized module (${ast.lineCount} lines): ${file.path}`,
        description: `Measured file size exceeds modular maintainability threshold (>= 550 lines), increasing bundle/parse overhead.`,
        evidence: `${ast.functions.length} top-level function/class declarations`,
        verified: true,
      });
    }

    for (const fn of ast.functions) {
      if (fn.cyclomaticComplexity >= 18) {
        measuredIssues.push({
          id: newId('perf'),
          kind: 'measured_issue',
          severity: fn.cyclomaticComplexity >= 30 ? 'high' : 'medium',
          category: 'high_complexity',
          filePath: file.path,
          line: fn.startLine,
          metricLabel: 'Cyclomatic Complexity',
          metricValue: String(fn.cyclomaticComplexity),
          title: `High cyclomatic complexity (${fn.cyclomaticComplexity}) in ${fn.name}()`,
          description: `Measured branch/loop complexity is ${fn.cyclomaticComplexity}, making optimization and testing harder.`,
          evidence: `${file.path}:${fn.startLine}-${fn.endLine}`,
          verified: true,
        });
      }

      if (fn.maxNestingDepth >= 5) {
        measuredIssues.push({
          id: newId('perf'),
          kind: 'measured_issue',
          severity: 'medium',
          category: 'deep_nesting',
          filePath: file.path,
          line: fn.startLine,
          metricLabel: 'Nesting Depth',
          metricValue: `${fn.maxNestingDepth} levels`,
          title: `Deep control-flow nesting (${fn.maxNestingDepth} levels) in ${fn.name}()`,
          description: `Deeply nested control flow increases cognitive load and branch misprediction.`,
          evidence: `${file.path}:${fn.startLine}`,
          verified: true,
        });
      }

      if (fn.nestedLoopLines.length > 0) {
        staticWarnings.push({
          id: newId('perf'),
          kind: 'static_warning',
          severity: 'medium',
          category: 'nested_loop',
          filePath: file.path,
          line: fn.nestedLoopLines[0]!,
          metricLabel: 'Loop Nesting',
          metricValue: `${fn.nestedLoopLines.length} nested loop(s)`,
          title: `Potential O(n²) nested loop in ${fn.name}()`,
          description: `Static AST inspection found nested iteration constructs at line(s) ${fn.nestedLoopLines.slice(0, 4).join(', ')}.`,
          evidence: `${file.path}:${fn.nestedLoopLines[0]}`,
          verified: false,
        });
      }

      if (fn.syncIoCalls.length > 0) {
        staticWarnings.push({
          id: newId('perf'),
          kind: 'static_warning',
          severity: 'high',
          category: 'blocking_sync_io',
          filePath: file.path,
          line: fn.syncIoCalls[0]!.line,
          metricLabel: 'Sync I/O Calls',
          metricValue: String(fn.syncIoCalls.length),
          title: `Synchronous blocking I/O (${fn.syncIoCalls[0]!.name}) in ${fn.name}()`,
          description: `Blocking filesystem/process sync calls inside server runtime code block the Node.js event loop.`,
          evidence: fn.syncIoCalls.map((c) => `${c.name}@L${c.line}`).slice(0, 5).join(', '),
          verified: false,
        });
      }

      const uncleanedTimers = fn.timerOrListenerCalls.filter((t) => !t.hasCleanupNearby);
      if (uncleanedTimers.length > 0) {
        staticWarnings.push({
          id: newId('perf'),
          kind: 'static_warning',
          severity: 'medium',
          category: 'memory_leak_risk',
          filePath: file.path,
          line: uncleanedTimers[0]!.line,
          metricLabel: 'Uncleaned Handles',
          metricValue: String(uncleanedTimers.length),
          title: `Potential timer/listener retention in ${fn.name}()`,
          description: `Found ${uncleanedTimers[0]!.name}() without corresponding clearInterval/removeEventListener/off in the same function scope.`,
          evidence: uncleanedTimers.map((t) => `${t.name}@L${t.line}`).join(', '),
          verified: false,
        });
      }

      if (fn.dbCallsInLoops.length > 0) {
        staticWarnings.push({
          id: newId('perf'),
          kind: 'static_warning',
          severity: 'high',
          category: 'db_query_pattern',
          filePath: file.path,
          line: fn.dbCallsInLoops[0]!.line,
          metricLabel: 'Loop Queries',
          metricValue: String(fn.dbCallsInLoops.length),
          title: `Potential N+1 DB/fetch call inside loop in ${fn.name}()`,
          description: `Detected ${fn.dbCallsInLoops[0]!.call} executed inside an iteration block.`,
          evidence: fn.dbCallsInLoops.map((d) => `${d.call}@L${d.line}`).join(', '),
          verified: false,
        });
      }

      if (fn.repeatedWorkInLoops.length > 0) {
        staticWarnings.push({
          id: newId('perf'),
          kind: 'static_warning',
          severity: 'low',
          category: 'repeated_loop_work',
          filePath: file.path,
          line: fn.repeatedWorkInLoops[0]!.line,
          metricLabel: 'Repeated Allocations',
          metricValue: String(fn.repeatedWorkInLoops.length),
          title: `Repeated expensive work inside loop in ${fn.name}()`,
          description: `${fn.repeatedWorkInLoops[0]!.pattern} executes on every iteration and may be hoisted outside.`,
          evidence: `${file.path}:${fn.repeatedWorkInLoops[0]!.line}`,
          verified: false,
        });
      }
    }

    // SELECT * SQL check
    const selectStarMatch = content.match(/SELECT\s+\*\s+FROM\s+[`"']?([a-zA-Z0-9_]+)/i);
    if (selectStarMatch) {
      optimizationSuggestions.push({
        id: newId('perf'),
        kind: 'optimization_suggestion',
        severity: 'info',
        category: 'db_query_pattern',
        filePath: file.path,
        line: null,
        metricLabel: 'SQL Projection',
        metricValue: `SELECT * FROM ${selectStarMatch[1]}`,
        title: `Unprojected SELECT * query in ${file.path}`,
        description: `Explicit column lists reduce row serialization memory when tables hold large JSON/text blobs.`,
        evidence: `Matched SELECT * FROM ${selectStarMatch[1]} (unverified suggestion; benchmark before changing).`,
        verified: false,
      });
    }
  }

  // Real measured build bundle inspection (if dist/ or build/ exists)
  const bundle = collectBundleAssets(project.rootPath);
  if (bundle.inspected) {
    for (const asset of bundle.assets) {
      if (asset.kind === 'js' && asset.sizeBytes >= 350 * 1024) {
        measuredIssues.push({
          id: newId('perf'),
          kind: 'measured_issue',
          severity: asset.sizeBytes >= 750 * 1024 ? 'high' : 'medium',
          category: 'bundle_size',
          filePath: asset.filePath,
          line: null,
          metricLabel: 'Bundle Size',
          metricValue: `${Math.round(asset.sizeBytes / 1024)} KB`,
          title: `Large JS bundle asset (${Math.round(asset.sizeBytes / 1024)} KB): ${asset.filePath}`,
          description: `Measured on-disk compiled bundle asset exceeds 350 KB.`,
          evidence: `Actual file stat on ${asset.filePath}`,
          verified: true,
        });
      }
    }
    if (bundle.totalBytes >= 1024 * 1024) {
      optimizationSuggestions.push({
        id: newId('perf'),
        kind: 'optimization_suggestion',
        severity: 'low',
        category: 'bundle_size',
        filePath: 'dist',
        line: null,
        metricLabel: 'Total Build Output',
        metricValue: `${(bundle.totalBytes / (1024 * 1024)).toFixed(2)} MB`,
        title: 'Consider route-level code splitting for large build output',
        description: 'Lazy-loading heavy secondary panels via React.lazy() can reduce initial JavaScript parse cost.',
        evidence: `${bundle.assets.length} measured assets totaling ${(bundle.totalBytes / 1024).toFixed(0)} KB`,
        verified: false,
      });
    }
  }

  hotspots.sort((a, b) => b.maxComplexity - a.maxComplexity || b.lines - a.lines);

  const report: PerformanceReportRecord = {
    id: newId('perfrep'),
    projectId: project.id,
    generatedAt: nowIso(),
    filesAnalyzed: codeFiles.length,
    bundleInspected: bundle.inspected,
    totalBundleBytes: bundle.totalBytes,
    bundleAssets: bundle.assets,
    measuredIssues,
    staticWarnings,
    optimizationSuggestions,
    hotspots: hotspots.slice(0, 20),
    summary: `Analyzed ${codeFiles.length} code files${bundle.inspected ? ` + ${bundle.assets.length} built bundle assets (${Math.round(bundle.totalBytes / 1024)} KB)` : ' (no dist/ build output present on disk)'}: ${measuredIssues.length} measured issue(s), ${staticWarnings.length} static warning(s), ${optimizationSuggestions.length} advisory suggestion(s).`,
    usesExternalAiApi: false,
  };

  if (options.persist !== false) {
    savePerformanceReport(report);
  }

  return report;
}
