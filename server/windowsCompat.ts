/**
 * Cross-platform Windows 10/11 compatibility helpers for paths, reserved filenames,
 * process tree termination, binary resolution, and subprocess environments.
 */
import { execFileSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';

const WINDOWS_RESERVED_BASENAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * Normalizes a workspace-relative path safely across POSIX and Windows:
 * - Converts backslashes to forward slashes.
 * - Rejects Windows drive prefixes (C:\...), UNC paths (\\host\share), null bytes,
 *   and Windows reserved device names (CON, NUL, PRN, AUX, COM1-9, LPT1-9).
 */
export function normalizeWorkspaceRelativePath(rawRelativePath: string): string {
  if (rawRelativePath.includes('\0')) {
    throw new Error('Invalid null byte in file path');
  }

  const trimmed = rawRelativePath.trim();
  if (!trimmed || trimmed === '.' || trimmed === '/' || trimmed === '\\') {
    return '';
  }

  // Reject Windows drive letter paths (e.g., C:\Windows\System32 or C:foo) and UNC paths (\\server\share)
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error('Access denied: absolute drive or UNC paths are not allowed as workspace-relative paths');
  }

  const posixStyle = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const rawSegments = posixStyle.split('/').filter(Boolean);
  const segments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '.') {
      continue;
    }
    if (seg === '..') {
      throw new Error('Access denied: path traversal segment ".." escapes authorized workspace root');
    }
    const baseWithoutExt = seg.split('.')[0]?.toUpperCase() || '';
    if (WINDOWS_RESERVED_BASENAMES.has(baseWithoutExt)) {
      throw new Error(`Invalid Windows reserved device filename: "${seg}"`);
    }
    if (/[<>:"|?*]/.test(seg)) {
      throw new Error(`Invalid Windows filename character in segment: "${seg}"`);
    }
    if (seg.endsWith(' ') || seg.endsWith('.')) {
      throw new Error(`Invalid Windows trailing space or dot in segment: "${seg}"`);
    }
    segments.push(seg);
  }

  return segments.join('/');
}

/**
 * Checks whether `candidatePath` is equal to or strictly inside `baseDir`,
 * handling case-insensitive drive letters and path comparisons on Windows (`win32`).
 */
export function isPathInsideBoundary(
  baseDir: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const normBase = pathImpl.resolve(baseDir);
  const normCandidate = pathImpl.resolve(candidatePath);

  const cmpBase = platform === 'win32' ? normBase.toLowerCase() : normBase;
  const cmpCandidate = platform === 'win32' ? normCandidate.toLowerCase() : normCandidate;
  const sep = pathImpl.sep;
  const baseWithSep = cmpBase.endsWith(sep) ? cmpBase : cmpBase + sep;

  return cmpCandidate === cmpBase || cmpCandidate.startsWith(baseWithSep);
}

/**
 * Resolves the platform-appropriate binary name for Windows 10/11 vs POSIX.
 */
export function resolvePlatformBinary(
  tool: 'git' | 'code' | 'codex' | 'node' | 'pwsh' | 'powershell' | 'cmd',
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    switch (tool) {
      case 'git':
        return 'git.exe';
      case 'code':
        return 'code.cmd';
      case 'codex':
        return 'codex.cmd';
      case 'node':
        return 'node.exe';
      case 'pwsh':
        return 'pwsh.exe';
      case 'powershell':
        return 'powershell.exe';
      case 'cmd':
        return 'cmd.exe';
    }
  }
  return tool;
}

/**
 * Builds a clean subprocess environment that preserves Windows system variables
 * (`SystemRoot`, `ComSpec`, `PATHEXT`, `APPDATA`, `USERPROFILE`, `Path`) while
 * scrubbing SmartCode server secrets.
 */
export function buildSafeSubprocessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    GEMINI_API_KEY: '',
    OPENAI_API_KEY: '',
    GITHUB_CLIENT_SECRET: '',
    SMARTCODE_SESSION_SECRET: '',
  };
  delete env['NODE_TEST_CONTEXT'];
  return env;
}

/**
 * Cleanly terminates a running process tree across Windows (`taskkill /PID /T [/F]`) and POSIX.
 */
export function killChildProcessTree(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  opts?: { force?: boolean },
): boolean {
  const force = Boolean(opts?.force);
  const pid = child.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    try {
      return child.kill(force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      return false;
    }
  }

  if (platform === 'win32') {
    const args = force ? ['/PID', String(pid), '/T', '/F'] : ['/PID', String(pid), '/T'];
    try {
      execFileSync('taskkill.exe', args, {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true,
      });
      return true;
    } catch {
      // Fall back to child.kill below
    }
  }

  try {
    return child.kill(force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    return false;
  }
}
