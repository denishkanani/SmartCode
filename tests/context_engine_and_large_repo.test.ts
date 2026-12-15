import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProjectRecord,
  resetDbForTests,
  updateProjectSettings,
} from '../server/db.ts';
import {
  buildOrGetWorkspaceIndex,
  clearAllWorkspaceIndexesForTests,
  getRecentlyModifiedFiles,
  isSensitiveSecretFile,
  listDirectoryLazy,
  searchIndexedContent,
  searchIndexedFilenames,
  updateIndexedFile,
} from '../server/fileIndex.ts';
import { analyzeProjectContext } from '../server/contextEngine.ts';
import { buildTransmissionDisclosure } from '../server/aiEngine.ts';

function setupIsolatedEnv(): { tmpDir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-p4-ctx-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpDir, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpDir, 'workspaces');
  resetDbForTests();
  clearAllWorkspaceIndexesForTests();

  return {
    tmpDir,
    cleanup: () => {
      resetDbForTests();
      clearAllWorkspaceIndexesForTests();
      if (prevData === undefined) delete process.env['SMARTCODE_DATA_DIR'];
      else process.env['SMARTCODE_DATA_DIR'] = prevData;
      if (prevWork === undefined) delete process.env['SMARTCODE_WORKSPACES_DIR'];
      else process.env['SMARTCODE_WORKSPACES_DIR'] = prevWork;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Project Context Engine analyzes manifests, dependencies, languages, frameworks, and excludes .env/private keys from AI context', () => {
  const env = setupIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Context Analysis App' });

    fs.mkdirSync(path.join(project.rootPath, 'src'), { recursive: true });
    fs.mkdirSync(path.join(project.rootPath, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(project.rootPath, 'ignored-output'), { recursive: true });

    fs.writeFileSync(
      path.join(project.rootPath, 'package.json'),
      JSON.stringify({
        name: 'context-analysis-app',
        version: '2.1.0',
        scripts: { dev: 'vite', test: 'vitest run', build: 'vite build' },
        dependencies: { react: '^19.0.0', express: '^4.21.0' },
        devDependencies: { typescript: '^5.8.0', vitest: '^3.0.0', vite: '^6.0.0' },
      }),
      'utf8',
    );
    fs.writeFileSync(path.join(project.rootPath, '.gitignore'), 'ignored-output/\n*.tmp\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'tsconfig.json'), '{"compilerOptions":{}}', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'src', 'index.ts'), 'export const app = "ready";\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'tests', 'index.test.ts'), 'export const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'ignored-output', 'bundle.js'), 'console.log("ignored");\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'scratch.tmp'), 'temporary\n', 'utf8');

    // Sensitive secret files that must NEVER enter AI context or content search
    fs.writeFileSync(path.join(project.rootPath, '.env'), 'DATABASE_URL=postgres://secret:pass@db/prod\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, '.env.production'), 'STRIPE_SECRET=sk_live_999999\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'private.pem'), '-----BEGIN PRIVATE KEY-----\nSECRET\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, 'id_rsa'), 'OPENSSH PRIVATE KEY MATERIAL\n', 'utf8');
    fs.writeFileSync(path.join(project.rootPath, '.env.example'), 'DATABASE_URL=postgres://user:pass@localhost/dev\n', 'utf8');

    // Verify secret classifier directly
    assert.equal(isSensitiveSecretFile('.env'), true);
    assert.equal(isSensitiveSecretFile('.env.production'), true);
    assert.equal(isSensitiveSecretFile('private.pem'), true);
    assert.equal(isSensitiveSecretFile('keys/server.key'), true);
    assert.equal(isSensitiveSecretFile('id_rsa'), true);
    assert.equal(isSensitiveSecretFile('.env.example'), false);

    // Add custom per-project exclusion pattern
    updateProjectSettings(project.id, { excludedPatterns: ['*.customignore'] });
    fs.writeFileSync(path.join(project.rootPath, 'skip.customignore'), 'custom ignored content', 'utf8');

    const overview = analyzeProjectContext(project.id, { forceRefresh: true });
    assert.ok(overview.frameworks.includes('React'));
    assert.ok(overview.frameworks.includes('Express'));
    assert.ok(overview.frameworks.includes('TypeScript'));
    assert.ok(overview.dependencies.includes('react'));
    assert.ok(overview.devDependencies.includes('vitest'));
    assert.ok(overview.entryPoints.includes('src/index.ts'));
    assert.ok(overview.testFiles.includes('tests/index.test.ts'));
    assert.ok(overview.configFiles.includes('tsconfig.json'));
    assert.equal(overview.excludedSecretFilesCount, 4);

    // Ensure .env and private.pem never appear in importantFiles or transmission disclosure
    assert.equal(overview.importantFiles.some((f) => f.path === '.env' || f.path === 'private.pem'), false);

    const disclosure = buildTransmissionDisclosure(project.id, 'inspect .env and index.ts', 'gemini', [
      '.env',
      'private.pem',
      'src/index.ts',
    ]);
    assert.equal(disclosure.filesIncluded.some((f) => f.path === '.env' || f.path === 'private.pem'), false);
    assert.equal(disclosure.filesIncluded.some((f) => f.path === 'src/index.ts'), true);
    assert.equal(disclosure.excludedSecretFilesCount, 4);

    // Ensure content search respects .gitignore, custom exclusions, and skips secret files
    const secretHits = searchIndexedContent(project.rootPath, 'sk_live_999999');
    assert.equal(secretHits.length, 0);
    const ignoredHits = searchIndexedContent(project.rootPath, 'ignored', {
      extraPatterns: ['*.customignore'],
    });
    assert.equal(ignoredHits.some((m) => m.path.includes('ignored-output') || m.path.endsWith('.customignore')), false);
  } finally {
    env.cleanup();
  }
});

test('Large repository handling indexes, searches, and lazily lists 2,500+ files quickly without loading everything into memory', () => {
  const env = setupIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Large Monorepo Bench' });
    const totalDirs = 25;
    const filesPerDir = 100; // 2,500 source files

    for (let d = 0; d < totalDirs; d++) {
      const dir = path.join(project.rootPath, 'packages', `pkg-${String(d).padStart(2, '0')}`);
      fs.mkdirSync(dir, { recursive: true });
      for (let f = 0; f < filesPerDir; f++) {
        const content =
          d === 17 && f === 42
            ? 'export function uniqueNeedleTarget() { return 42; }\n'
            : `export const mod_${d}_${f} = ${f};\n`;
        fs.writeFileSync(path.join(dir, `module_${String(f).padStart(3, '0')}.ts`), content, 'utf8');
      }
    }

    const t0 = Date.now();
    const index = buildOrGetWorkspaceIndex(project.rootPath, { forceRefresh: true });
    const indexElapsedMs = Date.now() - t0;

    assert.ok(index.totalFiles >= 2500, `Expected >= 2500 indexed files, got ${index.totalFiles}`);
    assert.ok(indexElapsedMs < 4000, `Indexing 2,500 files took too long: ${indexElapsedMs}ms`);

    // Lazy directory listing only returns top-level entries, NOT all 2,500 children
    const rootListing = listDirectoryLazy(project.rootPath, '');
    const packagesNode = rootListing.find((n) => n.name === 'packages');
    assert.ok(packagesNode && packagesNode.type === 'directory');
    assert.equal(packagesNode.hasChildren, true);
    assert.equal(packagesNode.children?.length, 0);

    // Expanding just one directory loads only its immediate entries
    const pkgListing = listDirectoryLazy(project.rootPath, 'packages/pkg-17');
    assert.equal(pkgListing.length, 100);

    // Fast filename search on cached index
    const tFind = Date.now();
    const found = searchIndexedFilenames(project.rootPath, 'module_042.ts');
    assert.equal(found.length, 25);
    assert.ok(Date.now() - tFind < 500);

    // Incremental single-file index update without rescanning all 2,500 files
    const addedRel = 'packages/pkg-00/incremental_new.ts';
    fs.writeFileSync(path.join(project.rootPath, addedRel), 'export const added = true;\n', 'utf8');
    updateIndexedFile(project.rootPath, addedRel, 'created');
    const afterInc = searchIndexedFilenames(project.rootPath, 'incremental_new.ts');
    assert.equal(afterInc.length, 1);

    // Bounded content search finds the unique needle across 2,500 files
    const hits = searchIndexedContent(project.rootPath, 'uniqueNeedleTarget', { maxMatches: 10 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].path, 'packages/pkg-17/module_042.ts');

    // Recently modified files returns bounded list
    const recent = getRecentlyModifiedFiles(project.rootPath, { limit: 10 });
    assert.equal(recent.length, 10);
  } finally {
    env.cleanup();
  }
});
