import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase5-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import {
  applyStagedChange,
  buildTransmissionDisclosure,
  prepareContextBudget,
  runAutonomousCodingTurn,
  startStreamingAutonomousRun,
  validateProposedFileOperations,
} from '../server/aiEngine.ts';
import { registerSmartCodeUser } from '../server/auth.ts';
import {
  connectCodexCli,
  disconnectCodexCli,
  getCodexDetailedStatus,
  invokeCodexCliPlanner,
  parseCodexAuthStatusOutput,
  parseCodexVersionOutput,
  resetCodexRunnerForTests,
  setCodexRunnerForTests,
} from '../server/codex.ts';
import {
  createAgentRun,
  createAiSession,
  createProjectRecord,
  getAgentRunById,
  getAiSessionById,
  getDataDir,
  listAgentRuns,
  listBackups,
  recoverInterruptedStateOnStartup,
  resetDbForTests,
  updateExecutionPolicy,
} from '../server/db.ts';
import {
  classifyProviderError,
  OpenAIApiAdapter,
  ProviderError,
  resetProviderTelemetryForTests,
} from '../server/providers.ts';
import {
  cleanupAbandonedStreamChannels,
  createStreamChannel,
  hasStreamChannel,
  resetStreamHubForTests,
} from '../server/streamHub.ts';

test.after(() => {
  resetCodexRunnerForTests();
  resetProviderTelemetryForTests();
  resetStreamHubForTests();
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

function createFakeChildProcess(): ChildProcess & {
  stdout: PassThrough;
  stderr: PassThrough;
  killedFlag: boolean;
} {
  const ee = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    killedFlag: boolean;
  };
  ee.stdout = new PassThrough();
  ee.stderr = new PassThrough();
  ee.killedFlag = false;
  Object.defineProperty(ee, 'pid', { value: undefined, configurable: true });
  ee.kill = (() => {
    ee.killedFlag = true;
    ee.stdout.end();
    ee.stderr.end();
    setImmediate(() => ee.emit('close', 1));
    return true;
  }) as ChildProcess['kill'];
  return ee;
}

async function startTestServer() {
  resetDbForTests();
  resetStreamHubForTests();
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const reg = registerSmartCodeUser({
    name: 'Phase 5 Engineer',
    email: 'phase5@smartcode.local',
    password: 'StrongPassword123!',
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    token: reg.token,
  };
}

test('Codex CLI version and authentication state parsers cover all auth states and strict 4-state separation', () => {
  assert.equal(parseCodexVersionOutput('codex-cli 0.42.1\n'), '0.42.1');
  assert.equal(parseCodexVersionOutput('v1.2.3-beta.1'), '1.2.3-beta.1');
  assert.equal(parseCodexVersionOutput('   '), null);

  assert.equal(parseCodexAuthStatusOutput('Logged in using ChatGPT', '', 0).authState, 'authenticated');
  assert.equal(parseCodexAuthStatusOutput('Logged in using ChatGPT', '', 0).authenticated, true);
  assert.equal(parseCodexAuthStatusOutput('Not logged in', '', 1).authState, 'unauthenticated');
  assert.equal(parseCodexAuthStatusOutput('', 'Token expired. Please re-authenticate.', 1).authState, 'expired');
  assert.equal(parseCodexAuthStatusOutput('', 'Access revoked by user', 1).authState, 'revoked');
  assert.equal(parseCodexAuthStatusOutput('', '401 Unauthorized: invalid credentials', 1).authState, 'invalid');
  assert.equal(parseCodexAuthStatusOutput('Ready', '', 0).authState, 'unknown');

  // Verify 4-state separation when CLI is installed but NOT authenticated
  setCodexRunnerForTests({
    execSync(_cmd, args) {
      if (args[0] === '--version') return { stdout: 'codex 0.50.0\n', stderr: '', exitCode: 0 };
      return { stdout: 'Not logged in\n', stderr: '', exitCode: 1 };
    },
    spawn() {
      return createFakeChildProcess();
    },
  });

  const unauthStatus = getCodexDetailedStatus();
  assert.equal(unauthStatus.cliInstalled, true);
  assert.equal(unauthStatus.cliVersion, '0.50.0');
  assert.equal(unauthStatus.chatGptOAuthAuthenticated, false);
  assert.equal(unauthStatus.authState, 'unauthenticated');
  assert.equal(unauthStatus.operational, false);
  assert.equal(unauthStatus.lastRequestSucceeded, null);

  // Verify when CLI is missing
  setCodexRunnerForTests({
    execSync() {
      return { stdout: '', stderr: 'ENOENT: codex not found', exitCode: -1 };
    },
    spawn() {
      return createFakeChildProcess();
    },
  });

  const missingStatus = getCodexDetailedStatus();
  assert.equal(missingStatus.cliInstalled, false);
  assert.equal(missingStatus.authState, 'cli_missing');
  assert.equal(missingStatus.operational, false);
  resetCodexRunnerForTests();
});

test('Codex Connect/Disconnect lifecycle and Codex CLI streaming, thread continuity, cancellation, and crash handling', async () => {
  let loggedIn = false;
  let capturedArgs: string[] = [];

  setCodexRunnerForTests({
    execSync(_cmd, args) {
      if (args[0] === '--version') return { stdout: 'codex 0.52.0\n', stderr: '', exitCode: 0 };
      if (args[0] === 'login' && args[1] === 'status') {
        return loggedIn
          ? { stdout: 'Logged in using ChatGPT OAuth\n', stderr: '', exitCode: 0 }
          : { stdout: 'Not logged in\n', stderr: '', exitCode: 1 };
      }
      if (args[0] === 'logout') {
        loggedIn = false;
        return { stdout: 'Logged out successfully.\n', stderr: '', exitCode: 0 };
      }
      return { stdout: '', stderr: 'unknown', exitCode: 1 };
    },
    spawn(_cmd, args) {
      capturedArgs = args;
      const child = createFakeChildProcess();
      if (args[0] === 'login') {
        setTimeout(() => {
          loggedIn = true;
          child.stdout.write('Open https://auth.openai.com/oauth/authorize to sign in\n');
          child.stdout.end();
          child.emit('close', 0);
        }, 25);
        return child;
      }
      if (args[0] === 'exec' && args.join(' ').includes('TRIGGER_CRASH')) {
        setTimeout(() => {
          child.stderr.write('Segmentation fault in codex worker\n');
          child.stderr.end();
          child.emit('close', 139);
        }, 20);
        return child;
      }
      if (args[0] === 'exec' && args.join(' ').includes('TRIGGER_HANG')) {
        // Stay open until aborted or timed out
        return child;
      }
      setTimeout(() => {
        const plan = {
          analysis: 'Implemented math helper via Codex CLI.',
          architectureNotes: 'Pure ESM function.',
          tasks: [{ title: 'Create math.mjs', description: 'Export multiply()', priority: 'high' }],
          fileOperations: [
            {
              action: 'write',
              path: 'src/math.mjs',
              content: 'export const multiply = (a, b) => a * b;\n',
              reason: 'Add multiply helper',
            },
          ],
          verificationCommand: 'node -e "console.log(1)"',
          sessionSummary: 'Added multiply helper',
        };
        child.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: 'thr_codex_99' })}\n`);
        child.stdout.write(`${JSON.stringify({ type: 'delta', delta: '{"analysis":' })}\n`);
        child.stdout.write(
          `${JSON.stringify({
            type: 'turn.completed',
            message: JSON.stringify(plan),
            usage: { input_tokens: 120, output_tokens: 64, total_tokens: 184 },
          })}\n`,
        );
        child.stdout.end();
        child.emit('close', 0);
      }, 20);
      return child;
    },
  });

  // 1. Connect via official `codex login`
  const conn = await connectCodexCli();
  assert.equal(conn.ok, true);
  assert.equal(conn.authenticated, true);
  assert.equal(conn.status.operational, true);

  // 2. Execute streaming Codex CLI turn and verify thread_id + usage
  const chunks: string[] = [];
  const execRes = await invokeCodexCliPlanner({
    workspaceRoot: testTempRoot,
    systemPrompt: 'System',
    promptPayload: 'Build multiply helper',
    onAiChunk: (d) => chunks.push(d),
  });
  assert.equal(execRes.threadId, 'thr_codex_99');
  assert.equal(execRes.usage.totalTokens, 184);
  assert(chunks.length >= 1);
  assert.equal(getCodexDetailedStatus().lastRequestSucceeded, true);

  // 3. Resume existing Codex thread
  await invokeCodexCliPlanner({
    workspaceRoot: testTempRoot,
    systemPrompt: 'System',
    promptPayload: 'Follow up',
    codexThreadId: 'thr_codex_99',
  });
  assert.equal(capturedArgs[0], 'exec');
  assert.equal(capturedArgs[1], 'resume');
  assert.equal(capturedArgs[2], 'thr_codex_99');

  // 4. Cancellation aborts process cleanly
  const abortCtrl = new AbortController();
  const cancelPromise = invokeCodexCliPlanner({
    workspaceRoot: testTempRoot,
    systemPrompt: 'System',
    promptPayload: 'TRIGGER_HANG',
    signal: abortCtrl.signal,
  });
  setTimeout(() => abortCtrl.abort(), 30);
  await assert.rejects(cancelPromise, (err: unknown) => {
    assert(err instanceof ProviderError);
    assert.equal(err.code, 'CANCELLED');
    return true;
  });

  // 5. Timeout maps to NETWORK_TIMEOUT
  await assert.rejects(
    invokeCodexCliPlanner({
      workspaceRoot: testTempRoot,
      systemPrompt: 'System',
      promptPayload: 'TRIGGER_HANG',
      timeoutMs: 40,
    }),
    (err: unknown) => {
      assert(err instanceof ProviderError);
      assert.equal(err.code, 'NETWORK_TIMEOUT');
      return true;
    },
  );

  // 6. Process crash maps to PROVIDER_PROCESS_CRASH
  await assert.rejects(
    invokeCodexCliPlanner({
      workspaceRoot: testTempRoot,
      systemPrompt: 'System',
      promptPayload: 'TRIGGER_CRASH',
    }),
    (err: unknown) => {
      assert(err instanceof ProviderError);
      assert.equal(err.code, 'PROVIDER_PROCESS_CRASH');
      return true;
    },
  );

  // 7. Disconnect via `codex logout`
  const disc = disconnectCodexCli();
  assert.equal(disc.ok, true);
  assert.equal(getCodexDetailedStatus().chatGptOAuthAuthenticated, false);
  resetCodexRunnerForTests();
});

test('OpenAIApiAdapter streams SSE responses, retries transient 429 rate limits, and classifies HTTP errors accurately', async () => {
  let attemptCount = 0;
  let mode: 'retry_then_ok' | 'invalid_key' | 'quota' | 'unsupported_model' | 'context_overflow' | 'malformed' =
    'retry_then_ok';
  let lastRequestBody: Record<string, unknown> | null = null;

  const mockOpenAiServer = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-5-codex' }] }));
      return;
    }

    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      lastRequestBody = JSON.parse(raw || '{}') as Record<string, unknown>;
      attemptCount += 1;

      if (mode === 'retry_then_ok' && attemptCount === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
        return;
      }
      if (mode === 'invalid_key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-secret1234567890abcdef' } }));
        return;
      }
      if (mode === 'quota') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'You exceeded your current quota (insufficient_quota).' } }));
        return;
      }
      if (mode === 'unsupported_model') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'The model `gpt-invalid` does not exist.' } }));
        return;
      }
      if (mode === 'context_overflow') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'context_length_exceeded: maximum context length reached' } }));
        return;
      }
      if (mode === 'malformed') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'NOT_JSON_OUTPUT' })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const planJson = JSON.stringify({
        analysis: 'Analyzed via OpenAI Responses API SSE.',
        architectureNotes: 'Clean modular change.',
        tasks: [{ title: 'Update util', description: 'Add helper', priority: 'medium' }],
        fileOperations: [],
        sessionSummary: 'OpenAI API stream verified',
      });

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const mid = Math.floor(planJson.length / 2);
      res.write(
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: planJson.slice(0, mid) })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: planJson.slice(mid) })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          type: 'response.completed',
          response: {
            id: 'resp_test_continuity_1',
            usage: { input_tokens: 210, output_tokens: 90, total_tokens: 300 },
          },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockOpenAiServer.listen(0, '127.0.0.1', resolve));
  const addr = mockOpenAiServer.address();
  assert(addr && typeof addr === 'object');

  const prevKey = process.env['OPENAI_API_KEY'];
  const prevBase = process.env['OPENAI_API_BASE_URL'];
  process.env['OPENAI_API_KEY'] = 'sk-test-controlled-double-9876543210';
  process.env['OPENAI_API_BASE_URL'] = `http://127.0.0.1:${addr.port}/v1`;

  try {
    const adapter = new OpenAIApiAdapter();
    const verified = await adapter.verifyConnection();
    assert.equal(verified.operational, true);

    const retries: number[] = [];
    const chunks: string[] = [];
    const res = await adapter.executePlan({
      workspaceRoot: testTempRoot,
      systemPrompt: 'System',
      promptPayload: 'Analyze project',
      providerThreadId: 'resp_prev_0',
      retryBaseDelayMs: 15,
      onAiChunk: (c) => chunks.push(c),
      onRetry: (info) => retries.push(info.attempt),
    });

    assert.equal(attemptCount, 2, 'Should retry once after 429');
    assert.deepEqual(retries, [1]);
    assert.equal(chunks.length, 2);
    assert.equal(res.providerThreadId, 'resp_test_continuity_1');
    assert.equal(res.usage.totalTokens, 300);
    assert.equal(lastRequestBody?.['previous_response_id'], 'resp_prev_0');

    // Error classification checks + secret redaction
    mode = 'invalid_key';
    await assert.rejects(
      adapter.executePlan({ workspaceRoot: testTempRoot, systemPrompt: 'S', promptPayload: 'P', maxRetries: 0 }),
      (err: unknown) => {
        assert(err instanceof ProviderError);
        assert.equal(err.code, 'INVALID_API_KEY');
        assert(!err.message.includes('sk-secret1234567890abcdef'), 'API key must be redacted');
        return true;
      },
    );

    mode = 'quota';
    await assert.rejects(
      adapter.executePlan({ workspaceRoot: testTempRoot, systemPrompt: 'S', promptPayload: 'P', maxRetries: 0 }),
      (err: unknown) => {
        assert(err instanceof ProviderError);
        assert.equal(err.code, 'INSUFFICIENT_QUOTA');
        return true;
      },
    );

    mode = 'unsupported_model';
    await assert.rejects(
      adapter.executePlan({ workspaceRoot: testTempRoot, systemPrompt: 'S', promptPayload: 'P', maxRetries: 0 }),
      (err: unknown) => {
        assert(err instanceof ProviderError);
        assert.equal(err.code, 'UNSUPPORTED_MODEL');
        return true;
      },
    );

    mode = 'context_overflow';
    await assert.rejects(
      adapter.executePlan({ workspaceRoot: testTempRoot, systemPrompt: 'S', promptPayload: 'P', maxRetries: 0 }),
      (err: unknown) => {
        assert(err instanceof ProviderError);
        assert.equal(err.code, 'CONTEXT_LIMIT_EXCEEDED');
        return true;
      },
    );

    mode = 'malformed';
    await assert.rejects(
      adapter.executePlan({ workspaceRoot: testTempRoot, systemPrompt: 'S', promptPayload: 'P', maxRetries: 0 }),
      (err: unknown) => {
        assert(err instanceof ProviderError);
        assert.equal(err.code, 'MALFORMED_RESPONSE');
        return true;
      },
    );
  } finally {
    if (prevKey === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = prevKey;
    if (prevBase === undefined) delete process.env['OPENAI_API_BASE_URL'];
    else process.env['OPENAI_API_BASE_URL'] = prevBase;
    await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
  }
});

test('Context budget trimming emits explicit warning + session-limit disclosure and throws CONTEXT_LIMIT_EXCEEDED on hard overflow', () => {
  const bigHistory = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Turn ${i}: ` + 'x'.repeat(500),
  }));
  const files = [
    { path: 'src/a.ts', content: 'export const a = 1;\n'.repeat(80) },
    { path: 'src/b.ts', content: 'export const b = 2;\n'.repeat(80) },
    { path: 'src/c.ts', content: 'export const c = 3;\n'.repeat(80) },
  ];

  const trimmed = prepareContextBudget({
    provider: 'gemini',
    systemPrompt: 'System prompt',
    overviewText: 'Overview text',
    memoryContext: 'Memory context',
    sessionSummary: 'Summary',
    recentHistory: bigHistory,
    fileEntries: files,
    userPrompt: 'Refactor src/a.ts cleanly',
    applyChanges: true,
    maxContextTokensOverride: 1600,
  });

  assert.equal(trimmed.trimmed, true);
  assert(trimmed.warning && trimmed.warning.includes('selectively trimmed'));
  assert(
    trimmed.warning.includes('does NOT reset external AI provider subscription limits'),
    'Must disclose that new sessions do not reset subscription limits',
  );

  // Hard overflow when user prompt itself exceeds budget
  assert.throws(
    () =>
      prepareContextBudget({
        provider: 'gemini',
        systemPrompt: 'System prompt',
        overviewText: 'Overview',
        memoryContext: 'Memory',
        sessionSummary: '',
        recentHistory: [],
        fileEntries: [],
        userPrompt: 'A'.repeat(12_000),
        applyChanges: true,
        maxContextTokensOverride: 500,
      }),
    (err: unknown) => {
      assert(err instanceof ProviderError);
      assert.equal(err.code, 'CONTEXT_LIMIT_EXCEEDED');
      return true;
    },
  );
});

test('Proposed AI file operations reject traversal, .git, secret files, and SmartCode data directory paths', () => {
  const project = createProjectRecord({ name: 'Safety Filter Workspace' });
  const { validOps, rejectedOps } = validateProposedFileOperations(project.rootPath, [
    { action: 'write', path: 'src/safe.ts', content: 'export const ok = true;\n', reason: 'Valid source file' },
    { action: 'write', path: '../escape.txt', content: 'bad', reason: 'Traversal' },
    { action: 'write', path: '.git/config', content: 'bad', reason: 'Git internals' },
    { action: 'write', path: '.env', content: 'SECRET=1', reason: 'Env secret' },
    { action: 'write', path: 'certs/private.pem', content: 'KEY', reason: 'Private key' },
    { action: 'write', path: path.join(getDataDir(), 'smartcode.db'), content: 'bad', reason: 'Data dir' },
  ]);

  assert.equal(validOps.length, 1);
  assert.equal(validOps[0].path, 'src/safe.ts');
  assert.equal(rejectedOps.length, 5);
});

test('End-to-end AI workflow: LOCAL MODE blocks, CLOUD MODE stages diffs without disk writes until accepted, creates backup, and recovers orphaned runs on restart', async () => {
  resetDbForTests();
  const project = createProjectRecord({ name: 'Phase 5 E2E Project' });
  const session = createAiSession(project.id, 'Phase 5 Session', 'gemini');

  // 1. LOCAL MODE default blocks external transmission and persists waiting_for_authorization state
  const disc = buildTransmissionDisclosure(project.id, 'Add feature', 'openai_codex');
  assert.equal(disc.executionMode, 'local');
  assert.equal(disc.smartcodeHostedServerUpload, false);

  await assert.rejects(
    runAutonomousCodingTurn({
      projectId: project.id,
      sessionId: session.id,
      prompt: 'Create src/feature.mjs',
      provider: 'gemini',
      applyChanges: true,
      stageChanges: true,
      runVerification: false,
    }),
    (err: unknown) => {
      assert(err instanceof ProviderError);
      assert.equal(err.code, 'LOCAL_MODE_BLOCKED');
      return true;
    },
  );

  const runsAfterBlock = listAgentRuns(project.id);
  assert.equal(runsAfterBlock[0].state, 'waiting_for_authorization');
  assert.equal(runsAfterBlock[0].errorCode, 'LOCAL_MODE_BLOCKED');

  // 2. Authorize CLOUD AI MODE and run with staging enabled (must NOT touch workspace disk yet!)
  updateExecutionPolicy({
    executionMode: 'cloud_ai',
    cloudAiAuthorized: true,
    authorizedProvider: 'any',
  });

  const outcome = await runAutonomousCodingTurn({
    projectId: project.id,
    sessionId: session.id,
    prompt: 'Add src/greeting.mjs and try unsafe .env write',
    provider: 'gemini',
    applyChanges: true,
    stageChanges: true,
    runVerification: false,
    plannerOverride: async ({ onAiChunk }) => {
      onAiChunk?.('{"analysis":"Creating greeting.mjs"}');
      return {
        analysis: 'Proposing src/greeting.mjs',
        architectureNotes: 'Single pure export.',
        tasks: [{ title: 'Add greeting.mjs', description: 'Export greet()', priority: 'high' }],
        fileOperations: [
          {
            action: 'write',
            path: 'src/greeting.mjs',
            content: 'export const greet = (name) => `Hello, ${name}!`;\n',
            reason: 'Add greeting helper',
          },
          {
            action: 'write',
            path: '.env',
            content: 'OPENAI_API_KEY=stolen',
            reason: 'Should be blocked by safety filter',
          },
        ],
        sessionSummary: 'Staged src/greeting.mjs',
      };
    },
  });

  assert.equal(outcome.runState, 'waiting_for_review');
  assert.equal(outcome.stagedChanges.length, 1);
  assert.equal(outcome.rejectedFileOperations.length, 1);
  assert.equal(outcome.appliedFiles.length, 0);
  assert.equal(
    fs.existsSync(path.join(project.rootPath, 'src/greeting.mjs')),
    false,
    'Staged AI edit must NOT be written to disk before user approval',
  );

  const backupsBeforeAccept = listBackups(project.id).length;
  const accepted = applyStagedChange(project.id, outcome.stagedChanges[0].id);
  assert.equal(accepted.staged.status, 'accepted');
  assert.equal(fs.existsSync(path.join(project.rootPath, 'src/greeting.mjs')), true);
  assert.equal(listBackups(project.id).length, backupsBeforeAccept + 1, 'Accept must create pre-change backup');
  assert.equal(getAgentRunById(outcome.runId)?.state, 'completed');

  // Verify SmartCode internal DB/logs never appear in project folder
  const rootEntries = fs.readdirSync(project.rootPath);
  assert(!rootEntries.some((name) => name.includes('smartcode') || name.endsWith('.db')));

  // 3. Crash / restart recovery marks orphaned running agent_runs as failed with CONNECTION_INTERRUPTED
  const orphaned = createAgentRun({
    projectId: project.id,
    sessionId: session.id,
    provider: 'openai_codex',
    model: 'gpt-5-codex',
    prompt: 'Interrupted mid-stream',
    state: 'running',
  });
  const recovery = recoverInterruptedStateOnStartup();
  assert(recovery.recoveredRuns >= 1);
  const afterRecovery = getAgentRunById(orphaned.id);
  assert.equal(afterRecovery?.state, 'failed');
  assert.equal(afterRecovery?.errorCode, 'CONNECTION_INTERRUPTED');
});

test('Provider expired thread fallback safely falls back to SmartCode SQLite project memory', async () => {
  let callIndex = 0;
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c.toString('utf8')));
    req.on('end', () => {
      callIndex += 1;
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      if (callIndex === 1 && body['previous_response_id'] === 'resp_expired_old') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'previous_response_id resp_expired_old not found' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'resp_fresh_thread_2',
          output_text: JSON.stringify({
            analysis: 'Recovered cleanly with SQLite project memory.',
            architectureNotes: '',
            tasks: [],
            fileOperations: [],
            sessionSummary: 'Recovered from stale thread',
          }),
          usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140 },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address();
  assert(addr && typeof addr === 'object');

  const prevKey = process.env['OPENAI_API_KEY'];
  const prevBase = process.env['OPENAI_API_BASE_URL'];
  process.env['OPENAI_API_KEY'] = 'sk-test-thread-fallback-key';
  process.env['OPENAI_API_BASE_URL'] = `http://127.0.0.1:${addr.port}/v1`;

  try {
    resetDbForTests();
    updateExecutionPolicy({
      executionMode: 'cloud_ai',
      cloudAiAuthorized: true,
      authorizedProvider: 'any',
    });
    const project = createProjectRecord({ name: 'Thread Fallback Project' });
    const session = createAiSession(project.id, 'Continuity Session', 'openai_api');
    const { updateAiSession } = await import('../server/db.ts');
    updateAiSession(session.id, { providerThreadId: 'resp_expired_old' });

    const warnings: string[] = [];
    const outcome = await runAutonomousCodingTurn({
      projectId: project.id,
      sessionId: session.id,
      prompt: 'Continue analysis',
      provider: 'openai_api',
      applyChanges: false,
      runVerification: false,
      onEvent: (evt, data) => {
        if (evt === 'context_warning' && typeof data['warning'] === 'string') {
          warnings.push(data['warning']);
        }
      },
    });

    assert.equal(callIndex, 2);
    assert.equal(outcome.runState, 'completed');
    assert(warnings.some((w) => w.includes('SQLite project memory')));
    assert.equal(getAiSessionById(session.id)?.providerThreadId, 'resp_fresh_thread_2');
  } finally {
    if (prevKey === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = prevKey;
    if (prevBase === undefined) delete process.env['OPENAI_API_BASE_URL'];
    else process.env['OPENAI_API_BASE_URL'] = prevBase;
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('SSE stream & cancel routes enforce authentication, project ownership isolation (403), and abandoned stream cleanup', async () => {
  const { server, baseUrl, token } = await startTestServer();
  try {
    updateExecutionPolicy({
      executionMode: 'cloud_ai',
      cloudAiAuthorized: true,
      authorizedProvider: 'any',
    });

    const projectA = createProjectRecord({ name: 'Project Alpha' });
    const projectB = createProjectRecord({ name: 'Project Beta' });
    const sessionA = createAiSession(projectA.id, 'Alpha Session', 'gemini');

    const started = startStreamingAutonomousRun({
      projectId: projectA.id,
      sessionId: sessionA.id,
      prompt: 'Run alpha',
      provider: 'gemini',
      applyChanges: false,
      runVerification: false,
      plannerOverride: async () => ({
        analysis: 'Done',
        architectureNotes: '',
        tasks: [],
        fileOperations: [],
        sessionSummary: 'Done',
      }),
    });
    await started.completion;

    // Unauthenticated rejected with 401
    const unauth = await fetch(
      `${baseUrl}/api/projects/${projectA.id}/agent/runs/${started.runId}/stream`,
    );
    assert.equal(unauth.status, 401);

    // Cross-project stream access rejected with 403
    const crossStream = await fetch(
      `${baseUrl}/api/projects/${projectB.id}/agent/runs/${started.runId}/stream`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(crossStream.status, 403);

    // Cross-project cancel rejected with 403
    const crossCancel = await fetch(
      `${baseUrl}/api/projects/${projectB.id}/agent/runs/${started.runId}/cancel`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(crossCancel.status, 403);

    // Cross-project run detail rejected with 403
    const crossRun = await fetch(
      `${baseUrl}/api/projects/${projectB.id}/agent/runs/${started.runId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(crossRun.status, 403);

    // Legitimate owner project succeeds
    const ownerRun = await fetch(
      `${baseUrl}/api/projects/${projectA.id}/agent/runs/${started.runId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(ownerRun.status, 200);

    // Provider list endpoint returns all 3 distinct official providers
    const provResp = await fetch(`${baseUrl}/api/providers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(provResp.status, 200);
    const provBody = (await provResp.json()) as { providers: Array<{ id: string }> };
    const ids = provBody.providers.map((p) => p.id).sort();
    assert.deepEqual(ids, ['gemini', 'openai_api', 'openai_codex']);

    // Abandoned stream channel cleanup aborts and removes stale unclosed channels
    const staleCtrl = new AbortController();
    createStreamChannel('agent:stale_test', { abortController: staleCtrl });
    assert.equal(hasStreamChannel('agent:stale_test'), true);
    const cleaned = cleanupAbandonedStreamChannels(-1);
    assert(cleaned >= 1);
    assert.equal(staleCtrl.signal.aborted, true);
    assert.equal(hasStreamChannel('agent:stale_test'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('classifyProviderError covers all 14 required provider error codes cleanly', () => {
  assert.equal(classifyProviderError('openai_codex', new Error('ENOENT')).code, 'CODEX_CLI_NOT_INSTALLED');
  assert.equal(classifyProviderError('openai_codex', new Error('Not logged in')).code, 'CODEX_NOT_AUTHENTICATED');
  assert.equal(classifyProviderError('openai_codex', new Error('token expired')).code, 'AUTH_EXPIRED');
  assert.equal(classifyProviderError('openai_api', new Error('Service unavailable'), { httpStatus: 503 }).code, 'PROVIDER_UNAVAILABLE');
  assert.equal(classifyProviderError('openai_api', new Error('invalid_api_key'), { httpStatus: 401 }).code, 'INVALID_API_KEY');
  assert.equal(classifyProviderError('openai_api', new Error('Too many requests'), { httpStatus: 429 }).code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(classifyProviderError('openai_api', new Error('insufficient_quota'), { httpStatus: 429 }).code, 'INSUFFICIENT_QUOTA');
  assert.equal(classifyProviderError('gemini', new Error('Request timed out')).code, 'NETWORK_TIMEOUT');
  assert.equal(classifyProviderError('gemini', new Error('ECONNRESET socket hang up')).code, 'CONNECTION_INTERRUPTED');
  assert.equal(classifyProviderError('openai_api', new Error('context_length_exceeded')).code, 'CONTEXT_LIMIT_EXCEEDED');
  assert.equal(classifyProviderError('gemini', new Error('model_not_found'), { httpStatus: 404 }).code, 'UNSUPPORTED_MODEL');
  assert.equal(classifyProviderError('gemini', new Error('Unexpected token in JSON')).code, 'MALFORMED_RESPONSE');
  assert.equal(classifyProviderError('gemini', new Error('AI run cancelled by user.')).code, 'CANCELLED');
  assert.equal(classifyProviderError('openai_codex', new Error('worker died'), { exitCode: 139 }).code, 'PROVIDER_PROCESS_CRASH');
});
