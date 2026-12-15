import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase6-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import { registerSmartCodeUser } from '../server/auth.ts';
import {
  CONTINUATION_LIMIT_DISCLAIMER,
  archiveProjectChat,
  continueConversationInNewSession,
  deleteProjectChatSafely,
  generateStructuredConversationSummary,
  getSessionContextHealth,
  listConversationSummaries,
  listProjectChats,
  renameProjectChat,
  searchConversations,
  togglePinProjectChat,
} from '../server/conversationEngine.ts';
import { createBackupSnapshot } from '../server/backups.ts';
import {
  addSessionMessage,
  createAiSession,
  createProjectRecord,
  createTask,
  getAiSessionById,
  getDb,
  listBackups,
  listTasks,
  resetDbForTests,
} from '../server/db.ts';
import { queryRelatedKnowledge, syncProjectKnowledgeGraph } from '../server/knowledgeGraph.ts';
import {
  ALL_MEMORY_CATEGORIES,
  createMemoryEntry,
  detectMemoryContradictions,
  extractMemoryProposalsFromRun,
  getMemoryEntryById,
  handleAcceptedCodeChangesForMemory,
  listMemoryEntries,
  listMemoryProposals,
  listMemoryVersions,
  markMemorySuperseded,
  restoreMemoryVersion,
  retrieveRelevantMemories,
  reviewMemoryProposal,
  updateMemoryEntry,
} from '../server/memoryEngine.ts';

test.after(() => {
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

function createIsolatedWorkspaceProject(name: string, slug: string) {
  const workspaceDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, slug);
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, 'package.json'),
    JSON.stringify(
      {
        name: slug,
        version: '1.0.0',
        dependencies: { express: '^4.21.2', zod: '^3.23.0' },
        devDependencies: { typescript: '^5.6.0' },
      },
      null,
      2,
    ),
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'auth.ts'),
    'export function verifySession(token: string) { return token.length > 8; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'src', 'billing.ts'),
    'export function calculateTotal(items: number[]) { return items.reduce((a, b) => a + b, 0); }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, 'tests', 'auth.test.ts'),
    'import assert from "node:assert/strict"; assert.equal(1, 1);\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(workspaceDir, '.env'),
    'OPENAI_API_KEY=sk-proj-secretshouldneverentermemory1234567890\nDATABASE_URL=postgres://user:pass@localhost/db\n',
    'utf8',
  );
  return createProjectRecord({
    name,
    description: `${name} workspace for Phase 6 testing`,
    customPath: workspaceDir,
    techStack: ['TypeScript', 'Node.js', 'SQLite'],
  });
}

let serverCounter = 0;

async function startTestServer() {
  resetDbForTests();
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    serverCounter += 1;
    const reg = registerSmartCodeUser({
      name: `Phase 6 Architect ${serverCounter}`,
      email: `phase6-${serverCounter}-${Date.now()}@smartcode.local`,
      password: 'StrongPassword123!',
    });
    return {
      server,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      token: reg.token,
    };
  } catch (err) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw err;
  }
}

test('Phase 6.1–6.3: Memory creation across all 18 categories, category filtering, pagination, and importance-weighted retrieval', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Memory Categories App', 'mem-cat-app');

  // Verify all 18 structured categories can be persisted
  assert.equal(ALL_MEMORY_CATEGORIES.length, 18);
  for (let i = 0; i < ALL_MEMORY_CATEGORIES.length; i++) {
    const category = ALL_MEMORY_CATEGORIES[i]!;
    const created = createMemoryEntry({
      projectId: project.id,
      category,
      title: `Structured entry for ${category}`,
      content: `Detailed local engineering record covering ${category} for invoice authentication and persistence.`,
      sourceReference: 'user_verified',
      importanceScore: category === 'architecture_decisions' ? 98 : 40 + i,
      verificationStatus: category === 'architecture_decisions' ? 'verified_fact' : 'user_requirement',
      relatedFiles: category === 'important_files' ? ['src/auth.ts'] : [],
    });
    assert.equal(created.category, category);
    assert.equal(created.version, 1);
  }

  // Category filtering & pagination
  const archOnly = listMemoryEntries(project.id, { category: 'architecture_decisions' });
  assert.equal(archOnly.total, 1);
  assert.equal(archOnly.entries[0]?.category, 'architecture_decisions');

  const page1 = listMemoryEntries(project.id, { limit: 5, offset: 0 });
  const page2 = listMemoryEntries(project.id, { limit: 5, offset: 5 });
  assert.equal(page1.entries.length, 5);
  assert.equal(page2.entries.length, 5);
  assert.equal(page1.total, 18);
  assert.notEqual(page1.entries[0]?.id, page2.entries[0]?.id);

  // Importance scoring & related-file boost in bounded retrieval
  const lowImp = createMemoryEntry({
    projectId: project.id,
    category: 'coding_conventions',
    title: 'Low priority auth note',
    content: 'Minor note mentioning auth session formatting.',
    importanceScore: 12,
    verificationStatus: 'ai_assumption',
  });
  const highImp = createMemoryEntry({
    projectId: project.id,
    category: 'architecture_decisions',
    title: 'Primary auth session verification rule',
    content: 'All auth session tokens must be validated in src/auth.ts using constant-time hashing.',
    importanceScore: 99,
    verificationStatus: 'verified_fact',
    relatedFiles: ['src/auth.ts'],
  });

  const retrieved = retrieveRelevantMemories(project.id, {
    query: 'auth session verification',
    relatedFiles: ['src/auth.ts'],
    maxItems: 5,
    maxChars: 2400,
  });
  assert(retrieved.matches.length > 0);
  assert.equal(retrieved.matches[0]?.memory.id, highImp.id);
  const lowIdx = retrieved.matches.findIndex((m) => m.memory.id === lowImp.id);
  if (lowIdx !== -1) {
    assert(retrieved.matches[0]!.score > retrieved.matches[lowIdx]!.score);
  }
  assert(retrieved.formattedBlock.length <= 2600);
});

test('Phase 6.4–6.6: Verified facts vs AI assumptions, automatic extraction proposals, approval/edit/reject, and contradiction detection', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Proposal Review App', 'proposal-app');
  const session = createAiSession(project.id, 'Database Architecture Chat', 'gemini');

  const existingDbDecision = createMemoryEntry({
    projectId: project.id,
    category: 'database_structure',
    title: 'Primary database storage engine',
    content: 'SmartCode must use SQLite exclusively in local application data directory.',
    importanceScore: 95,
    verificationStatus: 'verified_fact',
  });

  // Contradiction detection: PostgreSQL vs SQLite
  const conflicts = detectMemoryContradictions(project.id, {
    category: 'database_structure',
    title: 'Database migration',
    content: 'Migrate primary database to PostgreSQL cloud instance.',
  });
  assert(conflicts.conflictingIds.includes(existingDbDecision.id));

  // Automatic memory extraction from an AI run:
  // - User requirements -> user_requirement
  // - AI architecture notes -> ai_assumption (NEVER auto-promoted to verified_fact!)
  // - Unverified applied files -> NOT verified_fact
  const proposals = extractMemoryProposalsFromRun({
    projectId: project.id,
    sessionId: session.id,
    runId: 'run-p6-1',
    userPrompt: 'Must keep all user authentication tokens local and migrate storage to PostgreSQL?',
    analysis: 'Evaluated auth flow and database options.',
    architectureNotes:
      'Decision: migrate primary database storage to PostgreSQL instead of SQLite for multi-region replication.',
    tasks: [
      { id: 'task-1', title: 'Update auth middleware', description: 'Harden token validation', status: 'pending' },
    ],
    appliedFiles: ['src/auth.ts'],
    stagedFiles: [],
    verified: false,
  });

  assert(proposals.length >= 2);
  const reqProp = proposals.find((p) => p.category === 'user_requirements');
  assert(reqProp, 'Expected user_requirements proposal');
  assert.equal(reqProp.verificationStatus, 'user_requirement');

  const archProp = proposals.find(
    (p) => p.category === 'architecture_decisions' || p.category === 'implementation_decisions',
  );
  assert(archProp, 'Expected architecture/implementation proposal');
  assert.equal(
    archProp.verificationStatus,
    'ai_assumption',
    'AI-inferred notes must remain ai_assumption until user review',
  );

  // Proposal triggering contradiction
  const pendingList = listMemoryProposals(project.id, 'pending');
  assert(pendingList.length >= 2);

  // User approves user_requirements with edits
  const approved = reviewMemoryProposal(reqProp.id, project.id, {
    decision: 'approve',
    editedTitle: 'Strict Local Token Policy',
    editedContent: 'All authentication tokens remain strictly on the local machine.',
    editedVerificationStatus: 'verified_fact',
    editedImportanceScore: 92,
    changeReason: 'Confirmed by lead engineer',
  });
  assert.equal(approved.proposal.status, 'approved');
  assert(approved.savedMemory);
  assert.equal(approved.savedMemory.title, 'Strict Local Token Policy');
  assert.equal(approved.savedMemory.verificationStatus, 'verified_fact');

  // User rejects the conflicting AI assumption
  const rejected = reviewMemoryProposal(archProp.id, project.id, {
    decision: 'reject',
    changeReason: 'Keep SQLite local-first architecture',
  });
  assert.equal(rejected.proposal.status, 'rejected');
  assert.equal(rejected.savedMemory, null);
});

test('Phase 6.7–6.8: Project memory version history, change reasons, version restoration, and superseding', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Versioning App', 'versioning-app');

  const v1 = createMemoryEntry({
    projectId: project.id,
    category: 'api_structure',
    title: 'Billing API contract',
    content: 'POST /api/billing/charge accepts amountCents and currency (USD only).',
    importanceScore: 80,
    verificationStatus: 'verified_fact',
    changeReason: 'Initial API specification',
  });
  assert.equal(v1.version, 1);

  const v2 = updateMemoryEntry(v1.id, project.id, {
    content: 'POST /api/billing/charge accepts amountCents and currency (USD, EUR, GBP).',
    importanceScore: 88,
    changeReason: 'Added multi-currency support',
    changedBy: 'user',
  });
  assert.equal(v2.version, 2);

  const v3 = updateMemoryEntry(v1.id, project.id, {
    content: 'POST /api/billing/charge requires idempotencyKey header plus amountCents and currency.',
    changeReason: 'Added idempotency requirement',
    changedBy: 'user',
  });
  assert.equal(v3.version, 3);

  const versions = listMemoryVersions(v1.id, project.id);
  assert.equal(versions.length, 3);
  assert.equal(versions[0]?.version, 3);
  assert.equal(versions[1]?.version, 2);
  assert.equal(versions[1]?.changeReason, 'Added multi-currency support');
  assert.equal(versions[2]?.version, 1);

  // Restore version 2 -> creates version 4 with version 2's content
  const restored = restoreMemoryVersion(v1.id, project.id, 2, 'Rollback idempotency header change');
  assert.equal(restored.version, 4);
  assert(restored.content.includes('USD, EUR, GBP'));
  assert(!restored.content.includes('idempotencyKey'));

  const versionsAfterRestore = listMemoryVersions(v1.id, project.id);
  assert.equal(versionsAfterRestore.length, 4);
  assert.equal(versionsAfterRestore[0]?.version, 4);
  assert(versionsAfterRestore[0]?.changeReason.includes('Rollback'));

  // Mark superseded by a newer architectural record
  const replacement = createMemoryEntry({
    projectId: project.id,
    category: 'api_structure',
    title: 'Billing API v2 contract',
    content: 'Replaced by /api/v2/invoices workflow.',
    verificationStatus: 'verified_fact',
  });
  const superseded = markMemorySuperseded(v1.id, project.id, replacement.id, 'Migrated to v2 invoices');
  assert.equal(superseded.verificationStatus, 'superseded');
  assert.equal(superseded.supersededById, replacement.id);
});

test('Phase 6.9–6.14: Multi-chat management, archival/restore, deletion isolation, FTS5 search, structured summaries, and linked continuation', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Multi-Chat App', 'multichat-app');

  const chatA = createAiSession(project.id, 'Authentication Hardening', 'gemini', {
    model: 'gemini-2.5-pro',
  });
  const chatB = createAiSession(project.id, 'Invoice Tax Engine', 'openai_codex', {
    model: 'o3-mini',
  });

  // Rename & Pin
  const renamedA = renameProjectChat(project.id, chatA.id, 'Auth Token & RBAC Hardening');
  assert.equal(renamedA.title, 'Auth Token & RBAC Hardening');
  const pinnedB = togglePinProjectChat(project.id, chatB.id, true);
  assert.equal(pinnedB.pinned, true);

  const listed = listProjectChats(project.id);
  assert.equal(listed.sessions[0]?.id, chatB.id, 'Pinned chat should sort first');

  // Populate conversation messages and tasks in chatA
  addSessionMessage(
    chatA.id,
    'user',
    'We must enforce bcrypt password hashing in src/auth.ts and reject weak tokens. Should we also rotate refresh tokens every 24h?',
  );
  addSessionMessage(
    chatA.id,
    'assistant',
    'Implemented strict token validation in src/auth.ts. Architecture decision: keep refresh tokens in local encrypted SQLite.',
    { appliedFiles: ['src/auth.ts'] },
  );
  const linkedTask = createTask({
    projectId: project.id,
    sessionId: chatA.id,
    title: 'Add unit tests for token rotation',
    description: 'Verify refresh token expiry in tests/auth.test.ts',
    priority: 'high',
    status: 'pending',
  });
  const savedMem = createMemoryEntry({
    projectId: project.id,
    category: 'architecture_decisions',
    title: 'Local SQLite token store',
    content: 'Refresh tokens stay local in SQLite.',
    relatedSessionIds: [chatA.id],
    verificationStatus: 'verified_fact',
  });
  const backup = createBackupSnapshot(
    project.id,
    'Before auth edit',
    'manual',
    'Snapshot before auth refactor',
  );

  // FTS5 conversation search across messages
  const searchRes = searchConversations(project.id, 'bcrypt');
  assert.equal(searchRes.total, 1);
  assert.equal(searchRes.matches[0]?.session.id, chatA.id);
  assert.equal(searchRes.matches[0]?.matchedIn, 'messages');

  // Context health + structured summary + linked continuation
  const health = getSessionContextHealth(project.id, chatA.id, 'gemini', 800);
  assert.equal(health.messageCount, 2);
  assert.equal(health.limitDisclaimer, CONTINUATION_LIMIT_DISCLAIMER);

  const summary = generateStructuredConversationSummary(project.id, chatA.id);
  assert(summary.objective.length > 0);
  assert(summary.keyRequirements.length >= 1);
  assert(summary.unresolvedQuestions.length >= 1);
  assert(summary.pendingTasks.some((t) => t.includes('token rotation')));
  assert(summary.relatedFiles.includes('src/auth.ts'));
  assert.equal(listConversationSummaries(project.id, chatA.id).length, 1);

  const cont = continueConversationInNewSession(project.id, chatA.id, {
    provider: 'gemini',
  });
  assert.equal(cont.newSession.parentSessionId, chatA.id);
  assert.equal(cont.newSession.continuationSummaryId, cont.summary.id);
  assert.equal(cont.disclaimer, CONTINUATION_LIMIT_DISCLAIMER);
  assert(cont.handoffMessage.content.includes('Structured Conversation Summary'));
  assert(cont.handoffMessage.content.includes(CONTINUATION_LIMIT_DISCLAIMER));

  // Archive and restore chatB
  const archivedB = archiveProjectChat(project.id, chatB.id, true);
  assert.equal(archivedB.archived, true);
  assert.equal(
    listProjectChats(project.id, { includeArchived: false }).sessions.some((s) => s.id === chatB.id),
    false,
  );
  assert.equal(
    listProjectChats(project.id, { archivedOnly: true }).sessions.some((s) => s.id === chatB.id),
    true,
  );
  const restoredB = archiveProjectChat(project.id, chatB.id, false);
  assert.equal(restoredB.archived, false);

  // Chat deletion isolation: deleting chatA must preserve project memory, tasks, backups, workspace files, and child session
  const delRes = deleteProjectChatSafely(project.id, chatA.id);
  assert.equal(delRes.deleted, true);
  assert.equal(getAiSessionById(chatA.id), null);
  assert(getMemoryEntryById(savedMem.id), 'Project memory must survive chat deletion');
  assert(
    listTasks(project.id).some((t) => t.id === linkedTask.id),
    'Project tasks must survive chat deletion',
  );
  assert(
    listBackups(project.id).some((b) => b.id === backup.id),
    'Project backups must survive chat deletion',
  );
  assert(
    fs.existsSync(path.join(project.rootPath, 'src', 'auth.ts')),
    'Workspace source files must survive chat deletion',
  );
  assert(
    getAiSessionById(cont.newSession.id),
    'Continued child session must survive parent chat deletion',
  );
});

test('Phase 6.15–6.16: Project Knowledge Graph relationships and File-Change Awareness without false verification', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Knowledge Graph App', 'kg-app');
  const session = createAiSession(project.id, 'Billing Refactor', 'gemini');

  const billingMem = createMemoryEntry({
    projectId: project.id,
    category: 'completed_features',
    title: 'Billing total calculation',
    content: 'Implemented subtotal calculation in src/billing.ts.',
    verificationStatus: 'verified_fact',
    relatedFiles: ['src/billing.ts'],
  });
  const archDecision = createMemoryEntry({
    projectId: project.id,
    category: 'architecture_decisions',
    title: 'Immutable billing ledger rule',
    content: 'Historical architecture decision for src/billing.ts.',
    verificationStatus: 'verified_fact',
    relatedFiles: ['src/billing.ts'],
  });
  createMemoryEntry({
    projectId: project.id,
    category: 'known_bugs',
    title: 'Rounding edge case on tax',
    content: 'Floating point rounding issue in src/billing.ts.',
    verificationStatus: 'verified_fact',
    relatedFiles: ['src/billing.ts'],
  });
  createTask({
    projectId: project.id,
    sessionId: session.id,
    title: 'Fix rounding in src/billing.ts',
    description: 'Use integer cents arithmetic',
    priority: 'high',
  });

  // Unverified file edit flags completed_features memory as potentially outdated,
  // preserves historical architecture_decisions, and does NOT create a verified record.
  const unverifiedImpact = handleAcceptedCodeChangesForMemory({
    projectId: project.id,
    files: ['src/billing.ts'],
    runId: 'run-unverified-1',
    sessionId: session.id,
    verified: false,
    source: 'workspace_sync',
  });
  assert(unverifiedImpact.affectedModules.includes('src'));
  assert(unverifiedImpact.flaggedOutdatedMemoryIds.includes(billingMem.id));
  assert.equal(unverifiedImpact.createdVerificationMemoryId, null);

  const refreshedBilling = getMemoryEntryById(billingMem.id)!;
  assert.equal(refreshedBilling.verificationStatus, 'outdated');
  assert(refreshedBilling.outdatedReason?.includes('src/billing.ts'));

  const refreshedArch = getMemoryEntryById(archDecision.id)!;
  assert.equal(
    refreshedArch.verificationStatus,
    'verified_fact',
    'Historical architecture decisions must not be auto-invalidated',
  );

  // Verified run with passing tests DOES record a verified testing_verification memory entry
  const verifiedImpact = handleAcceptedCodeChangesForMemory({
    projectId: project.id,
    files: ['src/billing.ts'],
    runId: 'run-verified-2',
    sessionId: session.id,
    verified: true,
    verificationCommand: 'npm test',
    source: 'agent_run',
  });
  assert(verifiedImpact.createdVerificationMemoryId);
  const verificationMem = getMemoryEntryById(verifiedImpact.createdVerificationMemoryId!)!;
  assert.equal(verificationMem.category, 'testing_verification');
  assert.equal(verificationMem.verificationStatus, 'verified_fact');

  // Sync and query local SQLite Knowledge Graph
  const syncStats = syncProjectKnowledgeGraph(project.id);
  assert(syncStats.nodeCount >= 8);
  assert(syncStats.edgeCount >= 6);

  const graphRes = queryRelatedKnowledge(project.id, { query: 'billing' });
  assert(graphRes.grouped.files.some((n) => n.externalRef === 'src/billing.ts'));
  assert(graphRes.grouped.decisions.some((n) => n.label.includes('Immutable billing')));
  assert(graphRes.grouped.bugs.some((n) => n.label.includes('Rounding')));
  assert(graphRes.grouped.tasks.some((n) => n.label.includes('rounding')));
  assert(graphRes.edges.length > 0);
  // Ensure .env was excluded from knowledge graph file nodes
  assert.equal(
    graphRes.grouped.files.some((n) => n.externalRef === '.env'),
    false,
    '.env secret files must never enter the knowledge graph',
  );
});

test('Phase 6.17–6.18: Secret exclusion and strict cross-workspace isolation (engine + HTTP 403)', async () => {
  const { server, baseUrl, token } = await startTestServer();
  try {
    const projA = createIsolatedWorkspaceProject('Alpha Secret Workspace', 'alpha-sec');
    const projB = createIsolatedWorkspaceProject('Beta Isolated Workspace', 'beta-sec');

    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // Attempt to store secrets + PEM key + .env file reference via HTTP API
    const createRes = await fetch(`${baseUrl}/api/projects/${projA.id}/memory/entries`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        category: 'deployment_config',
        title: 'Deployment env note',
        content:
          'API_KEY=sk-proj-abc12345678901234567890 and key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestsecret\n-----END RSA PRIVATE KEY-----\nKeep port 3000.',
        relatedFiles: ['.env', 'secrets/prod.pem', 'src/auth.ts'],
        importanceScore: 70,
        verificationStatus: 'user_requirement',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      entry: { id: string; content: string; relatedFiles: string[] };
    };
    assert(!createdJson.entry.content.includes('sk-proj-abc12345678901234567890'));
    assert(!createdJson.entry.content.includes('MIIEowIBAAKCAQEAtestsecret'));
    assert(createdJson.entry.content.includes('[REDACTED]'));
    assert.deepEqual(createdJson.entry.relatedFiles, ['src/auth.ts']);

    // Cross-workspace memory isolation: Project B must get 403 accessing Project A's memory
    const crossMemRes = await fetch(
      `${baseUrl}/api/projects/${projB.id}/memory/entries/${createdJson.entry.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title: 'Tampered from Project B' }),
      },
    );
    assert.equal(crossMemRes.status, 403);

    // Cross-workspace session isolation: Project B must get 403 accessing Project A's session
    const sessA = createAiSession(projA.id, 'Alpha Private Chat', 'gemini');
    const crossSessRes = await fetch(
      `${baseUrl}/api/projects/${projB.id}/sessions/${sessA.id}/rename`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Hijacked Title' }),
      },
    );
    assert.equal(crossSessRes.status, 403);

    const crossContRes = await fetch(
      `${baseUrl}/api/projects/${projB.id}/sessions/${sessA.id}/continue`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      },
    );
    assert.equal(crossContRes.status, 403);

    // Verify SmartCode never stores its SQLite database inside the user project workspace
    assert.equal(fs.existsSync(path.join(projA.rootPath, 'smartcode.db')), false);
    assert.equal(fs.existsSync(path.join(projA.rootPath, '.smartcode')), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 6.19–6.20: Large memory collection indexed FTS5 retrieval benchmark and SQLite persistence across restart', () => {
  resetDbForTests();
  const project = createIsolatedWorkspaceProject('Large Memory Perf App', 'large-mem-perf');

  const db = getDb();
  const TOTAL_SYNTHETIC_MEMORIES = 1200;
  const now = new Date().toISOString();

  // Bulk insert 1,200 realistic memories in a single SQLite transaction
  db.exec('BEGIN');
  try {
    const insertEntry = db.prepare(
      `INSERT INTO memory_entries (
        id, project_id, category, title, content, source_reference, importance_score,
        verification_status, related_files_json, related_task_ids_json, related_session_ids_json,
        related_run_id, version, superseded_by_id, outdated_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(
      `INSERT INTO memory_entries_fts (memory_id, project_id, category, title, content, related_files)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < TOTAL_SYNTHETIC_MEMORIES; i++) {
      const cat = ALL_MEMORY_CATEGORIES[i % ALL_MEMORY_CATEGORIES.length]!;
      const id = `mem_bench_${i}`;
      const isNeedle = i === 842;
      const title = isNeedle
        ? 'OAuth PKCE callback verifier constraint'
        : `Module ${i} engineering note (${cat})`;
      const content = isNeedle
        ? 'OAuth PKCE S256 verifier must stay strictly in local memory and validate state nonce in src/auth.ts.'
        : `Synthetic engineering record #${i} covering routine module ${i % 25} maintenance and linting rules.`;
      const files = isNeedle ? ['src/auth.ts'] : [`src/mod_${i % 25}.ts`];
      insertEntry.run(
        id,
        project.id,
        cat,
        title,
        content,
        'benchmark_seed',
        isNeedle ? 96 : 30 + (i % 50),
        isNeedle ? 'verified_fact' : 'user_requirement',
        JSON.stringify(files),
        '[]',
        '[]',
        null,
        1,
        null,
        null,
        now,
        now,
      );
      insertFts.run(id, project.id, cat, title, content, files.join(' '));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Measure indexed FTS5 retrieval latency on 1,200 memories
  const t0 = performance.now();
  const found = retrieveRelevantMemories(project.id, {
    query: 'OAuth PKCE verifier nonce',
    relatedFiles: ['src/auth.ts'],
    maxItems: 8,
    maxChars: 4000,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(found.matches[0]?.memory.id, 'mem_bench_842');
  assert(
    elapsedMs < 500,
    `Expected indexed FTS5 retrieval over ${TOTAL_SYNTHETIC_MEMORIES} entries under 500ms, got ${elapsedMs.toFixed(1)}ms`,
  );

  // Create a conversation summary too, then simulate full application/SQLite restart
  const sess = createAiSession(project.id, 'Restart Persistence Chat', 'gemini');
  addSessionMessage(sess.id, 'user', 'Persist OAuth PKCE decision across restart.');
  const preRestartSummary = generateStructuredConversationSummary(project.id, sess.id);

  resetDbForTests();
  // Re-open database cleanly from SMARTCODE_DATA_DIR
  const reloadedNeedle = getMemoryEntryById('mem_bench_842');
  assert(reloadedNeedle, 'Structured memory must persist across SQLite restart');
  assert.equal(reloadedNeedle.title, 'OAuth PKCE callback verifier constraint');

  const reloadedSummaries = listConversationSummaries(project.id, sess.id);
  assert.equal(reloadedSummaries.length, 1);
  assert.equal(reloadedSummaries[0]?.id, preRestartSummary.id);

  const reloadedSearch = searchConversations(project.id, 'PKCE');
  assert.equal(reloadedSearch.total, 1);
  assert.equal(reloadedSearch.matches[0]?.session.id, sess.id);
});

test('Phase 6.21: Full HTTP API end-to-end flow for structured memory, proposals, knowledge graph, and multi-chat continuation', async () => {
  const { server, baseUrl, token } = await startTestServer();
  try {
    const project = createIsolatedWorkspaceProject('HTTP Flow App', 'http-flow');
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // 1. Create, update, inspect versions, and restore structured memory over HTTP
    const createRes = await fetch(`${baseUrl}/api/projects/${project.id}/memory/entries`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        category: 'coding_conventions',
        title: 'Strict TypeScript mode',
        content: 'Use strict TypeScript compiler checks across server and frontend.',
        importanceScore: 85,
        verificationStatus: 'verified_fact',
        relatedFiles: ['src/auth.ts'],
      }),
    });
    assert.equal(createRes.status, 201);
    const { entry: mem } = (await createRes.json()) as { entry: { id: string; version: number } };
    assert.equal(mem.version, 1);

    const patchRes = await fetch(`${baseUrl}/api/projects/${project.id}/memory/entries/${mem.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        content: 'Use strict TypeScript checks plus explicit return types on public exports.',
        changeReason: 'Tightened export typing convention',
      }),
    });
    assert.equal(patchRes.status, 200);

    const versRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/memory/entries/${mem.id}/versions`,
      { headers },
    );
    assert.equal(versRes.status, 200);
    const { versions } = (await versRes.json()) as { versions: Array<{ version: number }> };
    assert.equal(versions.length, 2);

    const restoreRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/memory/entries/${mem.id}/restore`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ version: 1, reason: 'Revert strict return type requirement' }),
      },
    );
    assert.equal(restoreRes.status, 200);
    const { entry: restored } = (await restoreRes.json()) as { entry: { version: number } };
    assert.equal(restored.version, 3);

    // 2. Knowledge Graph sync and query over HTTP
    const syncRes = await fetch(`${baseUrl}/api/projects/${project.id}/knowledge/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(syncRes.status, 200);

    const kgRes = await fetch(`${baseUrl}/api/projects/${project.id}/knowledge?query=auth`, {
      headers,
    });
    assert.equal(kgRes.status, 200);
    const { knowledge } = (await kgRes.json()) as {
      knowledge: { nodes: unknown[]; edges: unknown[]; grouped: { files: Array<{ externalRef: string }> } };
    };
    assert(knowledge.grouped.files.some((f) => f.externalRef === 'src/auth.ts'));

    // 3. Multi-chat lifecycle over HTTP: create, pin, summarize, continue, search, archive, delete
    const chatCreateRes = await fetch(`${baseUrl}/api/projects/${project.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'API Contract Planning', provider: 'gemini' }),
    });
    assert.equal(chatCreateRes.status, 201);
    const { session: chat } = (await chatCreateRes.json()) as { session: { id: string } };
    addSessionMessage(chat.id, 'user', 'Design pagination for /api/invoices endpoint.');

    const pinRes = await fetch(`${baseUrl}/api/projects/${project.id}/sessions/${chat.id}/pin`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinRes.status, 200);

    const searchRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/sessions/search?q=invoices`,
      { headers },
    );
    assert.equal(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as { total: number };
    assert.equal(searchJson.total, 1);

    const healthRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/sessions/${chat.id}/health`,
      { headers },
    );
    assert.equal(healthRes.status, 200);

    const contRes = await fetch(
      `${baseUrl}/api/projects/${project.id}/sessions/${chat.id}/continue`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ provider: 'gemini' }),
      },
    );
    assert.equal(contRes.status, 201);
    const contJson = (await contRes.json()) as {
      session: { id: string; parentSessionId: string };
      disclaimer: string;
    };
    assert.equal(contJson.session.parentSessionId, chat.id);
    assert.equal(contJson.disclaimer, CONTINUATION_LIMIT_DISCLAIMER);

    const delRes = await fetch(`${baseUrl}/api/projects/${project.id}/sessions/${chat.id}`, {
      method: 'DELETE',
      headers,
    });
    assert.equal(delRes.status, 200);
    // Memory persisted despite chat deletion
    const listAfterDel = await fetch(`${baseUrl}/api/projects/${project.id}/memory/entries`, {
      headers,
    });
    const afterJson = (await listAfterDel.json()) as { total: number };
    assert(afterJson.total >= 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
