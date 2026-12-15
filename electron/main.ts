/**
 * SMARTCODE Electron Main Process (Windows 10 & Windows 11)
 *
 * Security & lifecycle guarantees:
 * - contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
 * - Strict IPC channel whitelist via createSmartCodeIpcHandlers (no raw fs/exec exposure)
 * - Automatic local core server startup (ELECTRON_RUN_AS_NODE=1 when packaged),
 *   /api/health polling, crash recovery with exponential backoff, and graceful shutdown
 * - Persistent desktop window bounds & settings in app.getPath('userData')
 * - Internal SQLite DB & backups strictly separated from user project workspaces
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import {
  CoreServerSupervisor,
  DesktopSettingsStore,
  type CoreServerStatusSnapshot,
} from './lifecycle';
import { ALLOWED_IPC_CHANNELS, createSmartCodeIpcHandlers } from './ipc';

let mainWindow: BrowserWindow | null = null;
let supervisor: CoreServerSupervisor | null = null;
let settingsStore: DesktopSettingsStore | null = null;
let isQuitting = false;

function getSafeDataDir(): string {
  return path.join(app.getPath('userData'), 'smartcode-core');
}

function getDefaultWorkspacesDir(): string {
  return path.join(app.getPath('documents'), 'SmartCodeWorkspaces');
}

function getAppRootDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : process.cwd();
}

function renderRecoveryErrorPage(status: CoreServerStatusSnapshot): string {
  const escapedErr = (status.lastError || 'Local SmartCode server did not respond to health check.')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>SmartCode — Core Recovery</title>
<style>
  body { background:#0B0F17; color:#E6EDF7; font-family:Segoe UI,system-ui,sans-serif; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }
  .card { max-width:520px; background:#111827; border:1px solid #1E293B; border-radius:12px; padding:28px; }
  h1 { font-size:18px; margin:0 0 8px; }
  p { font-size:13px; color:#94A3B8; line-height:1.5; }
  pre { background:#0B0F17; border:1px solid #334155; padding:12px; border-radius:8px; font-size:12px; color:#FDA4AF; overflow-x:auto; }
  button { margin-top:14px; background:#2563EB; color:#fff; border:0; border-radius:8px; padding:10px 16px; font-size:13px; cursor:pointer; }
</style></head>
<body><div class="card">
  <h1>SmartCode Core Server Recovery</h1>
  <p>The local SmartCode server encountered an unexpected error. Your project files and SQLite memory remain safely preserved on disk.</p>
  <pre>${escapedErr}</pre>
  <button onclick="window.smartcodeDesktop && window.smartcodeDesktop.restartCoreServer().then(() => location.href='${status.url}')">Restart Local Core Server</button>
</div></body></html>`)}`;
}

function createMainWindow(coreUrl: string): void {
  const saved = settingsStore?.get();
  const bounds = saved?.windowBounds || { width: 1440, height: 920 };

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0B0F17',
    title: 'SmartCode — Autonomous AI Software Development Platform',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  if (bounds.isMaximized) {
    mainWindow.maximize();
  }

  const persistWindowBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || !settingsStore) return;
    const isMaximized = mainWindow.isMaximized();
    const rect = mainWindow.getNormalBounds();
    try {
      settingsStore.update({
        windowBounds: {
          width: rect.width,
          height: rect.height,
          x: rect.x,
          y: rect.y,
          isMaximized,
        },
      });
    } catch {
      // ignore persistence error during shutdown
    }
  };

  mainWindow.on('resize', persistWindowBounds);
  mainWindow.on('move', persistWindowBounds);
  mainWindow.on('close', persistWindowBounds);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (
      url.startsWith('https://github.com/login/oauth/') ||
      url.startsWith('https://auth.openai.com/')
    ) {
      return { action: 'allow' };
    }
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(coreUrl) && !targetUrl.startsWith('data:text/html')) {
      event.preventDefault();
      if (targetUrl.startsWith('https://')) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  // Renderer crash recovery: reload automatically if renderer crashes unexpectedly
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (details.reason !== 'clean-exit') {
      void mainWindow.loadURL(coreUrl);
    }
  });

  void mainWindow.loadURL(coreUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerStrictIpcHandlers(
  store: DesktopSettingsStore,
  core: CoreServerSupervisor,
): void {
  const handlers = createSmartCodeIpcHandlers({
    getDesktopInfo: () => ({
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron,
      appVersion: app.getVersion(),
      userDataDir: getSafeDataDir(),
      workspacesDir: getDefaultWorkspacesDir(),
      dpapiEncryptionAvailable: safeStorage.isEncryptionAvailable(),
    }),
    settingsStore: store,
    getServerStatus: () => core.getStatus(),
    restartCoreServer: async () => {
      await core.restart();
      const status = core.getStatus();
      if (status.state === 'running' && mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(status.url);
      }
      return status;
    },
    pickWorkspaceDirectory: async () => {
      if (!mainWindow) return { cancelled: true, path: null };
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Local Project Workspace',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { cancelled: true, path: null };
      }
      return { cancelled: false, path: result.filePaths[0] };
    },
    encryptSecret: (plaintext: string) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('OS-level credential encryption is unavailable on this machine');
      }
      return safeStorage.encryptString(plaintext).toString('base64');
    },
    decryptSecret: (encryptedBase64: string) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('OS-level credential encryption is unavailable on this machine');
      }
      return safeStorage.decryptString(Buffer.from(encryptedBase64, 'base64'));
    },
    openInVSCode: (resolvedDir: string) => {
      const bin = process.platform === 'win32' ? 'code.cmd' : 'code';
      spawn(bin, [resolvedDir], {
        detached: true,
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      }).unref();
      return { launched: true };
    },
    openPathInExplorer: async (resolvedDir: string) => {
      const errMsg = await shell.openPath(resolvedDir);
      if (errMsg) {
        throw new Error(`Unable to open path in file explorer: ${errMsg}`);
      }
      return { opened: true };
    },
  });

  for (const channel of ALLOWED_IPC_CHANNELS) {
    ipcMain.handle(channel, (_event, arg) => handlers[channel](arg));
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    settingsStore = new DesktopSettingsStore(app.getPath('userData'), app.getVersion());
    const userSettings = settingsStore.get();
    const port = Number(process.env['PORT'] || userSettings.corePort || 3000);

    supervisor = new CoreServerSupervisor({
      port,
      dataDir: getSafeDataDir(),
      workspacesDir: getDefaultWorkspacesDir(),
      isPackaged: app.isPackaged,
      appRootDir: getAppRootDir(),
      autoRestartOnCrash: userSettings.autoRestartOnCrash,
      maxCrashRestarts: userSettings.maxCrashRestarts,
      onStatusChange: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('smartcode:core-status', status);
          if (status.state === 'crashed') {
            void mainWindow.loadURL(renderRecoveryErrorPage(status));
          }
        }
      },
    });

    registerStrictIpcHandlers(settingsStore, supervisor);

    if (!process.env['SMARTCODE_EXTERNAL_CORE']) {
      const health = await supervisor.start(18000);
      if (health.ok) {
        createMainWindow(supervisor.getUrl());
      } else {
        createMainWindow(renderRecoveryErrorPage(supervisor.getStatus()));
      }
    } else {
      createMainWindow(`http://127.0.0.1:${port}`);
    }
  });

  app.on('before-quit', (event) => {
    if (isQuitting) return;
    isQuitting = true;
    if (supervisor && supervisor.getStatus().state !== 'stopped') {
      event.preventDefault();
      void supervisor.stop().finally(() => {
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
