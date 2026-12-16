import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertTerminalLogBelongsToProject,
  assertTerminalSessionBelongsToProject,
  createApproval,
  createTerminalSessionRecord,
  getDataDir,
  getDb,
  getProjectById,
  getProjectSettings,
  getTerminalLogById,
  getTerminalSessionById,
  listTerminalSessions as listDbTerminalSessions,
  logActivity,
  newId,
  nowIso,
  updateTerminalSessionRecord,
} from './db.ts';
import { recordProjectError } from './memory.ts';
import { classifyCommandRisk, redactSecrets, resolveSafeWorkspacePath } from './security.ts';
import {
  cleanupAbandonedStreamChannels,
  closeStreamChannel,
  createStreamChannel,
  emitStreamEvent,
} from './streamHub.ts';
import {
  buildSafeSubprocessEnv,
  isPathInsideBoundary,
  killChildProcessTree,
  resolvePlatformBinary,
} from './windowsCompat.ts';
import type {
  ApprovalRecord,
  CommandClassification,
  RunningCommandSummary,
  TerminalLogRecord,
  TerminalSessionRecord,
} from '../src/types/smartcode.ts';

const MAX_DB_OUTPUT_BYTES = 128_000;
const MAX_OVERFLOW_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const GRACEFUL_KILL_WAIT_MS = 1200;

interface RunningProcessEntry {
  logId: string;
  projectId: string;
  terminalSessionId: string | null;
  cwd: string;
  pid: number | null;
  command: string;
  child: ChildProcess;
  startedAt: string;
  startedAtMs: number;
  killRequested: boolean;
}

const activeProcesses = new Map<string, RunningProcessEntry>();

export function getTerminalStreamId(logId: string): string {
  return `terminal:${logId}`;
}

export function getTerminalSessionStreamId(sessionId: string): string {
  return `term-sess:${sessionId}`;
}

function getTerminalOverflowFilePath(logId: string, stream: 'stdout' | 'stderr'): string {
  const safeLogId = logId.replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = path.join(getDataDir(), 'terminal-output');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${safeLogId}.${stream}.log`);
}

function emitToTerminalAndSession(
  logId: string,
  terminalSessionId: string | null | undefined,
  event: string,
  data: Record<string, unknown>,
): void {
  emitStreamEvent(getTerminalStreamId(logId), event, data);
  if (terminalSessionId) {
    emitStreamEvent(getTerminalSessionStreamId(terminalSessionId), event, {
      ...data,
      terminalSessionId,
    });
  }
}

export interface ShellCapabilities {
  platform: NodeJS.Platform;
  defaultShell: string;
  availableShells: Array<{ id: string; label: string; available: boolean }>;
  windowsTerminalAvailable: boolean;
}

function commandExists(bin: string, args: string[] = ['--version']): boolean {
  try {
    execFileSync(bin, args, { stdio: 'ignore', timeout: 2000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

let cachedShellCapabilities: { at: number; value: ShellCapabilities } | null = null;

export function detectShellCapabilities(forceRefresh = false): ShellCapabilities {
  if (!forceRefresh && cachedShellCapabilities && Date.now() - cachedShellCapabilities.at < 30_000) {
    return cachedShellCapabilities.value;
  }

  const platform = process.platform;
  let value: ShellCapabilities;

  if (platform === 'win32') {
    const hasPwsh = commandExists('pwsh.exe', [
      '-NoLogo',
      '-NoProfile',
      '-Command',
      '$PSVersionTable.PSVersion.ToString()',
    ]);
    const hasWindowsPowerShell = commandExists('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-Command',
      'echo ok',
    ]);
    const hasCmd = commandExists('cmd.exe', ['/d', '/c', 'echo ok']);
    const hasWt = commandExists('wt.exe', ['--version']);
    value = {
      platform,
      defaultShell: hasPwsh ? 'pwsh' : hasWindowsPowerShell ? 'powershell' : 'cmd',
      availableShells: [
        { id: 'powershell', label: 'Windows PowerShell', available: hasWindowsPowerShell },
        { id: 'pwsh', label: 'PowerShell 7 (pwsh)', available: hasPwsh },
        { id: 'cmd', label: 'Command Prompt (cmd.exe)', available: hasCmd },
      ],
      windowsTerminalAvailable: hasWt,
    };
  } else {
    const hasBash = fs.existsSync('/bin/bash') || commandExists('bash', ['--version']);
    const hasSh = fs.existsSync('/bin/sh') || commandExists('sh', ['-c', 'echo ok']);
    const hasZsh = fs.existsSync('/bin/zsh') || fs.existsSync('/usr/bin/zsh') || commandExists('zsh', ['--version']);
    const hasPwsh = commandExists('pwsh', ['--version']);
    const availableShells = [
      { id: 'bash', label: 'Bash (/bin/bash)', available: hasBash },
      { id: 'sh', label: 'POSIX Shell (/bin/sh)', available: hasSh },
      ...(hasZsh ? [{ id: 'zsh', label: 'Zsh', available: true }] : []),
      { id: 'powershell', label: 'PowerShell (pwsh)', available: hasPwsh },
    ];
    value = {
      platform,
      defaultShell: hasBash ? 'bash' : 'sh',
      availableShells,
      windowsTerminalAvailable: false,
    };
  }

  cachedShellCapabilities = { at: Date.now(), value };
  return value;
}

export function resolveShellInvocation(
  shell: string,
  command: string,
  platform: NodeJS.Platform = process.platform,
): { bin: string; args: string[]; label: string } {
  const normalized = (shell || '').trim().toLowerCase();

  if (platform === 'win32') {
    if (normalized === 'pwsh' || normalized === 'pwsh.exe') {
      return {
        bin: resolvePlatformBinary('pwsh', 'win32'),
        args: ['-NoLogo', '-NoProfile', '-Command', command],
        label: 'pwsh',
      };
    }
    if (normalized === 'cmd' || normalized === 'cmd.exe') {
      return {
        bin: resolvePlatformBinary('cmd', 'win32'),
        args: ['/d', '/s', '/c', command],
        label: 'cmd',
      };
    }
    return {
      bin: resolvePlatformBinary('powershell', 'win32'),
      args: ['-NoLogo', '-NoProfile', '-Command', command],
      label: 'powershell',
    };
  }

  if (normalized === 'sh') {
    return { bin: '/bin/sh', args: ['-c', command], label: 'sh' };
  }
  if (normalized === 'zsh') {
    const zshBin = fs.existsSync('/bin/zsh') ? '/bin/zsh' : 'zsh';
    return { bin: zshBin, args: ['-c', command], label: 'zsh' };
  }
  if (normalized === 'pwsh' || normalized === 'powershell') {
    return { bin: 'pwsh', args: ['-NoLogo', '-NoProfile', '-Command', command], label: 'powershell' };
  }
  const bashBin = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';
  return { bin: bashBin, args: ['-lc', command], label: 'bash' };
}

/**
 * Resolves a working directory path strictly inside the project's authorized rootPath.
 * Supports Windows/POSIX relative segments, spaces, Unicode names, and symlink verification.
 */
export function resolveWorkspaceCwd(
  workspaceRoot: string,
  rawTarget?: string | null,
  baseCwd?: string | null,
): string {
  const realRoot = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);

  if (!rawTarget || !rawTarget.trim() || rawTarget.trim() === '.' || rawTarget.trim() === '/') {
    const base = baseCwd && isPathInsideBoundary(realRoot, baseCwd) ? path.resolve(baseCwd) : realRoot;
    if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
      return fs.realpathSync(base);
    }
    return realRoot;
  }

  const trimmed = rawTarget.trim();
  const effectiveBase =
    baseCwd && isPathInsideBoundary(realRoot, baseCwd) ? path.resolve(baseCwd) : realRoot;

  let candidate: string;
  if (path.isAbsolute(trimmed)) {
    candidate = path.resolve(trimmed);
  } else {
    candidate = path.resolve(effectiveBase, trimmed);
  }

  if (!isPathInsideBoundary(realRoot, candidate)) {
    throw new Error('Access denied: working directory escapes authorized workspace root.');
  }

  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
    // Also attempt strict relative resolution via resolveSafeWorkspacePath for clean error details
    const rel = path.relative(realRoot, candidate);
    resolveSafeWorkspacePath(realRoot, rel || '.');
    throw new Error(`Working directory does not exist or is not a directory: "${trimmed}"`);
  }

  const realCandidate = fs.realpathSync(candidate);
  if (!isPathInsideBoundary(realRoot, realCandidate)) {
    throw new Error('Access denied: symbolic link working directory escapes authorized workspace root.');
  }
  return realCandidate;
}

export function createTerminalSession(input: {
  projectId: string;
  title?: string;
  shell?: string;
  cwd?: string;
}): TerminalSessionRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const caps = detectShellCapabilities();
  const settings = getProjectSettings(project.id);
  const preferredShell =
    input.shell?.trim() || settings.defaultShell || caps.defaultShell;
  const invocation = resolveShellInvocation(preferredShell, '');
  const resolvedCwd = resolveWorkspaceCwd(project.rootPath, input.cwd);

  const existingCount = listDbTerminalSessions(project.id, { includeClosed: true }).length;
  const title = input.title?.trim() || `Terminal ${existingCount + 1}`;

  const session = createTerminalSessionRecord({
    projectId: project.id,
    title,
    shell: invocation.label,
    cwd: resolvedCwd,
  });

  const streamId = getTerminalSessionStreamId(session.id);
  createStreamChannel(streamId, {
    metadata: { terminalSessionId: session.id, projectId: project.id },
  });
  emitStreamEvent(streamId, 'terminal_created', {
    session,
    projectId: project.id,
  });

  logActivity(project.id, 'terminal', `Created terminal session "${session.title}" (${session.shell})`, 'info');
  return session;
}

export function getOrCreateDefaultTerminalSession(projectId: string): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const openSessions = listDbTerminalSessions(project.id, { includeClosed: false });
  if (openSessions.length > 0) {
    const active = openSessions[0]!;
    createStreamChannel(getTerminalSessionStreamId(active.id), {
      metadata: { terminalSessionId: active.id, projectId: project.id },
    });
    return active;
  }
  return createTerminalSession({ projectId: project.id, title: 'Terminal 1' });
}

export function updateTerminalSessionCwd(
  projectId: string,
  sessionId: string,
  targetPath: string,
): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const session = assertTerminalSessionBelongsToProject(sessionId, project.id);
  if (session.status === 'closed') {
    throw new Error('Cannot change directory on a closed terminal session.');
  }
  const nextCwd = resolveWorkspaceCwd(project.rootPath, targetPath, session.cwd);
  const updated = updateTerminalSessionRecord(session.id, { cwd: nextCwd });
  emitStreamEvent(getTerminalSessionStreamId(session.id), 'progress', {
    terminalSessionId: session.id,
    cwd: nextCwd,
    message: `Changed working directory to ${nextCwd}`,
  });
  return updated;
}

export function restartTerminalSession(
  projectId: string,
  sessionId: string,
  opts?: { shell?: string; title?: string },
): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const session = assertTerminalSessionBelongsToProject(sessionId, project.id);

  if (session.activeLogId && activeProcesses.has(session.activeLogId)) {
    cancelRunningProcess(session.activeLogId, project.id);
  }

  const nextShell = opts?.shell?.trim()
    ? resolveShellInvocation(opts.shell.trim(), '').label
    : session.shell;

  let nextCwd = project.rootPath;
  try {
    nextCwd = resolveWorkspaceCwd(project.rootPath, session.cwd);
  } catch {
    nextCwd = resolveWorkspaceCwd(project.rootPath);
  }

  const updated = updateTerminalSessionRecord(session.id, {
    title: opts?.title?.trim() || session.title,
    shell: nextShell,
    cwd: nextCwd,
    status: 'ready',
    pid: null,
    activeLogId: null,
    closedAt: null,
  });

  const streamId = getTerminalSessionStreamId(session.id);
  createStreamChannel(streamId, {
    metadata: { terminalSessionId: session.id, projectId: project.id },
  });
  emitStreamEvent(streamId, 'terminal_created', {
    session: updated,
    restarted: true,
    projectId: project.id,
  });

  logActivity(project.id, 'terminal', `Restarted terminal session "${updated.title}"`, 'info');
  return updated;
}

export function closeTerminalSession(projectId: string, sessionId: string): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const session = assertTerminalSessionBelongsToProject(sessionId, project.id);

  if (session.activeLogId && activeProcesses.has(session.activeLogId)) {
    cancelRunningProcess(session.activeLogId, project.id);
  }

  const closedAt = nowIso();
  const updated = updateTerminalSessionRecord(session.id, {
    status: 'closed',
    pid: null,
    activeLogId: null,
    closedAt,
  });

  const streamId = getTerminalSessionStreamId(session.id);
  emitStreamEvent(streamId, 'terminal_closed', {
    terminalSessionId: session.id,
    projectId: project.id,
    closedAt,
  });
  closeStreamChannel(streamId);

  logActivity(project.id, 'terminal', `Closed terminal session "${session.title}"`, 'info');
  return updated;
}

export function renameTerminalSession(
  projectId: string,
  sessionId: string,
  title: string,
): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const session = assertTerminalSessionBelongsToProject(sessionId, project.id);
  const clean = title.trim().slice(0, 60);
  if (!clean) throw new Error('Terminal session label cannot be empty.');
  const updated = updateTerminalSessionRecord(session.id, { title: clean });
  logActivity(project.id, 'terminal', `Renamed terminal session to "${clean}"`, 'info');
  return updated;
}

export function resizeTerminalSession(
  projectId: string,
  sessionId: string,
  cols: number,
  rows: number,
): TerminalSessionRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const session = assertTerminalSessionBelongsToProject(sessionId, project.id);
  const clampedCols = Math.max(20, Math.min(400, Math.round(cols)));
  const clampedRows = Math.max(5, Math.min(120, Math.round(rows)));
  return updateTerminalSessionRecord(session.id, { cols: clampedCols, rows: clampedRows });
}

export function getTerminalCommandHistory(
  projectId: string,
  opts?: { terminalSessionId?: string; search?: string; limit?: number },
): Array<{ command: string; shell: string; cwd: string; status: string; startedAt: string; exitCode: number | null }> {
  const db = getDb();
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 80));
  const rows = opts?.terminalSessionId
    ? (db
        .prepare(
          `SELECT command, shell, cwd, status, started_at, exit_code
           FROM terminal_logs
           WHERE project_id = ? AND terminal_session_id = ?
           ORDER BY started_at DESC LIMIT 250`,
        )
        .all(projectId, opts.terminalSessionId) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT command, shell, cwd, status, started_at, exit_code
           FROM terminal_logs
           WHERE project_id = ?
           ORDER BY started_at DESC LIMIT 250`,
        )
        .all(projectId) as Array<Record<string, unknown>>);

  const searchNeedle = (opts?.search || '').trim().toLowerCase();
  const seen = new Set<string>();
  const out: Array<{ command: string; shell: string; cwd: string; status: string; startedAt: string; exitCode: number | null }> = [];
  for (const row of rows) {
    const cmd = redactSecrets(String(row['command'] || '').trim());
    if (!cmd) continue;
    if (searchNeedle && !cmd.toLowerCase().includes(searchNeedle)) continue;
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    out.push({
      command: cmd,
      shell: String(row['shell'] || 'bash'),
      cwd: String(row['cwd'] || ''),
      status: String(row['status'] || 'completed'),
      startedAt: String(row['started_at'] || ''),
      exitCode: row['exit_code'] !== null && row['exit_code'] !== undefined ? Number(row['exit_code']) : null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function listRunningProcesses(projectId?: string): RunningCommandSummary[] {
  const result: RunningCommandSummary[] = [];
  for (const entry of activeProcesses.values()) {
    if (!projectId || entry.projectId === projectId) {
      result.push({
        logId: entry.logId,
        terminalSessionId: entry.terminalSessionId,
        projectId: entry.projectId,
        pid: entry.pid,
        cwd: entry.cwd,
        command: entry.command,
        startedAt: entry.startedAt,
      });
    }
  }
  return result;
}

export function cancelRunningProcess(logId: string, expectedProjectId?: string): boolean {
  const entry = activeProcesses.get(logId);
  if (expectedProjectId) {
    if (entry && entry.projectId !== expectedProjectId) {
      throw new Error('Workspace isolation violation: cannot cancel another project process.');
    }
    if (!entry) {
      const log = getTerminalLogById(logId);
      if (log && log.projectId !== expectedProjectId) {
        throw new Error('Workspace isolation violation: cannot cancel another project process.');
      }
    }
  }
  if (!entry) return false;

  entry.killRequested = true;
  const killed = killChildProcessTree(entry.child, process.platform, { force: false });

  const forceTimer = setTimeout(() => {
    if (entry.child.exitCode === null) {
      try {
        killChildProcessTree(entry.child, process.platform, { force: true });
      } catch {
        // ignore
      }
    }
  }, GRACEFUL_KILL_WAIT_MS);
  forceTimer.unref?.();

  const finishedAt = nowIso();
  const durationMs = Math.max(0, Date.now() - entry.startedAtMs);
  const db = getDb();
  try {
    db.prepare(
      `UPDATE terminal_logs SET status = 'cancelled', duration_ms = ?, finished_at = ?, pid = NULL WHERE id = ?`,
    ).run(durationMs, finishedAt, logId);
    if (entry.terminalSessionId) {
      const sess = getTerminalSessionById(entry.terminalSessionId);
      if (sess && sess.status !== 'closed') {
        updateTerminalSessionRecord(entry.terminalSessionId, {
          status: 'ready',
          pid: null,
          activeLogId: null,
        });
      }
    }
  } catch {
    // ignore if DB already closed during shutdown
  }
  activeProcesses.delete(logId);

  const cancelPayload = {
    logId,
    terminalSessionId: entry.terminalSessionId,
    projectId: entry.projectId,
    pid: entry.pid,
    status: 'cancelled',
    exitCode: null,
    durationMs,
    finishedAt,
  };
  emitToTerminalAndSession(logId, entry.terminalSessionId, 'command_cancelled', cancelPayload);
  emitToTerminalAndSession(logId, entry.terminalSessionId, 'process_terminated', {
    ...cancelPayload,
    reason: 'cancelled',
  });
  emitToTerminalAndSession(logId, entry.terminalSessionId, 'cancelled', cancelPayload);
  closeStreamChannel(getTerminalStreamId(logId));

  try {
    logActivity(
      entry.projectId,
      'terminal',
      `Cancelled process (PID ${entry.pid ?? 'n/a'}): ${redactSecrets(entry.command)}`,
      'warning',
    );
  } catch {
    // ignore during shutdown
  }
  return killed;
}

/**
 * Cleans up abandoned terminal stream channels and marks orphaned non-closed sessions idle.
 */
export function cleanupAbandonedTerminalSessions(maxIdleMs = 30 * 60 * 1000): {
  cleanedStreams: number;
} {
  const cleanedStreams = cleanupAbandonedStreamChannels(maxIdleMs);
  return { cleanedStreams };
}

/**
 * Cleanly terminates all active terminal child processes during SmartCode server shutdown.
 */
export function shutdownAllTerminalProcesses(): number {
  let count = 0;
  for (const entry of Array.from(activeProcesses.values())) {
    count += 1;
    try {
      entry.killRequested = true;
      killChildProcessTree(entry.child, process.platform, { force: true });
    } catch {
      // ignore
    }
    try {
      const finishedAt = nowIso();
      const durationMs = Math.max(0, Date.now() - entry.startedAtMs);
      getDb()
        .prepare(
          `UPDATE terminal_logs
           SET status = 'cancelled',
               pid = NULL,
               duration_ms = ?,
               stderr = CASE WHEN stderr = '' THEN '[Process terminated during SmartCode shutdown]' ELSE stderr || '\n[Process terminated during SmartCode shutdown]' END,
               finished_at = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(durationMs, finishedAt, entry.logId);
      if (entry.terminalSessionId) {
        updateTerminalSessionRecord(entry.terminalSessionId, {
          status: 'closed',
          pid: null,
          activeLogId: null,
          closedAt: finishedAt,
        });
      }
    } catch {
      // DB might already be closing
    }
    activeProcesses.delete(entry.logId);
  }
  return count;
}

export function getTerminalLogOutputPage(
  logId: string,
  projectId: string,
  opts?: { stream?: 'stdout' | 'stderr'; offset?: number; limit?: number },
): {
  logId: string;
  stream: 'stdout' | 'stderr';
  content: string;
  offset: number;
  limit: number;
  totalBytes: number;
  truncatedInSummary: boolean;
  hasMore: boolean;
} {
  const log = assertTerminalLogBelongsToProject(logId, projectId);
  const stream = opts?.stream === 'stderr' ? 'stderr' : 'stdout';
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0));
  const limit = Math.max(256, Math.min(256_000, Math.floor(opts?.limit ?? 64_000)));

  const overflowPath = getTerminalOverflowFilePath(log.id, stream);
  if (fs.existsSync(overflowPath)) {
    const stat = fs.statSync(overflowPath);
    const totalBytes = stat.size;
    if (offset >= totalBytes) {
      return {
        logId: log.id,
        stream,
        content: '',
        offset,
        limit,
        totalBytes,
        truncatedInSummary: Boolean(stream === 'stdout' ? log.stdoutTruncated : log.stderrTruncated),
        hasMore: false,
      };
    }
    const bytesToRead = Math.min(limit, totalBytes - offset);
    const fd = fs.openSync(overflowPath, 'r');
    try {
      const buf = Buffer.alloc(bytesToRead);
      fs.readSync(fd, buf, 0, bytesToRead, offset);
      return {
        logId: log.id,
        stream,
        content: buf.toString('utf8'),
        offset,
        limit,
        totalBytes,
        truncatedInSummary: Boolean(stream === 'stdout' ? log.stdoutTruncated : log.stderrTruncated),
        hasMore: offset + bytesToRead < totalBytes,
      };
    } finally {
      fs.closeSync(fd);
    }
  }

  const rawText = stream === 'stdout' ? log.stdout : log.stderr;
  const fullBuf = Buffer.from(rawText, 'utf8');
  const totalBytes = fullBuf.byteLength;
  const slice = fullBuf.subarray(offset, offset + limit).toString('utf8');
  return {
    logId: log.id,
    stream,
    content: slice,
    offset,
    limit,
    totalBytes,
    truncatedInSummary: Boolean(stream === 'stdout' ? log.stdoutTruncated : log.stderrTruncated),
    hasMore: offset + limit < totalBytes,
  };
}

export interface StartTerminalResult {
  log: TerminalLogRecord;
  approval?: ApprovalRecord;
  terminalSessionId: string | null;
  cwd: string;
  classification: CommandClassification;
  streamUrl: string;
  completion: Promise<{ log: TerminalLogRecord }>;
}

/**
 * Starts a workspace terminal command asynchronously for real-time SSE streaming.
 * Returns immediately with `{ log, streamUrl, completion }` so long-running commands
 * stream live stdout, stderr, duration, exit code, and cancellation events.
 */
export function startStreamingWorkspaceCommand(input: {
  projectId: string;
  command: string;
  shell?: string;
  cwd?: string;
  terminalSessionId?: string | null;
  approved?: boolean;
  forceApproval?: boolean;
  forceApprovalReason?: string;
  sessionId?: string | null;
  timeoutMs?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): StartTerminalResult {
  const project = getProjectById(input.projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  let terminalSession: TerminalSessionRecord | null = null;
  if (input.terminalSessionId) {
    terminalSession = assertTerminalSessionBelongsToProject(input.terminalSessionId, project.id);
    if (terminalSession.status === 'closed') {
      throw new Error('Terminal session is closed. Restart or create a new terminal session first.');
    }
  }

  const effectiveCwd = resolveWorkspaceCwd(
    project.rootPath,
    input.cwd ?? terminalSession?.cwd ?? undefined,
    terminalSession?.cwd,
  );

  const rawCommand = input.command.trim();
  const settings = getProjectSettings(project.id);
  const risk = classifyCommandRisk(rawCommand, {
    workspaceRoot: project.rootPath,
    cwd: effectiveCwd,
    approvalPolicy: input.forceApproval
      ? 'strict_review_all'
      : (settings.terminalApprovalPolicy ?? 'standard'),
  });
  if (risk.blockedReason) {
    logActivity(project.id, 'security', `Hard-blocked command: ${risk.blockedReason}`, 'error');
    throw new Error(risk.blockedReason);
  }
  if (input.forceApproval && !input.approved) {
    risk.requiresApproval = true;
    const reason =
      input.forceApprovalReason ||
      'AI-generated command requires explicit user approval before execution.';
    if (!risk.reasons.includes(reason)) {
      risk.reasons.unshift(reason);
    }
    if (risk.classification === 'safe') {
      risk.classification = 'review_required';
    }
  }

  const sanitizedCommandForLog = redactSecrets(rawCommand);
  const shellChoice =
    input.shell?.trim() ||
    terminalSession?.shell ||
    settings.defaultShell ||
    detectShellCapabilities().defaultShell;
  const db = getDb();
  const logId = newId('term');
  const startedAt = nowIso();
  const streamId = getTerminalStreamId(logId);
  const streamUrl = `/api/terminal/${logId}/stream`;

  createStreamChannel(streamId, {
    metadata: {
      logId,
      projectId: project.id,
      terminalSessionId: terminalSession?.id ?? null,
      cwd: effectiveCwd,
      command: sanitizedCommandForLog,
    },
  });

  if (terminalSession) {
    createStreamChannel(getTerminalSessionStreamId(terminalSession.id), {
      metadata: { terminalSessionId: terminalSession.id, projectId: project.id },
    });
  }

  emitToTerminalAndSession(logId, terminalSession?.id, 'command_queued', {
    logId,
    projectId: project.id,
    terminalSessionId: terminalSession?.id ?? null,
    command: sanitizedCommandForLog,
    shell: shellChoice,
    cwd: effectiveCwd,
    classification: risk.classification,
    queuedAt: startedAt,
  });

  // Handle pure `cd <dir>` inside an interactive terminal session cleanly within workspace boundaries
  const cdMatch = rawCommand.match(/^cd\s+(.+)$/i);
  if (cdMatch && !/[;&|>]/.test(rawCommand) && terminalSession && (!risk.requiresApproval || input.approved)) {
    const rawTarget = cdMatch[1]!.trim().replace(/^["']|["']$/g, '');
    const nextCwd = resolveWorkspaceCwd(project.rootPath, rawTarget, effectiveCwd);
    const updatedSession = updateTerminalSessionRecord(terminalSession.id, {
      cwd: nextCwd,
      lastCommand: sanitizedCommandForLog,
      lastExitCode: 0,
      status: 'ready',
    });
    const finishedAt = nowIso();
    const msg = `Working directory changed to ${nextCwd}\n`;
    db.prepare(
      `INSERT INTO terminal_logs
        (id, project_id, terminal_session_id, cwd, pid, command, shell, classification, status, requires_approval, exit_code, stdout, stderr, duration_ms, stdout_truncated, stderr_truncated, stdout_total_bytes, stderr_total_bytes, started_at, finished_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'completed', 0, 0, ?, '', 1, 0, 0, ?, 0, ?, ?)`,
    ).run(
      logId,
      project.id,
      terminalSession.id,
      nextCwd,
      sanitizedCommandForLog,
      shellChoice,
      risk.classification,
      msg,
      Buffer.byteLength(msg, 'utf8'),
      startedAt,
      finishedAt,
    );
    const doneLog: TerminalLogRecord = {
      id: logId,
      projectId: project.id,
      terminalSessionId: terminalSession.id,
      cwd: nextCwd,
      pid: null,
      command: sanitizedCommandForLog,
      shell: shellChoice,
      classification: risk.classification,
      status: 'completed',
      requiresApproval: false,
      exitCode: 0,
      stdout: msg,
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutTotalBytes: Buffer.byteLength(msg, 'utf8'),
      stderrTotalBytes: 0,
      startedAt,
      finishedAt,
      durationMs: 1,
    };
    emitToTerminalAndSession(logId, terminalSession.id, 'command_started', {
      logId,
      projectId: project.id,
      cwd: nextCwd,
      shell: shellChoice,
      classification: risk.classification,
      startedAt,
    });
    emitToTerminalAndSession(logId, terminalSession.id, 'stdout', { logId, chunk: msg, elapsedMs: 1 });
    emitToTerminalAndSession(logId, terminalSession.id, 'progress', {
      logId,
      cwd: updatedSession.cwd,
      message: `Changed directory to ${nextCwd}`,
    });
    emitToTerminalAndSession(logId, terminalSession.id, 'command_completed', {
      logId,
      status: 'completed',
      exitCode: 0,
      durationMs: 1,
      finishedAt,
    });
    emitToTerminalAndSession(logId, terminalSession.id, 'exit', {
      logId,
      status: 'completed',
      exitCode: 0,
      durationMs: 1,
      finishedAt,
    });
    closeStreamChannel(streamId);
    return {
      log: doneLog,
      terminalSessionId: terminalSession.id,
      cwd: nextCwd,
      classification: risk.classification,
      streamUrl,
      completion: Promise.resolve({ log: doneLog }),
    };
  }

  if (risk.requiresApproval && !input.approved) {
    const pauseReason = `Execution paused pending explicit approval: ${risk.reasons.join('; ')}`;
    const pauseBytes = Buffer.byteLength(pauseReason, 'utf8');
    db.prepare(
      `INSERT INTO terminal_logs
        (id, project_id, terminal_session_id, cwd, pid, command, shell, classification, status, requires_approval, exit_code, stdout, stderr, duration_ms, stdout_truncated, stderr_truncated, stdout_total_bytes, stderr_total_bytes, started_at, finished_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'pending_approval', 1, NULL, '', ?, 0, 0, 0, 0, ?, ?, NULL)`,
    ).run(
      logId,
      project.id,
      terminalSession?.id ?? null,
      effectiveCwd,
      sanitizedCommandForLog,
      shellChoice,
      risk.classification,
      pauseReason,
      pauseBytes,
      startedAt,
    );

    const approval = createApproval({
      projectId: project.id,
      sessionId: input.sessionId ?? null,
      actionType: 'terminal_command',
      title: `Approve ${risk.classification.replace('_', ' ')} command (${risk.riskLevel} risk)`,
      description: `${risk.reasons.join(' · ')} — Working dir: ${effectiveCwd}`,
      payload: {
        terminalLogId: logId,
        terminalSessionId: terminalSession?.id ?? null,
        command: rawCommand,
        shell: shellChoice,
        cwd: effectiveCwd,
        classification: risk.classification,
        reasons: risk.reasons,
      },
      riskLevel: risk.riskLevel,
    });

    logActivity(
      project.id,
      'security',
      `Paused ${risk.classification} command pending approval in ${effectiveCwd}: ${sanitizedCommandForLog}`,
      'warning',
    );

    const pausedLog: TerminalLogRecord = {
      id: logId,
      projectId: project.id,
      terminalSessionId: terminalSession?.id ?? null,
      cwd: effectiveCwd,
      pid: null,
      command: sanitizedCommandForLog,
      shell: shellChoice,
      classification: risk.classification,
      status: 'pending_approval',
      requiresApproval: true,
      exitCode: null,
      stdout: '',
      stderr: pauseReason,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutTotalBytes: 0,
      stderrTotalBytes: pauseBytes,
      startedAt,
      finishedAt: null,
      durationMs: 0,
    };

    emitToTerminalAndSession(logId, terminalSession?.id, 'approval_required', {
      logId,
      projectId: project.id,
      terminalSessionId: terminalSession?.id ?? null,
      status: 'pending_approval',
      command: sanitizedCommandForLog,
      shell: shellChoice,
      cwd: effectiveCwd,
      classification: risk.classification,
      approvalId: approval.id,
      reasons: risk.reasons,
      message: pauseReason,
    });
    emitToTerminalAndSession(logId, terminalSession?.id, 'status', {
      logId,
      status: 'pending_approval',
      command: sanitizedCommandForLog,
      shell: shellChoice,
      cwd: effectiveCwd,
      startedAt,
      approvalId: approval.id,
      message: pauseReason,
    });
    closeStreamChannel(streamId);

    return {
      log: pausedLog,
      approval,
      terminalSessionId: terminalSession?.id ?? null,
      cwd: effectiveCwd,
      classification: risk.classification,
      streamUrl,
      completion: Promise.resolve({ log: pausedLog }),
    };
  }

  const invocation = resolveShellInvocation(shellChoice, rawCommand);
  db.prepare(
    `INSERT INTO terminal_logs
      (id, project_id, terminal_session_id, cwd, pid, command, shell, classification, status, requires_approval, exit_code, stdout, stderr, duration_ms, stdout_truncated, stderr_truncated, stdout_total_bytes, stderr_total_bytes, started_at, finished_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'running', ?, NULL, '', '', 0, 0, 0, 0, 0, ?, NULL)`,
  ).run(
    logId,
    project.id,
    terminalSession?.id ?? null,
    effectiveCwd,
    sanitizedCommandForLog,
    invocation.label,
    risk.classification,
    risk.requiresApproval ? 1 : 0,
    startedAt,
  );

  if (terminalSession) {
    updateTerminalSessionRecord(terminalSession.id, {
      status: 'running',
      activeLogId: logId,
      lastCommand: sanitizedCommandForLog,
    });
  }

  const runningLog: TerminalLogRecord = {
    id: logId,
    projectId: project.id,
    terminalSessionId: terminalSession?.id ?? null,
    cwd: effectiveCwd,
    pid: null,
    command: sanitizedCommandForLog,
    shell: invocation.label,
    classification: risk.classification,
    status: 'running',
    requiresApproval: risk.requiresApproval,
    exitCode: null,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutTotalBytes: 0,
    stderrTotalBytes: 0,
    startedAt,
    finishedAt: null,
    durationMs: 0,
  };

  const completion = runSpawnedCommand({
    logId,
    projectId: project.id,
    terminalSessionId: terminalSession?.id ?? null,
    cwd: effectiveCwd,
    bin: invocation.bin,
    args: invocation.args,
    shellLabel: invocation.label,
    classification: risk.classification,
    sanitizedCommand: sanitizedCommandForLog,
    requiresApproval: risk.requiresApproval,
    startedAt,
    timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    onStdout: input.onStdout,
    onStderr: input.onStderr,
  });

  return {
    log: runningLog,
    terminalSessionId: terminalSession?.id ?? null,
    cwd: effectiveCwd,
    classification: risk.classification,
    streamUrl,
    completion,
  };
}

export async function executeWorkspaceCommand(input: {
  projectId: string;
  command: string;
  shell?: string;
  cwd?: string;
  terminalSessionId?: string | null;
  approved?: boolean;
  sessionId?: string | null;
  timeoutMs?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): Promise<{
  log: TerminalLogRecord;
  approval?: ApprovalRecord;
}> {
  const started = startStreamingWorkspaceCommand(input);
  if (started.approval) {
    return { log: started.log, approval: started.approval };
  }
  const done = await started.completion;
  return { log: done.log };
}

export async function runApprovedTerminalLog(
  terminalLogId: string,
  projectId: string,
  command: string,
  shell: string,
  opts?: { cwd?: string; terminalSessionId?: string | null },
): Promise<TerminalLogRecord> {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const existingLog = getTerminalLogById(terminalLogId);
  const terminalSessionId = opts?.terminalSessionId ?? existingLog?.terminalSessionId ?? null;
  const effectiveCwd = resolveWorkspaceCwd(project.rootPath, opts?.cwd ?? existingLog?.cwd);

  // Re-check hard-block rules before executing even an approved entry
  const risk = classifyCommandRisk(command, {
    workspaceRoot: project.rootPath,
    cwd: effectiveCwd,
  });
  if (risk.blockedReason) {
    throw new Error(risk.blockedReason);
  }

  const invocation = resolveShellInvocation(shell, command);
  const startedAt = nowIso();
  const db = getDb();
  db.prepare(
    `UPDATE terminal_logs
     SET status = 'running', stderr = '', stderr_total_bytes = 0, stderr_truncated = 0, cwd = ?, started_at = ?
     WHERE id = ?`,
  ).run(effectiveCwd, startedAt, terminalLogId);

  if (terminalSessionId) {
    const sess = getTerminalSessionById(terminalSessionId);
    if (sess && sess.status !== 'closed') {
      updateTerminalSessionRecord(terminalSessionId, {
        status: 'running',
        activeLogId: terminalLogId,
        lastCommand: redactSecrets(command),
      });
    }
  }

  createStreamChannel(getTerminalStreamId(terminalLogId), {
    metadata: {
      logId: terminalLogId,
      projectId,
      terminalSessionId,
      cwd: effectiveCwd,
      command: redactSecrets(command),
    },
  });

  const { log } = await runSpawnedCommand({
    logId: terminalLogId,
    projectId,
    terminalSessionId,
    cwd: effectiveCwd,
    bin: invocation.bin,
    args: invocation.args,
    shellLabel: invocation.label,
    classification: risk.classification,
    sanitizedCommand: redactSecrets(command),
    requiresApproval: true,
    startedAt,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
  return log;
}

export function markTerminalLogRejected(terminalLogId: string): void {
  const db = getDb();
  db.prepare(
    `UPDATE terminal_logs SET status = 'rejected', finished_at = ? WHERE id = ?`,
  ).run(nowIso(), terminalLogId);
}

function appendWithinBudget(
  current: string,
  chunk: string,
  totalBytesBefore: number,
  logId: string,
  stream: 'stdout' | 'stderr',
  overflowInitialized: { stdout: boolean; stderr: boolean },
): {
  nextText: string;
  nextBytes: number;
  truncatedNow: boolean;
  totalBytes: number;
} {
  const chunkBytes = Buffer.byteLength(chunk, 'utf8');
  const nextTotalBytes = totalBytesBefore + chunkBytes;

  if (nextTotalBytes <= MAX_DB_OUTPUT_BYTES) {
    return {
      nextText: current + chunk,
      nextBytes: nextTotalBytes,
      truncatedNow: false,
      totalBytes: nextTotalBytes,
    };
  }

  // Lazily write bounded overflow file outside workspace once output exceeds 128KB
  try {
    const filePath = getTerminalOverflowFilePath(logId, stream);
    if (!overflowInitialized[stream]) {
      fs.writeFileSync(filePath, current, 'utf8');
      overflowInitialized[stream] = true;
    }
    const existingSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    if (existingSize < MAX_OVERFLOW_FILE_BYTES) {
      const remaining = MAX_OVERFLOW_FILE_BYTES - existingSize;
      const toAppend = Buffer.from(chunk, 'utf8').subarray(0, remaining);
      fs.appendFileSync(filePath, toAppend);
    }
  } catch {
    // Non-fatal: DB summary remains bounded regardless
  }

  const currentBytes = Buffer.byteLength(current, 'utf8');
  let nextText = current;
  if (currentBytes < MAX_DB_OUTPUT_BYTES) {
    const allowBytes = MAX_DB_OUTPUT_BYTES - currentBytes;
    nextText += Buffer.from(chunk, 'utf8').subarray(0, allowBytes).toString('utf8');
  }

  return {
    nextText,
    nextBytes: Buffer.byteLength(nextText, 'utf8'),
    truncatedNow: totalBytesBefore <= MAX_DB_OUTPUT_BYTES,
    totalBytes: nextTotalBytes,
  };
}

function runSpawnedCommand(opts: {
  logId: string;
  projectId: string;
  terminalSessionId: string | null;
  cwd: string;
  bin: string;
  args: string[];
  shellLabel: string;
  classification: CommandClassification;
  sanitizedCommand: string;
  requiresApproval: boolean;
  startedAt: string;
  timeoutMs: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): Promise<{ log: TerminalLogRecord }> {
  return new Promise((resolve) => {
    const db = getDb();
    const startedAtMs = Date.now();
    const streamId = getTerminalStreamId(opts.logId);
    createStreamChannel(streamId);

    let stdout = '';
    let stderr = '';
    let stdoutTotalBytes = 0;
    let stderrTotalBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    const overflowInitialized = { stdout: false, stderr: false };

    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      env: buildSafeSubprocessEnv(process.env),
    });

    const childPid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : null;
    try {
      db.prepare(`UPDATE terminal_logs SET pid = ? WHERE id = ?`).run(childPid, opts.logId);
      if (opts.terminalSessionId) {
        const sess = getTerminalSessionById(opts.terminalSessionId);
        if (sess && sess.status !== 'closed') {
          updateTerminalSessionRecord(opts.terminalSessionId, {
            pid: childPid,
            status: 'running',
            activeLogId: opts.logId,
          });
        }
      }
    } catch {
      // non-fatal
    }

    activeProcesses.set(opts.logId, {
      logId: opts.logId,
      projectId: opts.projectId,
      terminalSessionId: opts.terminalSessionId,
      cwd: opts.cwd,
      pid: childPid,
      command: opts.sanitizedCommand,
      child,
      startedAt: opts.startedAt,
      startedAtMs,
      killRequested: false,
    });

    emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'command_started', {
      logId: opts.logId,
      projectId: opts.projectId,
      terminalSessionId: opts.terminalSessionId,
      pid: childPid,
      cwd: opts.cwd,
      command: opts.sanitizedCommand,
      shell: opts.shellLabel,
      classification: opts.classification,
      status: 'running',
      startedAt: opts.startedAt,
    });
    emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'status', {
      logId: opts.logId,
      projectId: opts.projectId,
      pid: childPid,
      cwd: opts.cwd,
      command: opts.sanitizedCommand,
      shell: opts.shellLabel,
      status: 'running',
      startedAt: opts.startedAt,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killChildProcessTree(child, process.platform, { force: false });
      const forceTimeoutKill = setTimeout(() => {
        if (child.exitCode === null) {
          killChildProcessTree(child, process.platform, { force: true });
        }
      }, GRACEFUL_KILL_WAIT_MS);
      forceTimeoutKill.unref?.();
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'));
      const res = appendWithinBudget(
        stdout,
        text,
        stdoutTotalBytes,
        opts.logId,
        'stdout',
        overflowInitialized,
      );
      stdout = res.nextText;
      stdoutTotalBytes = res.totalBytes;
      if (res.truncatedNow) {
        stdoutTruncated = true;
        emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'progress', {
          logId: opts.logId,
          stream: 'stdout',
          truncated: true,
          totalBytes: stdoutTotalBytes,
          message: 'stdout exceeded 128KB inline buffer; remaining output paged to isolated log storage.',
        });
      }
      opts.onStdout?.(text);
      emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'stdout', {
        logId: opts.logId,
        chunk: text,
        elapsedMs: Math.max(0, Date.now() - startedAtMs),
        truncated: stdoutTruncated,
        totalBytes: stdoutTotalBytes,
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'));
      const res = appendWithinBudget(
        stderr,
        text,
        stderrTotalBytes,
        opts.logId,
        'stderr',
        overflowInitialized,
      );
      stderr = res.nextText;
      stderrTotalBytes = res.totalBytes;
      if (res.truncatedNow) {
        stderrTruncated = true;
        emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'progress', {
          logId: opts.logId,
          stream: 'stderr',
          truncated: true,
          totalBytes: stderrTotalBytes,
          message: 'stderr exceeded 128KB inline buffer; remaining output paged to isolated log storage.',
        });
      }
      opts.onStderr?.(text);
      emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'stderr', {
        logId: opts.logId,
        chunk: text,
        elapsedMs: Math.max(0, Date.now() - startedAtMs),
        truncated: stderrTruncated,
        totalBytes: stderrTotalBytes,
      });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      activeProcesses.delete(opts.logId);
      const finishedAt = nowIso();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const safeErr = redactSecrets(err.message);
      const safeStdout = redactSecrets(stdout);
      const errBytes = Buffer.byteLength(safeErr, 'utf8');

      try {
        db.prepare(
          `UPDATE terminal_logs
           SET status = 'failed', exit_code = -1, pid = NULL, stdout = ?, stderr = ?,
               duration_ms = ?, stdout_truncated = ?, stderr_truncated = ?,
               stdout_total_bytes = ?, stderr_total_bytes = ?, finished_at = ?
           WHERE id = ?`,
        ).run(
          safeStdout,
          safeErr,
          durationMs,
          stdoutTruncated ? 1 : 0,
          stderrTruncated ? 1 : 0,
          stdoutTotalBytes,
          Math.max(stderrTotalBytes, errBytes),
          finishedAt,
          opts.logId,
        );
        if (opts.terminalSessionId) {
          const sess = getTerminalSessionById(opts.terminalSessionId);
          if (sess && sess.status !== 'closed') {
            updateTerminalSessionRecord(opts.terminalSessionId, {
              status: 'ready',
              pid: null,
              activeLogId: null,
              lastExitCode: -1,
            });
          }
        }
        recordProjectError(opts.projectId, 'terminal', safeErr);
      } catch {
        // non-fatal during shutdown
      }

      const failPayload = {
        logId: opts.logId,
        terminalSessionId: opts.terminalSessionId,
        pid: childPid,
        status: 'failed',
        exitCode: -1,
        durationMs,
        finishedAt,
        error: safeErr,
      };
      emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'command_failed', failPayload);
      emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'process_terminated', {
        ...failPayload,
        reason: 'spawn_error',
      });
      emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'exit', failPayload);
      closeStreamChannel(streamId);

      resolve({
        log: {
          id: opts.logId,
          projectId: opts.projectId,
          terminalSessionId: opts.terminalSessionId,
          cwd: opts.cwd,
          pid: null,
          command: opts.sanitizedCommand,
          shell: opts.shellLabel,
          classification: opts.classification,
          status: 'failed',
          requiresApproval: opts.requiresApproval,
          exitCode: -1,
          stdout: safeStdout,
          stderr: safeErr,
          stdoutTruncated,
          stderrTruncated,
          stdoutTotalBytes,
          stderrTotalBytes: Math.max(stderrTotalBytes, errBytes),
          startedAt: opts.startedAt,
          finishedAt,
          durationMs,
        },
      });
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const entry = activeProcesses.get(opts.logId);
      const wasActive = Boolean(entry && !entry.killRequested);
      activeProcesses.delete(opts.logId);
      const finishedAt = nowIso();
      const durationMs = Math.max(0, Date.now() - startedAtMs);

      const safeStdout = redactSecrets(stdout);
      const timeoutNote = timedOut
        ? `\nProcess timed out after ${opts.timeoutMs}ms.`
        : signal && wasActive
          ? `\nProcess terminated unexpectedly by signal ${signal}.`
          : '';
      const safeStderr = redactSecrets(stderr + timeoutNote);

      let status: TerminalLogRecord['status'];
      if (!wasActive) {
        status = 'cancelled';
      } else if (code === 0 && !timedOut) {
        status = 'completed';
      } else {
        status = 'failed';
      }

      const finalExitCode = status === 'cancelled' ? null : (code ?? -1);

      try {
        if (status !== 'cancelled') {
          db.prepare(
            `UPDATE terminal_logs
             SET status = ?, exit_code = ?, pid = NULL, stdout = ?, stderr = ?,
                 duration_ms = ?, stdout_truncated = ?, stderr_truncated = ?,
                 stdout_total_bytes = ?, stderr_total_bytes = ?, finished_at = ?
             WHERE id = ?`,
          ).run(
            status,
            finalExitCode,
            safeStdout,
            safeStderr,
            durationMs,
            stdoutTruncated ? 1 : 0,
            stderrTruncated ? 1 : 0,
            stdoutTotalBytes,
            stderrTotalBytes,
            finishedAt,
            opts.logId,
          );
        }

        if (opts.terminalSessionId) {
          const sess = getTerminalSessionById(opts.terminalSessionId);
          if (sess && sess.status !== 'closed') {
            updateTerminalSessionRecord(opts.terminalSessionId, {
              status: signal && status === 'failed' ? 'crashed' : 'ready',
              pid: null,
              activeLogId: null,
              lastExitCode: finalExitCode,
            });
          }
        }

        if (status === 'failed') {
          recordProjectError(
            opts.projectId,
            `terminal:${opts.sanitizedCommand.slice(0, 60)}`,
            safeStderr || safeStdout || `Exited with code ${code}`,
          );
          logActivity(
            opts.projectId,
            'terminal',
            `Command failed (exit ${code ?? -1}): ${opts.sanitizedCommand}`,
            'error',
          );
        } else if (status === 'completed') {
          logActivity(
            opts.projectId,
            'terminal',
            `Executed command (exit 0, ${durationMs}ms): ${opts.sanitizedCommand}`,
            'success',
          );
        }
      } catch {
        // DB may already be closed during app shutdown or test teardown
      }

      if (status !== 'cancelled') {
        const donePayload = {
          logId: opts.logId,
          terminalSessionId: opts.terminalSessionId,
          pid: childPid,
          status,
          exitCode: finalExitCode,
          signal: signal || null,
          durationMs,
          finishedAt,
          stdoutTruncated,
          stderrTruncated,
          stdoutTotalBytes,
          stderrTotalBytes,
        };
        emitToTerminalAndSession(
          opts.logId,
          opts.terminalSessionId,
          status === 'completed' ? 'command_completed' : 'command_failed',
          donePayload,
        );
        emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'process_terminated', {
          ...donePayload,
          reason: timedOut ? 'timeout' : signal || 'exited',
        });
        emitToTerminalAndSession(opts.logId, opts.terminalSessionId, 'exit', donePayload);
        closeStreamChannel(streamId);
      }

      resolve({
        log: {
          id: opts.logId,
          projectId: opts.projectId,
          terminalSessionId: opts.terminalSessionId,
          cwd: opts.cwd,
          pid: null,
          command: opts.sanitizedCommand,
          shell: opts.shellLabel,
          classification: opts.classification,
          status,
          requiresApproval: opts.requiresApproval,
          exitCode: finalExitCode,
          stdout: safeStdout,
          stderr: safeStderr,
          stdoutTruncated,
          stderrTruncated,
          stdoutTotalBytes,
          stderrTotalBytes,
          startedAt: opts.startedAt,
          finishedAt,
          durationMs,
        },
      });
    });
  });
}
