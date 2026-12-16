import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase9-core-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import { registerSmartCodeUser } from '../server/auth.ts';
import {
  createProjectRecord,
  listAiCodeReviews,
  listAiExecutionCheckpoints,
  listAiSessions,
  listTasks,
  resetDbForTests,
  updateExecutionPolicy,
  updateTask,
} from '../server/db.ts';
import { queryRelatedKnowledge } from '../server/knowledgeGraph.ts';
import {
  analyzeCodebaseIntelligence,
  clearCodebaseIntelligenceCacheForTests,
} from '../server/ai/codebaseIntelligence.ts';
import {
  createCodingExecutionPlan,
  executeCodingPlan,
} from '../server/ai/codingAgent.ts';
import { runAiCodeReview } from '../server/ai/codeReview.ts';
import { runContextualChatTurn } from '../server/ai/contextualChat.ts';
import { investigateDebuggingIncident } from '../server/ai/debuggingAgent.ts';
import {
  decomposeRequirementIntoTasks,
  resumeInterruptedTask,
  updateTaskDependencies,
} from '../server/ai/taskPlanner.ts';
import {
  analyzeTestCoverageGaps,
  generateTestProposal,
} from '../server/ai/testGenerator.ts';

test.after(() => {
  clearCodebaseIntelligenceCacheForTests();
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

function gitExec(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

test('Phase 9.3: Codebase Intelligence detects symbols, routes, DB models, circular deps, cache hits, and KG sync', () => {
  resetDbForTests();
  clearCodebaseIntelligenceCacheForTests();

  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'intel-proj');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, 'package.json'),
    JSON.stringify({
      name: 'intel-demo',
      dependencies: { express: '^4.21.2', react: '^19.0.0' },
      scripts: { test: 'node --test' },
    }),
  );
  fs.writeFileSync(
    path.join(wsDir, 'src', 'a.ts'),
    `import { helperB } from './b.ts';\nexport function runA() { return helperB(); }\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, 'src', 'b.ts'),
    `import { runA } from './a.ts';\nexport function helperB() { return typeof runA; }\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, 'src', 'server.ts'),
    `import express from 'express';
const app = express();
app.get('/api/items', (_req, res) => res.json({ items: [] }));
app.post('/api/items', (_req, res) => res.status(201).json({ ok: true }));
`,
  );
  fs.writeFileSync(
    path.join(wsDir, 'src', 'schema.ts'),
    `const sql = \`CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  qty INTEGER NOT NULL
);\`;
`,
  );

  const project = createProjectRecord({ name: 'Intel Demo', customPath: wsDir });

  const first = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: true });
  assert(first.filesAnalyzed >= 4);
  assert(first.frameworks.includes('Express'));
  assert(first.frameworks.includes('React'));
  assert(first.symbols.some((s) => s.name === 'runA'));
  assert(first.symbols.some((s) => s.name === 'helperB'));
  assert(first.apiRoutes.some((r) => r.method === 'GET' && r.path === '/api/items'));
  assert(first.databaseModels.some((m) => m.name === 'inventory_items'));
  assert(first.circularDependencies.length >= 1);
  assert(first.architecturalProblems.some((p) => p.category === 'circular_dependency'));
  assert(first.knowledgeGraphSynced && first.knowledgeGraphSynced.nodeCount > 0);

  const kg = queryRelatedKnowledge(project.id, { limit: 150 });
  assert(kg.nodes.some((n) => n.nodeType === 'route' && n.label.includes('/api/items')));
  assert(kg.nodes.some((n) => n.nodeType === 'model' && n.label === 'inventory_items'));

  // Second run without edits must benefit from incremental cache
  const second = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: false });
  assert(second.incrementalCacheHits >= first.filesAnalyzed);
});

test('Phase 9.4: Coding Agent enforces bounded iterations, stages diffs for approval, and verifies approved edits', async () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'agent-proj');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, 'package.json'),
    JSON.stringify({ name: 'agent-demo', scripts: { test: 'node --test tests/math.test.mjs' } }),
  );
  fs.writeFileSync(
    path.join(wsDir, 'src', 'math.mjs'),
    `export function add(a, b) {\n  return a - b;\n}\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, 'tests', 'math.test.mjs'),
    `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { add } from '../src/math.mjs';\ntest('add', () => { assert.equal(add(2, 3), 5); });\n`,
  );

  const project = createProjectRecord({ name: 'Agent Demo', customPath: wsDir });
  const sessions = listAiSessions(project.id);
  const sessionId = sessions[0]!.id;

  const created = createCodingExecutionPlan({
    projectId: project.id,
    sessionId,
    userRequest: 'Fix add() in src/math.mjs so 2 + 3 returns 5',
    selectedFiles: ['src/math.mjs', 'tests/math.test.mjs'],
    maxIterations: 1,
  });
  assert.equal(created.plan.status, 'planned');
  assert.equal(created.plan.maxIterations, 1);
  assert.equal(created.checkpoint.phase, 'planned');

  // Step 1: Execute bounded iteration staging diff without silent disk write
  updateExecutionPolicy({ executionMode: 'cloud_ai', cloudAiAuthorized: true, authorizedProvider: 'any' });
  const stagedRun = await executeCodingPlan({
    projectId: project.id,
    planId: created.plan.id,
    sessionId,
    plannerOverride: async () => ({
      analysis: 'Fix subtraction bug in add().',
      sessionSummary: 'Fixed add()',
      tasks: [{ title: 'Fix add()', description: 'Use a + b', priority: 'high' }],
      fileOperations: [
        {
          action: 'write',
          path: 'src/math.mjs',
          content: 'export function add(a, b) {\n  return a + b;\n}\n',
          reason: 'Fix addition operator',
        },
      ],
      architectureNotes: '',
      usage: { provider: 'gemini', model: 'gemini-4-neon', durationMs: 12 },
    }),
  });

  assert.equal(stagedRun.plan.status, 'waiting_for_review');
  assert.equal(stagedRun.plan.iterationCount, 1);
  // Disk must NOT be modified yet while awaiting review
  assert(fs.readFileSync(path.join(wsDir, 'src', 'math.mjs'), 'utf8').includes('a - b'));

  // Step 2: Explicit approval applies change & verifies tests passing
  const verifiedRun = await executeCodingPlan({
    projectId: project.id,
    planId: created.plan.id,
    sessionId,
    applyApprovedChanges: true,
    verify: true,
    verificationCommand: 'node --test tests/math.test.mjs',
    maxIterationsOverride: 2,
  });
  assert.equal(verifiedRun.plan.status, 'completed');
  assert(fs.readFileSync(path.join(wsDir, 'src', 'math.mjs'), 'utf8').includes('a + b'));
  assert(verifiedRun.checkpoints.some((c) => c.phase === 'verified' && c.verificationPassed === true));

  // Step 3: Attempting another iteration beyond maxIterations halts honestly
  const boundedHalt = await executeCodingPlan({
    projectId: project.id,
    planId: created.plan.id,
    sessionId,
    maxIterationsOverride: 1,
  });
  assert.equal(boundedHalt.plan.status, 'failed');
  assert(boundedHalt.finalReport.includes('Bounded execution limit reached'));
  assert(listAiExecutionCheckpoints(project.id, created.plan.id).some((c) => c.phase === 'iteration_limit_reached'));
});

test('Phase 9.5: Advanced Debugger, Read-Only Code Review, Task Planner, Test Generator, and Contextual Chat', async () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'suite-proj');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({ name: 'suite-proj' }));
  fs.writeFileSync(
    path.join(wsDir, 'src', 'calc.ts'),
    `export function divide(a: number, b: number): number {\n  return a / b;\n}\n`,
  );

  // Initialize Git repo for real unstaged/staged review
  gitExec(wsDir, ['init']);
  gitExec(wsDir, ['config', 'user.email', 'dev@smartcode.local']);
  gitExec(wsDir, ['config', 'user.name', 'SmartCode Dev']);
  gitExec(wsDir, ['add', '.']);
  gitExec(wsDir, ['commit', '-m', 'Initial commit']);

  // Create unstaged change with security/quality patterns
  const modifiedSrc = [
    `export function divide(a: number, b: number): any {`,
    `  // TODO: guard zero divisor`,
    `  console.log('debug', eval('1+1'));`,
    `  return a / b;`,
    `}`,
  ].join('\n');
  fs.writeFileSync(path.join(wsDir, 'src', 'calc.ts'), modifiedSrc);

  const project = createProjectRecord({ name: 'Suite Demo', customPath: wsDir });
  const sessionId = listAiSessions(project.id)[0]!.id;

  // 1. Advanced Debugger distinguishes hypothesis certainty & never marks unverified fixes resolved
  const debugInv = await investigateDebuggingIncident({
    projectId: project.id,
    command: 'npx tsc --noEmit',
    stderr: `src/calc.ts(1,5): error TS2304: Cannot find name 'unknownType'.\nError: Cannot find module 'zod'`,
    exitCode: 2,
  });
  assert(debugInv.hypotheses.length >= 2);
  assert(debugInv.hypotheses.some((h) => h.certainty === 'confirmed_root_cause' || h.certainty === 'probable_cause'));
  assert(debugInv.hypotheses.some((h) => h.certainty === 'unverified_hypothesis'));
  assert(debugInv.dependencyClues.some((c) => c.includes('zod')));
  assert.equal(debugInv.verificationStatus, 'unverified');
  assert(debugInv.hypotheses.every((h) => h.suggestedSolutions.every((s) => s.verified === false)));

  // 2. Read-only Code Review persists findings in SQLite and never modifies workspace files
  const review = await runAiCodeReview({
    projectId: project.id,
    scope: 'unstaged',
  });
  assert(review.filesReviewed.includes('src/calc.ts'));
  assert(review.findings.some((f) => f.category === 'security'));
  assert(review.findings.some((f) => f.category === 'quality'));
  assert.equal(listAiCodeReviews(project.id).length, 1);
  assert.equal(fs.readFileSync(path.join(wsDir, 'src', 'calc.ts'), 'utf8'), modifiedSrc);

  // 3. Task Planner decomposes NL requirement, rejects cycles, tracks blockers & safe resume
  const planned = await decomposeRequirementIntoTasks({
    projectId: project.id,
    requirement: 'Build validator helper. Wire API middleware. Write unit tests.',
    sessionId,
  });
  assert.equal(planned.subtasks.length, 3);
  assert.equal(planned.blockedCount, 2);

  // Reject circular task dependency
  assert.throws(() => {
    updateTaskDependencies(project.id, planned.subtasks[0]!.id, [planned.subtasks[1]!.id]);
  }, /circular.*dependency/i);

  // Resuming blocked subtask[1] while subtask[0] is pending must remain blocked
  const blockedAttempt = resumeInterruptedTask(project.id, planned.subtasks[1]!.id);
  assert.equal(blockedAttempt.resumed, false);

  // Complete subtask[0] then mark subtask[1] interrupted and resume cleanly
  updateTask(planned.subtasks[0]!.id, { status: 'completed' });
  updateTask(planned.subtasks[1]!.id, { status: 'interrupted' });
  const resumedAttempt = resumeInterruptedTask(project.id, planned.subtasks[1]!.id);
  assert.equal(resumedAttempt.resumed, true);
  assert.equal(
    listTasks(project.id).find((t) => t.id === planned.subtasks[1]!.id)?.status,
    'in_progress',
  );

  // 4. Contextual Chat (LOCAL MODE honesty + CLOUD AI MODE with mockExecutor)
  updateExecutionPolicy({ executionMode: 'local', cloudAiAuthorized: false, authorizedProvider: null });
  const localChat = await runContextualChatTurn({
    projectId: project.id,
    sessionId,
    message: 'How does calc.ts work?',
  });
  assert.equal(localChat.aiCalled, false);
  assert.equal(localChat.executionMode, 'local');
  assert(localChat.reply.includes('LOCAL MODE'));

  updateExecutionPolicy({ executionMode: 'cloud_ai', cloudAiAuthorized: true, authorizedProvider: 'any' });
  const cloudChat = await runContextualChatTurn({
    projectId: project.id,
    sessionId,
    message: 'Explain divide in src/calc.ts',
    mockExecutor: async () => ({
      text: 'divide() computes a / b in src/calc.ts.',
      inputTokens: 50,
      outputTokens: 12,
      totalTokens: 62,
    }),
  });
  assert.equal(cloudChat.aiCalled, true);
  assert(cloudChat.reply.includes('src/calc.ts'));

  // 5. Test Generator identifies coverage gaps & stages test without falsely claiming execution
  const gaps = analyzeTestCoverageGaps(project.id);
  assert(gaps.untestedFiles.some((f) => f.path === 'src/calc.ts'));
  const testProp = await generateTestProposal({
    projectId: project.id,
    targetFiles: ['src/calc.ts'],
    testType: 'unit',
    stageProposal: true,
    mockExecutor: async () => ({
      text: `import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('divide', () => { assert.equal(4 / 2, 2); });\n`,
      totalTokens: 80,
    }),
  });
  assert.equal(testProp.executed, false);
  assert(testProp.stagedChange !== null);
  assert.equal(testProp.stagedChange?.status, 'pending');
});

test('Phase 9.6: End-to-end HTTP API integration for Phase 9 endpoints', async () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'api-proj');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'src', 'index.ts'), 'export const VERSION = 1;\n');
  const project = createProjectRecord({ name: 'API Proj', customPath: wsDir });

  const reg = registerSmartCodeUser({
    email: 'api@smartcode.local',
    password: 'StrongPass#12345',
    name: 'Tester',
  });
  assert(reg.token);

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const authHeaders = {
      Authorization: `Bearer ${reg.token}`,
      'Content-Type': 'application/json',
    };

    const modelsResp = await fetch(`${baseUrl}/api/ai/orchestrator/models`, {
      headers: authHeaders,
    });
    assert.equal(modelsResp.status, 200);
    const modelsJson = (await modelsResp.json()) as { models: unknown[] };
    assert(modelsJson.models.length >= 3);

    const intelResp = await fetch(`${baseUrl}/api/projects/${project.id}/intelligence/analyze`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ forceRefresh: true }),
    });
    assert.equal(intelResp.status, 200);
    const intelJson = (await intelResp.json()) as { report: { filesAnalyzed: number } };
    assert(intelJson.report.filesAnalyzed >= 1);

    const reviewResp = await fetch(`${baseUrl}/api/projects/${project.id}/ai/reviews`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ scope: 'files', filePaths: ['src/index.ts'] }),
    });
    assert.equal(reviewResp.status, 201);

    const gapsResp = await fetch(`${baseUrl}/api/projects/${project.id}/ai/tests/coverage-gaps`, {
      headers: authHeaders,
    });
    assert.equal(gapsResp.status, 200);
    const gapsJson = (await gapsResp.json()) as { report: { totalSourceFiles: number } };
    assert(gapsJson.report.totalSourceFiles >= 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
