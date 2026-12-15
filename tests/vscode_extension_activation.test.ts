import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { getOrCreateVSCodeBridgeToken, resetDbForTests } from '../server/db.ts';
import {
  attachVSCodeWebSocketBridge,
  getVSCodeBridgeStatus,
  requestVSCodeAction,
  resetVSCodeBridgeForTests,
} from '../server/vscodeBridge.ts';
import {
  SmartCodeVSCodeController,
  type DiagnosticLike,
  type DisposableLike,
  type UriLike,
  type VSCodeApiLike,
} from '../vscode-extension/src/bridgeClient.ts';

function createMockVSCodeApi(opts: {
  workspaceDir: string;
  bridgeUrl: string;
  bridgeToken: string;
  confirmDelete?: boolean;
  diagnostics?: Array<[UriLike, DiagnosticLike[]]>;
}) {
  const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
  let diagListener: (() => void) | null = null;
  let currentToken = opts.bridgeToken;
  let currentConfirmDelete = opts.confirmDelete ?? true;
  let currentDiagnostics = opts.diagnostics || [];

  const noopDisposable: DisposableLike = { dispose() {} };

  const api: VSCodeApiLike = {
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    StatusBarAlignment: { Left: 1 },
    Uri: {
      file: (p: string) => ({ fsPath: p }),
    },
    workspace: {
      workspaceFolders: [{ name: path.basename(opts.workspaceDir), uri: { fsPath: opts.workspaceDir } }],
      getConfiguration: () => ({
        get: <T,>(key: string, defaultValue: T): T => {
          if (key === 'bridgeUrl') return opts.bridgeUrl as unknown as T;
          if (key === 'bridgeToken') return currentToken as unknown as T;
          if (key === 'requireDeleteConfirmation') return true as unknown as T;
          return defaultValue;
        },
      }),
      findFiles: async () => {
        const results: UriLike[] = [];
        const walk = (dir: string) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else results.push({ fsPath: full });
          }
        };
        walk(opts.workspaceDir);
        return results;
      },
      asRelativePath: (uri: UriLike) => path.relative(opts.workspaceDir, uri.fsPath).replace(/\\/g, '/'),
      createFileSystemWatcher: () => ({
        onDidCreate: () => noopDisposable,
        onDidChange: () => noopDisposable,
        onDidDelete: () => noopDisposable,
        dispose() {},
      }),
      fs: {
        readFile: async (uri: UriLike) => new Uint8Array(fs.readFileSync(uri.fsPath)),
        writeFile: async (uri: UriLike, content: Uint8Array) => {
          fs.mkdirSync(path.dirname(uri.fsPath), { recursive: true });
          fs.writeFileSync(uri.fsPath, content);
        },
        createDirectory: async (uri: UriLike) => {
          fs.mkdirSync(uri.fsPath, { recursive: true });
        },
        rename: async (src: UriLike, dst: UriLike) => {
          fs.renameSync(src.fsPath, dst.fsPath);
        },
        delete: async (uri: UriLike) => {
          fs.rmSync(uri.fsPath, { recursive: true, force: true });
        },
      },
    },
    languages: {
      getDiagnostics: () => currentDiagnostics,
      onDidChangeDiagnostics: (listener: () => void) => {
        diagListener = listener;
        return noopDisposable;
      },
    },
    window: {
      terminals: [],
      createStatusBarItem: () => ({
        text: '',
        show() {},
        dispose() {},
      }),
      showWarningMessage: async (_msg, _opts, ...items) => (currentConfirmDelete ? items[0] : undefined),
      createTerminal: (tOpts) => ({
        name: tOpts.name,
        show() {},
        sendText() {},
      }),
    },
    commands: {
      registerCommand: (cmd, cb) => {
        registeredCommands.set(cmd, cb);
        return noopDisposable;
      },
    },
  };

  return {
    api,
    registeredCommands,
    setToken: (t: string) => {
      currentToken = t;
    },
    setConfirmDelete: (allow: boolean) => {
      currentConfirmDelete = allow;
    },
    triggerDiagnostics: (next: Array<[UriLike, DiagnosticLike[]]>) => {
      currentDiagnostics = next;
      diagListener?.();
    },
  };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for condition');
}

test('VS Code extension activation authenticates via pairing token, executes workspace ops, syncs diagnostics, and handles disconnect/reconnect', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-vscode-ext-'));
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpBase, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpBase, 'workspaces');
  resetDbForTests();

  const workspaceDir = path.join(tmpBase, 'sample-workspace');
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'src', 'hello.ts'), 'export const greeting = "hello";\n', 'utf8');

  const validToken = getOrCreateVSCodeBridgeToken();

  const httpServer = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  attachVSCodeWebSocketBridge(httpServer);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  const addr = httpServer.address();
  assert(addr && typeof addr === 'object');
  const bridgeUrl = `ws://127.0.0.1:${addr.port}/ws/vscode`;

  const mockEnv = createMockVSCodeApi({
    workspaceDir,
    bridgeUrl,
    bridgeToken: 'wrong-token-should-fail',
    confirmDelete: false,
  });

  const controller = new SmartCodeVSCodeController(mockEnv.api, { reconnectBaseDelayMs: 120 });
  const subscriptions: DisposableLike[] = [];

  try {
    // 1. Activate with invalid token: must be rejected (HTTP 401) and stop auto-reconnect
    controller.activate({ subscriptions });
    assert(mockEnv.registeredCommands.has('smartcode.connect'));
    assert(mockEnv.registeredCommands.has('smartcode.disconnect'));
    assert(mockEnv.registeredCommands.has('smartcode.syncDiagnostics'));

    await waitForCondition(() => controller.getState().authRejected === true);
    assert.equal(controller.getState().connected, false);
    assert.match(controller.getState().statusText, /Invalid Pairing Token/);

    // 2. Switch to valid pairing token and connect
    mockEnv.setToken(validToken);
    controller.connect();

    await waitForCondition(() => controller.getState().connected && getVSCodeBridgeStatus().extensionConnected);
    assert.equal(getVSCodeBridgeStatus().connectedWorkspaces[0]?.workspaceName, 'sample-workspace');

    // 3. Real round-trip file operations via the live bridge
    const listed = (await requestVSCodeAction('list_files')) as { ok: boolean; files: string[] };
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.files, ['src/hello.ts']);

    const written = (await requestVSCodeAction('write_file', {
      path: 'src/created.ts',
      content: 'export const x = 42;\n',
    })) as { ok: boolean };
    assert.equal(written.ok, true);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'src', 'created.ts'), 'utf8'), 'export const x = 42;\n');

    const readBack = (await requestVSCodeAction('read_file', { path: 'src/created.ts' })) as {
      ok: boolean;
      content: string;
    };
    assert.equal(readBack.ok, true);
    assert.equal(readBack.content, 'export const x = 42;\n');

    // Path traversal outside authorized workspace must be blocked
    const traversalRes = (await requestVSCodeAction('read_file', {
      path: '../../etc/passwd',
    })) as { ok: boolean; error?: string };
    assert.equal(traversalRes.ok, false);
    assert.match(traversalRes.error || '', /outside authorized workspace/);

    // Delete file respects confirmation dialog: first declined, then confirmed
    const declinedDelete = (await requestVSCodeAction('delete_file', {
      path: 'src/created.ts',
    })) as { ok: boolean; error?: string };
    assert.equal(declinedDelete.ok, false);
    assert.match(declinedDelete.error || '', /User declined file deletion/);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'src', 'created.ts')), true);

    mockEnv.setConfirmDelete(true);
    const deleted = (await requestVSCodeAction('delete_file', { path: 'src/created.ts' })) as { ok: boolean };
    assert.equal(deleted.ok, true);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'src', 'created.ts')), false);

    // 4. Diagnostics synchronization
    mockEnv.triggerDiagnostics([
      [
        { fsPath: path.join(workspaceDir, 'src', 'hello.ts') },
        [{ range: { start: { line: 0 } }, severity: 0, message: 'Type mismatch', source: 'ts' }],
      ],
    ]);
    await waitForCondition(() => getVSCodeBridgeStatus().diagnostics.length === 1);
    assert.equal(getVSCodeBridgeStatus().diagnostics[0].file, 'src/hello.ts');
    assert.equal(getVSCodeBridgeStatus().diagnostics[0].severity, 'error');

    // 5. Manual disconnect stops cleanly and does not stay connected
    controller.disconnect();
    await waitForCondition(() => !controller.getState().connected && !getVSCodeBridgeStatus().extensionConnected);
    assert.equal(controller.getState().manuallyDisconnected, true);

    // 6. Reconnect restores live workspace link
    controller.connect();
    await waitForCondition(() => controller.getState().connected && getVSCodeBridgeStatus().extensionConnected);
  } finally {
    controller.deactivate();
    resetVSCodeBridgeForTests();
    await new Promise<void>((r) => httpServer.close(() => r()));
    resetDbForTests();
  }
});
