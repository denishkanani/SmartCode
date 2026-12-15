import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { getDb, resetDbForTests } from '../server/db.ts';
import {
  attachVSCodeWebSocketBridge,
  getVSCodeBridgeStatus,
  requestVSCodeAction,
  resetVSCodeBridgeForTests,
} from '../server/vscodeBridge.ts';

function connectWs(url: string, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function expectWsRejected(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.close();
      reject(new Error('Expected WebSocket handshake to be rejected, but it succeeded'));
    });
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode || 0);
    });
    ws.once('error', () => {
      // handled by unexpected-response
    });
  });
}

test('VS Code WebSocket bridge enforces pairing token, blocks browser CSWSH origins, executes RPC round-trips, and recovers after reconnect', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-vscode-test-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpDir, 'appdata');
  resetDbForTests();
  resetVSCodeBridgeForTests();
  getDb();

  const expectedToken = 'test_pairing_token_0123456789abcdef0123456789abcdef';
  const server = http.createServer();
  const wss = attachVSCodeWebSocketBridge(server, {
    getExpectedToken: () => expectedToken,
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const wsUrl = `ws://127.0.0.1:${address.port}/ws/vscode`;

  try {
    // 1. Reject unauthenticated connection (401)
    const noAuthStatus = await expectWsRejected(wsUrl);
    assert.equal(noAuthStatus, 401);

    // 2. Reject invalid token (401)
    const badAuthStatus = await expectWsRejected(wsUrl, {
      Authorization: 'Bearer wrong_token_value',
    });
    assert.equal(badAuthStatus, 401);

    // 3. Reject cross-site browser Origin even with valid token (CSWSH protection, 403)
    const cswshStatus = await expectWsRejected(wsUrl, {
      Authorization: `Bearer ${expectedToken}`,
      Origin: 'https://malicious.example',
    });
    assert.equal(cswshStatus, 403);

    // 4. Connect authenticated Node extension client (no Origin header)
    const ws = await connectWs(wsUrl, {
      Authorization: `Bearer ${expectedToken}`,
    });

    // Wire realistic extension responder for file listing, reading, writing, deleting, and diagnostics
    const virtualFiles = new Map<string, string>([
      ['README.md', '# Local Extension Workspace'],
      ['src/app.ts', 'export const ok = true;\n'],
    ]);

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg['type'] === 'list_files') {
        ws.send(
          JSON.stringify({
            type: 'response',
            requestId: msg['requestId'],
            ok: true,
            files: Array.from(virtualFiles.keys()),
          }),
        );
      } else if (msg['type'] === 'read_file') {
        const filePath = String(msg['path'] || '');
        ws.send(
          JSON.stringify({
            type: 'response',
            requestId: msg['requestId'],
            ok: virtualFiles.has(filePath),
            content: virtualFiles.get(filePath) ?? '',
          }),
        );
      } else if (msg['type'] === 'write_file') {
        virtualFiles.set(String(msg['path']), String(msg['content'] ?? ''));
        ws.send(JSON.stringify({ type: 'response', requestId: msg['requestId'], ok: true }));
      } else if (msg['type'] === 'delete_file') {
        const deleted = virtualFiles.delete(String(msg['path']));
        ws.send(JSON.stringify({ type: 'response', requestId: msg['requestId'], ok: deleted }));
      }
    });

    // Register workspace & stream diagnostics + terminal output
    ws.send(
      JSON.stringify({
        type: 'register',
        workspaceName: 'WindowsInvoiceApp',
        workspacePath: 'C:\\Users\\dev\\WindowsInvoiceApp',
      }),
    );
    ws.send(
      JSON.stringify({
        type: 'diagnostics',
        diagnostics: [
          {
            file: 'src/app.ts',
            line: 12,
            severity: 'error',
            message: 'Cannot find name "taxRate"',
            source: 'ts',
          },
        ],
      }),
    );
    ws.send(
      JSON.stringify({
        type: 'terminal_output',
        detail: 'npm test exited with 0',
      }),
    );

    await new Promise((r) => setTimeout(r, 80));
    const status = getVSCodeBridgeStatus();
    assert.equal(status.extensionConnected, true);
    assert.equal(status.connectedWorkspaces[0]?.workspaceName, 'WindowsInvoiceApp');
    assert.equal(status.diagnostics.length, 1);
    assert.equal(status.diagnostics[0]?.message, 'Cannot find name "taxRate"');

    // 5. Bidirectional RPC round-trips (list -> write -> read -> delete)
    const listRes = await requestVSCodeAction('list_files');
    assert.equal(listRes['ok'], true);
    assert.deepEqual(listRes['files'], ['README.md', 'src/app.ts']);

    const writeRes = await requestVSCodeAction('write_file', {
      path: 'src/helper.ts',
      content: 'export const version = 2;',
    });
    assert.equal(writeRes['ok'], true);

    const readRes = await requestVSCodeAction('read_file', { path: 'src/helper.ts' });
    assert.equal(readRes['ok'], true);
    assert.equal(readRes['content'], 'export const version = 2;');

    const delRes = await requestVSCodeAction('delete_file', { path: 'src/helper.ts' });
    assert.equal(delRes['ok'], true);

    // 6. Disallowed command type must fail
    await assert.rejects(() => requestVSCodeAction('arbitrary_exec'), /Unsupported VS Code bridge action/);

    // 7. Disconnect and verify reconnect recovery
    ws.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(getVSCodeBridgeStatus().extensionConnected, false);

    const wsReconnected = await connectWs(wsUrl, {
      Authorization: `Bearer ${expectedToken}`,
    });
    wsReconnected.send(
      JSON.stringify({
        type: 'register',
        workspaceName: 'WindowsInvoiceApp',
        workspacePath: 'C:\\Users\\dev\\WindowsInvoiceApp',
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(getVSCodeBridgeStatus().extensionConnected, true);
    wsReconnected.close();
  } finally {
    resetVSCodeBridgeForTests();
    wss.close();
    server.close();
    resetDbForTests();
    process.env['SMARTCODE_DATA_DIR'] = prevData;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
