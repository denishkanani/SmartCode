import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProjectRecord,
  getDb,
  listApprovals,
  resetDbForTests,
} from '../server/db';
import {
  loginSmartCodeUser,
  registerSmartCodeUser,
  revokeAuthToken,
  verifyAuthToken,
} from '../server/auth';
import { consumeOAuthState, createOAuthState } from '../server/oauthHelpers';
import { executeWorkspaceCommand } from '../server/terminal';
import { commitGitChanges, createGitBranch, getLocalGitStatus, initLocalGitRepo } from '../server/git';
import { writeWorkspaceFile } from '../server/files';

test('OAuth state token is single-use and bound to browser nonce', () => {
  const { state, nonce } = createOAuthState();
  // Wrong nonce must fail AND consume state
  assert.equal(consumeOAuthState(state, 'wrong-nonce'), false);
  // Replaying state after failure must also fail
  assert.equal(consumeOAuthState(state, nonce), false);

  const pair2 = createOAuthState();
  assert.equal(consumeOAuthState(pair2.state, pair2.nonce), true);
  // Single-use: second consume must fail
  assert.equal(consumeOAuthState(pair2.state, pair2.nonce), false);
});

test('Auth registration, login, Bearer token verification, Terminal approval gating, and local Git workflow', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-flow-'));
  const prevDataDir = process.env['SMARTCODE_DATA_DIR'];
  const prevWorkspacesDir = process.env['SMARTCODE_WORKSPACES_DIR'];

  try {
    process.env['SMARTCODE_DATA_DIR'] = path.join(sandbox, 'appdata');
    process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(sandbox, 'workspaces');
    resetDbForTests();
    getDb();

    // 1. Account auth
    const reg = registerSmartCodeUser({
      name: 'Ada Lovelace',
      email: 'ada@smartcode.dev',
      password: 'Password123!',
    });
    assert.equal(reg.user.role, 'owner');
    assert.equal(verifyAuthToken(reg.token)?.email, 'ada@smartcode.dev');

    const login = loginSmartCodeUser({
      email: 'ada@smartcode.dev',
      password: 'Password123!',
    });
    assert.equal(login.user.id, reg.user.id);

    revokeAuthToken(reg.token);
    assert.equal(verifyAuthToken(reg.token), null);

    // 2. Terminal safe command vs dangerous command approval gating
    const project = createProjectRecord({ name: 'CLI Service' });
    const safeRun = await executeWorkspaceCommand({
      projectId: project.id,
      command: 'echo smartcode-ok',
    });
    assert.equal(safeRun.log.status, 'completed');
    assert.equal(safeRun.log.exitCode, 0);
    assert.ok(safeRun.log.stdout.includes('smartcode-ok'));

    const dangerousRun = await executeWorkspaceCommand({
      projectId: project.id,
      command: 'rm -rf ./something-important',
    });
    assert.equal(dangerousRun.log.status, 'pending_approval');
    assert.ok(dangerousRun.approval);
    assert.equal(listApprovals(project.id).length, 1);

    // 3. Local Git init, commit, and branch creation
    const gitInit = initLocalGitRepo(project.id);
    assert.equal(gitInit.isGitRepo, true);

    writeWorkspaceFile(project.rootPath, 'hello.txt', 'hello git\n');
    const afterCommit = commitGitChanges(project.id, 'Initial commit');
    assert.equal(afterCommit.commits.length, 1);
    assert.equal(afterCommit.changedFiles.length, 0);

    const afterBranch = createGitBranch(project.id, 'fix/issue-102');
    assert.equal(afterBranch.branch, 'fix/issue-102');
    assert.ok(getLocalGitStatus(project.rootPath).branches.includes('fix/issue-102'));
  } finally {
    resetDbForTests();
    if (prevDataDir === undefined) delete process.env['SMARTCODE_DATA_DIR'];
    else process.env['SMARTCODE_DATA_DIR'] = prevDataDir;
    if (prevWorkspacesDir === undefined) delete process.env['SMARTCODE_WORKSPACES_DIR'];
    else process.env['SMARTCODE_WORKSPACES_DIR'] = prevWorkspacesDir;
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
