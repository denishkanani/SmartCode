import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addSessionMessage,
  createAiSession,
  createProjectRecord,
  createTask,
  getDb,
  getExecutionPolicy,
  getProjectById,
  getProjectMemory,
  listAiSessions,
  listSessionMessages,
  listTasks,
  newId,
  nowIso,
  resetDbForTests,
  updateExecutionPolicy,
  updateProjectMemory,
  updateTask,
} from '../server/db.ts';
import { buildTransmissionDisclosure, runAutonomousCodingTurn } from '../server/aiEngine.ts';
import { getCodexDetailedStatus, logoutCodexCli } from '../server/codex.ts';
import { retrieveProjectContext } from '../server/memory.ts';
import { cancelRunningProcess, executeWorkspaceCommand, listRunningProcesses } from '../server/terminal.ts';

function withIsolatedEnv() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-persist-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpRoot, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpRoot, 'workspaces');
  resetDbForTests();
  getDb();

  return {
    tmpRoot,
    cleanup() {
      resetDbForTests();
      process.env['SMARTCODE_DATA_DIR'] = prevData;
      process.env['SMARTCODE_WORKSPACES_DIR'] = prevWork;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

test('Project memory, architectural decisions, sessions, and interrupted tasks persist across full SQLite DB restart', () => {
  const env = withIsolatedEnv();
  try {
    const project = createProjectRecord({
      name: 'Restart Persistence Service',
      description: 'Verifies durability across SmartCode app restarts.',
      techStack: ['Node.js', 'SQLite', 'TypeScript'],
      requirements: ['Preserve zero-loss architectural decisions across sessions'],
      architecture: 'Clean layered service with local SQLite memory',
    });

    updateProjectMemory(project.id, {
      decisions: [
        {
          id: newId('dec'),
          title: 'Use deterministic WAL SQLite storage',
          rationale: 'Guarantees crash-safe recovery after unexpected restarts.',
          createdAt: nowIso(),
        },
      ],
      lastWorkingState: 'Auth module verified; billing webhook interrupted mid-task.',
    });

    const interruptedTask = createTask({
      projectId: project.id,
      sessionId: project.activeSessionId,
      title: 'Implement idempotent webhook retry handler',
      description: 'Interrupted during machine reboot.',
      status: 'interrupted',
      priority: 'high',
    });

    const session1 = project.activeSessionId!;
    addSessionMessage(session1, 'user', 'Design the webhook retry policy.');
    addSessionMessage(session1, 'assistant', 'Planned exponential backoff with SQLite ledger.');

    // Simulate full application restart by closing SQLite connection completely and reopening from disk
    resetDbForTests();
    getDb();

    const reopenedProject = getProjectById(project.id);
    assert.ok(reopenedProject);
    assert.equal(reopenedProject.name, 'Restart Persistence Service');

    const reopenedMemory = getProjectMemory(project.id);
    assert.ok(reopenedMemory);
    assert.equal(reopenedMemory.decisions.length, 1);
    assert.equal(reopenedMemory.decisions[0]?.title, 'Use deterministic WAL SQLite storage');

    const reopenedTasks = listTasks(project.id);
    assert.equal(reopenedTasks.some((t) => t.id === interruptedTask.id && t.status === 'interrupted'), true);

    // Recover interrupted task into a brand-new AI session and confirm previous decisions remain in retrieved context
    const session2 = createAiSession(project.id, 'Recovery Session #2', 'openai_codex');
    updateTask(interruptedTask.id, { status: 'in_progress' });

    const sessions = listAiSessions(project.id);
    assert.equal(sessions.length, 2);
    assert.equal(listSessionMessages(session1).length, 2);

    const retrieved = retrieveProjectContext(project.id, 'resume webhook retry with WAL SQLite');
    assert.match(retrieved.assembledPromptContext, /Use deterministic WAL SQLite storage/);
    assert.match(retrieved.assembledPromptContext, /Implement idempotent webhook retry handler/);
    assert.equal(session2.title, 'Recovery Session #2');
  } finally {
    env.cleanup();
  }
});

test('Strict LOCAL MODE blocks external AI transmission by default and provides accurate disclosure before Cloud AI authorization', async () => {
  const env = withIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Local Privacy App' });
    const policy = getExecutionPolicy();
    assert.equal(policy.executionMode, 'local');
    assert.equal(policy.cloudAiAuthorized, false);

    const disclosure = buildTransmissionDisclosure(project.id, 'Review README', 'gemini');
    assert.equal(disclosure.executionMode, 'local');
    assert.equal(disclosure.smartcodeHostedServerUpload, false);
    assert.ok(disclosure.estimatedTokens > 0);

    // Must refuse to transmit source code to Gemini or OpenAI while in LOCAL MODE
    await assert.rejects(
      () =>
        runAutonomousCodingTurn({
          projectId: project.id,
          sessionId: project.activeSessionId!,
          prompt: 'Refactor README.md',
          provider: 'gemini',
          applyChanges: false,
          runVerification: false,
        }),
      /LOCAL MODE active/,
    );

    // Authorize CLOUD AI MODE and verify persistence across restart
    const updated = updateExecutionPolicy({
      executionMode: 'cloud_ai',
      cloudAiAuthorized: true,
      authorizedProvider: 'any',
    });
    assert.equal(updated.executionMode, 'cloud_ai');
    assert.equal(updated.cloudAiAuthorized, true);

    resetDbForTests();
    getDb();
    assert.equal(getExecutionPolicy().executionMode, 'cloud_ai');
    assert.equal(getExecutionPolicy().cloudAiAuthorized, true);
  } finally {
    env.cleanup();
  }
});

test('Official Codex status detection never fabricates authentication state', () => {
  const status = getCodexDetailedStatus();
  assert.equal(typeof status.cliInstalled, 'boolean');
  assert.equal(typeof status.chatGptOAuthAuthenticated, 'boolean');
  if (!status.cliInstalled) {
    assert.equal(status.chatGptOAuthAuthenticated, false);
    assert.ok(status.setupInstructions.length > 0);
    const logoutRes = logoutCodexCli();
    assert.equal(logoutRes.ok, false);
  }
});

test('Long-running terminal command can be cancelled cleanly in real time', async () => {
  const env = withIsolatedEnv();
  try {
    const project = createProjectRecord({ name: 'Cancel Command Test' });
    const runPromise = executeWorkspaceCommand({
      projectId: project.id,
      command: 'sleep 10',
      timeoutMs: 15000,
    });

    // Wait briefly for child process to register
    await new Promise((r) => setTimeout(r, 150));
    const running = listRunningProcesses(project.id);
    assert.equal(running.length, 1);

    const cancelled = cancelRunningProcess(running[0]!.logId);
    assert.equal(cancelled, true);

    const result = await runPromise;
    assert.equal(result.log.status, 'cancelled');
    assert.equal(listRunningProcesses(project.id).length, 0);
  } finally {
    env.cleanup();
  }
});
