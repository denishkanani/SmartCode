import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase10-sec-api-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import { runSecurityAuditorAgent } from '../server/agents/securityAuditorAgent.ts';
import { createProjectRecord, resetDbForTests } from '../server/db.ts';
import { buildIntegrationStatuses } from '../server/integrations.ts';
import { GeminiProviderAdapter, OpenAIApiAdapter } from '../server/providers.ts';
import { probeHostEnvironment } from '../server/setupProbe.ts';
import type { IntegrationStatus } from '../src/types/smartcode.ts';

test.after(() => {
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function registerAndLogin(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Phase10 User',
      email: 'phase10@example.com',
      password: 'StrongPassword123!',
    }),
  });
  const data = (await res.json()) as { token?: string };
  assert.equal(res.status, 201);
  assert(data.token);
  return data.token;
}

test('Phase 10.4: Strict Zero-API Policy removes external AI SDK dependencies and blocks remote LLM calls', async () => {
  resetDbForTests();

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.['@google/genai'], undefined);
  assert.equal(pkg.dependencies?.['openai'], undefined);
  assert.equal(pkg.dependencies?.['@anthropic-ai/sdk'], undefined);

  const gemini = new GeminiProviderAdapter();
  await assert.rejects(() => gemini.executePlan(), /Zero-API Policy/);

  const openai = new OpenAIApiAdapter();
  await assert.rejects(
    () =>
      openai.executePlan({
        workspaceRoot: process.cwd(),
        systemPrompt: 'sys',
        promptPayload: 'hello',
      }),
    /Zero-API Policy/,
  );

  const integrations = buildIntegrationStatuses();
  assert(
    integrations.some((i: IntegrationStatus) => i.provider === 'local_agents' && i.status === 'ready'),
  );
  assert(
    integrations.some(
      (i: IntegrationStatus) => i.provider === 'chatgpt_manual' && i.status === 'ready',
    ),
  );

  const probe = await probeHostEnvironment();
  const codexCheck = probe.dependencies.find((d) => d.id === 'codex_auth');
  assert.equal(codexCheck?.status, 'unauthenticated');
});

test('Phase 10.5: Security Auditor Agent detects secrets, unsafe sinks, SQL/XSS/CORS/TLS risks without leaking secret values', () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'vuln-project');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });

  const fakeAwsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const envSecret = 'ENV_LITERAL_DO_NOT_READ=9999999999';
  fs.writeFileSync(path.join(wsDir, '.env'), envSecret, 'utf8');

  fs.writeFileSync(
    path.join(wsDir, 'src', 'vulnerable.ts'),
    [
      `export const aws = "${fakeAwsKey}";`,
      'export function runDynamic(code: string) { return eval(code); }',
      'export function querySql(id: string) { return `SELECT * FROM users WHERE id = ${id}`; }',
      'export const tls = { rejectUnauthorized: false };',
    ].join('\n'),
    'utf8',
  );

  const project = createProjectRecord({ name: 'Vulnerable Sample', customPath: wsDir });
  const report = runSecurityAuditorAgent({ projectId: project.id, forceRefresh: true });

  assert(report.findings.some((f) => f.category === 'exposed_secret'));
  assert(report.findings.some((f) => f.category === 'unsafe_sink'));
  assert(report.findings.some((f) => f.category === 'sql_injection_risk'));
  assert(report.findings.some((f) => f.category === 'insecure_config'));
  assert(report.score < 70);

  const serialized = JSON.stringify(report);
  assert(!serialized.includes(fakeAwsKey), 'Detected credential must be redacted in findings');
  assert(!serialized.includes('ENV_LITERAL_DO_NOT_READ'), '.env contents must never be read');
});

test('Phase 10.6: Multi-Agent, Specialist, Security Audit, and ChatGPT Bridge HTTP routes enforce auth and cross-project isolation', async () => {
  resetDbForTests();
  const { baseUrl, close } = await startTestServer();

  try {
    // 1. Unauthenticated access rejected
    const unauthRes = await fetch(`${baseUrl}/api/agents/registry`);
    assert.equal(unauthRes.status, 401);

    const token = await registerAndLogin(baseUrl);
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // Registry check
    const regRes = await fetch(`${baseUrl}/api/agents/registry`, { headers });
    assert.equal(regRes.status, 200);
    const regData = (await regRes.json()) as { agents: Array<{ role: string; usesExternalAiApi: boolean }> };
    assert.equal(regData.agents.length, 5);

    // Create two projects for isolation testing
    const p1Dir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'api-p1');
    const p2Dir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'api-p2');
    fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(p1Dir, 'src', 'app.ts'), 'export const app = 1;\n', 'utf8');
    fs.writeFileSync(path.join(p2Dir, 'src', 'other.ts'), 'export const other = 2;\n', 'utf8');

    const p1 = createProjectRecord({ name: 'API Project 1', customPath: p1Dir });
    const p2 = createProjectRecord({ name: 'API Project 2', customPath: p2Dir });

    // Launch workflow on p1
    const createWfRes = await fetch(`${baseUrl}/api/projects/${p1.id}/multi-agent/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'API Workflow',
        userRequest: 'Build safe helper module',
        targetFiles: ['src/helper.ts'],
        autoStart: true,
      }),
    });
    assert.equal(createWfRes.status, 201);
    const wfBody = (await createWfRes.json()) as { workflow: { id: string; status: string } };
    assert.equal(wfBody.workflow.status, 'waiting_for_review');

    // Cross-project workflow access returns 403
    const crossWfRes = await fetch(
      `${baseUrl}/api/projects/${p2.id}/multi-agent/workflows/${wfBody.workflow.id}`,
      { headers },
    );
    assert.equal(crossWfRes.status, 403);

    // Specialist endpoints
    const secRes = await fetch(`${baseUrl}/api/projects/${p1.id}/multi-agent/agents/security-audit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(secRes.status, 201);

    const revRes = await fetch(`${baseUrl}/api/projects/${p1.id}/multi-agent/agents/code-review`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scope: 'files', filePaths: ['src/app.ts'] }),
    });
    assert.equal(revRes.status, 201);

    // ChatGPT Bridge routes + cross-project isolation
    const bridgeCreateRes = await fetch(`${baseUrl}/api/projects/${p1.id}/chatgpt-bridge/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        taskDescription: 'Generate src/mathUtil.ts',
        targetFiles: ['src/app.ts'],
      }),
    });
    assert.equal(bridgeCreateRes.status, 201);
    const bridgeData = (await bridgeCreateRes.json()) as { session: { id: string } };

    const crossBridgeRes = await fetch(
      `${baseUrl}/api/projects/${p2.id}/chatgpt-bridge/sessions/${bridgeData.session.id}/import`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ rawResponse: '### File: src/x.ts\n```ts\nexport const x=1;\n```' }),
      },
    );
    assert.equal(crossBridgeRes.status, 403);

    const bridgeImportRes = await fetch(
      `${baseUrl}/api/projects/${p1.id}/chatgpt-bridge/sessions/${bridgeData.session.id}/import`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          rawResponse: '### File: src/mathUtil.ts\n```ts\nexport const add = (a: number, b: number) => a + b;\n```\n',
        }),
      },
    );
    assert.equal(bridgeImportRes.status, 200);

    const bridgeApproveRes = await fetch(
      `${baseUrl}/api/projects/${p1.id}/chatgpt-bridge/sessions/${bridgeData.session.id}/approve`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      },
    );
    assert.equal(bridgeApproveRes.status, 200);
    assert.equal(fs.existsSync(path.join(p1Dir, 'src', 'mathUtil.ts')), true);

    // Debug prompt export route
    const dbgPromptRes = await fetch(`${baseUrl}/api/projects/${p1.id}/debugging/export-prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ command: 'npm test', stderr: 'ReferenceError: x is not defined' }),
    });
    assert.equal(dbgPromptRes.status, 200);
    const dbgData = (await dbgPromptRes.json()) as { prompt: string };
    assert(dbgData.prompt.includes('Manual ChatGPT Free Export'));
  } finally {
    await close();
  }
});
