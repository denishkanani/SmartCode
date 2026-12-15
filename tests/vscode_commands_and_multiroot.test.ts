import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createProjectRecord,
  createTask,
  listFileChangeHistory,
  resetDbForTests,
  updateProjectMemory,
} from '../server/db.ts';
import { clearAllWorkspaceIndexesForTests } from '../server/fileIndex.ts';
import {
  attachVSCodeWebSocketBridge,
  disconnectVSCodeClient,
  getVSCodeBridgeStatus,
  resetVSCodeBridgeForTests,
} from '../server/vscodeBridge.ts';
import { initializeWorkspaceSyncBridge } from '../server/workspaceSync.ts';
import {
  SmartCodeVSCodeController,
  type VSCodeApiLike,
} from '../vscode-extension/src/bridgeClient.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

test('VS Code extension supports multi-root workspaces, workspace switching, rename sync, disconnect/reconnect, and all 9 commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-p4-vsc-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpDir, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpDir, 'workspaces');
  resetDbForTests();
  clearAllWorkspaceIndexesForTests();
  resetVSCodeBridgeForTests();

  const server = http.createServer();
  let controller: SmartCodeVSCodeController | null = null;

  try {
    const projectA = createProjectRecord({ name: 'MultiRoot App' });
    const projectB = createProjectRecord({ name: 'MultiRoot Lib' });
    fs.writeFileSync(
      path.join(projectA.rootPath, 'src-app.ts'),
      'export function compute(x: number) { return x * 2; }\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projectB.rootPath, 'lib-helper.ts'),
      'export const libReady = true;\n',
      'utf8',
    );
    updateProjectMemory(projectA.id, {
      requirements: ['Must double input values accurately'],
      lastWorkingState: 'All baseline checks green',
    });
    createTask({
      projectId: projectA.id,
      title: 'Add unit tests for compute helper',
      status: 'in_progress',
      priority: 'high',
    });

    initializeWorkspaceSyncBridge();
    const token = 'phase4-vscode-commands-token-9876543210';
    attachVSCodeWebSocketBridge(server, { getExpectedToken: () => token });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
    const openedExternalUrls: string[] = [];
    const infoNotices: string[] = [];
    const listeners: {
      folderChange: ((e: unknown) => void) | null;
      rename:
        | ((e: {
            files: ReadonlyArray<{ oldUri: { fsPath: string }; newUri: { fsPath: string } }>;
          }) => void)
        | null;
    } = {
      folderChange: null,
      rename: null,
    };

    let currentFolders = [
      { name: projectA.name, uri: { fsPath: projectA.rootPath } },
      { name: projectB.name, uri: { fsPath: projectB.rootPath } },
    ];

    const api: VSCodeApiLike = {
      DiagnosticSeverity: { Error: 0, Warning: 1 },
      StatusBarAlignment: { Left: 1 },
      Uri: {
        file: (p) => ({ fsPath: p }),
        parse: (v) => ({ fsPath: v }),
      },
      workspace: {
        get workspaceFolders() {
          return currentFolders;
        },
        getConfiguration: () => ({
          get: <T,>(key: string, defaultValue: T): T => {
            if (key === 'bridgeUrl') return `ws://127.0.0.1:${port}/ws/vscode` as unknown as T;
            if (key === 'bridgeToken') return token as unknown as T;
            if (key === 'appUrl') return 'http://127.0.0.1:3000' as unknown as T;
            return defaultValue;
          },
        }),
        findFiles: async () => [
          { fsPath: path.join(projectA.rootPath, 'src-app.ts') },
          { fsPath: path.join(projectB.rootPath, 'lib-helper.ts') },
        ],
        asRelativePath: (uri) => path.basename(uri.fsPath),
        createFileSystemWatcher: () => ({
          onDidCreate: () => ({ dispose() {} }),
          onDidChange: () => ({ dispose() {} }),
          onDidDelete: () => ({ dispose() {} }),
          dispose() {},
        }),
        onDidChangeWorkspaceFolders: (listener) => {
          listeners.folderChange = listener;
          return { dispose() {} };
        },
        onDidRenameFiles: (listener) => {
          listeners.rename = listener;
          return { dispose() {} };
        },
        fs: {
          readFile: async (uri) => fs.readFileSync(uri.fsPath),
          writeFile: async (uri, content) => fs.writeFileSync(uri.fsPath, content),
          createDirectory: async (uri) => {
            fs.mkdirSync(uri.fsPath, { recursive: true });
          },
          rename: async (src, dst) => fs.renameSync(src.fsPath, dst.fsPath),
          delete: async (uri) => fs.rmSync(uri.fsPath, { recursive: true, force: true }),
        },
      },
      languages: {
        getDiagnostics: () => [
          [
            { fsPath: path.join(projectA.rootPath, 'src-app.ts') },
            [
              {
                range: { start: { line: 0 } },
                severity: 0,
                message: 'Sample diagnostic error',
                source: 'ts',
              },
            ],
          ],
        ],
        onDidChangeDiagnostics: () => ({ dispose() {} }),
      },
      window: {
        terminals: [],
        activeTextEditor: {
          document: {
            uri: { fsPath: path.join(projectA.rootPath, 'src-app.ts') },
            getText: () => 'export function compute(x: number) { return x * 2; }',
          },
          selection: {
            isEmpty: false,
            start: { line: 0, character: 0 },
            end: { line: 0, character: 52 },
          },
        },
        createStatusBarItem: () => ({
          text: '',
          show() {},
          dispose() {},
        }),
        showWarningMessage: async () => undefined,
        showInformationMessage: async (msg) => {
          infoNotices.push(msg);
          return undefined;
        },
        createTerminal: (opts) => ({
          name: opts.name,
          show() {},
          sendText() {},
        }),
      },
      commands: {
        registerCommand: (cmd, cb) => {
          registeredCommands.set(cmd, cb);
          return { dispose() {} };
        },
        executeCommand: async () => undefined,
      },
      env: {
        openExternal: async (uri) => {
          openedExternalUrls.push(uri.fsPath);
          return true;
        },
      },
    };

    controller = new SmartCodeVSCodeController(api, { reconnectBaseDelayMs: 60 });
    controller.activate({ subscriptions: [] });

    await waitFor(
      () => getVSCodeBridgeStatus().connectedWorkspaces[0]?.workspaceFolders.length === 2,
    );

    // 1. Verify all 9 required commands are registered
    const expectedCommands = [
      'smartcode.connect',
      'smartcode.disconnect',
      'smartcode.openSmartCode',
      'smartcode.analyzeProject',
      'smartcode.explainSelection',
      'smartcode.fixSelection',
      'smartcode.sendSelectionToAi',
      'smartcode.continueCurrentTask',
      'smartcode.viewProjectMemory',
    ];
    for (const cmd of expectedCommands) {
      assert.ok(registeredCommands.has(cmd), `Expected VS Code command "${cmd}" to be registered`);
    }

    // 2. Verify multi-root workspace folders registered & boundary enforced
    const status = getVSCodeBridgeStatus();
    assert.equal(status.connectedWorkspaces[0].workspaceFolders.length, 2);
    assert.throws(() => controller!.resolveAuthorizedUri('../escape.txt'), /outside authorized workspace root/i);

    // 3. Execute Open SmartCode command
    const openedOk = await registeredCommands.get('smartcode.openSmartCode')!();
    assert.equal(openedOk, true);
    assert.equal(openedExternalUrls[0], 'http://127.0.0.1:3000');

    // 4. Execute Analyze Current Project command
    const analyzeRes = (await registeredCommands.get('smartcode.analyzeProject')!()) as {
      ok: boolean;
      summary: string;
      data?: { overview?: { totalIndexedFiles: number } };
    };
    assert.equal(analyzeRes.ok, true);
    assert.ok((analyzeRes.data?.overview?.totalIndexedFiles ?? 0) >= 2);

    // 5. Execute Explain / Fix / Send Selection commands
    for (const cmd of [
      'smartcode.explainSelection',
      'smartcode.fixSelection',
      'smartcode.sendSelectionToAi',
    ]) {
      const res = (await registeredCommands.get(cmd)!()) as { ok: boolean; summary: string };
      assert.equal(res.ok, true, `Command ${cmd} should succeed`);
      assert.ok(res.summary.includes('src-app.ts'));
    }

    // 6. Execute Continue Current Task & View Project Memory commands
    const contRes = (await registeredCommands.get('smartcode.continueCurrentTask')!()) as {
      ok: boolean;
      summary: string;
    };
    assert.equal(contRes.ok, true);
    assert.ok(contRes.summary.includes('Add unit tests for compute helper'));

    const memRes = (await registeredCommands.get('smartcode.viewProjectMemory')!()) as {
      ok: boolean;
      summary: string;
    };
    assert.equal(memRes.ok, true);
    assert.ok(memRes.summary.includes('1 requirement(s)'));

    // Verify all 6 bridge command actions recorded in status.recentCommands
    assert.ok(getVSCodeBridgeStatus().recentCommands.length >= 6);

    // 7. Verify rename event sync from VS Code -> SmartCode SQLite history
    listeners.rename?.({
      files: [
        {
          oldUri: { fsPath: path.join(projectA.rootPath, 'src-app.ts') },
          newUri: { fsPath: path.join(projectA.rootPath, 'src-app-v2.ts') },
        },
      ],
    });
    await waitFor(() =>
      listFileChangeHistory(projectA.id).some(
        (h) => h.eventType === 'renamed' && h.path === 'src-app-v2.ts',
      ),
    );

    // 8. Verify workspace folder switching updates server state live
    currentFolders = [{ name: projectB.name, uri: { fsPath: projectB.rootPath } }];
    listeners.folderChange?.({});
    await waitFor(
      () => getVSCodeBridgeStatus().connectedWorkspaces[0]?.workspaceName === projectB.name,
    );
    assert.equal(getVSCodeBridgeStatus().connectedWorkspaces[0].workspaceFolders.length, 1);

    // 9. Verify server-side disconnect detection + automatic client reconnect + manual disconnect
    const closedCount = disconnectVSCodeClient();
    assert.equal(closedCount, 1);
    await waitFor(() => getVSCodeBridgeStatus().connectedWorkspaces.length === 1);

    // Manual disconnect stops reconnect loop cleanly
    registeredCommands.get('smartcode.disconnect')!();
    await waitFor(() => getVSCodeBridgeStatus().connectedWorkspaces.length === 0);
    assert.equal(controller.getState().manuallyDisconnected, true);
    assert.ok(infoNotices.length >= 5);
  } finally {
    controller?.deactivate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetVSCodeBridgeForTests();
    resetDbForTests();
    clearAllWorkspaceIndexesForTests();
    if (prevData === undefined) delete process.env['SMARTCODE_DATA_DIR'];
    else process.env['SMARTCODE_DATA_DIR'] = prevData;
    if (prevWork === undefined) delete process.env['SMARTCODE_WORKSPACES_DIR'];
    else process.env['SMARTCODE_WORKSPACES_DIR'] = prevWork;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
