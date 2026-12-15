import crypto from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { getOrCreateVSCodeBridgeToken, logActivity, nowIso } from './db.ts';
import type {
  VSCodeBridgeStatus,
  VSCodeInboundAction,
  VSCodeWorkspaceFolderInfo,
} from '../src/types/smartcode.ts';

interface ConnectedVSCodeClient {
  clientId: string;
  ws: WebSocket;
  workspaceName: string;
  workspacePath: string;
  workspaceFolders: VSCodeWorkspaceFolderInfo[];
  connectedAt: string;
  diagnostics: VSCodeBridgeStatus['diagnostics'];
}

interface PendingBridgeRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface VSCodeInboundCommandPayload {
  clientId: string;
  workspacePath: string;
  workspaceFolders: VSCodeWorkspaceFolderInfo[];
  command: VSCodeInboundAction['command'];
  filePath?: string;
  selectionText?: string;
  startLine?: number;
  endLine?: number;
  diagnosticsSummary?: string;
}

export interface VSCodeBridgeHooks {
  onFileChanged?: (payload: {
    clientId: string;
    workspacePath: string;
    workspaceFolders: VSCodeWorkspaceFolderInfo[];
    event: 'created' | 'modified' | 'deleted' | 'renamed' | 'folder_created';
    file: string;
    previousFile?: string;
  }) => void;
  onWorkspaceRegistered?: (payload: {
    clientId: string;
    workspaceName: string;
    workspacePath: string;
    workspaceFolders: VSCodeWorkspaceFolderInfo[];
  }) => void;
  onWorkspaceDisconnected?: (payload: {
    clientId: string;
    workspaceName: string;
    workspacePath: string;
    workspaceFolders: VSCodeWorkspaceFolderInfo[];
  }) => void;
  onCommandAction?: (
    payload: VSCodeInboundCommandPayload,
  ) => Promise<{ ok: boolean; summary: string; data?: Record<string, unknown>; error?: string }>;
}

export const ALLOWED_VSCODE_COMMANDS = new Set([
  'list_files',
  'read_file',
  'write_file',
  'create_folder',
  'rename_file',
  'delete_file',
  'run_terminal_command',
  'request_diagnostics',
  'sync_file_changed',
  'open_file',
  'refresh_workspace',
]);

const clients = new Map<string, ConnectedVSCodeClient>();
const recentEvents: VSCodeBridgeStatus['recentEvents'] = [];
const recentCommands: VSCodeInboundAction[] = [];
const pendingRequests = new Map<string, PendingBridgeRequest>();
let bridgeHooks: VSCodeBridgeHooks = {};

export function registerVSCodeBridgeHooks(hooks: VSCodeBridgeHooks): void {
  bridgeHooks = hooks;
}

export function recordVSCodeInboundAction(action: VSCodeInboundAction): void {
  recentCommands.unshift(action);
  if (recentCommands.length > 30) recentCommands.pop();
}

function pushEvent(type: string, detail: string): void {
  recentEvents.unshift({ timestamp: nowIso(), type, detail });
  if (recentEvents.length > 60) recentEvents.pop();
}

function normalizePathComparable(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeWorkspaceFolders(
  rawFolders: unknown,
  fallbackName: string,
  fallbackPath: string,
): VSCodeWorkspaceFolderInfo[] {
  if (Array.isArray(rawFolders) && rawFolders.length > 0) {
    const out: VSCodeWorkspaceFolderInfo[] = [];
    for (const item of rawFolders) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const folderPath = typeof rec['path'] === 'string' ? rec['path'].trim() : '';
        const folderName =
          typeof rec['name'] === 'string' && rec['name'].trim()
            ? rec['name'].trim()
            : folderPath
              ? path.basename(folderPath)
              : 'Workspace';
        if (folderPath) {
          out.push({ name: folderName, path: folderPath });
        }
      }
    }
    if (out.length > 0) return out;
  }
  if (fallbackPath.trim()) {
    return [{ name: fallbackName || path.basename(fallbackPath), path: fallbackPath.trim() }];
  }
  return [];
}

function timingSafeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function extractBridgeToken(req: IncomingMessage): string | null {
  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const urlStr = req.url || '';
  try {
    const parsed = new URL(urlStr, 'http://localhost');
    const queryToken = parsed.searchParams.get('token');
    return queryToken ? queryToken.trim() : null;
  } catch {
    return null;
  }
}

export function detectVSCodeBinary(): { installed: boolean; version: string | null } {
  const candidates = process.platform === 'win32' ? ['code.cmd', 'code'] : ['code'];
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ['--version'], {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const firstLine = out.split(/\r?\n/)[0]?.trim() || null;
      return { installed: true, version: firstLine };
    } catch {
      // continue
    }
  }
  return { installed: false, version: null };
}

function findMatchingClient(target?: {
  clientId?: string;
  workspacePath?: string;
}): ConnectedVSCodeClient | undefined {
  if (target?.clientId) {
    const direct = clients.get(target.clientId);
    if (direct && direct.ws.readyState === direct.ws.OPEN) return direct;
  }

  if (target?.workspacePath) {
    const want = normalizePathComparable(target.workspacePath);
    for (const c of clients.values()) {
      if (c.ws.readyState !== c.ws.OPEN) continue;
      if (c.workspacePath && normalizePathComparable(c.workspacePath) === want) {
        return c;
      }
      if (c.workspaceFolders.some((f) => normalizePathComparable(f.path) === want)) {
        return c;
      }
    }
  }

  for (const c of clients.values()) {
    if (c.ws.readyState === c.ws.OPEN) return c;
  }
  return undefined;
}

export function attachVSCodeWebSocketBridge(
  server: HttpServer,
  opts?: { getExpectedToken?: () => string },
): WebSocketServer {
  const getToken = opts?.getExpectedToken || getOrCreateVSCodeBridgeToken;

  const wss = new WebSocketServer({
    server,
    path: '/ws/vscode',
    verifyClient: (info, done) => {
      // Block Cross-Site WebSocket Hijacking (CSWSH): the VS Code extension is a Node client
      // and never sends a browser Origin header. Reject any connection carrying a browser Origin.
      const origin = info.origin || info.req.headers['origin'];
      if (origin && String(origin).trim().length > 0) {
        pushEvent('security_blocked', `Rejected cross-origin WebSocket attempt from ${String(origin)}`);
        done(false, 403, 'Forbidden: browser Origin not allowed on local VS Code IPC bridge');
        return;
      }

      const provided = extractBridgeToken(info.req);
      const expected = getToken();
      if (!provided || !expected || !timingSafeTokenEquals(provided, expected)) {
        pushEvent('security_blocked', 'Rejected unauthenticated VS Code bridge connection');
        done(false, 401, 'Unauthorized: valid SmartCode pairing token required');
        return;
      }

      done(true);
    },
  });

  wss.on('connection', (ws) => {
    const clientId = `vscode_${crypto.randomBytes(4).toString('hex')}`;
    const client: ConnectedVSCodeClient = {
      clientId,
      ws,
      workspaceName: 'Pending Handshake',
      workspacePath: '',
      workspaceFolders: [],
      connectedAt: nowIso(),
      diagnostics: [],
    };
    clients.set(clientId, client);
    pushEvent('connection', `Authenticated VS Code extension connected (${clientId})`);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const msgType = typeof msg['type'] === 'string' ? msg['type'] : '';

        if (msgType === 'response' && typeof msg['requestId'] === 'string') {
          const pending = pendingRequests.get(msg['requestId']);
          if (pending) {
            clearTimeout(pending.timer);
            pendingRequests.delete(msg['requestId']);
            pending.resolve(msg);
          }
          return;
        }

        if (msgType === 'register' || msgType === 'workspace_folders_changed') {
          client.workspaceName = String(msg['workspaceName'] || 'Unnamed Workspace');
          client.workspacePath = String(msg['workspacePath'] || '');
          client.workspaceFolders = normalizeWorkspaceFolders(
            msg['workspaceFolders'],
            client.workspaceName,
            client.workspacePath,
          );
          if (!client.workspacePath && client.workspaceFolders[0]) {
            client.workspacePath = client.workspaceFolders[0].path;
            client.workspaceName = client.workspaceFolders[0].name;
          }

          const folderSummary =
            client.workspaceFolders.length > 1
              ? `${client.workspaceName} (${client.workspaceFolders.length} workspace folders)`
              : client.workspaceName;
          pushEvent(msgType, `${msgType === 'register' ? 'Registered' : 'Updated'} VS Code workspace: ${folderSummary}`);
          logActivity(null, 'vscode', `VS Code connected to workspace "${folderSummary}"`, 'success');
          ws.send(
            JSON.stringify({
              type: 'registered',
              clientId,
              workspaceFolders: client.workspaceFolders,
            }),
          );
          bridgeHooks.onWorkspaceRegistered?.({
            clientId,
            workspaceName: client.workspaceName,
            workspacePath: client.workspacePath,
            workspaceFolders: client.workspaceFolders,
          });
        } else if (msgType === 'diagnostics' && Array.isArray(msg['diagnostics'])) {
          client.diagnostics = (msg['diagnostics'] as VSCodeBridgeStatus['diagnostics']).slice(0, 100);
          pushEvent('diagnostics', `Updated ${client.diagnostics.length} workspace diagnostics`);
        } else if (msgType === 'file_changed') {
          const eventName = String(msg['event'] || 'modified') as
            | 'created'
            | 'modified'
            | 'deleted'
            | 'renamed'
            | 'folder_created';
          const file = String(msg['file'] || 'unknown');
          const previousFile = typeof msg['previousFile'] === 'string' ? msg['previousFile'] : undefined;
          const folderPath =
            typeof msg['workspacePath'] === 'string' && msg['workspacePath'].trim()
              ? msg['workspacePath'].trim()
              : client.workspacePath;

          pushEvent(
            'file_changed',
            previousFile ? `${eventName}: ${previousFile} -> ${file}` : `${eventName}: ${file}`,
          );
          bridgeHooks.onFileChanged?.({
            clientId,
            workspacePath: folderPath,
            workspaceFolders: client.workspaceFolders,
            event: eventName,
            file,
            previousFile,
          });
        } else if (msgType === 'command_action') {
          const requestId = typeof msg['requestId'] === 'string' ? msg['requestId'] : undefined;
          const command = String(msg['command'] || '') as VSCodeInboundAction['command'];
          const folderPath =
            typeof msg['workspacePath'] === 'string' && msg['workspacePath'].trim()
              ? msg['workspacePath'].trim()
              : client.workspacePath;

          pushEvent('command_action', `VS Code command: ${command}${msg['filePath'] ? ` (${String(msg['filePath'])})` : ''}`);

          const payload: VSCodeInboundCommandPayload = {
            clientId,
            workspacePath: folderPath,
            workspaceFolders: client.workspaceFolders,
            command,
            filePath: typeof msg['filePath'] === 'string' ? msg['filePath'] : undefined,
            selectionText: typeof msg['selectionText'] === 'string' ? msg['selectionText'] : undefined,
            startLine: typeof msg['startLine'] === 'number' ? msg['startLine'] : undefined,
            endLine: typeof msg['endLine'] === 'number' ? msg['endLine'] : undefined,
            diagnosticsSummary:
              typeof msg['diagnosticsSummary'] === 'string' ? msg['diagnosticsSummary'] : undefined,
          };

          if (bridgeHooks.onCommandAction) {
            void bridgeHooks
              .onCommandAction(payload)
              .then((res) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'command_result',
                      requestId,
                      command,
                      ...res,
                    }),
                  );
                }
              })
              .catch((err) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'command_result',
                      requestId,
                      command,
                      ok: false,
                      error: err instanceof Error ? err.message : 'Command execution failed',
                    }),
                  );
                }
              });
          } else if (ws.readyState === ws.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'command_result',
                requestId,
                command,
                ok: true,
                summary: `Received VS Code command ${command}`,
              }),
            );
          }
        } else if (msgType === 'terminal_output') {
          pushEvent('terminal_output', String(msg['detail'] || '').slice(0, 160));
        }
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON payload' }));
      }
    });

    ws.on('close', () => {
      clients.delete(clientId);
      pushEvent('disconnect', `VS Code extension disconnected (${client.workspaceName})`);
      bridgeHooks.onWorkspaceDisconnected?.({
        clientId,
        workspaceName: client.workspaceName,
        workspacePath: client.workspacePath,
        workspaceFolders: client.workspaceFolders,
      });
    });
  });

  return wss;
}

export function disconnectVSCodeClient(clientId?: string): number {
  let closed = 0;
  if (clientId) {
    const client = clients.get(clientId);
    if (client) {
      try {
        client.ws.close(1000, 'Manual disconnect requested from SmartCode');
      } catch {
        // ignore
      }
      clients.delete(clientId);
      closed = 1;
    }
    return closed;
  }

  for (const [id, client] of clients.entries()) {
    try {
      client.ws.close(1000, 'Manual disconnect requested from SmartCode');
    } catch {
      // ignore
    }
    clients.delete(id);
    closed += 1;
  }
  return closed;
}

export function sendCommandToVSCode(
  payload: Record<string, unknown>,
  target?: { clientId?: string; workspacePath?: string },
): boolean {
  const cmdType = typeof payload['type'] === 'string' ? payload['type'] : '';
  if (!ALLOWED_VSCODE_COMMANDS.has(cmdType)) {
    throw new Error(`Unsupported VS Code bridge command type: "${cmdType}"`);
  }
  const client = findMatchingClient(target);
  if (!client || client.ws.readyState !== client.ws.OPEN) return false;
  client.ws.send(JSON.stringify(payload));
  return true;
}

/**
 * Dispatches an authenticated RPC action to the connected VS Code extension and awaits its correlated response.
 */
export function requestVSCodeAction(
  type: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 8000,
  target?: { clientId?: string; workspacePath?: string },
): Promise<Record<string, unknown>> {
  if (!ALLOWED_VSCODE_COMMANDS.has(type)) {
    return Promise.reject(new Error(`Unsupported VS Code bridge action: "${type}"`));
  }
  const client = findMatchingClient(target);
  if (!client || client.ws.readyState !== client.ws.OPEN) {
    return Promise.reject(
      new Error('No active VS Code extension connection. Connect the SmartCode VS Code Extension first.'),
    );
  }

  const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`VS Code extension did not respond to "${type}" within ${timeoutMs}ms.`));
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timer });
    client.ws.send(JSON.stringify({ ...payload, type, requestId }));
  });
}

export function resetVSCodeBridgeForTests(): void {
  for (const c of clients.values()) {
    try {
      c.ws.close();
    } catch {
      // ignore
    }
  }
  clients.clear();
  for (const p of pendingRequests.values()) {
    clearTimeout(p.timer);
  }
  pendingRequests.clear();
  recentEvents.length = 0;
  recentCommands.length = 0;
  bridgeHooks = {};
}

export function getVSCodeBridgeStatus(): VSCodeBridgeStatus {
  const binary = detectVSCodeBinary();
  const connectedWorkspaces = Array.from(clients.values()).map((c) => ({
    clientId: c.clientId,
    workspaceName: c.workspaceName,
    workspacePath: c.workspacePath,
    workspaceFolders: c.workspaceFolders,
    connectedAt: c.connectedAt,
    diagnosticsCount: c.diagnostics.length,
  }));

  const diagnostics = Array.from(clients.values()).flatMap((c) => c.diagnostics).slice(0, 100);

  return {
    vscodeInstalled: binary.installed,
    vscodeVersion: binary.version,
    extensionConnected: connectedWorkspaces.length > 0,
    authRequired: true,
    connectedWorkspaces,
    diagnostics,
    recentEvents,
    recentCommands,
    bridgeEndpoint: 'ws://localhost:3000/ws/vscode',
  };
}
