import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  isPathInsideBoundary,
  normalizeWorkspaceRelativePath,
  resolvePlatformBinary,
} from '../server/windowsCompat.ts';
import { resolveShellInvocation } from '../server/terminal.ts';
import {
  createProjectRecord,
  createTask,
  getDb,
  listTasks,
  listTerminalLogs,
  newId,
  nowIso,
  recoverInterruptedStateOnStartup,
  resetDbForTests,
} from '../server/db.ts';
import {
  BackupConflictError,
  analyzeBackupRestoreConflicts,
  createBackupSnapshot,
  restoreFileFromBackup,
  restoreFullProjectBackup,
} from '../server/backups.ts';
import { markSetupWizardCompleted, probeHostEnvironment } from '../server/setupProbe.ts';
import { createApp } from '../server.ts';

test('Windows path compatibility normalizes backslashes and rejects drive letters, UNC paths, traversal, and reserved device names', () => {
  assert.equal(normalizeWorkspaceRelativePath('src\\components\\App.tsx'), 'src/components/App.tsx');
  assert.equal(normalizeWorkspaceRelativePath('./src\\utils\\math.ts'), 'src/utils/math.ts');

  assert.throws(() => normalizeWorkspaceRelativePath('C:\\Windows\\System32\\cmd.exe'), /absolute drive or UNC/);
  assert.throws(() => normalizeWorkspaceRelativePath('\\\\server\\share\\secret.txt'), /absolute drive or UNC/);
  assert.throws(() => normalizeWorkspaceRelativePath('..\\outside.txt'), /escapes authorized workspace root/);
  assert.throws(() => normalizeWorkspaceRelativePath('src/CON.txt'), /reserved device/);
  assert.throws(() => normalizeWorkspaceRelativePath('NUL'), /reserved device/);
  assert.throws(() => normalizeWorkspaceRelativePath('src/COM1.js'), /reserved device/);
  assert.throws(() => normalizeWorkspaceRelativePath('src/bad*name?.ts'), /Invalid Windows filename/);

  // Case-insensitive boundary containment on Windows
  assert.equal(
    isPathInsideBoundary('C:\\Users\\Dev\\SmartCode\\App', 'c:\\users\\dev\\smartcode\\app\\src\\index.ts', 'win32'),
    true,
  );
  assert.equal(
    isPathInsideBoundary('C:\\Users\\Dev\\SmartCode\\App', 'C:\\Users\\Dev\\SmartCode\\AppOther\\file.ts', 'win32'),
    false,
  );

  // Windows shell & binary resolution
  assert.equal(resolvePlatformBinary('git', 'win32'), 'git.exe');
  assert.equal(resolvePlatformBinary('code', 'win32'), 'code.cmd');
  assert.equal(resolvePlatformBinary('codex', 'win32'), 'codex.cmd');

  const psInv = resolveShellInvocation('powershell', 'Get-ChildItem', 'win32');
  assert.equal(psInv.bin, 'powershell.exe');
  assert.deepEqual(psInv.args, ['-NoLogo', '-NoProfile', '-Command', 'Get-ChildItem']);

  const pwshInv = resolveShellInvocation('pwsh', 'npm test', 'win32');
  assert.equal(pwshInv.bin, 'pwsh.exe');
  assert.deepEqual(pwshInv.args, ['-NoLogo', '-NoProfile', '-Command', 'npm test']);

  const cmdInv = resolveShellInvocation('cmd', 'dir', 'win32');
  assert.equal(cmdInv.bin, 'cmd.exe');
  assert.deepEqual(cmdInv.args, ['/d', '/s', '/c', 'dir']);
});

test('Startup crash recovery marks orphaned running commands failed and in-progress tasks interrupted, and setup probe reflects real host state', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-recovery-'));
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpBase, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpBase, 'workspaces');
  resetDbForTests();

  const project = createProjectRecord({ name: 'Recovery Demo' });
  const task = createTask({
    projectId: project.id,
    title: 'Long refactor interrupted by power loss',
    status: 'in_progress',
  });

  const db = getDb();
  const orphanLogId = newId('term');
  db.prepare(
    `INSERT INTO terminal_logs (id, project_id, command, shell, status, requires_approval, exit_code, stdout, stderr, started_at, finished_at)
     VALUES (?, ?, 'npm run build', 'bash', 'running', 0, NULL, '', '', ?, NULL)`,
  ).run(orphanLogId, project.id, nowIso());

  const recovery = recoverInterruptedStateOnStartup();
  assert.equal(recovery.recoveredCommands, 1);
  assert.equal(recovery.recoveredTasks, 1);

  const recoveredTask = listTasks(project.id).find((t) => t.id === task.id);
  assert.equal(recoveredTask?.status, 'interrupted');

  const recoveredLog = listTerminalLogs(project.id).find((l) => l.id === orphanLogId);
  assert.equal(recoveredLog?.status, 'failed');
  assert.match(recoveredLog?.stderr || '', /Recovered on startup/);

  // Real host setup environment probe
  const report = probeHostEnvironment();
  assert.equal(report.setupCompleted, false);
  const nodeDep = report.dependencies.find((d) => d.id === 'node');
  assert(nodeDep);
  assert.equal(nodeDep.status, 'ready');
  assert.equal(nodeDep.detectedVersion, process.version);

  const codexAuthDep = report.dependencies.find((d) => d.id === 'codex_auth');
  assert(codexAuthDep);
  // Must never falsely claim authenticated when Codex CLI is absent
  if (!report.dependencies.find((d) => d.id === 'codex_cli')?.detectedVersion) {
    assert.equal(codexAuthDep.status, 'unauthenticated');
  }

  const marked = markSetupWizardCompleted(true);
  assert.equal(marked.setupCompleted, true);
  assert(marked.setupCompletedAt);

  resetDbForTests();
});

test('Backup restore conflict protection refuses to overwrite newer user files without explicit approval (unit & HTTP 409)', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-conflict-'));
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpBase, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpBase, 'workspaces');
  resetDbForTests();

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const regResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Conflict Guard',
        email: 'guard@smartcode.local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regResp.status, 201);
    const { token } = (await regResp.json()) as { token: string };

    const project = createProjectRecord({ name: 'Conflict App' });
    const filePath = path.join(project.rootPath, 'notes.txt');
    fs.writeFileSync(filePath, 'original backup version\n', 'utf8');

    const snapshot = createBackupSnapshot(project.id, 'Before User Edit', 'manual');

    // Simulate the user editing the file AFTER the backup was taken (set mtime +5s into future)
    fs.writeFileSync(filePath, 'newer user edits that must not be silently lost\n', 'utf8');
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(filePath, futureTime, futureTime);

    const conflicts = analyzeBackupRestoreConflicts(snapshot.id, 'notes.txt');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].path, 'notes.txt');

    // Unit-level protection blocks restore without overwriteNewer: true
    assert.throws(() => restoreFileFromBackup(snapshot.id, 'notes.txt'), BackupConflictError);
    assert.throws(() => restoreFullProjectBackup(snapshot.id), BackupConflictError);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'newer user edits that must not be silently lost\n');

    // HTTP-level restore returns 409 Conflict with structured conflicts list
    const conflictResp = await fetch(`${baseUrl}/api/backups/${snapshot.id}/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ path: 'notes.txt' }),
    });
    assert.equal(conflictResp.status, 409);
    const conflictBody = (await conflictResp.json()) as {
      requiresOverwriteApproval: boolean;
      conflicts: Array<{ path: string }>;
    };
    assert.equal(conflictBody.requiresOverwriteApproval, true);
    assert.equal(conflictBody.conflicts[0].path, 'notes.txt');
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'newer user edits that must not be silently lost\n');

    // Explicitly approving overwrite succeeds and restores the backup content
    const approvedResp = await fetch(`${baseUrl}/api/backups/${snapshot.id}/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ path: 'notes.txt', overwriteNewer: true }),
    });
    assert.equal(approvedResp.status, 200);
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'original backup version\n');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    resetDbForTests();
  }
});
