import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase12-ide-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import {
  findSymbolDefinition,
  findSymbolReferences,
  getFileOutline,
  searchWorkspaceSymbols,
} from '../server/codeNavigation.ts';
import {
  createProjectRecord,
  getIdeWorkspaceState,
  listBackups,
  recordIdeRecentOpen,
  resetDbForTests,
  toggleIdeFavorite,
  updateIdeOpenTabs,
} from '../server/db.ts';
import { runWorkspaceDiagnostics } from '../server/diagnostics.ts';
import {
  buildFileTree,
  copyWorkspacePath,
  moveWorkspacePath,
  readWorkspaceFile,
} from '../server/files.ts';
import {
  assertSafeSearchRegex,
  executeWorkspaceReplace,
  previewWorkspaceReplace,
  searchWorkspaceAdvanced,
} from '../server/ideSearch.ts';

test.after(() => {
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

function createSampleIdeWorkspace(name: string): { id: string; rootPath: string } {
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, name);
  fs.mkdirSync(path.join(wsDir, 'src', 'utils'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'node_modules', 'fake-pkg'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, '.hidden-meta'), { recursive: true });

  fs.writeFileSync(
    path.join(wsDir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'src/index.ts' }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(wsDir, '.env'), 'TOP_SECRET_API_KEY=supersecretvalue123', 'utf8');
  fs.writeFileSync(path.join(wsDir, '.hidden-meta', 'note.txt'), 'hidden folder file', 'utf8');
  fs.writeFileSync(
    path.join(wsDir, 'node_modules', 'fake-pkg', 'index.js'),
    'export const computeTax = () => 999;',
    'utf8',
  );
  // Fake binary file with NUL bytes
  fs.writeFileSync(path.join(wsDir, 'src', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

  fs.writeFileSync(
    path.join(wsDir, 'src', 'utils', 'tax.ts'),
    [
      'export interface TaxConfig {',
      '  rate: number;',
      '}',
      '',
      'export function computeTax(amount: number, config: TaxConfig): number {',
      '  return amount * config.rate;',
      '}',
      '',
      'export class TaxCalculator {',
      '  calculate(amount: number): number {',
      '    return computeTax(amount, { rate: 0.2 });',
      '  }',
      '}',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(wsDir, 'src', 'index.ts'),
    [
      "import { computeTax, TaxCalculator } from './utils/tax';",
      "import { missingThing } from './missing-module';",
      '',
      'export function runCheckout(subtotal: number): number {',
      '  const calc = new TaxCalculator();',
      '  return subtotal + calc.calculate(subtotal) + computeTax(subtotal, { rate: 0.1 });',
      '}',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(wsDir, 'src', 'broken.ts'),
    'export function brokenSyntax() {\n  const x = (1 + 2;\n}\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(wsDir, 'notes.txt'),
    'Plain text document without AST symbol definitions.',
    'utf8',
  );

  const project = createProjectRecord({ name, customPath: wsDir });
  return { id: project.id, rootPath: project.rootPath };
}

test('Phase 12.1: File explorer copy/move, hidden-file filter, traversal/secret blocking, and IDE state persistence', () => {
  resetDbForTests();
  const project = createSampleIdeWorkspace('explorer-ws');

  const withoutHidden = buildFileTree(project.rootPath, '', { showHidden: false, maxDepth: 2 });
  assert(!withoutHidden.some((n) => n.name === '.hidden-meta'));

  const withHidden = buildFileTree(project.rootPath, '', { showHidden: true, maxDepth: 2 });
  assert(withHidden.some((n) => n.name === '.hidden-meta'));

  // Copy and move inside workspace
  const copied = copyWorkspacePath(project.rootPath, 'src/utils/tax.ts', 'src/utils/tax.copy.ts');
  assert.equal(copied.copiedFiles, 1);
  assert(fs.existsSync(path.join(project.rootPath, 'src/utils/tax.copy.ts')));

  const moved = moveWorkspacePath(project.rootPath, 'src/utils/tax.copy.ts', 'src/tax.moved.ts');
  assert.equal(moved.to, 'src/tax.moved.ts');
  assert(!fs.existsSync(path.join(project.rootPath, 'src/utils/tax.copy.ts')));
  assert(fs.existsSync(path.join(project.rootPath, 'src/tax.moved.ts')));

  // Secret & traversal protection
  assert.throws(() => copyWorkspacePath(project.rootPath, '.env', '.env.backup'), /sensitive|secret|Access denied/i);
  assert.throws(() => readWorkspaceFile(project.rootPath, '.env'), /sensitive|secret|Access denied/i);
  assert.throws(() => moveWorkspacePath(project.rootPath, 'notes.txt', '../escape.txt'), /traversal|outside|workspace/i);

  // Favorites, recent opens, and tabs persist in SQLite
  const fav1 = toggleIdeFavorite(project.id, 'src/index.ts');
  assert.equal(fav1.favorited, true);
  assert.deepEqual(fav1.state.favorites, ['src/index.ts']);

  recordIdeRecentOpen(project.id, 'src/utils/tax.ts');
  updateIdeOpenTabs(
    project.id,
    [
      { path: 'src/index.ts', pinned: true, readOnly: false, cursorLine: 4, cursorCol: 2 },
      { path: 'src/utils/tax.ts', pinned: false, readOnly: true },
    ],
    'src/index.ts',
  );
  const persisted = getIdeWorkspaceState(project.id);
  assert.equal(persisted.activeTabPath, 'src/index.ts');
  assert.equal(persisted.openTabs.length, 2);
  assert.equal(persisted.openTabs[0]?.pinned, true);
  assert.equal(persisted.recentOpens[0]?.path, 'src/utils/tax.ts');
});

test('Phase 12.2: Project-wide search, ReDoS guard, exclusions, replace preview & backup-protected replace', () => {
  resetDbForTests();
  const project = createSampleIdeWorkspace('search-ws');

  // ReDoS protection
  assert.throws(() => assertSafeSearchRegex('(a+)+'), /ReDoS/i);
  assert.throws(
    () => searchWorkspaceAdvanced(project.id, { query: '(.*)*', isRegex: true }),
    /ReDoS/i,
  );

  // Case-sensitive + whole-word + secret/node_modules exclusion
  const searchRes = searchWorkspaceAdvanced(project.id, {
    query: 'computeTax',
    caseSensitive: true,
    wholeWord: true,
    extensions: ['.ts'],
  });
  assert(searchRes.totalMatches >= 2);
  assert(searchRes.matches.every((m) => m.path.endsWith('.ts')));
  assert(!searchRes.matches.some((m) => m.path.includes('node_modules')));
  assert(!searchRes.matches.some((m) => m.path.includes('.env')));

  // Secret terms inside .env must never surface
  const secretSearch = searchWorkspaceAdvanced(project.id, { query: 'supersecretvalue123' });
  assert.equal(secretSearch.totalMatches, 0);

  // Preview replace & execute with automatic backup
  const preview = previewWorkspaceReplace(project.id, {
    query: 'computeTax',
    replacement: 'calculateLocalTax',
    wholeWord: true,
    caseSensitive: true,
    extensions: ['.ts'],
  });
  assert(preview.filesModified.includes('src/index.ts'));
  assert(preview.totalReplacements >= 3);

  const execRes = executeWorkspaceReplace(project.id, {
    query: 'computeTax',
    replacement: 'calculateLocalTax',
    wholeWord: true,
    caseSensitive: true,
    extensions: ['.ts'],
  });
  assert(execRes.backupId);
  assert(execRes.totalReplacements >= 3);
  const updatedTax = fs.readFileSync(path.join(project.rootPath, 'src/utils/tax.ts'), 'utf8');
  assert(updatedTax.includes('function calculateLocalTax'));
  const backups = listBackups(project.id);
  assert(backups.some((b) => b.id === execRes.backupId));
});

test('Phase 12.3: Code navigation (outline, imports, symbols, go-to-def, references, honest unsupported message)', () => {
  resetDbForTests();
  const project = createSampleIdeWorkspace('nav-ws');

  const outline = getFileOutline(project.id, 'src/index.ts');
  assert.equal(outline.supported, true);
  assert(outline.symbols.some((s) => s.name === 'runCheckout' && s.kind === 'function'));
  const taxImport = outline.imports.find((i) => i.specifier === './utils/tax');
  assert.equal(taxImport?.kind, 'internal');
  assert.equal(taxImport?.resolvedPath, 'src/utils/tax.ts');

  const symSearch = searchWorkspaceSymbols(project.id, 'Tax', 20);
  assert(symSearch.some((s) => s.name === 'TaxCalculator'));
  assert(symSearch.some((s) => s.name === 'TaxConfig'));

  const def = findSymbolDefinition(project.id, 'src/index.ts', 'computeTax');
  assert.equal(def.supported, true);
  assert(def.definitions.some((d) => d.filePath === 'src/utils/tax.ts' && d.name === 'computeTax'));

  const refs = findSymbolReferences(project.id, 'src/utils/tax.ts', 'computeTax');
  assert.equal(refs.supported, true);
  assert(refs.references.some((r) => r.filePath === 'src/index.ts'));

  // Unsupported language reports honestly without fake results
  const unsupportedOutline = getFileOutline(project.id, 'notes.txt');
  assert.equal(unsupportedOutline.supported, false);
  assert(unsupportedOutline.unsupportedReason && unsupportedOutline.unsupportedReason.length > 10);

  const unsupportedDef = findSymbolDefinition(project.id, 'notes.txt', 'Plain');
  assert.equal(unsupportedDef.supported, false);
  assert(unsupportedDef.unsupportedReason?.includes('not supported'));
});

test('Phase 12.4: Workspace diagnostics catches syntax errors, broken imports, excludes secrets, zero external AI', async () => {
  resetDbForTests();
  const project = createSampleIdeWorkspace('diag-ws');

  const report = await runWorkspaceDiagnostics(project.id, { includeTypeCheck: false });
  assert.equal(report.usesExternalAiApi, false);
  assert(report.counts.error >= 1);
  assert(report.items.some((d) => d.filePath === 'src/broken.ts' && d.category === 'syntax_error'));
  assert(report.items.some((d) => d.filePath === 'src/index.ts' && d.category === 'broken_import'));
  assert(!report.items.some((d) => d.filePath.includes('.env')));
});
