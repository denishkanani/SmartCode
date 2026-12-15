import { contextBridge, ipcRenderer } from 'electron';
import type { CoreServerStatusSnapshot, DesktopUserSettings } from './lifecycle';

export interface SmartCodeDesktopBridge {
  getDesktopInfo: () => Promise<{
    platform: string;
    arch: string;
    electronVersion: string;
    appVersion: string;
    userDataDir: string;
    workspacesDir: string;
    dpapiEncryptionAvailable: boolean;
  }>;
  getSettings: () => Promise<DesktopUserSettings>;
  updateSettings: (
    patch: Partial<Pick<DesktopUserSettings, 'corePort' | 'autoRestartOnCrash' | 'maxCrashRestarts' | 'lastActiveProjectId'>>,
  ) => Promise<DesktopUserSettings>;
  getServerStatus: () => Promise<CoreServerStatusSnapshot>;
  restartCoreServer: () => Promise<CoreServerStatusSnapshot>;
  pickWorkspaceDirectory: () => Promise<{ cancelled: boolean; path: string | null }>;
  openInVSCode: (workspacePath: string) => Promise<{ launched: boolean }>;
  openPathInExplorer: (workspacePath: string) => Promise<{ opened: boolean }>;
  onCoreStatusChanged: (listener: (status: CoreServerStatusSnapshot) => void) => () => void;
}

const desktopApi: SmartCodeDesktopBridge = {
  getDesktopInfo: () => ipcRenderer.invoke('smartcode:get-desktop-info'),
  getSettings: () => ipcRenderer.invoke('smartcode:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('smartcode:update-settings', patch),
  getServerStatus: () => ipcRenderer.invoke('smartcode:get-server-status'),
  restartCoreServer: () => ipcRenderer.invoke('smartcode:restart-core-server'),
  pickWorkspaceDirectory: () => ipcRenderer.invoke('smartcode:pick-workspace-directory'),
  openInVSCode: (workspacePath: string) =>
    ipcRenderer.invoke('smartcode:open-in-vscode', workspacePath),
  openPathInExplorer: (workspacePath: string) =>
    ipcRenderer.invoke('smartcode:open-in-explorer', workspacePath),
  onCoreStatusChanged: (listener) => {
    const handler = (_event: unknown, status: CoreServerStatusSnapshot) => listener(status);
    ipcRenderer.on('smartcode:core-status', handler);
    return () => {
      ipcRenderer.removeListener('smartcode:core-status', handler);
    };
  },
};

contextBridge.exposeInMainWorld('smartcodeDesktop', desktopApi);
