import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createApproval, getDb, getProjectById, logActivity, newId, nowIso } from './db.ts';
import { recordProjectError } from './memory.ts';
import { classifyCommandRisk, redactSecrets } from './security.ts';
import { closeStreamChannel, createStreamChannel, emitStreamEvent } from './streamHub.ts';
import {
  buildSafeSubprocessEnv,
  killChildProcessTree,
  resolvePlatformBinary,
} from './windowsCompat.ts';
import type { ApprovalRecord, TerminalLogRecord } from '../src/types/smartcode.ts';

interface RunningProcessEntry {
  logId: string;
  projectId: string;
  command: string;
  child: ChildProcess;
  startedAt: string;
  startedAtMs: number;
}

const activeProcesses = new Map<string, RunningProcessEntry>();

export function getTerminalStreamId(logId: string): string {
  return `terminal:${logId}`;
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

export function detectShellCapabilities(): ShellCapabilities {
  const platform = process.platform;
  if (platform === 'win32') {
    const hasPwsh = commandExists('pwsh.exe', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
    const hasWindowsPowerShell = commandExists('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', 'echo ok']);
    const hasWt = commandExists('wt.exe', ['--version']);
    return {
      platform,
      defaultShell: hasPwsh ? 'pwsh' : 'powershell',
      availableShells: [
        { id: 'powershell', label: 'Windows PowerShell', available: hasWindowsPowerShell },
        { id: 'pwsh', label: 'PowerShell 7 (pwsh)', available: hasPwsh },
        { id: 'cmd', label: 'Command Prompt (cmd.exe)', available: true },
      ],
      windowsTerminalAvailable: hasWt,
    };
  }

  return {
    platform,
    defaultShell: 'bash',
    availableShells: [
      { id: 'bash', label: 'Bash (/bin/bash)', available: true },
      { id: 'sh', label: 'POSIX Shell (/bin/sh)', available: true },
      { id: 'powershell', label: 'PowerShell (Windows target)', available: commandExists('pwsh') },
    ],
    windowsTerminalAvailable: false,
  };
}

export function resolveShellInvocation(
  shell: string,
  command: string,
  platform: NodeJS.Platform = process.platform,
): { bin: string; args: string[]; label: string } {
  if (platform === 'win32') {
    if (shell === 'pwsh') {
      return {
        bin: resolvePlatformBinary('pwsh', 'win32'),
        args: ['-NoLogo', '-NoProfile', '-Command', command],
        label: 'pwsh',
      };
    }
    if (shell === 'cmd') {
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

  if (shell === 'sh') {
    return { bin: '/bin/sh', args: ['-c', command], label: 'sh' };
  }
  return { bin: '/bin/bash', args: ['-lc', command], label: 'bash' };
}

export function listRunningProcesses(projectId?: string): Array<{
  logId: string;
  projectId: string;
  command: string;
  startedAt: string;
}> {
  const result: Array<{ logId: string; projectId: string; command: string; startedAt: string }> = [];
  for (const entry of activeProcesses.values()) {
    if (!projectId || entry.projectId === projectId) {
      result.push({
        logId: entry.logId,
        projectId: entry.projectId,
        command: entry.command,
        startedAt: entry.startedAt,
      });
    }
  }
  return result;
}

export function cancelRunningProcess(logId: string): boolean {
  const entry = activeProcesses.get(logId);
  if (!entry) return false;
  const killed = killChildProcessTree(entry.child);
  if (!killed) return false;

  const forceTimer = setTimeout(() => {
    if (entry.child.exitCode === null && !entry.child.killed) {
      try {
        entry.child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 1500);
  forceTimer.unref?.();

  const finishedAt = nowIso();
  const durationMs = Math.max(0, Date.now() - entry.startedAtMs);
  const db = getDb();
  db.prepare(
    `UPDATE terminal_logs SET status = 'cancelled', finished_at = ? WHERE id = ?`,
  ).run(finishedAt, logId);
  activeProcesses.delete(logId);

  const streamId = getTerminalStreamId(logId);
  emitStreamEvent(streamId, 'cancelled', {
    logId,
    status: 'cancelled',
    exitCode: null,
    durationMs,
    finishedAt,
  });
  closeStreamChannel(streamId);

  logActivity(entry.projectId, 'terminal', `Cancelled process: ${redactSecrets(entry.command)}`, 'warning');
  return true;
}

export interface StartTerminalResult {
  log: TerminalLogRecord;
  approval?: ApprovalRecord;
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
  approved?: boolean;
  sessionId?: string | null;
  timeoutMs?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): StartTerminalResult {
  const project = getProjectById(input.projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  const rawCommand = input.command.trim();
  const risk = classifyCommandRisk(rawCommand);
  if (risk.blockedReason) {
    throw new Error(risk.blockedReason);
  }

  const sanitizedCommandForLog = redactSecrets(rawCommand);
  const shellChoice = input.shell || (process.platform === 'win32' ? 'powershell' : 'bash');
  const db = getDb();
  const logId = newId('term');
  const startedAt = nowIso();
  const streamId = getTerminalStreamId(logId);
  const streamUrl = `/api/terminal/${logId}/stream`;

  createStreamChannel(streamId, {
    metadata: { logId, projectId: project.id, command: sanitizedCommandForLog },
  });

  if (risk.requiresApproval && !input.approved) {
    const pauseReason = `Execution paused pending explicit approval: ${risk.reasons.join('; ')}`;
    db.prepare(
      `INSERT INTO terminal_logs (id, project_id, command, shell, status, requires_approval, exit_code, stdout, stderr, started_at, finished_at)
       VALUES (?, ?, ?, ?, 'pending_approval', 1, NULL, '', ?, ?, NULL)`,
    ).run(logId, project.id, sanitizedCommandForLog, shellChoice, pauseReason, startedAt);

    const approval = createApproval({
      projectId: project.id,
      sessionId: input.sessionId ?? null,
      actionType: 'terminal_command',
      title: `Approve terminal command (${risk.riskLevel} risk)`,
      description: risk.reasons.join(' · '),
      payload: {
        terminalLogId: logId,
        command: rawCommand,
        shell: shellChoice,
      },
      riskLevel: risk.riskLevel,
    });

    logActivity(
      project.id,
      'security',
      `Blocked high/medium-risk command pending approval: ${sanitizedCommandForLog}`,
      'warning',
    );

    const pausedLog: TerminalLogRecord = {
      id: logId,
      projectId: project.id,
      command: sanitizedCommandForLog,
      shell: shellChoice,
      status: 'pending_approval',
      requiresApproval: true,
      exitCode: null,
      stdout: '',
      stderr: pauseReason,
      startedAt,
      finishedAt: null,
      durationMs: 0,
    };

    emitStreamEvent(streamId, 'status', {
      logId,
      status: 'pending_approval',
      command: sanitizedCommandForLog,
      shell: shellChoice,
      startedAt,
      approvalId: approval.id,
      message: pauseReason,
    });
    closeStreamChannel(streamId);

    return {
      log: pausedLog,
      approval,
      streamUrl,
      completion: Promise.resolve({ log: pausedLog }),
    };
  }

  const invocation = resolveShellInvocation(shellChoice, rawCommand);
  db.prepare(
    `INSERT INTO terminal_logs (id, project_id, command, shell, status, requires_approval, exit_code, stdout, stderr, started_at, finished_at)
     VALUES (?, ?, ?, ?, 'running', ?, NULL, '', '', ?, NULL)`,
  ).run(logId, project.id, sanitizedCommandForLog, invocation.label, risk.requiresApproval ? 1 : 0, startedAt);

  const runningLog: TerminalLogRecord = {
    id: logId,
    projectId: project.id,
    command: sanitizedCommandForLog,
    shell: invocation.label,
    status: 'running',
    requiresApproval: risk.requiresApproval,
    exitCode: null,
    stdout: '',
    stderr: '',
    startedAt,
    finishedAt: null,
    durationMs: 0,
  };

  const completion = runSpawnedCommand({
    logId,
    projectId: project.id,
    cwd: project.rootPath,
    bin: invocation.bin,
    args: invocation.args,
    shellLabel: invocation.label,
    sanitizedCommand: sanitizedCommandForLog,
    requiresApproval: risk.requiresApproval,
    startedAt,
    timeoutMs: input.timeoutMs ?? 60000,
    onStdout: input.onStdout,
    onStderr: input.onStderr,
  });

  return { log: runningLog, streamUrl, completion };
}

export async function executeWorkspaceCommand(input: {
  projectId: string;
  command: string;
  shell?: string;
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
): Promise<TerminalLogRecord> {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  const invocation = resolveShellInvocation(shell, command);
  const startedAt = nowIso();
  const db = getDb();
  db.prepare(
    `UPDATE terminal_logs SET status = 'running', stderr = '', started_at = ? WHERE id = ?`,
  ).run(startedAt, terminalLogId);

  createStreamChannel(getTerminalStreamId(terminalLogId), {
    metadata: { logId: terminalLogId, projectId, command: redactSecrets(command) },
  });

  const { log } = await runSpawnedCommand({
    logId: terminalLogId,
    projectId,
    cwd: project.rootPath,
    bin: invocation.bin,
    args: invocation.args,
    shellLabel: invocation.label,
    sanitizedCommand: redactSecrets(command),
    requiresApproval: true,
    startedAt,
    timeoutMs: 60000,
  });
  return log;
}

export function markTerminalLogRejected(terminalLogId: string): void {
  const db = getDb();
  db.prepare(
    `UPDATE terminal_logs SET status = 'rejected', finished_at = ? WHERE id = ?`,
  ).run(nowIso(), terminalLogId);
}

function runSpawnedCommand(opts: {
  logId: string;
  projectId: string;
  cwd: string;
  bin: string;
  args: string[];
  shellLabel: string;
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

    emitStreamEvent(streamId, 'status', {
      logId: opts.logId,
      projectId: opts.projectId,
      command: opts.sanitizedCommand,
      shell: opts.shellLabel,
      status: 'running',
      startedAt: opts.startedAt,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      env: buildSafeSubprocessEnv(process.env),
    });

    activeProcesses.set(opts.logId, {
      logId: opts.logId,
      projectId: opts.projectId,
      command: opts.sanitizedCommand,
      child,
      startedAt: opts.startedAt,
      startedAtMs,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killChildProcessTree(child);
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'));
      if (stdout.length < 128000) {
        stdout += text;
      }
      opts.onStdout?.(text);
      emitStreamEvent(streamId, 'stdout', {
        logId: opts.logId,
        chunk: text,
        elapsedMs: Math.max(0, Date.now() - startedAtMs),
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'));
      if (stderr.length < 128000) {
        stderr += text;
      }
      opts.onStderr?.(text);
      emitStreamEvent(streamId, 'stderr', {
        logId: opts.logId,
        chunk: text,
        elapsedMs: Math.max(0, Date.now() - startedAtMs),
      });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      activeProcesses.delete(opts.logId);
      const finishedAt = nowIso();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const safeErr = redactSecrets(err.message);
      db.prepare(
        `UPDATE terminal_logs SET status = 'failed', exit_code = -1, stdout = ?, stderr = ?, finished_at = ? WHERE id = ?`,
      ).run(redactSecrets(stdout), safeErr, finishedAt, opts.logId);
      recordProjectError(opts.projectId, 'terminal', safeErr);

      emitStreamEvent(streamId, 'exit', {
        logId: opts.logId,
        status: 'failed',
        exitCode: -1,
        durationMs,
        finishedAt,
        error: safeErr,
      });
      closeStreamChannel(streamId);

      resolve({
        log: {
          id: opts.logId,
          projectId: opts.projectId,
          command: opts.sanitizedCommand,
          shell: opts.shellLabel,
          status: 'failed',
          requiresApproval: opts.requiresApproval,
          exitCode: -1,
          stdout: redactSecrets(stdout),
          stderr: safeErr,
          startedAt: opts.startedAt,
          finishedAt,
          durationMs,
        },
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const wasActive = activeProcesses.has(opts.logId);
      activeProcesses.delete(opts.logId);
      const finishedAt = nowIso();
      const durationMs = Math.max(0, Date.now() - startedAtMs);

      const safeStdout = redactSecrets(stdout);
      const safeStderr = redactSecrets(
        timedOut ? `${stderr}\nProcess timed out after ${opts.timeoutMs}ms.` : stderr,
      );

      let status: TerminalLogRecord['status'];
      if (!wasActive) {
        status = 'cancelled';
      } else if (code === 0 && !timedOut) {
        status = 'completed';
      } else {
        status = 'failed';
      }

      try {
        db.prepare(
          `UPDATE terminal_logs SET status = ?, exit_code = ?, stdout = ?, stderr = ?, finished_at = ? WHERE id = ?`,
        ).run(status, code ?? -1, safeStdout, safeStderr, finishedAt, opts.logId);

        if (status === 'failed') {
          recordProjectError(
            opts.projectId,
            `terminal:${opts.sanitizedCommand.slice(0, 60)}`,
            safeStderr || safeStdout || `Exited with code ${code}`,
          );
          logActivity(opts.projectId, 'terminal', `Command failed (exit ${code}): ${opts.sanitizedCommand}`, 'error');
        } else if (status === 'completed') {
          logActivity(opts.projectId, 'terminal', `Executed command: ${opts.sanitizedCommand}`, 'success');
        }
      } catch {
        // DB may already be closed during app shutdown or test teardown
      }

      if (status !== 'cancelled') {
        emitStreamEvent(streamId, 'exit', {
          logId: opts.logId,
          status,
          exitCode: code ?? -1,
          durationMs,
          finishedAt,
        });
        closeStreamChannel(streamId);
      }

      resolve({
        log: {
          id: opts.logId,
          projectId: opts.projectId,
          command: opts.sanitizedCommand,
          shell: opts.shellLabel,
          status,
          requiresApproval: opts.requiresApproval,
          exitCode: code ?? -1,
          stdout: safeStdout,
          stderr: safeStderr,
          startedAt: opts.startedAt,
          finishedAt,
          durationMs,
        },
      });
    });
  });
}
