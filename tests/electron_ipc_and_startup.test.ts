import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  CoreServerSupervisor,
  DesktopSettingsStore,
  checkServerHealthOnce,
  waitForServerHealth,
} from '../electron/lifecycle.ts';
import {
  ALLOWED_IPC_CHANNELS,
  createSmartCodeIpcHandlers,
  validateExistingDirectoryArg,
} from '../electron/ipc.ts';

test('DesktopSettingsStore persists settings atomically, preserves data across upgrades, and recovers corrupt JSON', () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-electron-settings-'));

  const storeV1 = new DesktopSettingsStore(userDataDir, '1.0.0');
  const updated = storeV1.update({
    corePort: 3456,
    autoRestartOnCrash: false,
    maxCrashRestarts: 2,
    lastActiveProjectId: 'proj_abc123',
    windowBounds: { width: 1600, height: 980, x: 50, y: 60, isMaximized: true },
  });
  assert.equal(updated.corePort, 3456);
  assert.equal(updated.lastActiveProjectId, 'proj_abc123');
  assert.equal(updated.windowBounds.width, 1600);

  // Simulate upgrading app from 1.0.0 -> 1.1.0: existing settings are preserved
  const storeV2 = new DesktopSettingsStore(userDataDir, '1.1.0');
  const reloaded = storeV2.get();
  assert.equal(reloaded.appVersion, '1.1.0');
  assert.equal(reloaded.corePort, 3456);
  assert.equal(reloaded.autoRestartOnCrash, false);
  assert.equal(reloaded.lastActiveProjectId, 'proj_abc123');
  assert.equal(reloaded.windowBounds.isMaximized, true);

  // Invalid port must be rejected
  assert.throws(() => storeV2.update({ corePort: 80 }), /corePort must be an integer/);

  // Corrupt JSON on disk must be backed up and safely fall back to defaults
  fs.writeFileSync(storeV2.getFilePath(), '{not valid json', 'utf8');
  const recovered = new DesktopSettingsStore(userDataDir, '1.1.0');
  assert.equal(recovered.get().corePort, 3000);
  const backups = fs.readdirSync(userDataDir).filter((f) => f.includes('.corrupt-'));
  assert.equal(backups.length, 1);
});

test('Electron IPC handlers enforce strict validation on channels, ports, secrets, and directories', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-ipc-test-'));
  const validWorkspace = path.join(tmpDir, 'workspace');
  fs.mkdirSync(validWorkspace, { recursive: true });
  const nonDirFile = path.join(tmpDir, 'not-a-dir.txt');
  fs.writeFileSync(nonDirFile, 'hello', 'utf8');

  const store = new DesktopSettingsStore(tmpDir, '1.0.0');
  let openedVsCodePath = '';
  let openedExplorerPath = '';

  const handlers = createSmartCodeIpcHandlers({
    getDesktopInfo: () => ({
      platform: 'win32',
      arch: 'x64',
      electronVersion: '35.0.0',
      appVersion: '1.0.0',
      userDataDir: tmpDir,
      workspacesDir: validWorkspace,
      dpapiEncryptionAvailable: true,
    }),
    settingsStore: store,
    getServerStatus: () => ({
      state: 'running',
      url: 'http://127.0.0.1:3000',
      pid: 4242,
      restartCount: 0,
      lastError: null,
      lastHealthyAt: new Date().toISOString(),
    }),
    restartCoreServer: async () => ({
      state: 'running',
      url: 'http://127.0.0.1:3000',
      pid: 4243,
      restartCount: 0,
      lastError: null,
      lastHealthyAt: new Date().toISOString(),
    }),
    pickWorkspaceDirectory: async () => ({ cancelled: false, path: validWorkspace }),
    encryptSecret: (p) => Buffer.from(`enc:${p}`).toString('base64'),
    decryptSecret: (b) => Buffer.from(b, 'base64').toString('utf8').replace(/^enc:/, ''),
    openInVSCode: (dir) => {
      openedVsCodePath = dir;
      return { launched: true };
    },
    openPathInExplorer: async (dir) => {
      openedExplorerPath = dir;
      return { opened: true };
    },
  });

  // Verify every whitelisted channel is wired
  for (const ch of ALLOWED_IPC_CHANNELS) {
    assert.equal(typeof handlers[ch], 'function');
  }

  // Settings validation
  assert.throws(() => handlers['smartcode:update-settings']('bad-payload'), /must be an object/);
  assert.throws(() => handlers['smartcode:update-settings']({ corePort: 99999 }), /corePort/);
  assert.throws(() => handlers['smartcode:update-settings']({ maxCrashRestarts: 25 }), /maxCrashRestarts/);

  const saved = handlers['smartcode:update-settings']({ corePort: 3123, autoRestartOnCrash: true }) as {
    corePort: number;
  };
  assert.equal(saved.corePort, 3123);

  // Secret validation & round-trip
  assert.throws(() => handlers['smartcode:encrypt-secret'](''), /Invalid secret payload/);
  assert.throws(() => handlers['smartcode:decrypt-secret'](12345), /Invalid encrypted secret/);
  const enc = handlers['smartcode:encrypt-secret']('oauth-token-value') as string;
  assert.equal(handlers['smartcode:decrypt-secret'](enc), 'oauth-token-value');

  // Directory validation rejects missing paths, null bytes, and regular files
  assert.throws(() => validateExistingDirectoryArg(''), /valid existing workspace directory/);
  assert.throws(() => validateExistingDirectoryArg(`${validWorkspace}\0bad`), /valid existing workspace/);
  assert.throws(() => validateExistingDirectoryArg(nonDirFile), /does not exist or is not a directory/);
  assert.throws(
    () => handlers['smartcode:open-in-vscode'](path.join(tmpDir, 'missing-folder')),
    /does not exist/,
  );

  const vsRes = handlers['smartcode:open-in-vscode'](validWorkspace) as { launched: boolean };
  assert.equal(vsRes.launched, true);
  assert.equal(openedVsCodePath, path.resolve(validWorkspace));

  const expRes = (await handlers['smartcode:open-in-explorer'](validWorkspace)) as { opened: boolean };
  assert.equal(expRes.opened, true);
  assert.equal(openedExplorerPath, path.resolve(validWorkspace));
});

test('CoreServerSupervisor starts a real HTTP server, passes health checks, auto-recovers from crash, and stops cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-supervisor-'));
  // Find an ephemeral free port
  const probeServer = http.createServer();
  await new Promise<void>((r) => probeServer.listen(0, '127.0.0.1', () => r()));
  const addr = probeServer.address();
  assert(addr && typeof addr === 'object');
  const freePort = addr.port;
  await new Promise<void>((r) => probeServer.close(() => r()));

  // Tiny real HTTP server script implementing /api/health
  const mockCoreScript = path.join(tmpDir, 'mini-core.mjs');
  fs.writeFileSync(
    mockCoreScript,
    `import http from 'node:http';
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, pid: process.pid }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`,
    'utf8',
  );

  const states: string[] = [];
  const supervisor = new CoreServerSupervisor({
    port: freePort,
    dataDir: path.join(tmpDir, 'data'),
    workspacesDir: path.join(tmpDir, 'workspaces'),
    isPackaged: true,
    appRootDir: tmpDir,
    autoRestartOnCrash: true,
    maxCrashRestarts: 2,
    healthCheckIntervalMs: 0,
    spawnCommandOverride: {
      command: process.execPath,
      args: [mockCoreScript],
    },
    onStatusChange: (snap) => states.push(snap.state),
  });

  try {
    const startHealth = await supervisor.start(8000);
    assert.equal(startHealth.ok, true);
    assert.equal(supervisor.getStatus().state, 'running');
    const firstPid = supervisor.getStatus().pid;
    assert(firstPid && firstPid > 0);

    // Verify direct health check helper
    const once = await checkServerHealthOnce(supervisor.getHealthUrl(), 2000);
    assert.equal(once.ok, true);

    // Simulate an unexpected crash by killing the child process directly
    process.kill(firstPid, 'SIGKILL');

    // Wait for automatic crash recovery to bring the server back healthy with a new PID
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const snap = supervisor.getStatus();
      if (snap.state === 'running' && snap.pid && snap.pid !== firstPid) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    const recoveredSnap = supervisor.getStatus();
    assert.equal(recoveredSnap.state, 'running');
    assert.equal(recoveredSnap.restartCount, 1);
    assert.notEqual(recoveredSnap.pid, firstPid);
    assert(states.includes('restarting'), `Expected restarting state transition, got: ${states.join(',')}`);

    const postCrashHealth = await waitForServerHealth(supervisor.getHealthUrl(), { timeoutMs: 3000 });
    assert.equal(postCrashHealth.ok, true);
  } finally {
    await supervisor.stop();
  }

  assert.equal(supervisor.getStatus().state, 'stopped');
  const afterStop = await checkServerHealthOnce(supervisor.getHealthUrl(), 500);
  assert.equal(afterStop.ok, false);
});
