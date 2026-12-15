import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.ts';
import { getDb, resetDbForTests } from '../server/db.ts';
import {
  classifyCommandRisk,
  resolveSafeWorkspacePath,
  validateExistingWorkspacePath,
  validateGitHubCloneUrl,
} from '../server/security.ts';

test('Multi-level nested symlink ancestor escape is blocked by resolveSafeWorkspacePath', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-nested-sym-'));
  const workspace = path.join(tmpDir, 'workspace');
  const outside = path.join(tmpDir, 'outside');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const linkDir = path.join(workspace, 'linked-out');
  fs.symlinkSync(outside, linkDir, 'dir');

  try {
    assert.throws(
      () => resolveSafeWorkspacePath(workspace, 'linked-out/new-sub1/new-sub2/escape.txt'),
      /symbolic link escapes authorized workspace root/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Expanded dangerous command detection catches git flags before push, disk/PowerShell hazards', () => {
  const cases = [
    'git -C /tmp/repo push --force origin main',
    'git --git-dir=.git push origin main',
    'dd if=/dev/zero of=/dev/null',
    'Set-ExecutionPolicy Bypass -Scope CurrentUser',
    'Invoke-Expression $payload',
    'chmod -R 777 .',
  ];
  for (const cmd of cases) {
    const assessment = classifyCommandRisk(cmd);
    assert.equal(assessment.requiresApproval, true, `Expected approval gate for: ${cmd}`);
  }
});

test('validateGitHubCloneUrl strictly accepts official GitHub URLs and rejects SSRF/protocol/flag injection', () => {
  const ok1 = validateGitHubCloneUrl('openai/codex');
  assert.equal(ok1.cloneUrl, 'https://github.com/openai/codex.git');

  const ok2 = validateGitHubCloneUrl('https://github.com/microsoft/vscode.git');
  assert.equal(ok2.ownerRepo, 'microsoft/vscode');

  const badInputs = [
    'file:///etc/passwd',
    'ssh://git@github.com/openai/codex.git',
    'https://evil.example/openai/codex.git',
    'https://user:secret@github.com/openai/codex.git',
    '--upload-pack=sh',
    'https://github.com/openai/codex/extra/path',
    '../etc/passwd',
  ];

  for (const bad of badInputs) {
    assert.throws(() => validateGitHubCloneUrl(bad), `Expected rejection for: ${bad}`);
  }
});

test('validateExistingWorkspacePath blocks system directories and overlapping appdata', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-pathval-'));
  const dataDir = path.join(tmpDir, 'appdata');
  const validProject = path.join(tmpDir, 'valid-proj');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(validProject, { recursive: true });

  try {
    assert.throws(() => validateExistingWorkspacePath('/etc', dataDir), /system directories/);
    assert.throws(() => validateExistingWorkspacePath('/', dataDir), /system directories/);
    assert.throws(() => validateExistingWorkspacePath(dataDir, dataDir), /overlap/);
    assert.equal(validateExistingWorkspacePath(validProject, dataDir), fs.realpathSync(validProject));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP API enforces authentication, input validation/whitelisting, Cloud AI consent, and GitHub clone URL safety', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-api-sec-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpRoot, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpRoot, 'workspaces');
  resetDbForTests();
  getDb();

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Protected routes reject unauthenticated access with 401
    const unauthDash = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(unauthDash.status, 401);

    const unauthToken = await fetch(`${baseUrl}/api/vscode/token`);
    assert.equal(unauthToken.status, 401);

    // 2. Register & obtain Bearer token
    const regResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Security Auditor',
        email: 'auditor@smartcode.dev',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regResp.status, 201);
    const { token } = (await regResp.json()) as { token: string };
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // 3. Verify default execution mode is local, and enabling cloud_ai without explicit consent fails (400)
    const modeBad = await fetch(`${baseUrl}/api/settings/execution-mode`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ executionMode: 'cloud_ai', cloudAiAuthorized: false }),
    });
    assert.equal(modeBad.status, 400);

    // 4. Verify invalid task status enum is rejected (mass-assignment / schema validation defense)
    const dashResp = await fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders });
    const dashData = (await dashResp.json()) as {
      activeProject: { id: string };
      currentTask: { id: string };
    };
    assert.ok(dashData.activeProject?.id);

    const badTaskPatch = await fetch(`${baseUrl}/api/tasks/${dashData.currentTask.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ status: 'hacked_status' }),
    });
    assert.equal(badTaskPatch.status, 400);

    // 5. Verify GitHub clone rejects dangerous file:// URL (400)
    const badClone = await fetch(`${baseUrl}/api/github/clone`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ repo: 'file:///etc/passwd' }),
    });
    assert.equal(badClone.status, 400);

    // 6. Verify Git push & PR endpoints queue approvals instead of executing directly (202)
    const pushReq = await fetch(`${baseUrl}/api/projects/${dashData.activeProject.id}/git/push-request`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ remote: 'origin', branch: 'main' }),
    });
    assert.equal(pushReq.status, 202);

    const prReq = await fetch(`${baseUrl}/api/projects/${dashData.activeProject.id}/github/pr-request`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ ownerRepo: 'acme/invoice', title: 'Test PR', head: 'main' }),
    });
    assert.equal(prReq.status, 202);
  } finally {
    server.close();
    resetDbForTests();
    process.env['SMARTCODE_DATA_DIR'] = prevData;
    process.env['SMARTCODE_WORKSPACES_DIR'] = prevWork;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
