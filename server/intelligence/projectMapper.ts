import fs from 'node:fs';
import path from 'node:path';
import { analyzeCodebaseIntelligence } from '../ai/codebaseIntelligence.ts';
import {
  getProjectById,
  newId,
  nowIso,
  saveProjectAnalysisReport,
} from '../db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from '../fileIndex.ts';
import { detectProjectVerificationWorkflows } from '../testAutomation.ts';
import type {
  OrphanedFileInfo,
  ProjectConfigFileInfo,
  ProjectMapReport,
} from '../../src/types/smartcode.ts';

const CODE_EXTS = new Set([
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
  '.rs',
  '.java',
  '.cs',
]);

function classifyConfigFile(relPath: string): ProjectConfigFileInfo['kind'] | null {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  if (base === 'package.json' || base === 'pyproject.toml' || base === 'requirements.txt' || base === 'go.mod' || base === 'cargo.toml') {
    return 'package_manifest';
  }
  if (base.startsWith('tsconfig') && base.endsWith('.json')) return 'tsconfig';
  if (/^(?:vite|webpack|rollup|esbuild|next|tailwind|postcss|electron-builder)\.(?:config|yml|yaml|ts|js|mjs|cjs)/.test(base) || base === 'electron-builder.yml') {
    return 'bundler';
  }
  if (/^(?:\.eslintrc|eslint\.config|\.prettierrc|prettier\.config)/.test(base)) return 'linter';
  if (lower.startsWith('.github/workflows/') && (lower.endsWith('.yml') || lower.endsWith('.yaml'))) {
    return 'ci_workflow';
  }
  if (base === 'dockerfile' || base.startsWith('docker-compose')) return 'container';
  return null;
}

function isNonOrphanCandidate(relPath: string, entryPoints: Set<string>, referencedFiles: Set<string>): boolean {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  if (entryPoints.has(relPath) || referencedFiles.has(relPath)) return true;
  if (classifyConfigFile(relPath) !== null) return true;
  if (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/') ||
    lower.endsWith('_test.go') ||
    lower.endsWith('_test.py') ||
    lower.endsWith('.d.ts') ||
    lower.startsWith('scripts/') ||
    lower.startsWith('electron/') ||
    lower.startsWith('vscode-extension/')
  ) {
    return true;
  }
  if (base === 'index.html' || base === 'index.ts' || base === 'index.tsx' || base === 'main.tsx' || base === 'main.ts' || base === 'server.ts') {
    return true;
  }
  return false;
}

function collectManifestAndHtmlReferences(workspaceRoot: string, indexedPaths: Set<string>): Set<string> {
  const refs = new Set<string>();

  // Read package.json entry/script references
  const pkgPath = path.join(workspaceRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        main?: string;
        module?: string;
        bin?: string | Record<string, string>;
        scripts?: Record<string, string>;
      };
      const candidates: string[] = [];
      if (typeof pkg.main === 'string') candidates.push(pkg.main);
      if (typeof pkg.module === 'string') candidates.push(pkg.module);
      if (typeof pkg.bin === 'string') candidates.push(pkg.bin);
      if (pkg.bin && typeof pkg.bin === 'object') {
        candidates.push(...Object.values(pkg.bin));
      }
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        for (const cmd of Object.values(pkg.scripts)) {
          const matches = cmd.match(/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go)/g) || [];
          candidates.push(...matches);
        }
      }
      for (const raw of candidates) {
        const clean = raw.replace(/\\/g, '/').replace(/^\.\//, '');
        if (indexedPaths.has(clean)) refs.add(clean);
      }
    } catch {
      // ignore malformed package.json
    }
  }

  // Check index.html <script src="..."> / <link href="...">
  const htmlPath = path.join(workspaceRoot, 'index.html');
  if (fs.existsSync(htmlPath)) {
    try {
      const html = fs.readFileSync(htmlPath, 'utf8');
      const matches = html.matchAll(/(?:src|href)=["']([^"']+)["']/g);
      for (const m of matches) {
        const clean = m[1]!.replace(/^\.\//, '').replace(/^\//, '');
        if (indexedPaths.has(clean)) refs.add(clean);
      }
    } catch {
      // ignore
    }
  }

  return refs;
}

export async function runProjectMappingEngine(options: {
  projectId: string;
  forceRefresh?: boolean;
  persist?: boolean;
}): Promise<ProjectMapReport> {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    forceRefresh: Boolean(options.forceRefresh),
  });
  const baseReport = await analyzeCodebaseIntelligence(options.projectId, {
    forceRefresh: Boolean(options.forceRefresh),
    syncKnowledgeGraph: true,
  });
  const testWorkflows = detectProjectVerificationWorkflows(options.projectId);

  const indexEntries = Array.from(index.files.values());
  const indexedPaths = new Set<string>(indexEntries.map((f) => f.path));
  const entryPointSet = new Set(baseReport.entryPoints);
  const configFiles: ProjectConfigFileInfo[] = [];

  const referencedFiles = collectManifestAndHtmlReferences(project.rootPath, indexedPaths);
  for (const edge of baseReport.dependencies) {
    if (edge.kind === 'internal' && edge.resolvedFile) {
      referencedFiles.add(edge.resolvedFile);
    }
  }

  const orphanedFiles: OrphanedFileInfo[] = [];
  let skippedSecretFiles = 0;
  let analyzedCodeFiles = 0;

  for (const file of indexEntries) {
    if (file.excludedFromAi || isSensitiveSecretFile(file.path)) {
      skippedSecretFiles++;
      continue;
    }
    const cfgKind = classifyConfigFile(file.path);
    if (cfgKind) {
      configFiles.push({ path: file.path, kind: cfgKind });
    }
    if (CODE_EXTS.has(file.ext)) {
      analyzedCodeFiles++;
      if (!isNonOrphanCandidate(file.path, entryPointSet, referencedFiles)) {
        orphanedFiles.push({
          path: file.path,
          extension: file.ext,
          sizeBytes: file.size,
          reason: 'No incoming internal imports, manifest/HTML entry references, or test classification detected.',
        });
      }
    }
  }

  const report: ProjectMapReport = {
    id: newId('pmap'),
    projectId: options.projectId,
    generatedAt: nowIso(),
    workspaceRoot: project.rootPath,
    incrementalMeta: {
      totalIndexedFiles: index.totalFiles,
      analyzedCodeFiles,
      cacheHits: baseReport.incrementalCacheHits,
      cacheMisses: Math.max(0, analyzedCodeFiles - baseReport.incrementalCacheHits),
      skippedSecretFiles,
      truncated: index.truncated,
    },
    languages: baseReport.languages,
    frameworks: baseReport.frameworks,
    entryPoints: baseReport.entryPoints,
    configFiles,
    testWorkflows,
    orphanedFiles,
    symbols: baseReport.symbols,
    apiRoutes: baseReport.apiRoutes,
    databaseModels: baseReport.databaseModels,
    databaseRelations: baseReport.databaseRelations || [],
    dependencies: baseReport.dependencies,
    circularDependencies: baseReport.circularDependencies,
    architecturalProblems: baseReport.architecturalProblems,
    duplicateBlocks: baseReport.duplicateBlocks || [],
    architectureSummary: baseReport.architectureSummary,
    knowledgeGraphSynced: baseReport.knowledgeGraphSynced,
    usesExternalAiApi: false,
  };

  if (options.persist !== false) {
    saveProjectAnalysisReport(report);
  }

  return report;
}
