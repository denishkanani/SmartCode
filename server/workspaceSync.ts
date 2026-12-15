import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  findProjectByRootPath,
  getProjectById,
  getProjectMemory,
  getProjectSettings,
  listProjects,
  listTasks,
  logActivity,
  newId,
  nowIso,
  recordFileChangeHistory,
} from './db.ts';
import { analyzeProjectContext } from './contextEngine.ts';
import { updateIndexedFile } from './fileIndex.ts';
import { computeContentHash, readWorkspaceFile } from './files.ts';
import { handleAcceptedCodeChangesForMemory } from './memoryEngine.ts';
import { createStreamChannel, emitStreamEvent, hasStreamChannel } from './streamHub.ts';
import {
  detectVSCodeBinary,
  recordVSCodeInboundAction,
  registerVSCodeBridgeHooks,
  sendCommandToVSCode,
  type VSCodeInboundCommandPayload,
} from './vscodeBridge.ts';
import type {
  FileChangeHistoryRecord,
  ProjectRecord,
  VSCodeInboundAction,
  VSCodeWorkspaceFolderInfo,
} from '../src/types/smartcode.ts';

export function getWorkspaceEventsStreamId(projectId: string): string {
  return `workspace:${projectId}`;
}

export function ensureWorkspaceEventChannel(projectId: string): string {
  const streamId = getWorkspaceEventsStreamId(projectId);
  if (!hasStreamChannel(streamId)) {
    createStreamChannel(streamId, { metadata: { projectId, kind: 'workspace_sync' } });
  }
  return streamId;
}

export function emitWorkspaceSyncEvent(
  projectId: string,
  event: string,
  data: Record<string, unknown>,
): void {
  const streamId = ensureWorkspaceEventChannel(projectId);
  emitStreamEvent(streamId, event, {
    projectId,
    timestamp: nowIso(),
    ...data,
  });
}

function resolveProjectForVSCodeFolders(
  workspacePath: string,
  workspaceFolders: VSCodeWorkspaceFolderInfo[],
): ProjectRecord | null {
  if (workspacePath) {
    const direct = findProjectByRootPath(workspacePath);
    if (direct) return direct;
  }
  for (const folder of workspaceFolders) {
    const match = findProjectByRootPath(folder.path);
    if (match) return match;
  }
  return listProjects()[0] || null;
}

/**
 * Records a local or AI file change into SQLite history, updates the incremental index,
 * emits a real-time SSE event to the SmartCode UI, and notifies matching connected VS Code workspaces.
 */
export function broadcastWorkspaceFileChange(input: {
  projectId: string;
  path: string;
  eventType: FileChangeHistoryRecord['eventType'];
  source: FileChangeHistoryRecord['source'];
  previousPath?: string | null;
  contentHash?: string | null;
  sizeBytes?: number | null;
  notifyVSCode?: boolean;
}): FileChangeHistoryRecord {
  const project = getProjectById(input.projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  let contentHash = input.contentHash ?? null;
  let sizeBytes = input.sizeBytes ?? null;

  if (
    contentHash === null &&
    (input.eventType === 'created' || input.eventType === 'modified' || input.eventType === 'renamed')
  ) {
    try {
      const f = readWorkspaceFile(project.rootPath, input.path);
      contentHash = f.hash;
      sizeBytes = f.size;
    } catch {
      // file may be large or a folder
    }
  }

  updateIndexedFile(project.rootPath, input.path, input.eventType, input.previousPath ?? undefined);

  const history = recordFileChangeHistory({
    projectId: project.id,
    path: input.path,
    eventType: input.eventType,
    source: input.source,
    previousPath: input.previousPath ?? null,
    contentHash,
    sizeBytes,
  });

  emitWorkspaceSyncEvent(project.id, 'file_sync', {
    history,
    path: input.path,
    previousPath: input.previousPath ?? null,
    eventType: input.eventType,
    source: input.source,
  });

  const settings = getProjectSettings(project.id);
  const shouldNotifyVSCode =
    input.notifyVSCode !== false &&
    input.source !== 'vscode' &&
    settings.autoSyncVSCode;

  if (shouldNotifyVSCode) {
    sendCommandToVSCode(
      {
        type: 'sync_file_changed',
        event: input.eventType,
        path: input.path,
        previousPath: input.previousPath ?? undefined,
        source: input.source,
        workspacePath: project.rootPath,
      },
      { workspacePath: project.rootPath },
    );
  }

  if (input.eventType !== 'folder_created') {
    try {
      handleAcceptedCodeChangesForMemory({
        projectId: project.id,
        files: [input.path],
        verified: false,
        source: input.source,
      });
    } catch {
      // non-fatal
    }
  }

  return history;
}

/**
 * Handles all inbound VS Code Command Palette actions over the authenticated WebSocket bridge.
 */
export async function handleInboundVSCodeCommand(
  payload: VSCodeInboundCommandPayload,
): Promise<{ ok: boolean; summary: string; data?: Record<string, unknown>; error?: string }> {
  const project = resolveProjectForVSCodeFolders(payload.workspacePath, payload.workspaceFolders);
  if (!project) {
    return {
      ok: false,
      summary: 'No SmartCode workspace matched this VS Code folder.',
      error: 'Attach or create this folder in SmartCode first.',
    };
  }

  const recordAction = (summary: string): VSCodeInboundAction => {
    const action: VSCodeInboundAction = {
      id: newId('vscmd'),
      command: payload.command,
      projectId: project.id,
      workspacePath: payload.workspacePath || project.rootPath,
      filePath: payload.filePath,
      selectionText: payload.selectionText,
      startLine: payload.startLine,
      endLine: payload.endLine,
      diagnosticsSummary: payload.diagnosticsSummary,
      summary,
      createdAt: nowIso(),
    };
    recordVSCodeInboundAction(action);
    emitWorkspaceSyncEvent(project.id, 'vscode_command', { action });
    return action;
  };

  switch (payload.command) {
    case 'analyze_project': {
      const overview = analyzeProjectContext(project.id, { forceRefresh: true });
      const summary = `Analyzed ${project.name}: ${overview.totalIndexedFiles} files, ${overview.languages
        .slice(0, 3)
        .map((l) => l.language)
        .join(', ') || 'general'}, ${overview.testFiles.length} test file(s).`;
      recordAction(summary);
      logActivity(project.id, 'vscode', `VS Code requested project analysis: ${summary}`, 'info');
      return { ok: true, summary, data: { overview } };
    }

    case 'view_project_memory': {
      const memory = getProjectMemory(project.id);
      if (!memory) {
        return { ok: false, summary: 'Project memory not found.', error: 'No project memory exists.' };
      }
      const summary = `Memory for ${project.name}: ${memory.requirements.length} requirement(s), ${memory.decisions.length} decision(s), ${memory.knownIssues.length} known issue(s). Last state: ${memory.lastWorkingState || 'Unverified'}`;
      recordAction(summary);
      return { ok: true, summary, data: { memory } };
    }

    case 'continue_current_task': {
      const tasks = listTasks(project.id);
      const memory = getProjectMemory(project.id);
      const current =
        tasks.find((t) => t.id === memory?.currentTaskId) ||
        tasks.find((t) => t.status === 'in_progress' || t.status === 'interrupted') ||
        tasks.find((t) => t.status === 'pending') ||
        null;

      const summary = current
        ? `Ready to continue task [${current.status}]: ${current.title}`
        : `No pending tasks found in ${project.name}.`;
      recordAction(summary);
      logActivity(project.id, 'vscode', `VS Code triggered Continue Current Task: ${summary}`, 'info');
      return { ok: true, summary, data: { task: current } };
    }

    case 'explain_selection':
    case 'fix_selection':
    case 'send_selection_to_ai': {
      const labelMap = {
        explain_selection: 'Explain Selected Code',
        fix_selection: 'Fix Selected Code',
        send_selection_to_ai: 'Send Selection to AI',
      } as const;
      const lineRange =
        payload.startLine && payload.endLine
          ? ` (lines ${payload.startLine}-${payload.endLine})`
          : '';
      const summary = `${labelMap[payload.command]} queued in SmartCode for ${payload.filePath || 'active file'}${lineRange}.`;
      recordAction(summary);
      logActivity(project.id, 'vscode', summary, 'info');
      return {
        ok: true,
        summary,
        data: {
          projectId: project.id,
          queuedForAssistant: true,
          filePath: payload.filePath,
        },
      };
    }

    default:
      return {
        ok: false,
        summary: `Unsupported VS Code command: ${String(payload.command)}`,
        error: `Unsupported command: ${String(payload.command)}`,
      };
  }
}

/**
 * Wires VS Code bridge events (bidirectional file sync, workspace changes, inbound commands)
 * into SmartCode's workspace index, SQLite history, and SSE streams.
 */
export function initializeWorkspaceSyncBridge(): void {
  registerVSCodeBridgeHooks({
    onWorkspaceRegistered: ({ clientId, workspaceName, workspacePath, workspaceFolders }) => {
      const project = resolveProjectForVSCodeFolders(workspacePath, workspaceFolders);
      if (project) {
        emitWorkspaceSyncEvent(project.id, 'vscode_status', {
          connected: true,
          clientId,
          workspaceName,
          workspacePath,
          workspaceFolders,
        });
      }
    },
    onWorkspaceDisconnected: ({ clientId, workspaceName, workspacePath, workspaceFolders }) => {
      const project = resolveProjectForVSCodeFolders(workspacePath, workspaceFolders);
      if (project) {
        emitWorkspaceSyncEvent(project.id, 'vscode_status', {
          connected: false,
          clientId,
          workspaceName,
          workspacePath,
          workspaceFolders,
        });
      }
    },
    onFileChanged: ({ workspacePath, workspaceFolders, event, file, previousFile }) => {
      const project = resolveProjectForVSCodeFolders(workspacePath, workspaceFolders);
      if (!project) return;
      const cleanFile = file.replace(/\\/g, '/').replace(/^\/+/, '');
      const cleanPrev = previousFile ? previousFile.replace(/\\/g, '/').replace(/^\/+/, '') : null;

      let hash: string | null = null;
      let sizeBytes: number | null = null;
      if (event !== 'deleted' && event !== 'folder_created') {
        try {
          const abs = path.join(project.rootPath, cleanFile);
          if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
            const stat = fs.statSync(abs);
            sizeBytes = stat.size;
            if (stat.size <= 512 * 1024) {
              hash = computeContentHash(fs.readFileSync(abs, 'utf8'));
            }
          }
        } catch {
          // ignore transient reads
        }
      }

      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: cleanFile,
        previousPath: cleanPrev,
        eventType: event,
        source: 'vscode',
        contentHash: hash,
        sizeBytes,
        notifyVSCode: false,
      });
    },
    onCommandAction: handleInboundVSCodeCommand,
  });
}

/**
 * Opens an authorized local SmartCode workspace folder in desktop VS Code via `code` CLI (no shell).
 */
export function openProjectInVSCode(projectId: string): {
  launched: boolean;
  command: string;
  workspacePath: string;
  message: string;
} {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found');
  }
  if (!fs.existsSync(project.rootPath)) {
    throw new Error(`Workspace folder does not exist on disk: ${project.rootPath}`);
  }

  const binary = detectVSCodeBinary();
  if (!binary.installed) {
    return {
      launched: false,
      command: `code "${project.rootPath}"`,
      workspacePath: project.rootPath,
      message:
        'VS Code CLI ("code") was not detected in PATH on this machine. Install VS Code and enable "Add to PATH" to launch workspaces directly.',
    };
  }

  const bin = process.platform === 'win32' ? 'code.cmd' : 'code';
  try {
    const child = spawn(bin, [project.rootPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    child.unref();
    logActivity(project.id, 'vscode', `Opened workspace "${project.name}" in VS Code`, 'info');
    return {
      launched: true,
      command: `${bin} "${project.rootPath}"`,
      workspacePath: project.rootPath,
      message: `Launched VS Code (${binary.version || 'detected'}) for "${project.name}".`,
    };
  } catch (err) {
    return {
      launched: false,
      command: `${bin} "${project.rootPath}"`,
      workspacePath: project.rootPath,
      message: err instanceof Error ? err.message : 'Failed to spawn VS Code process.',
    };
  }
}
