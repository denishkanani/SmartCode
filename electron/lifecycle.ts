/**
 * SMARTCODE Electron Desktop Lifecycle, Health Checks, Crash Recovery & Persistent User Settings.
 * Pure Node.js module so all lifecycle, health-check, restart-backoff, and persistence logic
 * is directly testable with node:test in any environment.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

export interface DesktopWindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

export interface DesktopUserSettings {
  schemaVersion: number;
  appVersion: string;
  corePort: number;
  autoRestartOnCrash: boolean;
  maxCrashRestarts: number;
  lastActiveProjectId: string | null;
  windowBounds: DesktopWindowBounds;
  updatedAt: string;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopUserSettings = {
  schemaVersion: 1,
  appVersion: '1.0.0',
  corePort: 3000,
  autoRestartOnCrash: true,
  maxCrashRestarts: 4,
  lastActiveProjectId: null,
  windowBounds: {
    width: 1440,
    height: 920,
    isMaximized: false,
  },
  updatedAt: new Date(0).toISOString(),
};

/**
 * Atomic, upgrade-safe persistent settings store stored strictly inside userData.
 */
export class DesktopSettingsStore {
  private readonly filePath: string;
  private readonly appVersion: string;
  private cache: DesktopUserSettings;

  constructor(userDataDir: string, appVersion = '1.0.0') {
    this.filePath = path.join(path.resolve(userDataDir), 'smartcode-desktop-settings.json');
    this.appVersion = appVersion;
    this.cache = this.loadFromDisk();
  }

  private loadFromDisk(): DesktopUserSettings {
    try {
      if (!fs.existsSync(this.filePath)) {
        return {
          ...DEFAULT_DESKTOP_SETTINGS,
          appVersion: this.appVersion,
          updatedAt: new Date().toISOString(),
        };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<DesktopUserSettings>;
      const bounds = raw.windowBounds || DEFAULT_DESKTOP_SETTINGS.windowBounds;
      const safePort =
        typeof raw.corePort === 'number' && Number.isInteger(raw.corePort) && raw.corePort >= 1024 && raw.corePort <= 65535
          ? raw.corePort
          : DEFAULT_DESKTOP_SETTINGS.corePort;
      return {
        schemaVersion: 1,
        appVersion: this.appVersion,
        corePort: safePort,
        autoRestartOnCrash:
          typeof raw.autoRestartOnCrash === 'boolean'
            ? raw.autoRestartOnCrash
            : DEFAULT_DESKTOP_SETTINGS.autoRestartOnCrash,
        maxCrashRestarts:
          typeof raw.maxCrashRestarts === 'number' && raw.maxCrashRestarts >= 0 && raw.maxCrashRestarts <= 10
            ? Math.floor(raw.maxCrashRestarts)
            : DEFAULT_DESKTOP_SETTINGS.maxCrashRestarts,
        lastActiveProjectId:
          typeof raw.lastActiveProjectId === 'string' && raw.lastActiveProjectId.length > 0
            ? raw.lastActiveProjectId
            : null,
        windowBounds: {
          width: Math.max(960, Math.min(3840, Number(bounds.width) || 1440)),
          height: Math.max(640, Math.min(2160, Number(bounds.height) || 920)),
          x: typeof bounds.x === 'number' && Number.isFinite(bounds.x) ? bounds.x : undefined,
          y: typeof bounds.y === 'number' && Number.isFinite(bounds.y) ? bounds.y : undefined,
          isMaximized: Boolean(bounds.isMaximized),
        },
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      };
    } catch {
      // Preserve corrupted settings file as backup before falling back to safe defaults
      try {
        if (fs.existsSync(this.filePath)) {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}.bak`);
        }
      } catch {
        // ignore backup error
      }
      return {
        ...DEFAULT_DESKTOP_SETTINGS,
        appVersion: this.appVersion,
        updatedAt: new Date().toISOString(),
      };
    }
  }

  get(): DesktopUserSettings {
    return {
      ...this.cache,
      windowBounds: { ...this.cache.windowBounds },
    };
  }

  update(patch: Partial<Omit<DesktopUserSettings, 'schemaVersion' | 'updatedAt'>>): DesktopUserSettings {
    const next: DesktopUserSettings = {
      ...this.cache,
      ...patch,
      schemaVersion: 1,
      appVersion: this.appVersion,
      windowBounds: patch.windowBounds
        ? {
            width: Math.max(960, Math.min(3840, Number(patch.windowBounds.width) || this.cache.windowBounds.width)),
            height: Math.max(640, Math.min(2160, Number(patch.windowBounds.height) || this.cache.windowBounds.height)),
            x:
              typeof patch.windowBounds.x === 'number' && Number.isFinite(patch.windowBounds.x)
                ? patch.windowBounds.x
                : this.cache.windowBounds.x,
            y:
              typeof patch.windowBounds.y === 'number' && Number.isFinite(patch.windowBounds.y)
                ? patch.windowBounds.y
                : this.cache.windowBounds.y,
            isMaximized:
              typeof patch.windowBounds.isMaximized === 'boolean'
                ? patch.windowBounds.isMaximized
                : this.cache.windowBounds.isMaximized,
          }
        : { ...this.cache.windowBounds },
      updatedAt: new Date().toISOString(),
    };

    if (
      typeof next.corePort !== 'number' ||
      !Number.isInteger(next.corePort) ||
      next.corePort < 1024 ||
      next.corePort > 65535
    ) {
      throw new Error('corePort must be an integer between 1024 and 65535.');
    }

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, this.filePath);
    this.cache = next;
    return this.get();
  }

  getFilePath(): string {
    return this.filePath;
  }
}

export interface CoreHealthCheckResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error?: string;
}

export function checkServerHealthOnce(healthUrl: string, timeoutMs = 2000): Promise<CoreHealthCheckResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    try {
      const req = http.get(healthUrl, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString('utf8');
        });
        res.on('end', () => {
          const latencyMs = Date.now() - started;
          const ok = res.statusCode === 200 && body.includes('"ok":true');
          resolve({
            ok,
            statusCode: res.statusCode ?? null,
            latencyMs,
            error: ok ? undefined : `Unexpected health response (${res.statusCode})`,
          });
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({
          ok: false,
          statusCode: null,
          latencyMs: Date.now() - started,
          error: 'Health check timed out',
        });
      });

      req.on('error', (err) => {
        resolve({
          ok: false,
          statusCode: null,
          latencyMs: Date.now() - started,
          error: err.message,
        });
      });
    } catch (err) {
      resolve({
        ok: false,
        statusCode: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Health check error',
      });
    }
  });
}

export async function waitForServerHealth(
  healthUrl: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<CoreHealthCheckResult> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const intervalMs = opts.intervalMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  let last: CoreHealthCheckResult = { ok: false, statusCode: null, latencyMs: 0, error: 'Not checked yet' };

  while (Date.now() < deadline) {
    last = await checkServerHealthOnce(healthUrl, Math.min(2000, Math.max(300, deadline - Date.now())));
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}

/**
 * Cross-platform process tree termination helper.
 * On Windows, invokes `taskkill /PID <pid> /T /F` (validated positive integer PID, shell: false)
 * so child Node/PowerShell processes are terminated cleanly without orphans.
 */
export function terminateProcessTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;

  if (platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true,
      });
      return;
    } catch {
      // Fallback to Node kill
    }
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
}

export type CoreServerState = 'stopped' | 'starting' | 'running' | 'restarting' | 'crashed';

export interface CoreServerStatusSnapshot {
  state: CoreServerState;
  url: string;
  pid: number | null;
  restartCount: number;
  lastError: string | null;
  lastHealthyAt: string | null;
}

export interface CoreServerSupervisorOptions {
  port: number;
  dataDir: string;
  workspacesDir: string;
  isPackaged: boolean;
  appRootDir: string;
  nodeExecPath?: string;
  autoRestartOnCrash?: boolean;
  maxCrashRestarts?: number;
  healthCheckIntervalMs?: number;
  spawnCommandOverride?: { command: string; args: string[]; env?: NodeJS.ProcessEnv };
  onStatusChange?: (status: CoreServerStatusSnapshot) => void;
}

/**
 * Manages local SmartCode Node.js core server startup, health checks, crash recovery,
 * and clean shutdown inside Electron.
 */
export class CoreServerSupervisor {
  private readonly opts: CoreServerSupervisorOptions;
  private child: ChildProcess | null = null;
  private state: CoreServerState = 'stopped';
  private restartCount = 0;
  private lastError: string | null = null;
  private lastHealthyAt: string | null = null;
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;

  constructor(opts: CoreServerSupervisorOptions) {
    this.opts = opts;
  }

  getUrl(): string {
    return `http://127.0.0.1:${this.opts.port}`;
  }

  getHealthUrl(): string {
    return `${this.getUrl()}/api/health`;
  }

  getStatus(): CoreServerStatusSnapshot {
    return {
      state: this.state,
      url: this.getUrl(),
      pid: this.child?.pid ?? null,
      restartCount: this.restartCount,
      lastError: this.lastError,
      lastHealthyAt: this.lastHealthyAt,
    };
  }

  private emitStatus(nextState: CoreServerState, error?: string | null): void {
    this.state = nextState;
    if (error !== undefined) {
      this.lastError = error;
    }
    this.opts.onStatusChange?.(this.getStatus());
  }

  private resolveLaunchSpec(): { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(this.opts.port),
      SMARTCODE_DATA_DIR: this.opts.dataDir,
      SMARTCODE_WORKSPACES_DIR: this.opts.workspacesDir,
      NODE_ENV: this.opts.isPackaged ? 'production' : 'development',
    };

    if (this.opts.spawnCommandOverride) {
      return {
        command: this.opts.spawnCommandOverride.command,
        args: this.opts.spawnCommandOverride.args,
        cwd: this.opts.appRootDir,
        env: { ...baseEnv, ...(this.opts.spawnCommandOverride.env || {}) },
      };
    }

    if (this.opts.isPackaged) {
      const bundledServer = path.join(this.opts.appRootDir, 'dist-server', 'server.cjs');
      return {
        command: this.opts.nodeExecPath || process.execPath,
        args: [bundledServer],
        cwd: this.opts.appRootDir,
        env: {
          ...baseEnv,
          // CRITICAL on Electron: run process.execPath as Node.js rather than launching a second GUI window
          ELECTRON_RUN_AS_NODE: '1',
        },
      };
    }

    const tsxCli = path.join(this.opts.appRootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const serverTs = path.join(this.opts.appRootDir, 'server.ts');
    if (fs.existsSync(tsxCli)) {
      return {
        command: this.opts.nodeExecPath || process.execPath,
        args: [tsxCli, serverTs],
        cwd: this.opts.appRootDir,
        env: {
          ...baseEnv,
          ELECTRON_RUN_AS_NODE: '1',
        },
      };
    }

    const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    return {
      command: npxBin,
      args: ['tsx', serverTs],
      cwd: this.opts.appRootDir,
      env: baseEnv,
    };
  }

  async start(waitTimeoutMs = 15000): Promise<CoreHealthCheckResult> {
    this.stopping = false;
    this.clearTimers();
    this.emitStatus('starting', null);

    const spec = this.resolveLaunchSpec();
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    let recentStderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      recentStderr = (recentStderr + chunk.toString('utf8')).slice(-2000);
    });

    child.on('error', (err) => {
      if (this.stopping) return;
      this.handleUnexpectedExit(-1, err.message);
    });

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      if (this.stopping) {
        this.emitStatus('stopped', null);
        return;
      }
      const detail = recentStderr.trim() || `Core server exited unexpectedly (code=${code}, signal=${signal})`;
      this.handleUnexpectedExit(code ?? -1, detail);
    });

    const health = await waitForServerHealth(this.getHealthUrl(), {
      timeoutMs: waitTimeoutMs,
      intervalMs: 200,
    });

    if (health.ok) {
      this.lastHealthyAt = new Date().toISOString();
      this.emitStatus('running', null);
      this.startPeriodicHealthChecks();
    } else if (!this.stopping && this.state === 'starting') {
      this.emitStatus('crashed', health.error || 'Core server failed startup health check');
    }

    return health;
  }

  private startPeriodicHealthChecks(): void {
    const intervalMs = this.opts.healthCheckIntervalMs ?? 10000;
    if (intervalMs <= 0) return;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = setInterval(async () => {
      if (this.stopping || this.state !== 'running') return;
      const res = await checkServerHealthOnce(this.getHealthUrl(), 2500);
      if (res.ok) {
        this.lastHealthyAt = new Date().toISOString();
      } else {
        this.lastError = res.error || 'Periodic health check failed';
        this.opts.onStatusChange?.(this.getStatus());
      }
    }, intervalMs);
  }

  private handleUnexpectedExit(_code: number, detail: string): void {
    const maxRestarts = this.opts.maxCrashRestarts ?? 4;
    const autoRestart = this.opts.autoRestartOnCrash ?? true;

    if (autoRestart && this.restartCount < maxRestarts) {
      this.restartCount += 1;
      const backoffMs = Math.min(8000, 500 * Math.pow(2, this.restartCount - 1));
      this.emitStatus('restarting', `${detail} (attempt ${this.restartCount}/${maxRestarts})`);
      this.restartTimer = setTimeout(() => {
        if (!this.stopping) {
          void this.start(15000);
        }
      }, backoffMs);
    } else {
      this.emitStatus('crashed', detail);
    }
  }

  async restart(): Promise<CoreHealthCheckResult> {
    await this.stop();
    this.restartCount = 0;
    return this.start();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearTimers();
    const proc = this.child;
    if (!proc) {
      this.emitStatus('stopped', null);
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.child = null;
        this.emitStatus('stopped', null);
        resolve();
      };

      const forceTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        done();
      }, 2500);

      proc.once('exit', () => {
        clearTimeout(forceTimer);
        done();
      });

      terminateProcessTree(proc);
    });
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }
}
