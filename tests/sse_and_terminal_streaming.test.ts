import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server.ts';
import {
  createAiSession,
  createProjectRecord,
  resetDbForTests,
  updateExecutionPolicy,
} from '../server/db.ts';
import {
  cancelAutonomousRun,
  startStreamingAutonomousRun,
} from '../server/aiEngine.ts';
import { resetStreamHubForTests } from '../server/streamHub.ts';

interface ParsedFrame {
  id: number | null;
  event: string;
  data: Record<string, unknown>;
}

function parseSseText(raw: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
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

async function setupServerWithUser() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-sse-'));
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpBase, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpBase, 'workspaces');
  resetDbForTests();
  resetStreamHubForTests();

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const regResp = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'SSE Tester',
      email: 'sse@smartcode.local',
      password: 'StrongPassword123!',
    }),
  });
  assert.equal(regResp.status, 201);
  const { token } = (await regResp.json()) as { token: string };

  return { server, baseUrl, token };
}

test('Real-time Terminal SSE streams live stdout, stderr, duration, exit code, and supports cancellation', async () => {
  const { server, baseUrl, token } = await setupServerWithUser();

  try {
    const project = createProjectRecord({ name: 'Terminal SSE Demo' });

    // 1. Stream stdout + stderr + exit code + durationMs
    const startResp = await fetch(`${baseUrl}/api/projects/${project.id}/terminal/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        command: `node -e "process.stdout.write('hello-stdout\\n'); process.stderr.write('hello-stderr\\n');"`,
      }),
    });
    assert.equal(startResp.status, 202);
    const started = (await startResp.json()) as { log: { id: string }; streamUrl: string };

    const sseResp = await fetch(`${baseUrl}${started.streamUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(sseResp.status, 200);
    assert.match(sseResp.headers.get('content-type') || '', /text\/event-stream/);
    const rawSse = await sseResp.text();
    const frames = parseSseText(rawSse);

    const stdoutText = frames
      .filter((f) => f.event === 'stdout')
      .map((f) => String(f.data['chunk'] || ''))
      .join('');
    const stderrText = frames
      .filter((f) => f.event === 'stderr')
      .map((f) => String(f.data['chunk'] || ''))
      .join('');
    const exitFrame = frames.find((f) => f.event === 'exit');

    assert.match(stdoutText, /hello-stdout/);
    assert.match(stderrText, /hello-stderr/);
    assert(exitFrame, 'Expected terminal exit SSE event');
    assert.equal(exitFrame.data['status'], 'completed');
    assert.equal(exitFrame.data['exitCode'], 0);
    assert.equal(typeof exitFrame.data['durationMs'], 'number');

    // 2. Long-running process cancellation over SSE
    const longResp = await fetch(`${baseUrl}/api/projects/${project.id}/terminal/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        command: `node -e "console.log('tick-1'); setTimeout(() => console.log('never'), 10000);"`,
      }),
    });
    assert.equal(longResp.status, 202);
    const longStarted = (await longResp.json()) as { log: { id: string }; streamUrl: string };

    // Wait briefly so process starts and emits tick-1, then cancel it
    await new Promise((r) => setTimeout(r, 250));
    const cancelResp = await fetch(`${baseUrl}/api/terminal/${longStarted.log.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cancelResp.status, 200);
    const cancelData = (await cancelResp.json()) as { cancelled: boolean };
    assert.equal(cancelData.cancelled, true);

    // Replaying stream confirms cancelled event was emitted cleanly
    const replayResp = await fetch(`${baseUrl}${longStarted.streamUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(replayResp.status, 200);
    const cancelFrames = parseSseText(await replayResp.text());
    const cancelledEvt = cancelFrames.find((f) => f.event === 'cancelled');
    assert(cancelledEvt, 'Expected cancelled SSE event after terminating long-running process');
    assert.equal(cancelledEvt.data['status'], 'cancelled');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    resetStreamHubForTests();
    resetDbForTests();
  }
});

test('Real-time AI SSE streams steps, ai_chunk, file_modified, terminal_output, supports Last-Event-ID reconnection, and supports cancellation', async () => {
  const { server, baseUrl, token } = await setupServerWithUser();

  try {
    const project = createProjectRecord({ name: 'Agent SSE Project' });
    const session = createAiSession(project.id, 'SSE Run Session', 'gemini');
    updateExecutionPolicy({
      executionMode: 'cloud_ai',
      cloudAiAuthorized: true,
      authorizedProvider: 'any',
    });

    // 1. Real streaming run using deterministic plannerOverride to verify genuine SSE event pipeline
    const started = startStreamingAutonomousRun({
      projectId: project.id,
      sessionId: session.id,
      prompt: 'Create helper.mjs and run node check',
      provider: 'gemini',
      applyChanges: true,
      runVerification: true,
      plannerOverride: async ({ onAiChunk }) => {
        onAiChunk?.('{"analysis":"Creating helper.mjs"}');
        await new Promise((r) => setTimeout(r, 30));
        onAiChunk?.('{"status":"ready"}');
        return {
          analysis: 'Created helper.mjs and verified it with Node.',
          architectureNotes: 'Pure ESM module.',
          tasks: [{ title: 'Create helper.mjs', description: 'Add add() helper', priority: 'high' }],
          fileOperations: [
            {
              action: 'write',
              path: 'src/helper.mjs',
              content: 'export const add = (a, b) => a + b;\n',
              reason: 'Add pure math helper',
            },
          ],
          verificationCommand: `node -e "import('./src/helper.mjs').then(m => { if (m.add(2,3) !== 5) process.exit(1); console.log('VERIFY_OK'); })"`,
          sessionSummary: 'Implemented and verified src/helper.mjs',
        };
      },
    });

    const outcome = await started.completion;
    assert(outcome);
    assert.equal(outcome.verified, true);

    // Full SSE stream replay over authenticated HTTP
    const fullResp = await fetch(`${baseUrl}${started.streamUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(fullResp.status, 200);
    const allFrames = parseSseText(await fullResp.text());

    const events = allFrames.map((f) => f.event);
    assert(events.includes('session'), 'Missing session event');
    assert(events.includes('step'), 'Missing step event');
    assert(events.includes('ai_chunk'), 'Missing ai_chunk event');
    assert(events.includes('file_modified'), 'Missing file_modified event');
    assert(events.includes('terminal_output'), 'Missing terminal_output event');
    assert(events.includes('terminal_exit'), 'Missing terminal_exit event');
    assert(events.includes('done'), 'Missing done event');

    // Connection recovery test: reconnect with Last-Event-ID = 3 and verify ONLY events with id > 3 are replayed
    assert(allFrames.length > 4);
    const cutoffId = allFrames[2].id!;
    const reconnectResp = await fetch(`${baseUrl}${started.streamUrl}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Last-Event-ID': String(cutoffId),
      },
    });
    assert.equal(reconnectResp.status, 200);
    const replayedFrames = parseSseText(await reconnectResp.text());
    assert(replayedFrames.length > 0);
    assert(
      replayedFrames.every((f) => (f.id ?? 0) > cutoffId),
      'Last-Event-ID replay must only deliver events strictly after cutoff ID',
    );
    assert.equal(replayedFrames[replayedFrames.length - 1].event, 'done');

    // 2. AI run cancellation via AbortController / HTTP endpoint
    const cancellable = startStreamingAutonomousRun({
      projectId: project.id,
      sessionId: session.id,
      prompt: 'Slow planning turn to be cancelled',
      provider: 'gemini',
      applyChanges: false,
      runVerification: false,
      plannerOverride: async ({ signal }) => {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 10000);
          signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('Run cancelled by user.'));
          });
        });
        throw new Error('Should have been aborted');
      },
    });

    await new Promise((r) => setTimeout(r, 80));
    const cancelResp = await fetch(`${baseUrl}/api/agent/runs/${cancellable.runId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cancelResp.status, 200);
    const cancelJson = (await cancelResp.json()) as { cancelled: boolean };
    assert.equal(cancelJson.cancelled, true);

    const cancelledOutcome = await cancellable.completion;
    assert.equal(cancelledOutcome, null);

    // Calling cancel again returns false because channel is already closed
    assert.equal(cancelAutonomousRun(cancellable.runId), false);

    const cancelledStreamResp = await fetch(`${baseUrl}${cancellable.streamUrl}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const cancelledFrames = parseSseText(await cancelledStreamResp.text());
    assert(cancelledFrames.some((f) => f.event === 'cancelled'), 'Expected cancelled SSE event');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    resetStreamHubForTests();
    resetDbForTests();
  }
});
