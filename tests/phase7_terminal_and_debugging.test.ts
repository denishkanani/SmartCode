import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase7-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import { registerSmartCodeUser } from '../server/auth.ts';
import {
  assertTerminalLogBelongsToProject,
  createProjectRecord,
  getDb,
  listBackups,
  recoverInterruptedStateOnStartup,
  resetDbForTests,
  updateProjectSettings,
} from '../server/db.ts';
import {
  applyDebugIncidentFix,
  createOrAnalyzeDebugIncident,
  listDebuggingIncidents,
  retryDebugIncident,
  verifyDebugIncidentFix,
} from '../server/debugEngine.ts';
import { detectErrorsFromOutput } from '../server/errorDetector.ts';
import { createMemoryEntry, listMemoryEntries } from '../server/memoryEngine.ts';
import { classifyCommandRisk } from '../server/security.ts';
import { resetStreamHubForTests } from '../server/streamHub.ts';
import {
  cancelRunningProcess,
  closeTerminalSession,
  createTerminalSession,
  detectShellCapabilities,
  executeWorkspaceCommand,
  getTerminalLogOutputPage,
  resolveShellInvocation,
  restartTerminalSession,
  shutdownAllTerminalProcesses,
  startStreamingWorkspaceCommand,
  updateTerminalSessionCwd,
} from '../server/terminal.ts';
import {
  detectProjectVerificationWorkflows,
  runVerificationWorkflow,
} from '../server/testAutomation.ts';
import { killChildProcessTree } from '../server/windowsCompat.ts';

test.after(() => {
  shutdownAllTerminalProcesses();
  resetStreamHubForTests();
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

interface ParsedSseFrame {
  id: number | null;
  event: string;
  data: Record<string, unknown>;
}

function parseSseText(raw: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let id: number | null = null;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line || line.startsWith(':') || line.startsWith('retry:')) continue;
      if (line.startsWith('id:')) id = Number(line.slice(3).trim());
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      frames.push({
        id,
        event,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      });
    }
  }
  return frames;
}

function createWorkspaceProject(name: string, slug: string) {
  const root = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, slug);
  fs.mkdirSync(root, { recursive: true });
  return {
    root,
    project: createProjectRecord({ name, customPath: root }),
  };
}

test('Phase 7.1: Multi-session terminal lifecycle, CWD confinement, space/Unicode paths, shell detection, and crash recovery', async () => {
  resetDbForTests();
  resetStreamHubForTests();

  const { root, project } = createWorkspaceProject('Terminal Sessions App', 'phase7-sessions');
  const unicodeSubdir = path.join(root, 'packages', 'mod space café');
  fs.mkdirSync(unicodeSubdir, { recursive: true });

  // Dynamic shell capabilities + Windows PowerShell/CMD invocation resolution
  const caps = detectShellCapabilities(true);
  assert(caps.defaultShell.length > 0);
  assert(caps.availableShells.some((s) => s.available));
  const winPs = resolveShellInvocation('powershell', 'Get-Location', 'win32');
  assert.equal(winPs.label, 'powershell');
  assert(winPs.args.includes('-Command'));
  const winCmd = resolveShellInvocation('cmd', 'dir', 'win32');
  assert.equal(winCmd.label, 'cmd');
  assert(winCmd.args.includes('/c'));

  // Create two independent sessions
  const s1 = createTerminalSession({ projectId: project.id, title: 'Session One' });
  const s2 = createTerminalSession({ projectId: project.id, title: 'Session Two' });
  assert.notEqual(s1.id, s2.id);
  assert.equal(s1.status, 'ready');

  // Interactive `cd` updates CWD safely inside workspace (with spaces & Unicode)
  const cdRes = await executeWorkspaceCommand({
    projectId: project.id,
    terminalSessionId: s1.id,
    command: 'cd "packages/mod space café"',
  });
  assert.equal(cdRes.log.status, 'completed');
  assert.equal(path.resolve(cdRes.log.cwd || ''), path.resolve(unicodeSubdir));

  // Verify `node -e` runs in that exact CWD while s2 stays at root
  const pwdS1 = await executeWorkspaceCommand({
    projectId: project.id,
    terminalSessionId: s1.id,
    command: `node -e "process.stdout.write(process.cwd())"`,
  });
  assert.equal(pwdS1.log.status, 'completed');
  assert.equal(path.resolve(pwdS1.log.stdout.trim()), path.resolve(unicodeSubdir));

  const pwdS2 = await executeWorkspaceCommand({
    projectId: project.id,
    terminalSessionId: s2.id,
    command: `node -e "process.stdout.write(process.cwd())"`,
  });
  assert.equal(pwdS2.log.status, 'completed');
  assert.equal(path.resolve(pwdS2.log.stdout.trim()), path.resolve(root));

  // Escaping workspace via CWD update must fail
  assert.throws(
    () => updateTerminalSessionCwd(project.id, s1.id, '../../../etc'),
    /escapes.*workspace/i,
  );

  // Restart & close lifecycle
  const restarted = restartTerminalSession(project.id, s1.id);
  assert.equal(restarted.status, 'ready');
  assert.equal(path.resolve(restarted.cwd), path.resolve(unicodeSubdir));

  const closed = closeTerminalSession(project.id, s2.id);
  assert.equal(closed.status, 'closed');
  await assert.rejects(
    () =>
      executeWorkspaceCommand({
        projectId: project.id,
        terminalSessionId: s2.id,
        command: 'pwd',
      }),
    /closed/i,
  );

  // Startup crash recovery marks orphaned running terminal sessions as crashed
  getDb()
    .prepare(`UPDATE terminal_sessions SET status = 'running', pid = 999999 WHERE id = ?`)
    .run(restarted.id);
  const recovery = recoverInterruptedStateOnStartup();
  assert(recovery.recoveredSessions >= 1);
  const row = getDb()
    .prepare(`SELECT status, pid FROM terminal_sessions WHERE id = ?`)
    .get(restarted.id) as { status: string; pid: number | null };
  assert.equal(row.status, 'crashed');
  assert.equal(row.pid, null);
});

test('Phase 7.2: Layered command classification, workspace boundary blocks, approval queue with cwd, and AI command gating', async () => {
  resetDbForTests();
  resetStreamHubForTests();

  const { root, project } = createWorkspaceProject('Command Security App', 'phase7-security');

  // Safe commands under standard policy
  const safeGit = classifyCommandRisk('git status', {
    workspaceRoot: root,
    cwd: root,
    approvalPolicy: 'standard',
  });
  assert.equal(safeGit.classification, 'safe');
  assert.equal(safeGit.requiresApproval, false);
  assert.equal(safeGit.blockedReason, undefined);

  // Safe command under strict_review_all policy requires review
  const strictSafe = classifyCommandRisk('git status', {
    workspaceRoot: root,
    cwd: root,
    approvalPolicy: 'strict_review_all',
  });
  assert.equal(strictSafe.classification, 'safe');
  assert.equal(strictSafe.requiresApproval, true);

  // Chained safe + mutation must escalate to review_required
  const chainedInstall = classifyCommandRisk('pwd && npm install lodash', {
    workspaceRoot: root,
    cwd: root,
    approvalPolicy: 'standard',
  });
  assert.equal(chainedInstall.classification, 'review_required');
  assert.equal(chainedInstall.requiresApproval, true);

  // High-risk commands must be blocked unconditionally
  for (const dangerous of [
    'rm -rf /',
    'format C:',
    'reg add HKCU\\Software\\Bad /v x',
    'git reset --hard HEAD~1',
    'env | grep OPENAI_API_KEY',
    'cat /etc/passwd',
  ]) {
    const res = classifyCommandRisk(dangerous, {
      workspaceRoot: root,
      cwd: root,
      approvalPolicy: 'auto_safe',
    });
    assert.equal(res.classification, 'high_risk', `Expected high_risk for "${dangerous}"`);
    assert(res.blockedReason, `Expected blockedReason for "${dangerous}"`);
    await assert.rejects(
      () => executeWorkspaceCommand({ projectId: project.id, command: dangerous, approved: true }),
      /blocked|escapes authorized workspace/i,
    );
  }

  // Review-required command creates approval entry containing exact command + cwd + classification
  const paused = startStreamingWorkspaceCommand({
    projectId: project.id,
    command: 'npm install zod',
  });
  assert.equal(paused.log.status, 'pending_approval');
  assert(paused.approval, 'Expected pending approval record');
  assert.equal(paused.approval.payload['command'], 'npm install zod');
  assert.equal(path.resolve(String(paused.approval.payload['cwd'])), path.resolve(root));
  assert.equal(paused.approval.payload['classification'], 'review_required');

  // ForceApproval prevents auto-execution even for seemingly harmless commands (e.g. arbitrary AI command)
  const aiPaused = startStreamingWorkspaceCommand({
    projectId: project.id,
    command: 'node -e "process.stdout.write(\'ai\')"',
    forceApproval: true,
    forceApprovalReason: 'Arbitrary AI command must require review',
  });
  assert.equal(aiPaused.log.status, 'pending_approval');
  assert(aiPaused.approval);

  // Secret redaction on terminal logs
  const secretRun = await executeWorkspaceCommand({
    projectId: project.id,
    command: `node -e "process.stdout.write('key=sk-1234567890abcdefghij1234567890\\n')"`,
  });
  assert.equal(secretRun.log.status, 'completed');
  assert(!secretRun.log.stdout.includes('sk-1234567890abcdefghij1234567890'));
  assert(secretRun.log.stdout.includes('[REDACTED'));
});

test('Phase 7.3: Real-time SSE terminal events, Last-Event-ID replay, process cancellation, tree kill, and bounded overflow pagination', async () => {
  resetDbForTests();
  resetStreamHubForTests();

  const tmpServerRoot = testTempRoot;
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));

  try {
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase7 User',
        email: 'phase7@smartcode.local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(reg.status, 201);
    const { token } = (await reg.json()) as { token: string };

    const { root, project } = createWorkspaceProject('SSE Streaming App', 'phase7-sse');
    const { project: otherProject } = createWorkspaceProject('Other Secret App', 'phase7-other');

    // 1. Live SSE events + scoped URL + Last-Event-ID replay
    const startResp = await fetch(`${baseUrl}/api/projects/${project.id}/terminal/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        command: `node -e "process.stdout.write('line-out\\n'); process.stderr.write('line-err\\n');"`,
      }),
    });
    assert.equal(startResp.status, 202);
    const started = (await startResp.json()) as {
      log: { id: string };
      scopedStreamUrl: string;
    };

    const sseResp = await fetch(`${baseUrl}${started.scopedStreamUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(sseResp.status, 200);
    const frames = parseSseText(await sseResp.text());
    const eventNames = frames.map((f) => f.event);
    assert(eventNames.includes('command_queued'));
    assert(eventNames.includes('command_started'));
    assert(eventNames.includes('stdout'));
    assert(eventNames.includes('stderr'));
    assert(eventNames.includes('command_completed'));
    assert(eventNames.includes('process_terminated'));
    assert(eventNames.includes('exit'));

    // Cross-project isolation check (HTTP 403)
    const crossResp = await fetch(
      `${baseUrl}/api/projects/${otherProject.id}/terminal/logs/${started.log.id}/output`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(crossResp.status, 403);

    // 2. Process cancellation (graceful then force)
    const longStart = startStreamingWorkspaceCommand({
      projectId: project.id,
      command: `node -e "setInterval(() => process.stdout.write('tick\\n'), 200)"`,
    });
    await new Promise((r) => setTimeout(r, 250));
    const cancelResp = await fetch(
      `${baseUrl}/api/projects/${project.id}/terminal/logs/${longStart.log.id}/cancel`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    assert.equal(cancelResp.status, 200);
    const cancelJson = (await cancelResp.json()) as { cancelled: boolean };
    assert.equal(cancelJson.cancelled, true);
    const finishedLong = await longStart.completion;
    assert.equal(finishedLong.log.status, 'cancelled');
    assert.equal(cancelRunningProcess(longStart.log.id, project.id), false);

    // Unit check for Windows taskkill wrapper helper export
    assert.equal(typeof killChildProcessTree, 'function');

    // 3. Large output truncation (>128KB) & isolated overflow paging
    const bigResult = await executeWorkspaceCommand({
      projectId: project.id,
      command: `node -e "process.stdout.write('A'.repeat(180000))"`,
    });
    assert.equal(bigResult.log.status, 'completed');
    assert.equal(bigResult.log.stdoutTruncated, true);
    assert((bigResult.log.stdoutTotalBytes ?? 0) >= 180000);
    assert(Buffer.byteLength(bigResult.log.stdout, 'utf8') <= 128_000 + 256);

    // Ensure zero internal overflow logs inside workspace directory
    assert(!fs.existsSync(path.join(root, 'terminal-output')));
    assert(!fs.readdirSync(root).some((f) => f.endsWith('.log')));

    // Paginate overflow log cleanly via API
    const page1 = await fetch(
      `${baseUrl}/api/projects/${project.id}/terminal/logs/${bigResult.log.id}/output?stream=stdout&offset=0&limit=64000`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(page1.status, 200);
    const p1Json = (await page1.json()) as { content: string; hasMore: boolean; totalBytes: number };
    assert.equal(p1Json.content.length, 64000);
    assert.equal(p1Json.hasMore, true);
    assert(p1Json.totalBytes >= 180000);

    const directPage3 = getTerminalLogOutputPage(bigResult.log.id, project.id, {
      stream: 'stdout',
      offset: 128000,
      limit: 64000,
    });
    assert.equal(directPage3.content.length, 52000);
    assert.equal(directPage3.hasMore, false);

    assert(tmpServerRoot);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('Phase 7.4: Automatic error detection classifies TypeScript, JS, Python, npm, test, lint, port, DB, permission, git errors and filters benign warnings', () => {
  // TypeScript compiler error
  const tsReport = detectErrorsFromOutput({
    command: 'npx tsc --noEmit',
    stderr: "src/math.ts(14,9): error TS2304: Cannot find name 'unknownVar'.",
    exitCode: 2,
  });
  assert.equal(tsReport.hasErrors, true);
  assert.equal(tsReport.primaryCategory, 'typescript_error');
  assert.equal(tsReport.errors[0]?.code, 'TS2304');
  assert.equal(tsReport.errors[0]?.filePath, 'src/math.ts');
  assert.equal(tsReport.errors[0]?.line, 14);
  assert.equal(tsReport.errors[0]?.column, 9);

  // Python exception + ImportError
  const pyReport = detectErrorsFromOutput({
    command: 'python3 -m pytest',
    stderr: `Traceback (most recent call last):\n  File "app/main.py", line 11, in <module>\n    import missing_mod\nModuleNotFoundError: No module named 'missing_mod'`,
    exitCode: 1,
  });
  assert.equal(pyReport.hasErrors, true);
  assert(
    pyReport.errors.some(
      (e) =>
        (e.category === 'python_import_error' || e.category === 'missing_dependency') &&
        e.filePath === 'app/main.py' &&
        e.line === 11,
    ),
  );

  // Port conflict & DB error & Permission & Git
  const portReport = detectErrorsFromOutput({
    command: 'npm start',
    stderr: 'Error: listen EADDRINUSE: address already in use :::3000',
    exitCode: 1,
  });
  assert.equal(portReport.primaryCategory, 'port_conflict');

  const dbReport = detectErrorsFromOutput({
    command: 'node db-check.js',
    stderr: 'Error: SQLITE_CANTOPEN: unable to open database file',
    exitCode: 1,
  });
  assert.equal(dbReport.primaryCategory, 'database_error');

  const permReport = detectErrorsFromOutput({
    command: 'node write.js',
    stderr: "Error: EACCES: permission denied, open '/protected/file.txt'",
    exitCode: 1,
  });
  assert.equal(permReport.primaryCategory, 'permission_error');

  const gitReport = detectErrorsFromOutput({
    command: 'git pull',
    stderr: 'fatal: not a git repository (or any of the parent directories): .git',
    exitCode: 128,
  });
  assert.equal(gitReport.primaryCategory, 'git_error');

  // Benign warnings with exit 0 MUST NOT produce errors
  const warningOnly = detectErrorsFromOutput({
    command: 'node --test',
    stderr: [
      '(node:1234) ExperimentalWarning: SQLite is an experimental feature and might change at any time',
      '(node:1234) DeprecationWarning: OutgoingMessage.prototype._headers is deprecated',
      'npm warn deprecated inflight@1.0.6: This module is not supported',
    ].join('\n'),
    stdout: 'ok 1 - passes cleanly',
    exitCode: 0,
  });
  assert.equal(warningOnly.hasErrors, false);
  assert.equal(warningOnly.errors.length, 0);
  assert(warningOnly.warnings.length >= 2);
});

test('Phase 7.5: Manifest-driven verification workflow discovery & approval-aware execution', async () => {
  resetDbForTests();
  resetStreamHubForTests();

  const { root, project } = createWorkspaceProject('Workflow App', 'phase7-workflows');

  // Remove starter files created by createProjectRecord if empty check is tested
  fs.rmSync(path.join(root, 'package.json'), { force: true });
  assert.deepEqual(detectProjectVerificationWorkflows(project.id), []);

  // Write real package.json test script + passing test file
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'workflow-app',
        version: '1.0.0',
        scripts: {
          test: 'node --test tests/sample.test.mjs',
        },
      },
      null,
      2,
    ),
    'utf8',
  );
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'tests', 'sample.test.mjs'),
    `import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1 + 1, 2));\n`,
    'utf8',
  );

  const workflows = detectProjectVerificationWorkflows(project.id);
  const testWf = workflows.find((w) => w.id === 'npm:test');
  assert(testWf);
  assert.equal(testWf.command, 'npm test');
  assert.equal(testWf.requiresApproval, false);

  const runOk = await runVerificationWorkflow(project.id, { workflowId: 'npm:test' });
  assert.equal(runOk.passed, true);
  assert.equal(runOk.exitCode, 0);

  // When strict_review_all is configured, verification execution requires approval unless approved=true
  updateProjectSettings(project.id, { terminalApprovalPolicy: 'strict_review_all' });
  const runPaused = await runVerificationWorkflow(project.id, { workflowId: 'npm:test' });
  assert.equal(runPaused.passed, false);
  assert(runPaused.approval, 'Expected verification command under strict_review_all to pause for approval');
});

test('Phase 7.6: Autonomous debugging loop inspects failure, uses Phase 6 memory, stages fix diff, creates backup, verifies fix, writes resolved_bugs memory, and enforces retry limits', async () => {
  resetDbForTests();
  resetStreamHubForTests();

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));

  try {
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const regResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Debug Tester',
        email: 'debug@smartcode.local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regResp.status, 201);
    const { token } = (await regResp.json()) as { token: string };

    const { root, project } = createWorkspaceProject('Debug Target App', 'phase7-debug');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify(
        {
          name: 'debug-target',
          version: '1.0.0',
          type: 'module',
          scripts: {
            test: 'node --test tests/add.test.js',
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    fs.writeFileSync(
      path.join(root, 'src', 'add.js'),
      `export function add(a, b) {\n  return a - b;\n}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(root, 'tests', 'add.test.js'),
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.js';\ntest('adds numbers', () => {\n  assert.equal(add(2, 3), 5);\n});\n`,
      'utf8',
    );
    // Secret file must NEVER be read or leaked by debugger
    fs.writeFileSync(path.join(root, '.env'), 'STRIPE_SECRET=sk_live_secret_value_123456\n', 'utf8');

    // Seed Phase 6 memory entry
    createMemoryEntry({
      projectId: project.id,
      category: 'coding_conventions',
      title: 'Math helpers stay pure',
      content: 'src/add.js exports pure numeric helpers used by tests/add.test.js.',
      verificationStatus: 'verified_fact',
      relatedFiles: ['src/add.js', 'tests/add.test.js'],
    });

    // 1. Run failing test via real subprocess
    const failExec = await executeWorkspaceCommand({
      projectId: project.id,
      command: 'node --test tests/add.test.js',
    });
    assert.equal(failExec.log.status, 'failed');
    assert.notEqual(failExec.log.exitCode, 0);

    // 2. Analyze failure (LOCAL MODE default with deterministic plannerOverride simulating local/proposed repair)
    const analysis = await createOrAnalyzeDebugIncident({
      projectId: project.id,
      terminalLogId: failExec.log.id,
      maxRetries: 2,
      plannerOverride: async ({ fileEntries }) => {
        // Ensure .env was excluded from inspected workspace files
        assert(!fileEntries.some((f) => f.path === '.env'));
        return {
          analysis: 'src/add.js subtracts b instead of adding b in add(a, b).',
          tasks: [
            {
              title: 'Fix subtraction typo',
              description: 'Replace `return a - b;` with `return a + b;` in src/add.js',
              priority: 'high',
            },
          ],
          fileOperations: [
            {
              action: 'write',
              path: 'src/add.js',
              content: `export function add(a, b) {\n  return a + b;\n}\n`,
              reason: 'Fix addition operator in add(a, b)',
            },
          ],
          architectureNotes: 'Keep math helpers pure.',
          sessionSummary: 'Fixed subtraction bug in src/add.js.',
          verificationCommand: 'node --test tests/add.test.js',
        };
      },
    });

    assert.equal(analysis.aiTransmissionUsed, false);
    assert.equal(analysis.incident.resolutionStatus, 'staged');
    assert.equal(analysis.stagedChanges.length, 1);
    assert(analysis.memoryMatchesCount >= 1);

    // 3. Apply staged fix via HTTP API (creates backup checkpoint + writes src/add.js)
    const backupsBefore = listBackups(project.id).length;
    const applyResp = await fetch(
      `${baseUrl}/api/projects/${project.id}/debugging/incidents/${analysis.incident.id}/apply`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(applyResp.status, 200);
    const applyJson = (await applyResp.json()) as { appliedPaths: string[] };
    assert.deepEqual(applyJson.appliedPaths, ['src/add.js']);
    assert(listBackups(project.id).length > backupsBefore, 'Applying debug fix must create backup snapshot');

    // 4. Verify fix via HTTP API (real node --test runs and passes exit 0 -> resolved + memory entry)
    const verifyResp = await fetch(
      `${baseUrl}/api/projects/${project.id}/debugging/incidents/${analysis.incident.id}/verify`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ command: 'node --test tests/add.test.js' }),
      },
    );
    assert.equal(verifyResp.status, 200);
    const verifyJson = (await verifyResp.json()) as {
      incident: { resolutionStatus: string; verificationExitCode: number; memoryEntryId: string | null };
      verification: { passed: boolean };
      memoryEntry: { category: string; verificationStatus: string } | null;
    };
    assert.equal(verifyJson.verification.passed, true);
    assert.equal(verifyJson.incident.resolutionStatus, 'resolved');
    assert.equal(verifyJson.incident.verificationExitCode, 0);
    assert(verifyJson.incident.memoryEntryId, 'Expected resolved_bugs memory entry ID');
    assert.equal(verifyJson.memoryEntry?.category, 'resolved_bugs');
    assert.equal(verifyJson.memoryEntry?.verificationStatus, 'verified_fact');

    // Verify incident is searchable via API and persisted in SQLite
    const listResp = await fetch(
      `${baseUrl}/api/projects/${project.id}/debugging/incidents?search=subtracts&status=resolved`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(listResp.status, 200);
    const listJson = (await listResp.json()) as { incidents: Array<{ id: string }> };
    assert(listJson.incidents.some((inc) => inc.id === analysis.incident.id));

    // 5. Verify failed re-verification does NOT write resolved memory and enforces retry limit
    fs.writeFileSync(
      path.join(root, 'src', 'add.js'),
      `export function add(a, b) {\n  return a * b;\n}\n`,
      'utf8',
    );
    const failAgain = await createOrAnalyzeDebugIncident({
      projectId: project.id,
      command: 'node --test tests/add.test.js',
      stderr: 'AssertionError: Expected values to be strictly equal: 6 !== 5',
      exitCode: 1,
      maxRetries: 1,
    });
    const memCountBeforeFail = listMemoryEntries(project.id, { category: 'resolved_bugs' }).entries.length;
    const failedVerify = await verifyDebugIncidentFix(failAgain.incident.id, project.id, {
      command: 'node --test tests/add.test.js',
    });
    assert.equal(failedVerify.verification?.passed, false);
    assert.equal(failedVerify.retryLimitReached, true);
    assert.equal(failedVerify.incident.resolutionStatus, 'retry_limit_reached');
    assert.equal(failedVerify.memoryEntry, null);
    assert.equal(
      listMemoryEntries(project.id, { category: 'resolved_bugs' }).entries.length,
      memCountBeforeFail,
      'Failed verification must NOT create resolved_bugs memory',
    );

    await assert.rejects(
      () => retryDebugIncident(failAgain.incident.id, project.id),
      /retry limit reached/i,
    );

    // Search helper verification
    assert(listDebuggingIncidents(project.id).length >= 2);
    assertTerminalLogBelongsToProject(failExec.log.id, project.id);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
