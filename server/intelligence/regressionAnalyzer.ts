import fs from 'node:fs';
import path from 'node:path';
import {
  getProjectById,
  listStagedChanges,
  listTerminalLogs,
  newId,
  nowIso,
  saveRegressionReport,
} from '../db.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { compareGitRefs, getGitFileAtRef, getLocalGitStatus } from '../git.ts';
import { resolveSafeWorkspacePath } from '../security.ts';
import type {
  RegressionFinding,
  RegressionReportRecord,
  RegressionSeverity,
} from '../../src/types/smartcode.ts';
import { runProjectMappingEngine } from './projectMapper.ts';
import { analyzeTsModule } from './tsAst.ts';

function isTestFile(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/')
  );
}

function extractSqlTables(source: string): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  const matches = source.matchAll(
    /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"']?([a-zA-Z0-9_]+)[`"']?\s*\(([\s\S]*?)\)\s*;/gi,
  );
  for (const m of matches) {
    const tbl = m[1]!;
    const body = m[2]!;
    const cols = new Set<string>();
    for (const part of body.split(/[\r\n,]+/)) {
      const clean = part.trim();
      if (!clean || /^(?:PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|CHECK|--)/i.test(clean)) continue;
      const colMatch = clean.match(/^[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+/);
      if (colMatch?.[1]) cols.add(colMatch[1]);
    }
    tables.set(tbl, cols);
  }
  return tables;
}

function extractExpressRoutes(source: string): Set<string> {
  const routes = new Set<string>();
  const matches = source.matchAll(
    /\b(?:app|router)\.(get|post|put|patch|delete|options|head)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
  );
  for (const m of matches) {
    routes.add(`${m[1]!.toUpperCase()} ${m[2]!}`);
  }
  return routes;
}

export async function runRegressionAnalysis(options: {
  projectId: string;
  comparisonMode?: 'working_tree' | 'staged' | 'commit_range';
  baseRef?: string;
  targetRef?: string;
  persist?: boolean;
}): Promise<RegressionReportRecord> {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const mode = options.comparisonMode || 'working_tree';
  const mapReport = await runProjectMappingEngine({ projectId: project.id, persist: false });

  // Build reverse dependency graph: file -> files that import it
  const reverseDeps = new Map<string, Set<string>>();
  for (const edge of mapReport.dependencies) {
    if (edge.kind === 'internal' && edge.resolvedFile) {
      const set = reverseDeps.get(edge.resolvedFile) || new Set<string>();
      set.add(edge.fromFile);
      reverseDeps.set(edge.resolvedFile, set);
    }
  }

  const changedFileSet = new Set<string>();
  let baseRef: string | null = null;
  let targetRef: string | null = null;

  if (mode === 'commit_range' && options.baseRef) {
    baseRef = options.baseRef;
    targetRef = options.targetRef || 'HEAD';
    try {
      const cmp = compareGitRefs(project.id, baseRef, targetRef);
      const matches = cmp.diff.diffText.matchAll(/^diff --git a\/\S+ b\/(.+)$/gm);
      for (const m of matches) {
        const p = m[1]?.trim();
        if (p && !isSensitiveSecretFile(p)) changedFileSet.add(p);
      }
    } catch {
      // Git unavailable or invalid ref handled below
    }
  } else {
    const status = getLocalGitStatus(project.rootPath, project.id);
    if (status.isGitRepo) {
      baseRef = 'HEAD';
      targetRef = mode === 'staged' ? 'INDEX' : 'WORKING_TREE';
      const fileList = mode === 'staged' ? (status.stagedFiles || []) : status.changedFiles;
      for (const f of fileList) {
        if (!isSensitiveSecretFile(f.path)) changedFileSet.add(f.path);
      }
    } else {
      // Non-git fallback: inspect pending staged changes
      for (const s of listStagedChanges(project.id)) {
        if (s.status === 'pending' && !isSensitiveSecretFile(s.path)) {
          changedFileSet.add(s.path);
        }
      }
    }
  }

  const changedFiles = Array.from(changedFileSet);
  const confirmedFailures: RegressionFinding[] = [];
  const possibleRisks: RegressionFinding[] = [];
  const impactedModuleSet = new Set<string>();
  const impactedTestSet = new Set<string>();

  const findTransitiveDependents = (startFile: string): string[] => {
    const visited = new Set<string>();
    const queue = [startFile];
    while (queue.length > 0 && visited.size < 60) {
      const cur = queue.shift()!;
      for (const caller of reverseDeps.get(cur) || []) {
        if (!visited.has(caller)) {
          visited.add(caller);
          queue.push(caller);
        }
      }
    }
    return Array.from(visited);
  };

  for (const relPath of changedFiles) {
    const callers = findTransitiveDependents(relPath);
    const localTests = callers.filter(isTestFile);
    const nonTestCallers = callers.filter((c) => !isTestFile(c));
    for (const m of nonTestCallers) impactedModuleSet.add(m);
    for (const t of localTests) impactedTestSet.add(t);

    // Match test files by basename similarity as well
    const stem = path.posix.basename(relPath, path.posix.extname(relPath)).toLowerCase();
    for (const wf of mapReport.testWorkflows) {
      if (wf.command.toLowerCase().includes(stem)) impactedTestSet.add(wf.command);
    }

    let baseContent = '';
    try {
      if (baseRef) {
        baseContent = getGitFileAtRef(project.id, relPath, baseRef).content || '';
      }
    } catch {
      baseContent = '';
    }

    let targetContent = '';
    try {
      if (mode === 'commit_range' && targetRef) {
        targetContent = getGitFileAtRef(project.id, relPath, targetRef).content || '';
      } else {
        const abs = resolveSafeWorkspacePath(project.rootPath, relPath);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          targetContent = fs.readFileSync(abs, 'utf8');
        }
      }
    } catch {
      targetContent = '';
    }

    // 1. Compare TS/JS exports & signatures
    if (/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(relPath) && baseContent) {
      const baseAst = analyzeTsModule(relPath, baseContent);
      const nextAst = targetContent ? analyzeTsModule(relPath, targetContent) : null;
      const nextExportMap = new Map((nextAst?.exports || []).map((e) => [e.name, e]));
      const nextFnMap = new Map((nextAst?.functions || []).map((f) => [f.name, f]));

      for (const exp of baseAst.exports) {
        const nextExp = nextExportMap.get(exp.name);
        if (!nextExp) {
          // Check if any caller actually references this removed export
          const brokenCallers: string[] = [];
          for (const caller of callers) {
            try {
              const callerAbs = resolveSafeWorkspacePath(project.rootPath, caller);
              const callerText = fs.readFileSync(callerAbs, 'utf8');
              if (new RegExp(`\\b${exp.name}\\b`).test(callerText)) {
                brokenCallers.push(caller);
              }
            } catch {
              // ignore
            }
          }

          if (brokenCallers.length > 0) {
            confirmedFailures.push({
              id: newId('regf'),
              certainty: 'confirmed_failure',
              severity: 'critical',
              category: 'removed_export',
              filePath: relPath,
              symbolName: exp.name,
              title: `Removed export "${exp.name}" breaks ${brokenCallers.length} dependent file(s)`,
              description: `Exported ${exp.kind} "${exp.name}" from ${relPath} was removed or renamed, while downstream module(s) still reference it.`,
              evidence: `Referencing files: ${brokenCallers.join(', ')}`,
              impactedModules: brokenCallers,
              impactedTests: localTests,
              recommendedChecks: ['Update downstream imports or restore backward-compatible export alias', 'Run typecheck and unit tests'],
            });
          } else {
            possibleRisks.push({
              id: newId('regr'),
              certainty: 'possible_risk',
              severity: 'high',
              category: 'removed_export',
              filePath: relPath,
              symbolName: exp.name,
              title: `Exported symbol "${exp.name}" removed from ${relPath}`,
              description: `Public export "${exp.name}" (${exp.signature}) is no longer exported compared to ${baseRef || 'baseline'}.`,
              evidence: `Previously defined at line ${exp.line}.`,
              impactedModules: nonTestCallers,
              impactedTests: localTests,
              recommendedChecks: ['Confirm no external consumer or dynamic caller relies on this export'],
            });
          }
          continue;
        }

        // Signature change check
        const baseFn = baseAst.functions.find((f) => f.name === exp.name);
        const nextFn = nextFnMap.get(exp.name);
        if (baseFn && nextFn && baseFn.signature !== nextFn.signature) {
          possibleRisks.push({
            id: newId('regr'),
            certainty: 'possible_risk',
            severity: nonTestCallers.length > 0 ? 'high' : 'medium',
            category: 'signature_change',
            filePath: relPath,
            symbolName: exp.name,
            title: `Signature changed for exported ${exp.kind} "${exp.name}"`,
            description: `Parameters changed from ${baseFn.signature} to ${nextFn.signature}.`,
            evidence: `${nonTestCallers.length} downstream module(s) depend on ${relPath}.`,
            impactedModules: nonTestCallers,
            impactedTests: localTests,
            recommendedChecks: ['Verify all call sites match the updated signature', 'Run typecheck & caller unit tests'],
          });
        }
      }

      // 2. API endpoint changes
      const baseRoutes = extractExpressRoutes(baseContent);
      const nextRoutes = targetContent ? extractExpressRoutes(targetContent) : new Set<string>();
      const removedRoutes = Array.from(baseRoutes).filter((r) => !nextRoutes.has(r));
      const addedRoutes = Array.from(nextRoutes).filter((r) => !baseRoutes.has(r));
      if (removedRoutes.length > 0 || addedRoutes.length > 0) {
        possibleRisks.push({
          id: newId('regr'),
          certainty: 'possible_risk',
          severity: removedRoutes.length > 0 ? 'high' : 'medium',
          category: 'api_route_change',
          filePath: relPath,
          symbolName: null,
          title: `API route surface modified in ${relPath}`,
          description: `${removedRoutes.length} route(s) removed/changed (${removedRoutes.slice(0, 3).join(', ') || 'none'}); ${addedRoutes.length} route(s) added.`,
          evidence: `Removed: ${removedRoutes.join(', ') || 'none'} | Added: ${addedRoutes.join(', ') || 'none'}`,
          impactedModules: nonTestCallers,
          impactedTests: localTests,
          recommendedChecks: ['Verify frontend API client & integration tests match route paths'],
        });
      }
    }

    // 3. DB schema compatibility check (works for both .sql migrations and TS/JS inline DDL)
    if (
      baseContent &&
      (/(?:CREATE\s+TABLE|ALTER\s+TABLE)/i.test(baseContent) ||
        /(?:CREATE\s+TABLE|ALTER\s+TABLE)/i.test(targetContent))
    ) {
      const baseTables = extractSqlTables(baseContent);
      const nextTables = extractSqlTables(targetContent);
      const droppedCols: string[] = [];
      for (const [tbl, cols] of baseTables.entries()) {
        const nxt = nextTables.get(tbl);
        if (!nxt) {
          droppedCols.push(`table ${tbl}`);
        } else {
          for (const c of cols) {
            if (!nxt.has(c)) droppedCols.push(`${tbl}.${c}`);
          }
        }
      }
      if (droppedCols.length > 0) {
        possibleRisks.push({
          id: newId('regr'),
          certainty: 'possible_risk',
          severity: 'high',
          category: 'schema_change',
          filePath: relPath,
          symbolName: null,
          title: `Database schema breaking change risk in ${relPath}`,
          description: `Detected removed table(s)/column(s): ${droppedCols.slice(0, 8).join(', ')}. Existing SQLite rows may fail without migration.`,
          evidence: `Baseline vs current DDL diff on ${relPath}.`,
          impactedModules: nonTestCallers,
          impactedTests: localTests,
          recommendedChecks: ['Add idempotent ALTER TABLE / data migration before deploying'],
        });
      }
    }

    if (nonTestCallers.length >= 4) {
      possibleRisks.push({
        id: newId('regr'),
        certainty: 'possible_risk',
        severity: 'medium',
        category: 'high_blast_radius',
        filePath: relPath,
        symbolName: null,
        title: `High downstream fan-in on modified file ${relPath}`,
        description: `${nonTestCallers.length} workspace module(s) transitively depend on ${relPath}.`,
        evidence: `Sample dependents: ${nonTestCallers.slice(0, 6).join(', ')}`,
        impactedModules: nonTestCallers,
        impactedTests: localTests,
        recommendedChecks: ['Run affected module tests and full build'],
      });
    }
  }

  // Check recent failed test/build terminal runs as confirmed failures
  const recentLogs = listTerminalLogs(project.id, 10);
  const latestFailed = recentLogs.find((l) => l.status === 'failed' && l.exitCode !== 0 && l.exitCode !== null);
  if (latestFailed && /\b(?:test|tsc|build|lint)\b/i.test(latestFailed.command)) {
    confirmedFailures.push({
      id: newId('regf'),
      certainty: 'confirmed_failure',
      severity: 'high',
      category: 'test_failure',
      filePath: '(workspace)',
      symbolName: null,
      title: `Recent verification command failed: ${latestFailed.command}`,
      description: `Latest recorded verification run exited with code ${latestFailed.exitCode}.`,
      evidence: (latestFailed.stderr || latestFailed.stdout || '').slice(0, 300),
      impactedModules: changedFiles,
      impactedTests: [latestFailed.command],
      recommendedChecks: ['Inspect failure details in Error Correlation or Terminal', 'Re-run verification after fixes'],
    });
  }

  const countsBySeverity: Record<RegressionSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const f of [...confirmedFailures, ...possibleRisks]) {
    countsBySeverity[f.severity]++;
  }

  const riskScore = Math.min(
    100,
    countsBySeverity.critical * 35 +
      countsBySeverity.high * 20 +
      countsBySeverity.medium * 10 +
      countsBySeverity.low * 4,
  );

  const report: RegressionReportRecord = {
    id: newId('regrep'),
    projectId: project.id,
    generatedAt: nowIso(),
    comparisonMode: mode,
    baseRef,
    targetRef,
    changedFiles,
    impactedModules: Array.from(impactedModuleSet),
    impactedTests: Array.from(impactedTestSet),
    confirmedFailures,
    possibleRisks,
    countsBySeverity,
    riskScore,
    summary:
      changedFiles.length === 0
        ? `No local modified files detected (${mode}); ${confirmedFailures.length} confirmed failure(s) from recent logs.`
        : `Analyzed ${changedFiles.length} changed file(s) (${mode}): ${confirmedFailures.length} confirmed failure(s), ${possibleRisks.length} possible risk(s), ${impactedModuleSet.size} impacted downstream module(s).`,
    usesExternalAiApi: false,
  };

  if (options.persist !== false) {
    saveRegressionReport(report);
  }

  return report;
}
