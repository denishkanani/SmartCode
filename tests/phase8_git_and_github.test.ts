import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.ts';
import {
  createProjectRecord,
  getDb,
  listGitHubWebhookEvents,
  listTasks,
  resetDbForTests,
} from '../server/db.ts';
import {
  abortGitMerge,
  checkoutGitBranch,
  commitGitChanges,
  compareGitRefs,
  connectGitRemote,
  continueGitMerge,
  createGitBranch,
  deleteGitBranch,
  detectGitInstallation,
  detectGitRepositoryRoot,
  discardGitChanges,
  executeApprovedGitPush,
  fetchGitRemote,
  getGitCommitDetail,
  getGitFileAtRef,
  getGitFileDiff,
  getLocalGitStatus,
  getPullRequestPreflight,
  initLocalGitRepo,
  listGitConflicts,
  previewCloneDestination,
  proposeAiConflictResolution,
  pullGitChanges,
  renameGitBranch,
  resolveGitConflictFile,
  revertGitCommit,
  setGitBranchUpstream,
  stageGitFiles,
  stageGitPatch,
  suggestCommitMessage,
  unstageGitFiles,
} from '../server/git.ts';
import { processGitHubWebhookDelivery } from '../server/github.ts';
import { prepareAiPullRequestDraft, prepareAndSolveGitHubIssue, verifyGitHubIssueSolution } from '../server/githubAi.ts';
import { queryRelatedKnowledge, syncProjectKnowledgeGraph } from '../server/knowledgeGraph.ts';
import { listMemoryEntries } from '../server/memoryEngine.ts';
import {
  consumeOAuthStateWithPkce,
  createOAuthState,
  getGitHubSession,
  isAllowedRequestOrigin,
  SESSION_COOKIE_NAME,
} from '../server/oauthHelpers.ts';
import { redactSecrets } from '../server/security.ts';

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function setupIsolatedEnv() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-p8-'));
  const prevData = process.env['SMARTCODE_DATA_DIR'];
  const prevWork = process.env['SMARTCODE_WORKSPACES_DIR'];
  const prevGhApi = process.env['SMARTCODE_GITHUB_API_URL'];
  const prevGhToken = process.env['SMARTCODE_GITHUB_OAUTH_TOKEN_URL'];
  const prevClientId = process.env['GITHUB_CLIENT_ID'];
  const prevClientSecret = process.env['GITHUB_CLIENT_SECRET'];
  const prevWebhookSecret = process.env['GITHUB_WEBHOOK_SECRET'];

  const prevAppUrl = process.env['APP_URL'];

  process.env['SMARTCODE_DATA_DIR'] = path.join(tmpRoot, 'appdata');
  process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(tmpRoot, 'workspaces');
  delete process.env['APP_URL'];
  fs.mkdirSync(process.env['SMARTCODE_DATA_DIR'], { recursive: true });
  fs.mkdirSync(process.env['SMARTCODE_WORKSPACES_DIR'], { recursive: true });
  resetDbForTests();
  getDb();

  const cleanup = () => {
    resetDbForTests();
    if (prevData === undefined) delete process.env['SMARTCODE_DATA_DIR'];
    else process.env['SMARTCODE_DATA_DIR'] = prevData;
    if (prevWork === undefined) delete process.env['SMARTCODE_WORKSPACES_DIR'];
    else process.env['SMARTCODE_WORKSPACES_DIR'] = prevWork;
    if (prevGhApi === undefined) delete process.env['SMARTCODE_GITHUB_API_URL'];
    else process.env['SMARTCODE_GITHUB_API_URL'] = prevGhApi;
    if (prevGhToken === undefined) delete process.env['SMARTCODE_GITHUB_OAUTH_TOKEN_URL'];
    else process.env['SMARTCODE_GITHUB_OAUTH_TOKEN_URL'] = prevGhToken;
    if (prevClientId === undefined) delete process.env['GITHUB_CLIENT_ID'];
    else process.env['GITHUB_CLIENT_ID'] = prevClientId;
    if (prevClientSecret === undefined) delete process.env['GITHUB_CLIENT_SECRET'];
    else process.env['GITHUB_CLIENT_SECRET'] = prevClientSecret;
    if (prevWebhookSecret === undefined) delete process.env['GITHUB_WEBHOOK_SECRET'];
    else process.env['GITHUB_WEBHOOK_SECRET'] = prevWebhookSecret;
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  };

  return { tmpRoot, cleanup };
}

test('Phase 8 Local Git: installation, subdir repo detection, diff/hunk staging, commit inspect, revert, branches, and secret exclusion', () => {
  const env = setupIsolatedEnv();
  try {
    const install = detectGitInstallation();
    assert.equal(install.installed, true);
    assert.ok(install.version && /^\d+\.\d+/.test(install.version));

    // Create a parent Git repo and register a project inside a nested subdirectory
    const parentRepoDir = path.join(env.tmpRoot, 'workspaces', 'monorepo');
    const subProjectDir = path.join(parentRepoDir, 'packages', 'billing');
    fs.mkdirSync(subProjectDir, { recursive: true });
    runGit(parentRepoDir, ['init', '-b', 'main']);
    runGit(parentRepoDir, ['config', 'user.name', 'Test User']);
    runGit(parentRepoDir, ['config', 'user.email', 'test@smartcode.dev']);
    fs.writeFileSync(
      path.join(subProjectDir, 'calc.mjs'),
      [
        'export const a = 1;',
        'export const b = 2;',
        'export const c = 3;',
        'export const d = 4;',
        'export const e = 5;',
        'export const f = 6;',
        'export const g = 7;',
        'export const h = 8;',
        'export const i = 9;',
        'export const j = 10;',
        'export const k = 11;',
        'export const l = 12;',
      ].join('\n') + '\n',
      'utf8',
    );
    runGit(parentRepoDir, ['add', '.']);
    runGit(parentRepoDir, ['commit', '-m', 'Initial calc module | pipe test']);

    const detected = detectGitRepositoryRoot(subProjectDir);
    assert.equal(detected.isGitRepo, true);
    assert.equal(detected.isSubdirectoryOfRepo, true);

    const project = createProjectRecord({
      name: 'Billing Package',
      description: 'Subdir Git test',
      techStack: ['Node.js'],
      customPath: subProjectDir,
    });

    // Check commit subject with pipe character parses cleanly
    const initialStatus = getLocalGitStatus(subProjectDir, project.id);
    assert.equal(initialStatus.isGitRepo, true);
    assert.equal(initialStatus.branch, 'main');
    assert.equal(initialStatus.commits[0]?.message, 'Initial calc module | pipe test');

    // Secret / internal file protection
    fs.writeFileSync(path.join(subProjectDir, '.env'), 'SECRET_TOKEN=ghp_1234567890abcdef1234567890abcdef1234\n', 'utf8');
    assert.throws(() => stageGitFiles(project.id, ['packages/billing/.env']), /Blocked staging secret/);
    assert.throws(() => getGitFileDiff(project.id, { filePath: 'packages/billing/.env' }), /Secret or internal SmartCode files/);

    // Modify two widely separated lines (line 1 and line 12) to produce 2 separate diff hunks
    fs.writeFileSync(
      path.join(subProjectDir, 'calc.mjs'),
      [
        'export const a = 10;',
        'export const b = 2;',
        'export const c = 3;',
        'export const d = 4;',
        'export const e = 5;',
        'export const f = 6;',
        'export const g = 7;',
        'export const h = 8;',
        'export const i = 9;',
        'export const j = 10;',
        'export const k = 11;',
        'export const l = 120;',
      ].join('\n') + '\n',
      'utf8',
    );

    const unstagedDiff = getGitFileDiff(project.id, { filePath: 'packages/billing/calc.mjs', staged: false });
    assert.equal(unstagedDiff.additions, 2);
    assert.equal(unstagedDiff.deletions, 2);
    assert.ok(unstagedDiff.diffText.includes('@@ '));

    // Extract only the first hunk and stage it cleanly via stageGitPatch
    const diffLines = unstagedDiff.diffText.split('\n');
    const firstHunkIdx = diffLines.findIndex((l) => l.startsWith('@@ '));
    const secondHunkIdx = diffLines.findIndex((l, idx) => idx > firstHunkIdx && l.startsWith('@@ '));
    assert.ok(firstHunkIdx >= 0 && secondHunkIdx > firstHunkIdx);
    const firstHunkPatch = [
      ...diffLines.slice(0, firstHunkIdx),
      ...diffLines.slice(firstHunkIdx, secondHunkIdx),
    ].join('\n') + '\n';

    const afterHunkStage = stageGitPatch(project.id, 'packages/billing/calc.mjs', firstHunkPatch);
    assert.ok((afterHunkStage.stagedFiles?.length ?? 0) >= 1);
    assert.ok((afterHunkStage.unstagedFiles?.length ?? 0) >= 1);

    // Unstage and discard confirmation test
    unstageGitFiles(project.id, ['packages/billing/calc.mjs']);
    assert.throws(
      () => discardGitChanges(project.id, { paths: ['packages/billing/calc.mjs'], confirmDiscard: false }),
      /explicit confirmation/,
    );

    // Restage, suggest commit message, commit, inspect detail, and read historical HEAD~1
    stageGitFiles(project.id, ['packages/billing/calc.mjs']);
    const suggested = suggestCommitMessage(project.id);
    assert.ok(suggested.suggestedMessage.length > 0);
    const committed = commitGitChanges(project.id, 'Update billing constants');
    const headHash = committed.commits[0]!.hash;
    const detail = getGitCommitDetail(project.id, headHash);
    assert.equal(detail.subject, 'Update billing constants');
    assert.ok(detail.diffText.includes('export const a = 10;'));

    const historical = getGitFileAtRef(project.id, 'packages/billing/calc.mjs', 'HEAD~1');
    assert.ok(historical.content.includes('export const a = 1;'));

    // Revert commit requires confirmation
    assert.throws(() => revertGitCommit(project.id, headHash, { confirmRevert: false }), /confirmation/);
    const afterRevert = revertGitCommit(project.id, headHash, { confirmRevert: true });
    assert.ok(afterRevert.commits[0]?.message.includes('Revert'));

    // Branch lifecycle + uncommitted switch protection + rename + delete confirmation
    createGitBranch(project.id, 'feature/rates');
    assert.equal(getLocalGitStatus(subProjectDir, project.id).branch, 'feature/rates');
    renameGitBranch(project.id, 'feature/rates', 'feature/tax-rates');
    assert.equal(getLocalGitStatus(subProjectDir, project.id).branch, 'feature/tax-rates');

    fs.appendFileSync(path.join(subProjectDir, 'calc.mjs'), 'export const dirty = true;\n', 'utf8');
    assert.throws(
      () => checkoutGitBranch(project.id, 'main', { confirmWithUncommitted: false }),
      /uncommitted local changes/i,
    );
    checkoutGitBranch(project.id, 'main', { confirmWithUncommitted: true });
    assert.throws(
      () => deleteGitBranch(project.id, 'feature/tax-rates', { confirmDelete: false }),
      /confirmation/,
    );
    const afterDelete = deleteGitBranch(project.id, 'feature/tax-rates', { confirmDelete: true });
    assert.equal(afterDelete.branches.includes('feature/tax-rates'), false);
  } finally {
    env.cleanup();
  }
});

test('Phase 8 Git Remotes, Upstream, Force-Push Guard & Merge Conflict Resolution', async () => {
  const env = setupIsolatedEnv();
  try {
    // Bare remote + local project repo
    const bareRemote = path.join(env.tmpRoot, 'remote.git');
    fs.mkdirSync(bareRemote, { recursive: true });
    runGit(bareRemote, ['init', '--bare', '-b', 'main']);

    const repoDir = path.join(env.tmpRoot, 'workspaces', 'conflict-app');
    const project = createProjectRecord({
      name: 'Conflict App',
      description: 'Remote + merge conflict test',
      techStack: ['Node.js'],
      customPath: repoDir,
    });
    initLocalGitRepo(project.id);
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'line 1\nbase line\n', 'utf8');
    commitGitChanges(project.id, 'Base commit', { stageAll: true });

    // Local bare remote URL works on disk via git remote add (Note: connectGitRemote requires https://github.com/, so add bare remote via git to test real fetch/push/upstream/ahead/behind)
    runGit(repoDir, ['remote', 'add', 'origin', bareRemote]);
    assert.throws(
      () => executeApprovedGitPush(project.id, 'origin', 'main', { force: true, confirmForcePush: false }),
      /explicit confirmation/,
    );
    executeApprovedGitPush(project.id, 'origin', 'main', { force: false });
    setGitBranchUpstream(project.id, 'main', 'origin/main');
    fetchGitRemote(project.id, 'origin');

    const statusWithUpstream = getLocalGitStatus(repoDir, project.id);
    assert.equal(statusWithUpstream.upstream, 'origin/main');
    assert.ok((statusWithUpstream.branchDetails || []).some((b) => b.remote && b.name.includes('origin/main')));

    // Also verify HTTPS GitHub remote connector works and cleans credentials
    connectGitRemote(project.id, { name: 'github-test', url: 'https://github.com/octocat/Hello-World' });
    assert.equal(
      getLocalGitStatus(repoDir, project.id).remotes?.some((r) => r.name === 'github-test'),
      true,
    );

    // Create two diverging branches that trigger a real merge conflict
    createGitBranch(project.id, 'feature/theirs');
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'line 1\ntheirs change\n', 'utf8');
    commitGitChanges(project.id, 'Theirs change', { stageAll: true });

    checkoutGitBranch(project.id, 'main');
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'line 1\nours change\n', 'utf8');
    commitGitChanges(project.id, 'Ours change', { stageAll: true });

    const comparison = compareGitRefs(project.id, 'main', 'feature/theirs');
    assert.equal(comparison.commits.length, 1);
    assert.ok(comparison.diff.additions >= 1);

    // Pull protection check with dirty tree
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'dirty\n', 'utf8');
    assert.throws(
      () => pullGitChanges(project.id, { remote: 'origin', branch: 'main', confirmWithUncommitted: false }),
      /uncommitted local changes/i,
    );
    runGit(repoDir, ['checkout', '--', 'app.txt']);

    // Trigger real merge conflict
    try {
      runGit(repoDir, ['merge', 'feature/theirs']);
      assert.fail('Expected git merge conflict');
    } catch {
      // expected exit code 1 due to conflict markers
    }

    const conflictStatus = getLocalGitStatus(repoDir, project.id);
    assert.equal(conflictStatus.inMergeConflict, true);
    const conflicts = listGitConflicts(project.id);
    assert.equal(conflicts.length, 1);
    assert.ok(conflicts[0]?.oursContent?.includes('ours change'));
    assert.ok(conflicts[0]?.theirsContent?.includes('theirs change'));
    assert.ok(conflicts[0]?.baseContent?.includes('base line'));

    // AI proposal stays staged in response without mutating workspace
    const proposal = await proposeAiConflictResolution(project.id, 'app.txt');
    assert.ok(!proposal.proposedContent.includes('<<<<<<<'));
    assert.ok(fs.readFileSync(path.join(repoDir, 'app.txt'), 'utf8').includes('<<<<<<<'));

    // Test abort merge restores pre-merge state, then re-merge and resolve cleanly with custom content
    abortGitMerge(project.id);
    assert.equal(getLocalGitStatus(repoDir, project.id).inMergeConflict, false);

    try {
      runGit(repoDir, ['merge', 'feature/theirs']);
    } catch {
      // conflict again
    }
    resolveGitConflictFile(project.id, {
      filePath: 'app.txt',
      strategy: 'custom',
      content: 'line 1\nours + theirs combined\n',
      stageAfter: true,
    });
    const afterMerge = continueGitMerge(project.id, 'Resolve conflict in app.txt');
    assert.equal(afterMerge.inMergeConflict, false);

    // Verify merge milestone was recorded as verified_fact in Phase 6 memory
    const mem = listMemoryEntries(project.id, { category: 'completed_features' });
    assert.ok(
      mem.entries.some((m) => m.title.includes('Completed Git Merge') && m.verificationStatus === 'verified_fact'),
    );
  } finally {
    env.cleanup();
  }
});

test('Phase 8 End-to-End GitHub OAuth PKCE, Repos, Issues, PR Preflight, Approval-Gated Merge, AI Issue Solver & Webhooks', async () => {
  const env = setupIsolatedEnv();
  const webhookSecret = 'smartcode-test-webhook-secret';
  process.env['GITHUB_CLIENT_ID'] = 'gh-client-123';
  process.env['GITHUB_CLIENT_SECRET'] = 'gh-secret-456';
  process.env['GITHUB_WEBHOOK_SECRET'] = webhookSecret;

  // Real local HTTP test server simulating official GitHub OAuth & REST API responses
  let mergeAttempted = false;
  let createdIssueCount = 0;
  let createdPrCount = 0;
  let tokenRevoked = false;
  let currentTokenValid = true;
  let prMergeable = false;
  let repoHasPushPermission = false;

  const ghMockServer = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');

    const json = (status: number, body: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'X-OAuth-Scopes': 'repo, read:user',
        'X-RateLimit-Remaining': '4999',
        ...extraHeaders,
      });
      res.end(JSON.stringify(body));
    };

    if (reqUrl.pathname === '/login/oauth/access_token' && req.method === 'POST') {
      assert.ok(rawBody.includes('code_verifier='), 'Expected PKCE code_verifier in token exchange');
      json(200, { access_token: 'gho_secret_test_token_999999', scope: 'repo read:user' });
      return;
    }

    if (reqUrl.pathname === '/user' && req.method === 'GET') {
      if (!currentTokenValid) {
        json(401, { message: 'Bad credentials' });
        return;
      }
      json(200, { login: 'octodev', name: 'Octo Developer' });
      return;
    }

    if (reqUrl.pathname === `/applications/${process.env['GITHUB_CLIENT_ID']}/token` && req.method === 'DELETE') {
      tokenRevoked = true;
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname === '/user/repos' && req.method === 'GET') {
      json(200, [
        {
          id: 42,
          full_name: 'octodev/invoice-api',
          name: 'invoice-api',
          owner: { login: 'octodev' },
          description: 'Billing math service',
          private: false,
          default_branch: 'main',
          html_url: 'https://github.com/octodev/invoice-api',
          clone_url: 'https://github.com/octodev/invoice-api.git',
          open_issues_count: 2,
          stargazers_count: 15,
          updated_at: '2026-12-01T00:00:00Z',
        },
      ]);
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api' && req.method === 'GET') {
      json(200, {
        id: 42,
        full_name: 'octodev/invoice-api',
        name: 'invoice-api',
        owner: { login: 'octodev' },
        description: 'Billing math service',
        private: false,
        default_branch: 'main',
        html_url: 'https://github.com/octodev/invoice-api',
        clone_url: 'https://github.com/octodev/invoice-api.git',
        open_issues_count: 2,
        stargazers_count: 15,
        updated_at: '2026-12-01T00:00:00Z',
        language: 'JavaScript',
        archived: false,
        fork: false,
        permissions: {
          pull: true,
          push: repoHasPushPermission,
          admin: false,
        },
      });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/branches' && req.method === 'GET') {
      json(200, [{ name: 'main', protected: true, commit: { sha: 'abc1234' } }]);
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/issues' && req.method === 'GET') {
      json(200, [
        {
          number: 7,
          title: 'Fix tax calculation bug in src/invoice.mjs',
          state: 'open',
          body: 'Negative discount values should be clamped in src/invoice.mjs.',
          labels: [{ name: 'bug' }],
          assignees: [{ login: 'octodev' }],
          user: { login: 'reporter' },
          comments: 1,
          html_url: 'https://github.com/octodev/invoice-api/issues/7',
          created_at: '2026-12-01T00:00:00Z',
        },
        {
          number: 8,
          title: 'Docs typo in README',
          state: 'open',
          body: 'Minor typo',
          labels: [{ name: 'docs' }],
          assignees: [],
          user: { login: 'reporter' },
          comments: 0,
          html_url: 'https://github.com/octodev/invoice-api/issues/8',
          created_at: '2026-12-01T00:00:00Z',
        },
      ]);
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/issues' && req.method === 'POST') {
      createdIssueCount += 1;
      const body = JSON.parse(rawBody);
      json(201, {
        number: 99,
        title: body.title,
        state: 'open',
        body: body.body || '',
        labels: (body.labels || []).map((name: string) => ({ name })),
        assignees: (body.assignees || []).map((login: string) => ({ login })),
        user: { login: 'octodev' },
        comments: 0,
        html_url: 'https://github.com/octodev/invoice-api/issues/99',
        created_at: '2026-12-10T00:00:00Z',
      });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/issues/7' && req.method === 'GET') {
      json(200, {
        number: 7,
        title: 'Fix tax calculation bug in src/invoice.mjs',
        state: 'open',
        body: 'Negative discount values should be clamped in src/invoice.mjs.',
        labels: [{ name: 'bug' }],
        assignees: [{ login: 'octodev' }],
        user: { login: 'reporter' },
        comments: 1,
        html_url: 'https://github.com/octodev/invoice-api/issues/7',
        created_at: '2026-12-01T00:00:00Z',
      });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/issues/7/comments' && req.method === 'GET') {
      json(200, [
        {
          id: 501,
          user: { login: 'maintainer' },
          body: 'Please verify with unit tests before submitting PR.',
          created_at: '2026-12-02T00:00:00Z',
          updated_at: '2026-12-02T00:00:00Z',
          html_url: 'https://github.com/octodev/invoice-api/issues/7#issuecomment-501',
        },
      ]);
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls' && req.method === 'POST') {
      createdPrCount += 1;
      const body = JSON.parse(rawBody);
      json(201, {
        number: 24,
        title: body.title,
        state: 'open',
        draft: Boolean(body.draft),
        html_url: 'https://github.com/octodev/invoice-api/pull/24',
      });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls/24' && req.method === 'GET') {
      json(200, {
        number: 24,
        title: 'Fix #7: clamp negative discount',
        state: 'open',
        draft: false,
        body: 'Closes #7',
        head: { ref: 'fix/issue-7', sha: 'deadbeef1234' },
        base: { ref: 'main' },
        user: { login: 'octodev' },
        merged: false,
        mergeable: prMergeable,
        mergeable_state: prMergeable ? 'clean' : 'dirty',
        changed_files: 1,
        commits: 1,
        additions: 4,
        deletions: 2,
        html_url: 'https://github.com/octodev/invoice-api/pull/24',
        created_at: '2026-12-10T00:00:00Z',
        updated_at: '2026-12-10T00:00:00Z',
      });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls/24/files') {
      json(200, [{ filename: 'src/invoice.mjs', status: 'modified', additions: 4, deletions: 2 }]);
      return;
    }
    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls/24/commits') {
      json(200, [{ sha: 'deadbeef', commit: { message: 'Clamp negative discounts', author: { name: 'Octo', date: '2026-12-10T00:00:00Z' } } }]);
      return;
    }
    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls/24/reviews') {
      json(200, [{ state: 'APPROVED' }]);
      return;
    }
    if (reqUrl.pathname === '/repos/octodev/invoice-api/commits/deadbeef1234/check-runs') {
      json(200, { check_runs: [{ name: 'unit-tests', status: 'completed', conclusion: 'success' }] });
      return;
    }

    if (reqUrl.pathname === '/repos/octodev/invoice-api/pulls/24/merge' && req.method === 'PUT') {
      mergeAttempted = true;
      json(200, { merged: true, sha: 'mergedsha999', message: 'Pull Request successfully merged' });
      return;
    }

    json(404, { message: `Unhandled test endpoint: ${req.method} ${reqUrl.pathname}` });
  });

  await new Promise<void>((resolve) => ghMockServer.listen(0, '127.0.0.1', () => resolve()));
  const ghAddr = ghMockServer.address();
  assert.ok(ghAddr && typeof ghAddr === 'object');
  const ghBase = `http://127.0.0.1:${ghAddr.port}`;
  process.env['SMARTCODE_GITHUB_API_URL'] = ghBase;
  process.env['SMARTCODE_GITHUB_OAUTH_TOKEN_URL'] = `${ghBase}/login/oauth/access_token`;

  const app = createApp();
  const appServer = http.createServer(app);
  await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', () => resolve()));
  const appAddr = appServer.address();
  assert.ok(appAddr && typeof appAddr === 'object');
  const baseUrl = `http://127.0.0.1:${appAddr.port}`;

  try {
    // Verify reverse proxy Origin helper works safely when APP_URL is unset
    assert.equal(
      isAllowedRequestOrigin('https://ais-dev-example.run.app', {
        headers: { 'x-forwarded-host': 'ais-dev-example.run.app', 'x-forwarded-proto': 'https' },
      }),
      true,
    );
    assert.equal(
      isAllowedRequestOrigin('https://evil.example', {
        headers: { 'x-forwarded-host': 'ais-dev-example.run.app', 'x-forwarded-proto': 'https' },
      }),
      false,
    );

    // 1. Register user & get auth token
    const regResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase8 Tester',
        email: 'p8@smartcode.dev',
        password: 'TestPassword123!',
      }),
    });
    assert.equal(regResp.status, 201);
    const { token } = (await regResp.json()) as { token: string };
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // 2. Get projects (starter workspace exists)
    const projRes = await fetch(`${baseUrl}/api/projects`, { headers: authHeaders });
    const { projects } = (await projRes.json()) as { projects: Array<{ id: string; rootPath: string }> };
    const project = projects[0]!;
    assert.ok(project.id);

    // Clone preview validation & overwrite guard
    const previewRes = await fetch(`${baseUrl}/api/github/clone/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ repo: 'octodev/invoice-api', targetDirName: 'invoice-api-starter' }),
    });
    assert.equal(previewRes.status, 200);
    const { preview } = (await previewRes.json()) as {
      preview: { exists: boolean; nonEmpty: boolean; targetPath: string };
    };
    assert.equal(preview.exists, true);
    assert.equal(preview.nonEmpty, true);
    assert.ok(preview.targetPath.endsWith('invoice-api-starter'));

    // 3. OAuth PKCE state validation & token vault encryption
    const { state, nonce, codeChallenge } = createOAuthState();
    assert.ok(codeChallenge.length > 20);
    const stateCheck = consumeOAuthStateWithPkce(state, nonce);
    assert.equal(stateCheck.valid, true);
    assert.ok(stateCheck.codeVerifier);
    assert.equal(consumeOAuthStateWithPkce(state, nonce).valid, false, 'State must be single-use');

    const authUrlRes = await fetch(`${baseUrl}/api/github/auth/url`, { headers: authHeaders });
    assert.equal(authUrlRes.status, 200);
    const authUrlJson = (await authUrlRes.json()) as { url: string; pkceSupported: boolean };
    assert.equal(authUrlJson.pkceSupported, true);
    const setCookieHeader = authUrlRes.headers.get('set-cookie') || '';
    const nonceCookie = setCookieHeader.split(';')[0]!;
    const authUrl = new URL(authUrlJson.url);
    const oauthStateParam = authUrl.searchParams.get('state')!;
    assert.ok(authUrl.searchParams.get('code_challenge'));

    // Complete /auth/callback exchange
    const cbRes = await fetch(
      `${baseUrl}/auth/callback?code=mock_code_abc&state=${encodeURIComponent(oauthStateParam)}`,
      { headers: { Cookie: nonceCookie } },
    );
    assert.equal(cbRes.status, 200);
    const cbCookies = cbRes.headers.getSetCookie();
    const ghSessionCookie = cbCookies
      .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!
      .split(';')[0]!;
    const sessionId = ghSessionCookie.split('=')[1]!;

    // Verify token stored encrypted outside workspace
    const storedSession = getGitHubSession(sessionId);
    assert.equal(storedSession?.accountLogin, 'octodev');
    assert.equal(
      redactSecrets(`Leak test ${storedSession?.accessToken}`),
      'Leak test [REDACTED_GITHUB_TOKEN]',
    );

    // Check /api/github/status?verify=true returns real identity & scopes without exposing token
    const statusRes = await fetch(`${baseUrl}/api/github/status?verify=true`, {
      headers: { ...authHeaders, Cookie: ghSessionCookie },
    });
    const statusText = await statusRes.text();
    assert.ok(!statusText.includes('gho_secret_test_token_999999'));
    const statusData = JSON.parse(statusText) as { connected: boolean; accountLogin: string; grantedScopes: string[] };
    assert.equal(statusData.connected, true);
    assert.equal(statusData.accountLogin, 'octodev');
    assert.ok(statusData.grantedScopes.includes('repo'));

    // 4. Repos & Assignee-filtered Issues
    const reposRes = await fetch(`${baseUrl}/api/github/repos`, {
      headers: { ...authHeaders, Cookie: ghSessionCookie },
    });
    const { repos } = (await reposRes.json()) as { repos: Array<{ fullName: string }> };
    assert.equal(repos[0]?.fullName, 'octodev/invoice-api');

    const issuesRes = await fetch(
      `${baseUrl}/api/github/issues?repo=octodev%2Finvoice-api&assignee=octodev`,
      { headers: { ...authHeaders, Cookie: ghSessionCookie } },
    );
    const { issues } = (await issuesRes.json()) as { issues: Array<{ number: number }> };
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.number, 7);

    // Creating issue requires confirmed: true
    const unconfirmedIssueRes = await fetch(`${baseUrl}/api/github/issues/create`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ ownerRepo: 'octodev/invoice-api', title: 'Blocked', confirmed: false }),
    });
    assert.equal(unconfirmedIssueRes.status, 400);
    assert.equal(createdIssueCount, 0);

    const confirmedIssueRes = await fetch(`${baseUrl}/api/github/issues/create`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ ownerRepo: 'octodev/invoice-api', title: 'Verified Issue', confirmed: true }),
    });
    assert.equal(confirmedIssueRes.status, 201);
    assert.equal(createdIssueCount, 1);

    // 5. AI Issue Solver respects verification honesty (never fake verified_fact on failure, records verified_fact on pass)
    const solveResult = await prepareAndSolveGitHubIssue({
      projectId: project.id,
      accessToken: 'gho_secret_test_token_999999',
      ownerRepo: 'octodev/invoice-api',
      issueNumber: 7,
      plannerOverride: async () => ({
        analysis: 'Add unit regression coverage for invoice calculation',
        architectureNotes: 'Keep invoice math isolated in src/invoice.mjs',
        sessionSummary: 'Prepared fix for issue #7',
        tasks: [{ title: 'Stage test update', description: 'Stage fix', priority: 'high' }],
        fileOperations: [
          {
            action: 'write',
            path: 'README.md',
            content: '# Invoice API Starter\n\nVerified for issue #7.\n',
            reason: 'Update docs',
          },
        ],
        verificationCommand: 'node -e "process.exit(1)"',
      }),
    });
    assert.equal(solveResult.stagedChangesCount, 1);

    const failedVerify = await verifyGitHubIssueSolution({
      projectId: project.id,
      issueRunId: solveResult.run.id,
      command: 'node -e "process.exit(1)"',
      approved: true,
    });
    assert.equal(failedVerify.run.status, 'failed');
    assert.equal(failedVerify.run.verificationPassed, false);
    assert.equal(
      listMemoryEntries(project.id, { category: 'resolved_bugs' }).entries.length,
      0,
      'Must NOT record verified resolved_bugs when test fails',
    );

    const passedVerify = await verifyGitHubIssueSolution({
      projectId: project.id,
      issueRunId: solveResult.run.id,
      command: 'node --test tests/*.test.mjs',
      approved: true,
    });
    assert.equal(passedVerify.run.status, 'verified');
    assert.equal(passedVerify.run.verificationPassed, true);
    assert.equal(
      listMemoryEntries(project.id, { category: 'resolved_bugs' }).entries[0]?.verificationStatus,
      'verified_fact',
    );
    // Ensure task was NOT fabricated complete until pass
    const tasks = listTasks(project.id);
    assert.ok(tasks.some((t) => t.id === solveResult.run.taskId && t.status === 'completed'));

    // 6. PR Preflight + Draft + Knowledge Graph link + Approval-gated PR Publish & Merge Guards
    createGitBranch(project.id, 'fix/issue-7');
    fs.writeFileSync(path.join(project.rootPath, 'README.md'), '# Invoice API\nFix #7\n', 'utf8');
    commitGitChanges(project.id, 'Fix issue #7', { stageAll: true });

    const preflight = getPullRequestPreflight(project.id, 'octodev/invoice-api', 'fix/issue-7', 'main');
    assert.equal(preflight.aheadOfBase, 1);
    assert.equal(preflight.workingTreeClean, true);

    const prDraft = await prepareAiPullRequestDraft({
      projectId: project.id,
      ownerRepo: 'octodev/invoice-api',
      headBranch: 'fix/issue-7',
      baseBranch: 'main',
      linkedIssueNumbers: [7],
    });
    assert.ok(prDraft.title.includes('#7'));
    assert.ok(prDraft.description.includes('node --test'));

    // Knowledge graph connects pull_request node to issue #7 node
    syncProjectKnowledgeGraph(project.id);
    const kg = queryRelatedKnowledge(project.id, { query: 'Issue #7' });
    assert.ok(kg.edges.some((e) => e.relation === 'addresses_issue'));

    // Queue PR publish approval & approve
    const reqPubRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/github/pr-drafts/${prDraft.id}/request-publish`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ isDraft: false }) },
    );
    assert.equal(reqPubRes.status, 202);
    const { approval: prApproval } = (await reqPubRes.json()) as { approval: { id: string } };
    assert.equal(createdPrCount, 0);

    const resolvePrRes = await fetch(`${baseUrl}/api/approvals/${prApproval.id}/resolve`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(resolvePrRes.status, 200);
    assert.equal(createdPrCount, 1);

    // PR Merge permission check (read-only repo cannot merge even after approval)
    const mergeReqRes1 = await fetch(`${baseUrl}/api/projects/${project.id}/github/pr-merge-request`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ ownerRepo: 'octodev/invoice-api', prNumber: 24, mergeMethod: 'squash' }),
    });
    const { approval: mergeApp1 } = (await mergeReqRes1.json()) as { approval: { id: string } };
    const resolveMerge1 = await fetch(`${baseUrl}/api/approvals/${mergeApp1.id}/resolve`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(resolveMerge1.status, 400);
    assert.equal(mergeAttempted, false);

    // Grant push permission but leave dirty conflict -> still blocked!
    repoHasPushPermission = true;
    const mergeReqRes2 = await fetch(`${baseUrl}/api/projects/${project.id}/github/pr-merge-request`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ ownerRepo: 'octodev/invoice-api', prNumber: 24, mergeMethod: 'squash' }),
    });
    const { approval: mergeApp2 } = (await mergeReqRes2.json()) as { approval: { id: string } };
    const resolveMerge2 = await fetch(`${baseUrl}/api/approvals/${mergeApp2.id}/resolve`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(resolveMerge2.status, 400);
    assert.equal(mergeAttempted, false);

    // Make PR clean -> merge succeeds and records completed_features memory
    prMergeable = true;
    const mergeReqRes3 = await fetch(`${baseUrl}/api/projects/${project.id}/github/pr-merge-request`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ ownerRepo: 'octodev/invoice-api', prNumber: 24, mergeMethod: 'squash' }),
    });
    const { approval: mergeApp3 } = (await mergeReqRes3.json()) as { approval: { id: string } };
    const resolveMerge3 = await fetch(`${baseUrl}/api/approvals/${mergeApp3.id}/resolve`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(resolveMerge3.status, 200);
    assert.equal(mergeAttempted, true);
    assert.ok(
      listMemoryEntries(project.id, { category: 'completed_features' }).entries.some(
        (m) => m.title.includes('Merged PR #24') && m.verificationStatus === 'verified_fact',
      ),
    );

    // 7. Cross-project workspace isolation check on PR draft / issue run
    const otherProj = createProjectRecord({
      name: 'Other Project',
      description: 'Isolation test',
      techStack: ['Node.js'],
    });
    const isoRes = await fetch(
      `${baseUrl}/api/projects/${otherProj.id}/github/issue-runs/${solveResult.run.id}/verify`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ command: 'node --version' }) },
    );
    assert.equal(isoRes.status, 403);

    // 8. Webhook HMAC-SHA256 verification + replay protection
    const webhookBody = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'octodev/invoice-api' },
      pull_request: { number: 24, title: 'Fix #7' },
    });
    const badWh = processGitHubWebhookDelivery({
      deliveryId: 'deliv-1',
      eventType: 'pull_request',
      signatureHeader: 'sha256=deadbeef',
      rawBody: webhookBody,
      payload: JSON.parse(webhookBody),
    });
    assert.equal(badWh.accepted, false);
    assert.equal(badWh.statusCode, 401);

    const goodSig = `sha256=${crypto.createHmac('sha256', webhookSecret).update(webhookBody).digest('hex')}`;
    const okWh1 = await fetch(`${baseUrl}/api/github/webhooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Delivery': 'deliv-100',
        'X-GitHub-Event': 'pull_request',
        'X-Hub-Signature-256': goodSig,
      },
      body: webhookBody,
    });
    assert.equal(okWh1.status, 200);
    const okWh1Json = (await okWh1.json()) as { duplicate: boolean };
    assert.equal(okWh1Json.duplicate, false);

    // Replay same deliveryId
    const okWh2 = await fetch(`${baseUrl}/api/github/webhooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Delivery': 'deliv-100',
        'X-GitHub-Event': 'pull_request',
        'X-Hub-Signature-256': goodSig,
      },
      body: webhookBody,
    });
    assert.equal(okWh2.status, 200);
    assert.equal(((await okWh2.json()) as { duplicate: boolean }).duplicate, true);
    assert.ok(listGitHubWebhookEvents(null, 10).some((w) => w.deliveryId === 'deliv-100'));

    // 9. Token revocation / expired detection & clean disconnect
    currentTokenValid = false;
    const expiredCheck = await fetch(`${baseUrl}/api/github/status?verify=true`, {
      headers: { ...authHeaders, Cookie: ghSessionCookie },
    });
    const expiredJson = (await expiredCheck.json()) as { connected: boolean; tokenState: string };
    assert.equal(expiredJson.connected, false);
    assert.equal(expiredJson.tokenState, 'expired_or_revoked');

    // Reconnect and test explicit disconnect + remote revocation
    currentTokenValid = true;
    const authUrlRes2 = await fetch(`${baseUrl}/api/github/auth/url`, { headers: authHeaders });
    const nonceCookie2 = (authUrlRes2.headers.get('set-cookie') || '').split(';')[0]!;
    const state2 = new URL(((await authUrlRes2.json()) as { url: string }).url).searchParams.get('state')!;
    const cbRes2 = await fetch(
      `${baseUrl}/auth/callback?code=mock_code_2&state=${encodeURIComponent(state2)}`,
      { headers: { Cookie: nonceCookie2 } },
    );
    const ghSessionCookie2 = cbRes2.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!
      .split(';')[0]!;

    const disRes = await fetch(`${baseUrl}/api/github/disconnect`, {
      method: 'POST',
      headers: { ...authHeaders, Cookie: ghSessionCookie2 },
    });
    const disJson = (await disRes.json()) as { ok: boolean; remoteRevoked: boolean };
    assert.equal(disJson.ok, true);
    assert.equal(disJson.remoteRevoked, true);
    assert.equal(tokenRevoked, true);
  } finally {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => ghMockServer.close(() => resolve()));
    env.cleanup();
  }
});
