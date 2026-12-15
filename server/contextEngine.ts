import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, getProjectSettings } from './db.ts';
import {
  buildOrGetWorkspaceIndex,
  isSensitiveSecretFile,
  type IndexedFileEntry,
} from './fileIndex.ts';
import { getLocalGitStatus } from './git.ts';
import type { ProjectContextOverview } from '../src/types/smartcode.ts';

const EXT_TO_LANGUAGE: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript (React)',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript (React)',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.rs': 'Rust',
  '.go': 'Go',
  '.cs': 'C#',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.cpp': 'C++',
  '.c': 'C',
  '.h': 'C/C++ Header',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.swift': 'Swift',
  '.sql': 'SQL',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.json': 'JSON',
  '.yaml': 'YAML',
  '.yml': 'YAML',
  '.toml': 'TOML',
  '.md': 'Markdown',
  '.sh': 'Shell',
  '.ps1': 'PowerShell',
};

const FRAMEWORK_SIGNATURES: Array<{ dep: string; label: string }> = [
  { dep: 'react', label: 'React' },
  { dep: 'next', label: 'Next.js' },
  { dep: 'vue', label: 'Vue' },
  { dep: 'svelte', label: 'Svelte' },
  { dep: '@angular/core', label: 'Angular' },
  { dep: 'vite', label: 'Vite' },
  { dep: 'express', label: 'Express' },
  { dep: 'fastify', label: 'Fastify' },
  { dep: '@nestjs/core', label: 'NestJS' },
  { dep: 'electron', label: 'Electron' },
  { dep: 'tailwindcss', label: 'Tailwind CSS' },
  { dep: 'typescript', label: 'TypeScript' },
  { dep: 'prisma', label: 'Prisma' },
  { dep: 'drizzle-orm', label: 'Drizzle ORM' },
  { dep: 'vitest', label: 'Vitest' },
  { dep: 'jest', label: 'Jest' },
  { dep: 'playwright', label: 'Playwright' },
  { dep: 'vscode', label: 'VS Code Extension API' },
  { dep: '@types/vscode', label: 'VS Code Extension API' },
];

const ENTRY_POINT_PATTERNS = [
  /^(?:src\/)?(?:index|main|app|server|cli|extension)\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|cs)$/i,
  /^electron\/main\.(?:ts|js|cjs)$/i,
  /^program\.cs$/i,
  /^cmd\/[^/]+\/main\.go$/i,
];

const CONFIG_FILE_NAMES = new Set([
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'vite.config.js',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  'tailwind.config.js',
  'tailwind.config.ts',
  'eslint.config.js',
  'eslint.config.mjs',
  '.eslintrc.json',
  'electron-builder.yml',
  'dockerfile',
  'docker-compose.yml',
  'pyproject.toml',
  'cargo.toml',
  'go.mod',
  'pom.xml',
  'makefile',
  '.gitignore',
]);

function isTestFile(relPath: string): boolean {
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

function scoreImportantFile(entry: IndexedFileEntry): { score: number; reason: string } | null {
  if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) return null;
  const lower = entry.path.toLowerCase();
  const base = entry.name.toLowerCase();

  if (base === 'readme.md') return { score: 95, reason: 'Project documentation' };
  if (base === 'package.json' || base === 'pyproject.toml' || base === 'cargo.toml' || base === 'go.mod') {
    return { score: 90, reason: 'Package & dependency manifest' };
  }
  if (ENTRY_POINT_PATTERNS.some((rx) => rx.test(entry.path))) {
    return { score: 85, reason: 'Application entry point' };
  }
  if (CONFIG_FILE_NAMES.has(base)) {
    return { score: 70, reason: 'Project configuration' };
  }
  if (isTestFile(entry.path)) {
    return { score: 65, reason: 'Automated test suite' };
  }
  if (
    (lower.startsWith('src/') || lower.startsWith('server/') || lower.startsWith('lib/')) &&
    ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.go', '.rs', '.cs'].includes(entry.ext)
  ) {
    return { score: 60, reason: 'Core source module' };
  }
  return null;
}

/**
 * Analyzes a local workspace without reading `.env*` files or private keys and without loading
 * every file into memory. Produces a structured overview that guides both users and targeted AI context.
 */
export function analyzeProjectContext(
  projectId: string,
  opts?: { forceRefresh?: boolean },
): ProjectContextOverview {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  const settings = getProjectSettings(projectId);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
    forceRefresh: opts?.forceRefresh ?? false,
  });

  const langCounts = new Map<string, number>();
  const manifests: ProjectContextOverview['manifests'] = [];
  const dependenciesSet = new Set<string>();
  const devDependenciesSet = new Set<string>();
  const frameworksSet = new Set<string>();
  const packageManagersSet = new Set<string>();
  const entryPoints: string[] = [];
  const configFiles: string[] = [];
  const testFiles: string[] = [];
  const importantCandidates: Array<{ path: string; reason: string; size: number; score: number }> = [];

  for (const entry of index.files.values()) {
    // Strictly never inspect sensitive secret files
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) {
      continue;
    }

    const lang = EXT_TO_LANGUAGE[entry.ext];
    if (lang) {
      langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
    }

    const base = entry.name.toLowerCase();
    if (base === 'package-lock.json') packageManagersSet.add('npm');
    if (base === 'pnpm-lock.yaml') packageManagersSet.add('pnpm');
    if (base === 'yarn.lock') packageManagersSet.add('yarn');
    if (base === 'bun.lockb' || base === 'bun.lock') packageManagersSet.add('bun');
    if (base === 'cargo.toml') packageManagersSet.add('cargo');
    if (base === 'pyproject.toml' || base === 'requirements.txt') packageManagersSet.add('pip/python');
    if (base === 'go.mod') packageManagersSet.add('go modules');

    if (ENTRY_POINT_PATTERNS.some((rx) => rx.test(entry.path)) && entryPoints.length < 12) {
      entryPoints.push(entry.path);
    }
    if (CONFIG_FILE_NAMES.has(base) && configFiles.length < 20) {
      configFiles.push(entry.path);
    }
    if (isTestFile(entry.path) && testFiles.length < 25) {
      testFiles.push(entry.path);
    }

    // Parse manifest metadata safely (only root or first-level package.json / pyproject.toml / go.mod / Cargo.toml)
    const depth = entry.path.split('/').length;
    if (base === 'package.json' && depth <= 2) {
      packageManagersSet.add('npm');
      try {
        const raw = fs.readFileSync(path.join(index.workspaceRoot, entry.path), 'utf8');
        const pkg = JSON.parse(raw) as Record<string, unknown>;
        const scriptsObj = (pkg['scripts'] as Record<string, string> | undefined) || {};
        manifests.push({
          path: entry.path,
          name: typeof pkg['name'] === 'string' ? pkg['name'] : undefined,
          version: typeof pkg['version'] === 'string' ? pkg['version'] : undefined,
          scripts: Object.keys(scriptsObj).slice(0, 15),
        });

        const deps = (pkg['dependencies'] as Record<string, string> | undefined) || {};
        const devDeps = (pkg['devDependencies'] as Record<string, string> | undefined) || {};
        for (const d of Object.keys(deps)) dependenciesSet.add(d);
        for (const d of Object.keys(devDeps)) devDependenciesSet.add(d);

        if (typeof pkg['main'] === 'string' && !entryPoints.includes(pkg['main'])) {
          entryPoints.push(pkg['main']);
        }
      } catch {
        // ignore malformed package.json
      }
    } else if ((base === 'pyproject.toml' || base === 'cargo.toml' || base === 'go.mod') && depth <= 2) {
      manifests.push({
        path: entry.path,
        scripts: [],
      });
    }

    const importance = scoreImportantFile(entry);
    if (importance) {
      importantCandidates.push({
        path: entry.path,
        reason: importance.reason,
        size: entry.size,
        score: importance.score,
      });
    }
  }

  const allDeps = new Set([...dependenciesSet, ...devDependenciesSet]);
  for (const sig of FRAMEWORK_SIGNATURES) {
    if (allDeps.has(sig.dep)) {
      frameworksSet.add(sig.label);
    }
  }
  if (langCounts.has('TypeScript') || langCounts.has('TypeScript (React)')) {
    frameworksSet.add('TypeScript');
  }
  if (manifests.some((m) => m.scripts.some((s) => s.includes('test')))) {
    // Keep test signal clean
  }
  if (frameworksSet.size === 0 && manifests.some((m) => m.path.endsWith('package.json'))) {
    frameworksSet.add('Node.js');
  }

  const totalLangFiles = Array.from(langCounts.values()).reduce((acc, n) => acc + n, 0) || 1;
  const languages = Array.from(langCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([language, fileCount]) => ({
      language,
      fileCount,
      percentage: Math.round((fileCount / totalLangFiles) * 100),
    }));

  const importantFiles = importantCandidates
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 18)
    .map(({ path: p, reason, size }) => ({ path: p, reason, size }));

  let gitSummary: ProjectContextOverview['gitSummary'] = {
    isGitRepo: false,
    branch: null,
    changedFilesCount: 0,
    latestCommit: null,
  };
  try {
    const git = getLocalGitStatus(project.rootPath);
    gitSummary = {
      isGitRepo: git.isGitRepo,
      branch: git.branch,
      changedFilesCount: git.changedFiles.length,
      latestCommit: git.commits[0] ? `${git.commits[0].hash} ${git.commits[0].message}` : null,
    };
  } catch {
    // git optional
  }

  const frameworks = Array.from(frameworksSet);
  const dependencies = Array.from(dependenciesSet).sort().slice(0, 40);
  const devDependencies = Array.from(devDependenciesSet).sort().slice(0, 40);
  const packageManagers = Array.from(packageManagersSet);

  const summaryLines = [
    `Workspace: ${project.name} (${index.totalFiles} indexed files${index.truncated ? '+' : ''})`,
    languages.length
      ? `Languages: ${languages.slice(0, 4).map((l) => `${l.language} (${l.percentage}%)`).join(', ')}`
      : 'Languages: General files',
    frameworks.length ? `Frameworks/Tooling: ${frameworks.join(', ')}` : '',
    entryPoints.length ? `Entry Points: ${entryPoints.slice(0, 5).join(', ')}` : '',
    testFiles.length ? `Test Files (${testFiles.length}): ${testFiles.slice(0, 5).join(', ')}` : 'Test Files: none detected',
    gitSummary.isGitRepo
      ? `Git: branch "${gitSummary.branch || 'HEAD'}", ${gitSummary.changedFilesCount} pending change(s)`
      : 'Git: not initialized',
    index.excludedSecretFilesCount > 0
      ? `Security: ${index.excludedSecretFilesCount} sensitive file(s) (.env / private keys) excluded from AI context.`
      : 'Security: .env and private key files automatically excluded from AI context.',
  ].filter(Boolean);

  return {
    projectId: project.id,
    projectName: project.name,
    rootPath: project.rootPath,
    generatedAt: new Date().toISOString(),
    totalIndexedFiles: index.totalFiles,
    truncatedIndex: index.truncated,
    languages,
    frameworks,
    packageManagers,
    manifests,
    dependencies,
    devDependencies,
    entryPoints,
    configFiles,
    testFiles,
    importantFiles,
    excludedSecretFilesCount: index.excludedSecretFilesCount,
    gitSummary,
    summaryText: summaryLines.join('\n'),
  };
}
