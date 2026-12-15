import crypto from 'node:crypto';
import path from 'node:path';
import WebSocket from 'ws';

export interface BridgeRequest {
  type: string;
  requestId?: string;
  path?: string;
  newPath?: string;
  workspacePath?: string;
  content?: string;
  command?: string;
  approved?: boolean;
  event?: string;
  previousPath?: string;
  source?: string;
  ok?: boolean;
  summary?: string;
  error?: string;
  data?: Record<string, unknown>;
}

export interface DisposableLike {
  dispose(): void;
}

export interface UriLike {
  fsPath: string;
}

export interface DiagnosticLike {
  range: { start: { line: number } };
  severity: number;
  message: string;
  source?: string;
}

export interface TerminalLike {
  name: string;
  show(preserveFocus?: boolean): void;
  sendText(text: string, addNewLine?: boolean): void;
}

export interface StatusBarItemLike extends DisposableLike {
  text: string;
  tooltip?: string;
  command?: string;
  show(): void;
}

export interface FileWatcherLike extends DisposableLike {
  onDidCreate(listener: (uri: UriLike) => void): DisposableLike;
  onDidChange(listener: (uri: UriLike) => void): DisposableLike;
  onDidDelete(listener: (uri: UriLike) => void): DisposableLike;
}

export interface ActiveTextEditorLike {
  document: {
    uri: UriLike;
    getText(range?: unknown): string;
  };
  selection: {
    isEmpty: boolean;
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface VSCodeApiLike {
  DiagnosticSeverity: { Error: number; Warning: number };
  StatusBarAlignment: { Left: number };
  Uri: {
    file(p: string): UriLike;
    parse?(value: string): UriLike;
  };
  workspace: {
    workspaceFolders?: ReadonlyArray<{ name: string; uri: UriLike }>;
    getConfiguration(section: string): { get<T>(key: string, defaultValue: T): T };
    findFiles(include: string, exclude?: string, maxResults?: number): PromiseLike<UriLike[]>;
    asRelativePath(uri: UriLike): string;
    createFileSystemWatcher(globPattern: string): FileWatcherLike;
    onDidChangeWorkspaceFolders?: (listener: (event: unknown) => void) => DisposableLike;
    onDidRenameFiles?: (
      listener: (event: { files: ReadonlyArray<{ oldUri: UriLike; newUri: UriLike }> }) => void,
    ) => DisposableLike;
    onDidCreateFiles?: (listener: (event: { files: ReadonlyArray<UriLike> }) => void) => DisposableLike;
    openTextDocument?: (uri: UriLike) => PromiseLike<unknown>;
    fs: {
      readFile(uri: UriLike): PromiseLike<Uint8Array>;
      writeFile(uri: UriLike, content: Uint8Array): PromiseLike<void>;
      createDirectory(uri: UriLike): PromiseLike<void>;
      rename(src: UriLike, dst: UriLike, options?: { overwrite?: boolean }): PromiseLike<void>;
      delete(uri: UriLike, options?: { recursive?: boolean; useTrash?: boolean }): PromiseLike<void>;
    };
  };
  languages: {
    getDiagnostics(resource?: UriLike): Array<[UriLike, ReadonlyArray<DiagnosticLike>]> | ReadonlyArray<DiagnosticLike>;
    onDidChangeDiagnostics(listener: () => void): DisposableLike;
  };
  window: {
    terminals: ReadonlyArray<TerminalLike>;
    activeTextEditor?: ActiveTextEditorLike;
    createStatusBarItem(alignment: number, priority?: number): StatusBarItemLike;
    showWarningMessage(
      message: string,
      options: { modal?: boolean },
      ...items: string[]
    ): PromiseLike<string | undefined>;
    showInformationMessage?: (message: string, ...items: string[]) => PromiseLike<string | undefined>;
    showTextDocument?: (doc: unknown, options?: { preview?: boolean }) => PromiseLike<unknown>;
    createTerminal(options: { name: string; cwd?: string }): TerminalLike;
  };
  commands: {
    registerCommand(command: string, callback: (...args: unknown[]) => unknown): DisposableLike;
    executeCommand?: (command: string, ...args: unknown[]) => PromiseLike<unknown>;
  };
  env?: {
    openExternal(target: UriLike): PromiseLike<boolean>;
  };
}

export interface ExtensionContextLike {
  subscriptions: DisposableLike[];
}

interface PendingCommandResult {
  resolve: (res: { ok: boolean; summary?: string; data?: Record<string, unknown>; error?: string }) => void;
  timer: NodeJS.Timeout;
}

function normalizeForPrefixCheck(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export class SmartCodeVSCodeController {
  private readonly api: VSCodeApiLike;
  private readonly reconnectBaseDelayMs: number;
  private socket: WebSocket | null = null;
  private statusBarItem: StatusBarItemLike | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private manuallyDisconnected = false;
  private authRejected = false;
  private lastError: string | null = null;
  private lastSyncNotice: string | null = null;
  private readonly pendingCommandResults = new Map<string, PendingCommandResult>();

  constructor(api: VSCodeApiLike, opts?: { reconnectBaseDelayMs?: number }) {
    this.api = api;
    this.reconnectBaseDelayMs = opts?.reconnectBaseDelayMs ?? 1500;
  }

  getState(): {
    connected: boolean;
    statusText: string;
    reconnectAttempts: number;
    manuallyDisconnected: boolean;
    authRejected: boolean;
    lastError: string | null;
    lastSyncNotice: string | null;
    workspaceFolders: Array<{ name: string; path: string }>;
  } {
    return {
      connected: Boolean(this.socket && this.socket.readyState === WebSocket.OPEN),
      statusText: this.statusBarItem?.text || '',
      reconnectAttempts: this.reconnectAttempts,
      manuallyDisconnected: this.manuallyDisconnected,
      authRejected: this.authRejected,
      lastError: this.lastError,
      lastSyncNotice: this.lastSyncNotice,
      workspaceFolders: this.getWorkspaceFolderDescriptors(),
    };
  }

  getWorkspaceFolderDescriptors(): Array<{ name: string; path: string }> {
    return (this.api.workspace.workspaceFolders || []).map((f) => ({
      name: f.name,
      path: f.uri.fsPath,
    }));
  }

  private getAuthorizedWorkspaceRoots(): UriLike[] {
    const folders = this.api.workspace.workspaceFolders || [];
    if (folders.length === 0) {
      throw new Error('No authorized VS Code workspace folder is open.');
    }
    return folders.map((f) => f.uri);
  }

  private getAuthorizedWorkspaceRoot(preferredWorkspacePath?: string): UriLike {
    const roots = this.getAuthorizedWorkspaceRoots();
    if (preferredWorkspacePath) {
      const targetNorm = normalizeForPrefixCheck(preferredWorkspacePath);
      const matched = roots.find((r) => normalizeForPrefixCheck(r.fsPath) === targetNorm);
      if (matched) return matched;
    }
    return roots[0];
  }

  private findOwningFolder(absFsPath: string): { name: string; uri: UriLike } | null {
    const normFile = normalizeForPrefixCheck(absFsPath);
    for (const folder of this.api.workspace.workspaceFolders || []) {
      const normRoot = normalizeForPrefixCheck(folder.uri.fsPath);
      if (normFile === normRoot || normFile.startsWith(normRoot + path.sep)) {
        return folder;
      }
    }
    return null;
  }

  resolveAuthorizedUri(relativePath: string, preferredWorkspacePath?: string): UriLike {
    if (!relativePath || relativePath.includes('\0')) {
      throw new Error('Access denied: invalid file path.');
    }
    const rootUri = this.getAuthorizedWorkspaceRoot(preferredWorkspacePath);
    const rootFs = path.resolve(rootUri.fsPath);
    const cleaned = relativePath.replace(/^[/\\]+/, '');
    const resolved = path.resolve(rootFs, cleaned);

    const normRoot = normalizeForPrefixCheck(rootFs);
    const normResolved = normalizeForPrefixCheck(resolved);
    if (normResolved !== normRoot && !normResolved.startsWith(normRoot + path.sep)) {
      throw new Error('Access denied: requested file lies outside authorized workspace root.');
    }
    return this.api.Uri.file(resolved);
  }

  collectWorkspaceDiagnostics() {
    const folders = this.api.workspace.workspaceFolders || [];
    const all = this.api.languages.getDiagnostics() as Array<[UriLike, ReadonlyArray<DiagnosticLike>]>;
    const items: Array<{
      file: string;
      line: number;
      severity: 'error' | 'warning' | 'info';
      message: string;
      source?: string;
    }> = [];

    for (const [uri, diagnostics] of all) {
      const owner = folders.length > 0 ? this.findOwningFolder(uri.fsPath) : null;
      if (folders.length > 0 && !owner) {
        continue;
      }
      const relFile = owner
        ? folders.length > 1
          ? `${owner.name}/${path.relative(owner.uri.fsPath, uri.fsPath)}`
          : path.relative(owner.uri.fsPath, uri.fsPath)
        : uri.fsPath;
      for (const d of diagnostics) {
        items.push({
          file: relFile.replace(/\\/g, '/'),
          line: d.range.start.line + 1,
          severity:
            d.severity === this.api.DiagnosticSeverity.Error
              ? 'error'
              : d.severity === this.api.DiagnosticSeverity.Warning
                ? 'warning'
                : 'info',
          message: d.message,
          source: d.source,
        });
      }
    }
    return items;
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
    }
  }

  private sendRegisterMessage(type: 'register' | 'workspace_folders_changed' = 'register'): void {
    const folders = this.getWorkspaceFolderDescriptors();
    const primary = folders[0];
    this.sendJson({
      type,
      workspaceName: primary?.name || 'No Workspace Open',
      workspacePath: primary?.path || '',
      workspaceFolders: folders,
    });
  }

  private dispatchCommandAction(
    command:
      | 'analyze_project'
      | 'explain_selection'
      | 'fix_selection'
      | 'send_selection_to_ai'
      | 'continue_current_task'
      | 'view_project_memory',
    extra: Record<string, unknown> = {},
    timeoutMs = 5000,
  ): Promise<{ ok: boolean; summary?: string; data?: Record<string, unknown>; error?: string }> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      const error = 'Not connected to SmartCode. Run "SmartCode: Connect Workspace" first.';
      this.lastError = error;
      this.api.window.showInformationMessage?.(error);
      return Promise.resolve({ ok: false, error });
    }

    const requestId = `cmd_${crypto.randomBytes(5).toString('hex')}`;
    const folders = this.getWorkspaceFolderDescriptors();
    const workspacePath =
      typeof extra['workspacePath'] === 'string' && extra['workspacePath']
        ? extra['workspacePath']
        : folders[0]?.path || '';

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommandResults.delete(requestId);
        resolve({ ok: false, error: `Timed out waiting for SmartCode response to ${command}.` });
      }, timeoutMs);

      this.pendingCommandResults.set(requestId, { resolve, timer });
      this.sendJson({
        type: 'command_action',
        requestId,
        command,
        workspacePath,
        ...extra,
      });
    });
  }

  private readActiveSelectionContext(): {
    filePath: string;
    workspacePath: string;
    selectionText: string;
    startLine: number;
    endLine: number;
    diagnosticsSummary: string;
  } | null {
    const editor = this.api.window.activeTextEditor;
    if (!editor) return null;

    const owner = this.findOwningFolder(editor.document.uri.fsPath);
    const workspacePath = owner?.uri.fsPath || this.api.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    const relPath = owner
      ? path.relative(owner.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, '/')
      : this.api.workspace.asRelativePath(editor.document.uri).replace(/\\/g, '/');

    const selectionText = editor.selection.isEmpty
      ? editor.document.getText()
      : editor.document.getText(editor.selection);

    const fileDiags = this.collectWorkspaceDiagnostics()
      .filter((d) => d.file === relPath || d.file.endsWith(`/${relPath}`))
      .slice(0, 10)
      .map((d) => `Line ${d.line} [${d.severity}]: ${d.message}`)
      .join('\n');

    return {
      filePath: relPath,
      workspacePath,
      selectionText: selectionText.slice(0, 12000),
      startLine: editor.selection.start.line + 1,
      endLine: editor.selection.end.line + 1,
      diagnosticsSummary: fileDiags,
    };
  }

  async openSmartCode(): Promise<boolean> {
    const cfg = this.api.workspace.getConfiguration('smartcode');
    const appUrl = cfg.get<string>('appUrl', 'http://127.0.0.1:3000').trim() || 'http://127.0.0.1:3000';
    const targetUri = this.api.Uri.parse ? this.api.Uri.parse(appUrl) : this.api.Uri.file(appUrl);
    if (this.api.env?.openExternal) {
      return Boolean(await this.api.env.openExternal(targetUri));
    }
    return false;
  }

  async analyzeCurrentProject() {
    const res = await this.dispatchCommandAction('analyze_project');
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async explainSelectedCode() {
    const sel = this.readActiveSelectionContext();
    if (!sel) {
      const error = 'Open a file in VS Code to explain selected code.';
      this.api.window.showInformationMessage?.(error);
      return { ok: false, error };
    }
    const res = await this.dispatchCommandAction('explain_selection', sel);
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async fixSelectedCode() {
    const sel = this.readActiveSelectionContext();
    if (!sel) {
      const error = 'Open a file in VS Code to fix selected code.';
      this.api.window.showInformationMessage?.(error);
      return { ok: false, error };
    }
    const res = await this.dispatchCommandAction('fix_selection', sel);
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async sendSelectionToAi() {
    const sel = this.readActiveSelectionContext();
    if (!sel) {
      const error = 'Open a file in VS Code to send selection to SmartCode AI.';
      this.api.window.showInformationMessage?.(error);
      return { ok: false, error };
    }
    const res = await this.dispatchCommandAction('send_selection_to_ai', sel);
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async continueCurrentTask() {
    const res = await this.dispatchCommandAction('continue_current_task');
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async viewProjectMemory() {
    const res = await this.dispatchCommandAction('view_project_memory');
    if (res.summary) {
      this.api.window.showInformationMessage?.(`SmartCode: ${res.summary}`);
    }
    return res;
  }

  async handleBridgeCommand(msg: BridgeRequest): Promise<void> {
    try {
      if (msg.type === 'command_result' && msg.requestId) {
        const pending = this.pendingCommandResults.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingCommandResults.delete(msg.requestId);
          pending.resolve({
            ok: Boolean(msg.ok),
            summary: msg.summary,
            data: msg.data,
            error: msg.error,
          });
        }
        return;
      }

      if (msg.type === 'registered') {
        return;
      }

      switch (msg.type) {
        case 'list_files': {
          const roots = this.getAuthorizedWorkspaceRoots();
          const found = await this.api.workspace.findFiles(
            '**/*',
            '**/{node_modules,.git,dist,out}/**',
            500,
          );
          const files = found
            .filter((uri) => Boolean(this.findOwningFolder(uri.fsPath)))
            .map((uri) => {
              const owner = this.findOwningFolder(uri.fsPath)!;
              const rel = path.relative(owner.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
              return roots.length > 1 ? `${owner.name}/${rel}` : rel;
            })
            .sort();
          this.sendJson({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            files,
          });
          break;
        }
        case 'read_file': {
          const uri = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          const bytes = await this.api.workspace.fs.readFile(uri);
          this.sendJson({
            type: 'response',
            requestId: msg.requestId,
            ok: true,
            content: Buffer.from(bytes).toString('utf8'),
          });
          break;
        }
        case 'write_file': {
          const uri = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          await this.api.workspace.fs.writeFile(uri, Buffer.from(String(msg.content ?? ''), 'utf8'));
          this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          break;
        }
        case 'create_folder': {
          const uri = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          await this.api.workspace.fs.createDirectory(uri);
          this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          break;
        }
        case 'rename_file': {
          const src = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          const dst = this.resolveAuthorizedUri(String(msg.newPath || ''), msg.workspacePath);
          await this.api.workspace.fs.rename(src, dst, { overwrite: false });
          this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          break;
        }
        case 'delete_file': {
          const uri = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          const requireConfirm = this.api.workspace
            .getConfiguration('smartcode')
            .get<boolean>('requireDeleteConfirmation', true);
          if (requireConfirm) {
            const choice = await this.api.window.showWarningMessage(
              `SmartCode requests permission to delete "${msg.path}". Proceed?`,
              { modal: true },
              'Delete File',
            );
            if (choice !== 'Delete File') {
              this.sendJson({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: 'User declined file deletion in VS Code.',
              });
              return;
            }
          }
          await this.api.workspace.fs.delete(uri, { recursive: true, useTrash: true });
          this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          break;
        }
        case 'run_terminal_command': {
          if (!msg.approved) {
            const allow = await this.api.window.showWarningMessage(
              `SmartCode wants to run terminal command: ${msg.command}`,
              { modal: true },
              'Run Command',
            );
            if (allow !== 'Run Command') {
              this.sendJson({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: 'Command rejected by user in VS Code.',
              });
              return;
            }
          }
          const terminal =
            this.api.window.terminals.find((t) => t.name === 'SmartCode Agent') ||
            this.api.window.createTerminal({
              name: 'SmartCode Agent',
              cwd: this.getAuthorizedWorkspaceRoot(msg.workspacePath).fsPath,
            });
          terminal.show(true);
          terminal.sendText(String(msg.command || ''), true);
          this.sendJson({ type: 'terminal_output', detail: `Sent to VS Code terminal: ${msg.command}` });
          this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          break;
        }
        case 'request_diagnostics': {
          const diagnostics = this.collectWorkspaceDiagnostics();
          this.sendJson({ type: 'diagnostics', diagnostics });
          if (msg.requestId) {
            this.sendJson({ type: 'response', requestId: msg.requestId, ok: true, diagnostics });
          }
          break;
        }
        case 'sync_file_changed': {
          this.lastSyncNotice = `${msg.source || 'smartcode'} ${msg.event || 'modified'} ${msg.path || ''}`.trim();
          await this.api.commands.executeCommand?.('workbench.files.action.refreshFilesExplorer');
          if (msg.requestId) {
            this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          }
          break;
        }
        case 'open_file': {
          const uri = this.resolveAuthorizedUri(String(msg.path || ''), msg.workspacePath);
          if (this.api.workspace.openTextDocument && this.api.window.showTextDocument) {
            const doc = await this.api.workspace.openTextDocument(uri);
            await this.api.window.showTextDocument(doc, { preview: false });
          }
          if (msg.requestId) {
            this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          }
          break;
        }
        case 'refresh_workspace': {
          await this.api.commands.executeCommand?.('workbench.files.action.refreshFilesExplorer');
          this.syncDiagnostics();
          if (msg.requestId) {
            this.sendJson({ type: 'response', requestId: msg.requestId, ok: true });
          }
          break;
        }
        default:
          if (msg.requestId) {
            this.sendJson({
              type: 'response',
              requestId: msg.requestId,
              ok: false,
              error: `Unsupported command type: ${msg.type}`,
            });
          }
          break;
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Operation failed';
      this.sendJson({
        type: 'response',
        requestId: msg.requestId,
        ok: false,
        error: this.lastError,
      });
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.manuallyDisconnected || this.authRejected) return;
    this.clearReconnectTimer();
    const delayMs = Math.min(30000, this.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 5);
    if (this.statusBarItem) {
      this.statusBarItem.text = '$(sync) SmartCode: Reconnecting...';
    }
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delayMs);
  }

  connect(): void {
    this.manuallyDisconnected = false;
    this.authRejected = false;
    this.lastError = null;
    this.clearReconnectTimer();

    const cfg = this.api.workspace.getConfiguration('smartcode');
    const url = cfg.get<string>('bridgeUrl', 'ws://127.0.0.1:3000/ws/vscode');
    const bridgeToken = cfg.get<string>('bridgeToken', '').trim();

    if (!bridgeToken) {
      if (this.statusBarItem) {
        this.statusBarItem.text = '$(key) SmartCode: Pairing Token Required';
      }
      this.lastError = 'Pairing token is empty. Configure smartcode.bridgeToken.';
      return;
    }

    if (this.socket) {
      const prev = this.socket;
      this.socket = null;
      prev.removeAllListeners();
      // Attach noop error handler so terminating an in-flight socket never raises uncaughtException
      prev.on('error', () => {});
      try {
        if (prev.readyState === WebSocket.CONNECTING) {
          prev.terminate();
        } else if (prev.readyState === WebSocket.OPEN) {
          prev.close();
        }
      } catch {
        // ignore
      }
    }

    const ws = new WebSocket(url, {
      headers: {
        Authorization: `Bearer ${bridgeToken}`,
      },
    });
    this.socket = ws;

    ws.on('open', () => {
      this.reconnectAttempts = 0;
      this.lastError = null;
      if (this.statusBarItem) {
        this.statusBarItem.text = '$(plug) SmartCode: Connected';
      }
      this.sendRegisterMessage('register');
      this.sendJson({ type: 'diagnostics', diagnostics: this.collectWorkspaceDiagnostics() });
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString('utf8')) as BridgeRequest;
        void this.handleBridgeCommand(msg);
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        this.authRejected = true;
        this.lastError = `Pairing token rejected by SmartCode (HTTP ${res.statusCode}).`;
        if (this.statusBarItem) {
          this.statusBarItem.text = '$(error) SmartCode: Invalid Pairing Token';
        }
      }
    });

    ws.on('close', () => {
      if (this.socket === ws) {
        this.socket = null;
      }
      if (!this.authRejected && this.statusBarItem) {
        this.statusBarItem.text = '$(debug-disconnect) SmartCode: Disconnected';
      }
      this.scheduleReconnect();
    });

    ws.on('error', (err) => {
      this.lastError = err.message;
      if (!this.authRejected && this.statusBarItem) {
        this.statusBarItem.text = '$(warning) SmartCode: Offline';
      }
    });
  }

  disconnect(): void {
    this.manuallyDisconnected = true;
    this.clearReconnectTimer();
    for (const [id, pending] of this.pendingCommandResults.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'Disconnected from SmartCode.' });
      this.pendingCommandResults.delete(id);
    }
    if (this.socket) {
      const prev = this.socket;
      this.socket = null;
      prev.removeAllListeners();
      prev.on('error', () => {});
      try {
        if (prev.readyState === WebSocket.CONNECTING) {
          prev.terminate();
        } else if (prev.readyState === WebSocket.OPEN) {
          prev.close();
        }
      } catch {
        // ignore
      }
    }
    if (this.statusBarItem) {
      this.statusBarItem.text = '$(debug-disconnect) SmartCode: Disconnected';
    }
  }

  syncDiagnostics(): void {
    this.sendJson({ type: 'diagnostics', diagnostics: this.collectWorkspaceDiagnostics() });
  }

  private emitFileChange(
    event: 'created' | 'modified' | 'deleted' | 'renamed' | 'folder_created',
    uri: UriLike,
    previousUri?: UriLike,
  ): void {
    const owner = this.findOwningFolder(uri.fsPath);
    const rel = owner
      ? path.relative(owner.uri.fsPath, uri.fsPath).replace(/\\/g, '/')
      : this.api.workspace.asRelativePath(uri).replace(/\\/g, '/');
    const previousFile = previousUri
      ? owner
        ? path.relative(owner.uri.fsPath, previousUri.fsPath).replace(/\\/g, '/')
        : this.api.workspace.asRelativePath(previousUri).replace(/\\/g, '/')
      : undefined;

    this.sendJson({
      type: 'file_changed',
      event,
      file: rel,
      previousFile,
      workspacePath: owner?.uri.fsPath || this.api.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
    });
  }

  activate(context: ExtensionContextLike): void {
    this.statusBarItem = this.api.window.createStatusBarItem(this.api.StatusBarAlignment.Left, 100);
    this.statusBarItem.command = 'smartcode.connect';
    this.statusBarItem.text = '$(debug-disconnect) SmartCode: Disconnected';
    this.statusBarItem.show();
    context.subscriptions.push(this.statusBarItem);

    const watcher = this.api.workspace.createFileSystemWatcher('**/*');
    watcher.onDidCreate((uri) => this.emitFileChange('created', uri));
    watcher.onDidChange((uri) => this.emitFileChange('modified', uri));
    watcher.onDidDelete((uri) => this.emitFileChange('deleted', uri));
    context.subscriptions.push(watcher);

    if (this.api.workspace.onDidRenameFiles) {
      context.subscriptions.push(
        this.api.workspace.onDidRenameFiles((event) => {
          for (const pair of event.files) {
            this.emitFileChange('renamed', pair.newUri, pair.oldUri);
          }
        }),
      );
    }

    if (this.api.workspace.onDidChangeWorkspaceFolders) {
      context.subscriptions.push(
        this.api.workspace.onDidChangeWorkspaceFolders(() => {
          this.sendRegisterMessage('workspace_folders_changed');
          this.syncDiagnostics();
        }),
      );
    }

    const diagDisposable = this.api.languages.onDidChangeDiagnostics(() => {
      this.syncDiagnostics();
    });
    context.subscriptions.push(diagDisposable);

    context.subscriptions.push(
      this.api.commands.registerCommand('smartcode.connect', () => this.connect()),
      this.api.commands.registerCommand('smartcode.disconnect', () => this.disconnect()),
      this.api.commands.registerCommand('smartcode.openSmartCode', () => this.openSmartCode()),
      this.api.commands.registerCommand('smartcode.analyzeProject', () => this.analyzeCurrentProject()),
      this.api.commands.registerCommand('smartcode.explainSelection', () => this.explainSelectedCode()),
      this.api.commands.registerCommand('smartcode.fixSelection', () => this.fixSelectedCode()),
      this.api.commands.registerCommand('smartcode.sendSelectionToAi', () => this.sendSelectionToAi()),
      this.api.commands.registerCommand('smartcode.continueCurrentTask', () => this.continueCurrentTask()),
      this.api.commands.registerCommand('smartcode.viewProjectMemory', () => this.viewProjectMemory()),
      this.api.commands.registerCommand('smartcode.syncDiagnostics', () => this.syncDiagnostics()),
    );

    this.connect();
  }

  deactivate(): void {
    this.disconnect();
  }
}
