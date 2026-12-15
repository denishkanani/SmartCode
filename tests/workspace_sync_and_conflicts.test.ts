import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import {
  assertBackupBelongsToProject,
  assertSessionBelongsToProject,
  assertStagedChangeBelongsToProject,
  assertTaskBelongsToProject,
  createAiSession,
  createProjectRecord,
  createTask,
  getProjectMemory,
  getProjectSettings,
  listFileChangeHistory,
  listStagedChanges,
  resetDbForTests,
  updateExecutionPolicy,
  updateProjectMemory,
  updateProjectSettings,
} from '../server/db.ts';
import { createBackupSnapshot } from '../server/backups.ts';
import { clearAllWorkspaceIndexesForTests } from '../server/fileIndex.ts';
import {
  compareWorkspaceFiles,
  FileConflictError,
  readWorkspaceFile,
  writeWorkspaceFile,
} from '../server/files.ts';
import {
  attachVSCodeWebSocketBridge,
  resetVSCodeBridgeForTests,
} from '../server/vscodeBridge.ts';
import {
  broadcastWorkspaceFileChange,
  initializeWorkspaceSyncBridge,
} from '../server/workspaceSync.ts';
import { applyStagedChange, runAutonomousCodingTurn } from '../server/aiEngine.ts';

function setupIsolatedEnv(): { tmpDir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-p4-sync-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpDir, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpDir, 'workspaces');
  resetDbForTests();
  clearAllWorkspaceIndexesForTests();
  resetVSCodeBridgeForTests();

  return {
    tmpDir,
    cleanup: () => {
      resetVSCodeBridgeForTests();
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

test('File conflict detection prevents overwriting newer external/VS Code edits without explicit approval', () => {
  const env = setupIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Conflict Guard Project' });
    writeWorkspaceFile(project.rootPath, 'src/math.mjs', 'export const version = 1;\n');

    // SmartCode opens file and records expected SHA-256 hash
    const opened = readWorkspaceFile(project.rootPath, 'src/math.mjs');
    assert.ok(opened.hash.length === 64);

    // Simulate external VS Code modification on disk
    fs.writeFileSync(
      path.join(project.rootPath, 'src/math.mjs'),
      'export const version = 2; // edited in VS Code\n',
      'utf8',
    );

    // Saving stale buffer with expectedHash must throw FileConflictError (409)
    let conflictErr: FileConflictError | null = null;
    try {
      writeWorkspaceFile(project.rootPath, 'src/math.mjs', 'export const version = 99;\n', {
        expectedHash: opened.hash,
        forceOverwrite: false,
      });
    } catch (err) {
      if (err instanceof FileConflictError) conflictErr = err;
    }

    assert.ok(conflictErr, 'Expected FileConflictError on stale write');
    assert.equal(conflictErr.statusCode, 409);
    assert.ok(conflictErr.conflict.diskContent.includes('edited in VS Code'));
    assert.ok(conflictErr.conflict.diff.some((d) => d.type === 'added' || d.type === 'removed'));

    // Disk file must remain untouched by the rejected write
    assert.ok(
      fs.readFileSync(path.join(project.rootPath, 'src/math.mjs'), 'utf8').includes('edited in VS Code'),
    );

    // Explicit forceOverwrite succeeds when user approves
    const overwritten = writeWorkspaceFile(
      project.rootPath,
      'src/math.mjs',
      'export const version = 99;\n',
      { expectedHash: opened.hash, forceOverwrite: true },
    );
    assert.equal(overwritten.path, 'src/math.mjs');
    assert.ok(
      fs.readFileSync(path.join(project.rootPath, 'src/math.mjs'), 'utf8').includes('version = 99'),
    );

    // File-vs-file comparison works cleanly
    writeWorkspaceFile(project.rootPath, 'src/other.mjs', 'export const version = 100;\n');
    const cmp = compareWorkspaceFiles(project.rootPath, 'src/math.mjs', 'src/other.mjs');
    assert.equal(cmp.identical, false);
    assert.ok(cmp.diff.some((d) => d.type === 'added' && d.content.includes('100')));
  } finally {
    env.cleanup();
  }
});

test('Bidirectional file sync pushes SmartCode edits to VS Code and records VS Code edits in SQLite history', async () => {
  const env = setupIsolatedEnv();
  const server = http.createServer();
  try {
    const project = createProjectRecord({ name: 'Sync Workspace' });
    initializeWorkspaceSyncBridge();
    const token = 'phase4-sync-bridge-token-1234567890abcdef';
    attachVSCodeWebSocketBridge(server, { getExpectedToken: () => token });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    const receivedFromServer: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/vscode`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'register',
            workspaceName: project.name,
            workspacePath: project.rootPath,
            workspaceFolders: [{ name: project.name, path: project.rootPath }],
          }),
        );
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        receivedFromServer.push(msg);
        if (msg['type'] === 'registered') resolve();
      });
      ws.on('error', reject);
    });

    // Direction 1: SmartCode writes file -> pushes `sync_file_changed` to VS Code & logs history
    const written = writeWorkspaceFile(project.rootPath, 'src/synced.mjs', 'export const synced = true;\n');
    broadcastWorkspaceFileChange({
      projectId: project.id,
      path: written.path,
      eventType: 'created',
      source: 'smartcode',
      contentHash: written.hash,
      sizeBytes: written.size,
    });

    await new Promise((r) => setTimeout(r, 80));
    const syncPush = receivedFromServer.find((m) => m['type'] === 'sync_file_changed');
    assert.ok(syncPush, 'Expected SmartCode to push sync_file_changed to connected VS Code');
    assert.equal(syncPush['path'], 'src/synced.mjs');
    assert.equal(syncPush['source'], 'smartcode');

    // Direction 2: VS Code notifies file modification & rename -> SmartCode records in history
    fs.writeFileSync(path.join(project.rootPath, 'src/from-vscode.mjs'), 'export const v = 1;\n', 'utf8');
    ws.send(
      JSON.stringify({
        type: 'file_changed',
        event: 'modified',
        file: 'src/from-vscode.mjs',
        workspacePath: project.rootPath,
      }),
    );
    ws.send(
      JSON.stringify({
        type: 'file_changed',
        event: 'renamed',
        file: 'src/from-vscode-renamed.mjs',
        previousFile: 'src/from-vscode.mjs',
        workspacePath: project.rootPath,
      }),
    );

    await new Promise((r) => setTimeout(r, 100));
    const history = listFileChangeHistory(project.id);
    assert.ok(history.some((h) => h.path === 'src/synced.mjs' && h.source === 'smartcode'));
    assert.ok(history.some((h) => h.path === 'src/from-vscode.mjs' && h.source === 'vscode'));
    assert.ok(
      history.some(
        (h) =>
          h.path === 'src/from-vscode-renamed.mjs' &&
          h.previousPath === 'src/from-vscode.mjs' &&
          h.eventType === 'renamed',
      ),
    );

    ws.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    env.cleanup();
  }
});

test('AI-to-VS-Code inspect-before-accept stages proposed edits with diff and applies only upon acceptance', async () => {
  const env = setupIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Staged Review Workspace' });
    writeWorkspaceFile(project.rootPath, 'src/greet.mjs', 'export const greet = () => "hi";\n');
    updateExecutionPolicy({
      executionMode: 'cloud_ai',
      cloudAiAuthorized: true,
      authorizedProvider: 'gemini',
    });

    const outcome = await runAutonomousCodingTurn({
      projectId: project.id,
      sessionId: project.activeSessionId!,
      prompt: 'Improve greet helper to accept a name parameter',
      provider: 'gemini',
      applyChanges: true,
      stageChanges: true,
      runVerification: false,
      plannerOverride: async () => ({
        analysis: 'Proposed parameterized greet function.',
        architectureNotes: 'Pure helper update.',
        tasks: [
          {
            title: 'Update greet helper',
            description: 'Add name parameter',
            priority: 'medium',
          },
        ],
        fileOperations: [
          {
            action: 'write',
            path: 'src/greet.mjs',
            content: 'export const greet = (name = "world") => `hello ${name}`;\n',
            reason: 'Accept name parameter with default value',
          },
        ],
        sessionSummary: 'Staged greet helper improvement for user inspection.',
      }),
    });

    // File on disk must NOT be modified yet while staged
    assert.equal(outcome.appliedFiles.length, 0);
    assert.equal(outcome.stagedChanges.length, 1);
    assert.equal(
      readWorkspaceFile(project.rootPath, 'src/greet.mjs').content,
      'export const greet = () => "hi";\n',
    );

    const pending = listStagedChanges(project.id, 'pending');
    assert.equal(pending.length, 1);
    assert.ok(pending[0].diff.some((d) => d.type === 'added' && d.content.includes('hello ${name}')));

    // Now user inspects and accepts the staged edit
    const applied = applyStagedChange(project.id, pending[0].id);
    assert.equal(applied.staged.status, 'accepted');
    assert.ok(
      readWorkspaceFile(project.rootPath, 'src/greet.mjs').content.includes('hello ${name}'),
    );
    const history = listFileChangeHistory(project.id, { path: 'src/greet.mjs' });
    assert.ok(history.some((h) => h.source === 'ai_agent'));
  } finally {
    env.cleanup();
  }
});

test('Multi-workspace management enforces strict isolation across memory, sessions, tasks, backups, and settings', () => {
  const env = setupIsolatedEnv();
  try {
    const projA = createProjectRecord({ name: 'Alpha Workspace' });
    const projB = createProjectRecord({ name: 'Beta Workspace' });

    updateProjectMemory(projA.id, { overview: 'Alpha private overview' });
    updateProjectMemory(projB.id, { overview: 'Beta private overview' });

    updateProjectSettings(projA.id, {
      excludedPatterns: ['alpha-only/**'],
      defaultProvider: 'openai_codex',
      autoSyncVSCode: false,
    });
    updateProjectSettings(projB.id, {
      excludedPatterns: ['beta-only/**'],
      defaultProvider: 'gemini',
      autoSyncVSCode: true,
    });

    const sessA = createAiSession(projA.id, 'Alpha Session', 'openai_codex');
    const taskA = createTask({ projectId: projA.id, title: 'Alpha Task' });
    const backupA = createBackupSnapshot(projA.id, 'Alpha Backup', 'manual');

    // Verify isolated memory & settings
    assert.equal(getProjectMemory(projA.id)?.overview, 'Alpha private overview');
    assert.equal(getProjectMemory(projB.id)?.overview, 'Beta private overview');
    assert.deepEqual(getProjectSettings(projA.id).excludedPatterns, ['alpha-only/**']);
    assert.deepEqual(getProjectSettings(projB.id).excludedPatterns, ['beta-only/**']);
    assert.equal(getProjectSettings(projA.id).autoSyncVSCode, false);
    assert.equal(getProjectSettings(projB.id).autoSyncVSCode, true);

    // Cross-project access checks must throw strict isolation violations
    assert.throws(() => assertSessionBelongsToProject(sessA.id, projB.id), /isolation violation/i);
    assert.throws(() => assertTaskBelongsToProject(taskA.id, projB.id), /isolation violation/i);
    assert.throws(() => assertBackupBelongsToProject(backupA.id, projB.id), /isolation violation/i);
    assert.throws(
      () => assertStagedChangeBelongsToProject('stg_nonexistent', projB.id),
      /isolation violation/i,
    );

    // Same-project ownership checks pass
    assert.doesNotThrow(() => assertSessionBelongsToProject(sessA.id, projA.id));
    assert.doesNotThrow(() => assertTaskBelongsToProject(taskA.id, projA.id));
    assert.doesNotThrow(() => assertBackupBelongsToProject(backupA.id, projA.id));
  } finally {
    env.cleanup();
  }
});
