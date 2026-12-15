/**
 * Strict, validated Electron IPC handler definitions.
 * Decoupled from Electron singletons so every IPC contract, input guard,
 * path boundary check, and settings mutation can be unit-tested directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  CoreServerStatusSnapshot,
  DesktopSettingsStore,
  DesktopUserSettings,
} from './lifecycle';

export interface ElectronIpcDeps {
  getDesktopInfo: () => {
    platform: string;
    arch: string;
    electronVersion: string;
    appVersion: string;
    userDataDir: string;
    workspacesDir: string;
    dpapiEncryptionAvailable: boolean;
  };
  settingsStore: DesktopSettingsStore;
  getServerStatus: () => CoreServerStatusSnapshot;
  restartCoreServer: () => Promise<CoreServerStatusSnapshot>;
  pickWorkspaceDirectory: () => Promise<{ cancelled: boolean; path: string | null }>;
  encryptSecret: (plaintext: string) => string;
  decryptSecret: (encryptedBase64: string) => string;
  openInVSCode: (resolvedDirectory: string) => { launched: boolean };
  openPathInExplorer: (resolvedDirectory: string) => Promise<{ opened: boolean }>;
}

export const ALLOWED_IPC_CHANNELS = [
  'smartcode:get-desktop-info',
  'smartcode:get-settings',
  'smartcode:update-settings',
  'smartcode:get-server-status',
  'smartcode:restart-core-server',
  'smartcode:pick-workspace-directory',
  'smartcode:encrypt-secret',
  'smartcode:decrypt-secret',
  'smartcode:open-in-vscode',
  'smartcode:open-in-explorer',
] as const;

export type AllowedIpcChannel = (typeof ALLOWED_IPC_CHANNELS)[number];

export function validateExistingDirectoryArg(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0 || rawPath.includes('\0')) {
    throw new Error('A valid existing workspace directory path is required.');
  }
  const resolved = path.resolve(rawPath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error('Workspace path does not exist or is not a directory.');
  }
  return resolved;
}

export function createSmartCodeIpcHandlers(
  deps: ElectronIpcDeps,
): Record<AllowedIpcChannel, (arg?: unknown) => unknown | Promise<unknown>> {
  return {
    'smartcode:get-desktop-info': () => deps.getDesktopInfo(),

    'smartcode:get-settings': () => deps.settingsStore.get(),

    'smartcode:update-settings': (rawPatch: unknown) => {
      if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
        throw new Error('Settings update payload must be an object.');
      }
      const patch = rawPatch as Record<string, unknown>;
      const sanitized: Partial<Omit<DesktopUserSettings, 'schemaVersion' | 'updatedAt'>> = {};

      if (patch['corePort'] !== undefined) {
        if (
          typeof patch['corePort'] !== 'number' ||
          !Number.isInteger(patch['corePort']) ||
          patch['corePort'] < 1024 ||
          patch['corePort'] > 65535
        ) {
          throw new Error('corePort must be an integer between 1024 and 65535.');
        }
        sanitized.corePort = patch['corePort'];
      }

      if (patch['autoRestartOnCrash'] !== undefined) {
        if (typeof patch['autoRestartOnCrash'] !== 'boolean') {
          throw new Error('autoRestartOnCrash must be a boolean.');
        }
        sanitized.autoRestartOnCrash = patch['autoRestartOnCrash'];
      }

      if (patch['maxCrashRestarts'] !== undefined) {
        if (
          typeof patch['maxCrashRestarts'] !== 'number' ||
          !Number.isInteger(patch['maxCrashRestarts']) ||
          patch['maxCrashRestarts'] < 0 ||
          patch['maxCrashRestarts'] > 10
        ) {
          throw new Error('maxCrashRestarts must be an integer between 0 and 10.');
        }
        sanitized.maxCrashRestarts = patch['maxCrashRestarts'];
      }

      if (patch['lastActiveProjectId'] !== undefined) {
        if (
          patch['lastActiveProjectId'] !== null &&
          (typeof patch['lastActiveProjectId'] !== 'string' ||
            patch['lastActiveProjectId'].length > 128)
        ) {
          throw new Error('lastActiveProjectId must be a string or null.');
        }
        sanitized.lastActiveProjectId = patch['lastActiveProjectId'] as string | null;
      }

      return deps.settingsStore.update(sanitized);
    },

    'smartcode:get-server-status': () => deps.getServerStatus(),

    'smartcode:restart-core-server': async () => deps.restartCoreServer(),

    'smartcode:pick-workspace-directory': async () => deps.pickWorkspaceDirectory(),

    'smartcode:encrypt-secret': (plaintext: unknown) => {
      if (typeof plaintext !== 'string' || plaintext.length === 0 || plaintext.length > 4096) {
        throw new Error('Invalid secret payload');
      }
      return deps.encryptSecret(plaintext);
    },

    'smartcode:decrypt-secret': (encryptedBase64: unknown) => {
      if (
        typeof encryptedBase64 !== 'string' ||
        encryptedBase64.length === 0 ||
        encryptedBase64.length > 8192
      ) {
        throw new Error('Invalid encrypted secret payload');
      }
      return deps.decryptSecret(encryptedBase64);
    },

    'smartcode:open-in-vscode': (workspacePath: unknown) => {
      const resolved = validateExistingDirectoryArg(workspacePath);
      return deps.openInVSCode(resolved);
    },

    'smartcode:open-in-explorer': async (workspacePath: unknown) => {
      const resolved = validateExistingDirectoryArg(workspacePath);
      return deps.openPathInExplorer(resolved);
    },
  };
}
