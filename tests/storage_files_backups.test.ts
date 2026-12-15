import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProjectRecord,
  getDataDir,
  getDb,
  getProjectMemory,
  listBackups,
  resetDbForTests,
  updateProjectMemory,
} from '../server/db';
import {
  buildFileTree,
  computeLineDiff,
  readWorkspaceFile,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from '../server/files';
import {
  createBackupSnapshot,
  diffBackupFileAgainstWorkspace,
  restoreFileFromBackup,
} from '../server/backups';
import { retrieveProjectContext } from '../server/memory';

test('SQLite project memory, clean workspace separation, file management, and backup restoration work end-to-end', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-int-'));
  const prevDataDir = process.env['SMARTCODE_DATA_DIR'];
  const prevWorkspacesDir = process.env['SMARTCODE_WORKSPACES_DIR'];

  try {
    process.env['SMARTCODE_DATA_DIR'] = path.join(sandbox, 'appdata');
    process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(sandbox, 'workspaces');
    resetDbForTests();
    getDb();

    const project = createProjectRecord({
      name: 'Order Ledger',
      description: 'Order tracking engine',
      techStack: ['TypeScript', 'SQLite'],
      requirements: ['Preserve immutable audit trail', 'Support fast tax lookup'],
    });

    // Ensure internal SmartCode DB is NOT inside project workspace
    assert.ok(!getDataDir().startsWith(project.rootPath));
    assert.equal(fs.existsSync(path.join(project.rootPath, 'smartcode.sqlite')), false);

    // Write a workspace file and verify file tree + search
    writeWorkspaceFile(project.rootPath, 'src/ledger.mjs', 'export const TAX_RATE = 0.08;\n');
    const tree = buildFileTree(project.rootPath);
    assert.ok(tree.some((node) => node.name === 'src' && node.type === 'directory'));

    const matches = searchWorkspaceFiles(project.rootPath, 'TAX_RATE');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].path, 'src/ledger.mjs');

    // Capture backup, modify file, verify diff, then restore original file
    const snapshot = createBackupSnapshot(project.id, 'Before tax update', 'before_change');
    assert.ok(listBackups(project.id).length >= 1);

    writeWorkspaceFile(project.rootPath, 'src/ledger.mjs', 'export const TAX_RATE = 0.12;\n');
    const diffRes = diffBackupFileAgainstWorkspace(snapshot.id, 'src/ledger.mjs');
    assert.ok(diffRes.diff.some((line) => line.type === 'removed' && line.content.includes('0.08')));
    assert.ok(diffRes.diff.some((line) => line.type === 'added' && line.content.includes('0.12')));

    restoreFileFromBackup(snapshot.id, 'src/ledger.mjs');
    const restored = readWorkspaceFile(project.rootPath, 'src/ledger.mjs');
    assert.equal(restored.content, 'export const TAX_RATE = 0.08;\n');

    // Update and retrieve relevant project memory context
    updateProjectMemory(project.id, {
      architecture: 'Domain ledger separated from persistence adapters.',
    });
    const mem = getProjectMemory(project.id);
    assert.ok(mem?.architecture.includes('Domain ledger'));

    const ctx = retrieveProjectContext(project.id, 'ledger tax');
    assert.ok(ctx.matchedFiles.includes('src/ledger.mjs'));
    assert.ok(ctx.assembledPromptContext.includes('Order Ledger'));
    assert.ok(ctx.estimatedTokens > 0);
  } finally {
    resetDbForTests();
    if (prevDataDir === undefined) delete process.env['SMARTCODE_DATA_DIR'];
    else process.env['SMARTCODE_DATA_DIR'] = prevDataDir;
    if (prevWorkspacesDir === undefined) delete process.env['SMARTCODE_WORKSPACES_DIR'];
    else process.env['SMARTCODE_WORKSPACES_DIR'] = prevWorkspacesDir;
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('computeLineDiff accurately marks context, removed, and added lines', () => {
  const diff = computeLineDiff('a\nb\nc', 'a\nx\nc\nd');
  assert.ok(diff.some((d) => d.type === 'removed' && d.content === 'b'));
  assert.ok(diff.some((d) => d.type === 'added' && d.content === 'x'));
  assert.ok(diff.some((d) => d.type === 'added' && d.content === 'd'));
});
