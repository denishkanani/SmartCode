import {
  addSessionMessage,
  assertSessionBelongsToProject,
  createAiSession,
  deleteAiSessionRecord,
  getAiSessionById,
  getDb,
  getProjectById,
  getProjectMemory,
  listAiSessions,
  listSessionMessages,
  listTasks,
  logActivity,
  newId,
  nowIso,
  updateAiSession,
} from './db.ts';
import {
  buildSafeFtsQuery,
  retrieveRelevantMemories,
  sanitizeMemoryText,
  sanitizeRelatedFiles,
} from './memoryEngine.ts';
import { getProviderAdapter } from './providers.ts';
import type {
  AiProviderId,
  AiSessionRecord,
  ConversationSummaryRecord,
  SessionContextHealth,
  SessionMessageRecord,
} from '../src/types/smartcode.ts';

export const CONTINUATION_LIMIT_DISCLAIMER =
  'Starting a continuation session manages SmartCode local conversation context size only (all Project Memory stays in SQLite) and does NOT reset external OpenAI Codex or API usage/subscription limits.';

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

function normalizeProvider(raw: string | undefined): AiProviderId {
  if (raw === 'openai_codex' || raw === 'openai_codex_cli') return 'openai_codex';
  if (raw === 'openai_api') return 'openai_api';
  return 'gemini';
}

function mapSummaryRow(row: Record<string, unknown>): ConversationSummaryRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: String(row['session_id']),
    objective: String(row['objective'] ?? ''),
    keyRequirements: safeJsonParse<string[]>(row['key_requirements_json'], []),
    implementationDecisions: safeJsonParse<string[]>(row['implementation_decisions_json'], []),
    unresolvedQuestions: safeJsonParse<string[]>(row['unresolved_questions_json'], []),
    completedTasks: safeJsonParse<string[]>(row['completed_tasks_json'], []),
    pendingTasks: safeJsonParse<string[]>(row['pending_tasks_json'], []),
    relatedFiles: safeJsonParse<string[]>(row['related_files_json'], []),
    summaryText: String(row['summary_text'] ?? ''),
    estimatedTokens: Number(row['estimated_tokens'] ?? 0),
    createdAt: String(row['created_at']),
  };
}

/**
 * Lists project conversations with pagination, archive filtering, pin ordering, and optional search.
 */
export function listProjectChats(
  projectId: string,
  opts?: {
    search?: string;
    includeArchived?: boolean;
    archivedOnly?: boolean;
    limit?: number;
    offset?: number;
  },
): {
  sessions: AiSessionRecord[];
  total: number;
  hasMore: boolean;
} {
  const db = getDb();
  const limit = Math.max(1, Math.min(100, opts?.limit ?? 30));
  const offset = Math.max(0, opts?.offset ?? 0);
  const query = opts?.search?.trim() || '';

  if (query) {
    const searchRes = searchConversations(projectId, query, {
      includeArchived: opts?.includeArchived,
      archivedOnly: opts?.archivedOnly,
      limit,
      offset,
    });
    return {
      sessions: searchRes.matches.map((m) => m.session),
      total: searchRes.total,
      hasMore: offset + searchRes.matches.length < searchRes.total,
    };
  }

  let archiveClause = 'AND archived = 0';
  if (opts?.archivedOnly) {
    archiveClause = 'AND archived = 1';
  } else if (opts?.includeArchived) {
    archiveClause = '';
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ai_sessions WHERE project_id = ? ${archiveClause}`)
    .get(projectId) as Record<string, unknown>;
  const total = Number(countRow?.['cnt'] ?? 0);

  const sessions = listAiSessions(projectId, {
    includeArchived: opts?.includeArchived,
    archivedOnly: opts?.archivedOnly,
    limit,
    offset,
  });

  return {
    sessions,
    total,
    hasMore: offset + sessions.length < total,
  };
}

/**
 * Searches conversations strictly within a project using SQLite FTS5 on message history
 * plus title/summary matching.
 */
export function searchConversations(
  projectId: string,
  rawQuery: string,
  opts?: { includeArchived?: boolean; archivedOnly?: boolean; limit?: number; offset?: number },
): {
  matches: Array<{
    session: AiSessionRecord;
    matchedSnippet: string;
    matchedIn: 'title' | 'summary' | 'messages';
  }>;
  total: number;
} {
  const db = getDb();
  const query = rawQuery.trim();
  const limit = Math.max(1, Math.min(100, opts?.limit ?? 25));
  const offset = Math.max(0, opts?.offset ?? 0);

  if (!query) {
    const base = listAiSessions(projectId, opts);
    return {
      matches: base.map((session) => ({
        session,
        matchedSnippet: session.summary.slice(0, 180),
        matchedIn: 'title' as const,
      })),
      total: base.length,
    };
  }

  let archiveClause = 'AND s.archived = 0';
  if (opts?.archivedOnly) {
    archiveClause = 'AND s.archived = 1';
  } else if (opts?.includeArchived) {
    archiveClause = '';
  }

  const likePattern = `%${query.toLowerCase()}%`;
  const ftsQuery = buildSafeFtsQuery(query);

  const matchMap = new Map<
    string,
    { sessionId: string; snippet: string; matchedIn: 'title' | 'summary' | 'messages'; priority: number }
  >();

  // 1. Title & summary matches (indexed by project_id)
  const metaRows = db
    .prepare(
      `SELECT s.id, s.title, s.summary
       FROM ai_sessions s
       WHERE s.project_id = ? ${archiveClause}
         AND (LOWER(s.title) LIKE ? OR LOWER(s.summary) LIKE ?)
       ORDER BY s.pinned DESC, s.updated_at DESC
       LIMIT 100`,
    )
    .all(projectId, likePattern, likePattern) as Array<Record<string, unknown>>;

  for (const row of metaRows) {
    const id = String(row['id']);
    const title = String(row['title'] ?? '');
    const summary = String(row['summary'] ?? '');
    const inTitle = title.toLowerCase().includes(query.toLowerCase());
    matchMap.set(id, {
      sessionId: id,
      snippet: inTitle ? title : summary.slice(0, 180),
      matchedIn: inTitle ? 'title' : 'summary',
      priority: inTitle ? 3 : 2,
    });
  }

  // 2. FTS5 message history matches (project-scoped)
  if (ftsQuery) {
    const msgRows = db
      .prepare(
        `SELECT f.session_id,
                snippet(session_messages_fts, 4, '[', ']', '...', 18) AS snippet_text
         FROM session_messages_fts f
         JOIN ai_sessions s ON s.id = f.session_id
         WHERE session_messages_fts MATCH ? AND f.project_id = ? ${archiveClause}
         LIMIT 120`,
      )
      .all(ftsQuery, projectId) as Array<Record<string, unknown>>;

    for (const row of msgRows) {
      const id = String(row['session_id']);
      if (!matchMap.has(id)) {
        matchMap.set(id, {
          sessionId: id,
          snippet: sanitizeMemoryText(String(row['snippet_text'] ?? ''), 200),
          matchedIn: 'messages',
          priority: 1,
        });
      }
    }
  }

  const allEntries = Array.from(matchMap.values());
  const total = allEntries.length;

  const hydrated: Array<{
    session: AiSessionRecord;
    matchedSnippet: string;
    matchedIn: 'title' | 'summary' | 'messages';
    priority: number;
  }> = [];

  for (const item of allEntries) {
    const session = getAiSessionById(item.sessionId);
    if (!session || session.projectId !== projectId) continue;
    hydrated.push({
      session,
      matchedSnippet: item.snippet,
      matchedIn: item.matchedIn,
      priority: item.priority,
    });
  }

  hydrated.sort(
    (a, b) =>
      Number(Boolean(b.session.pinned)) - Number(Boolean(a.session.pinned)) ||
      b.priority - a.priority ||
      b.session.updatedAt.localeCompare(a.session.updatedAt),
  );

  const page = hydrated.slice(offset, offset + limit).map(({ session, matchedSnippet, matchedIn }) => ({
    session,
    matchedSnippet,
    matchedIn,
  }));

  return { matches: page, total };
}

export function renameProjectChat(
  projectId: string,
  sessionId: string,
  newTitle: string,
): AiSessionRecord {
  assertSessionBelongsToProject(sessionId, projectId);
  const cleanTitle = sanitizeMemoryText(newTitle, 200);
  if (!cleanTitle) throw new Error('Chat title cannot be empty.');
  const updated = updateAiSession(sessionId, { title: cleanTitle });
  logActivity(projectId, 'sessions', `Renamed conversation to "${cleanTitle}"`, 'info');
  return updated;
}

export function archiveProjectChat(
  projectId: string,
  sessionId: string,
  archived: boolean,
): AiSessionRecord {
  assertSessionBelongsToProject(sessionId, projectId);
  const updated = updateAiSession(sessionId, {
    archived,
    archivedAt: archived ? nowIso() : null,
    status: archived ? 'paused' : 'active',
  });
  logActivity(
    projectId,
    'sessions',
    archived
      ? `Archived conversation "${updated.title}"`
      : `Restored archived conversation "${updated.title}"`,
    'info',
  );
  return updated;
}

export function togglePinProjectChat(
  projectId: string,
  sessionId: string,
  pinned: boolean,
): AiSessionRecord {
  assertSessionBelongsToProject(sessionId, projectId);
  const updated = updateAiSession(sessionId, { pinned });
  logActivity(
    projectId,
    'sessions',
    pinned ? `Pinned conversation "${updated.title}"` : `Unpinned conversation "${updated.title}"`,
    'info',
  );
  return updated;
}

/**
 * Deletes a conversation safely without deleting project memory, accepted code changes,
 * backups, or tasks.
 */
export function deleteProjectChatSafely(
  projectId: string,
  sessionId: string,
): { deleted: boolean; preservedNotice: string } {
  assertSessionBelongsToProject(sessionId, projectId);
  const existing = getAiSessionById(sessionId);
  deleteAiSessionRecord(sessionId, projectId);
  logActivity(
    projectId,
    'sessions',
    `Deleted conversation "${existing?.title || sessionId}" (project memory, tasks, code changes, and backups preserved)`,
    'info',
  );
  return {
    deleted: true,
    preservedNotice:
      'Conversation removed. Project memory, accepted workspace code changes, backups, and tasks were preserved.',
  };
}

export function listSessionMessagesPaginated(
  projectId: string,
  sessionId: string,
  opts?: { limit?: number; offset?: number },
): { messages: SessionMessageRecord[]; total: number; hasMore: boolean } {
  assertSessionBelongsToProject(sessionId, projectId);
  const db = getDb();
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 60));
  const offset = Math.max(0, opts?.offset ?? 0);
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM session_messages WHERE session_id = ?')
    .get(sessionId) as Record<string, unknown>;
  const total = Number(countRow?.['cnt'] ?? 0);
  const messages = listSessionMessages(sessionId, { limit, offset });
  return { messages, total, hasMore: offset + messages.length < total };
}

/**
 * Monitors estimated conversation context usage vs provider limit to advise when continuation
 * into a new linked session is recommended.
 */
export function getSessionContextHealth(
  projectId: string,
  sessionId: string,
  providerOverride?: AiProviderId,
  limitOverride?: number,
): SessionContextHealth {
  assertSessionBelongsToProject(sessionId, projectId);
  const session = getAiSessionById(sessionId)!;
  const provider = providerOverride || normalizeProvider(session.provider);
  const descriptor = getProviderAdapter(provider).getDescriptor();
  const contextLimit = Math.max(
    400,
    limitOverride ?? Math.min(descriptor.maxContextTokens, session.contextLimit || 64_000),
  );

  const db = getDb();
  const statsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(content)), 0) AS total_chars
       FROM session_messages WHERE session_id = ?`,
    )
    .get(sessionId) as Record<string, unknown>;

  const messageCount = Number(statsRow?.['cnt'] ?? 0);
  const historyTokens = Math.ceil(Number(statsRow?.['total_chars'] ?? 0) / 4);
  const estimatedTokens = Math.max(session.contextTokens || 0, historyTokens + 600);
  const usagePercent = Math.min(100, Math.round((estimatedTokens / contextLimit) * 100));
  const approachingLimit = usagePercent >= 70;
  const needsContinuation = usagePercent >= 80;

  const notice = needsContinuation
    ? `Conversation context is near the ${contextLimit.toLocaleString()}-token budget (~${usagePercent}%). Generate a structured summary and continue in a linked session to keep prompts crisp without losing requirements or decisions.`
    : approachingLimit
      ? `Conversation context is growing (~${usagePercent}% of ${contextLimit.toLocaleString()} tokens). Consider summarizing and continuing in a fresh linked session soon.`
      : null;

  return {
    sessionId,
    provider,
    estimatedTokens,
    contextLimit,
    usagePercent,
    approachingLimit,
    needsContinuation,
    messageCount,
    notice,
    limitDisclaimer: CONTINUATION_LIMIT_DISCLAIMER,
  };
}

export function listConversationSummaries(
  projectId: string,
  sessionId?: string,
  limit = 20,
): ConversationSummaryRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = sessionId
    ? (db
        .prepare(
          `SELECT * FROM conversation_summaries
           WHERE project_id = ? AND session_id = ?
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, sessionId, safeLimit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT * FROM conversation_summaries
           WHERE project_id = ?
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, safeLimit) as Record<string, unknown>[]);
  return rows.map(mapSummaryRow);
}

export function getConversationSummaryById(
  projectId: string,
  summaryId: string,
): ConversationSummaryRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM conversation_summaries WHERE id = ? AND project_id = ?')
    .get(summaryId, projectId) as Record<string, unknown> | undefined;
  return row ? mapSummaryRow(row) : null;
}

/**
 * Generates a structured, secret-scrubbed summary of a conversation and persists it in SQLite.
 * Preserves user requirements, implementation decisions, unresolved questions, completed/pending
 * tasks, and related workspace files.
 */
export function generateStructuredConversationSummary(
  projectId: string,
  sessionId: string,
): ConversationSummaryRecord {
  assertSessionBelongsToProject(sessionId, projectId);
  const project = getProjectById(projectId);
  const session = getAiSessionById(sessionId);
  if (!project || !session) throw new Error('Project or session not found');

  const messages = listSessionMessages(sessionId, { limit: 200, offset: 0 });
  const tasks = listTasks(projectId);
  const sessionTasks = tasks.filter((t) => t.sessionId === sessionId);
  const allRelevantTasks = sessionTasks.length > 0 ? sessionTasks : tasks.slice(0, 12);

  const userMessages = messages.filter((m) => m.role === 'user');
  const assistantMessages = messages.filter((m) => m.role === 'assistant');

  const objective = sanitizeMemoryText(
    userMessages[0]?.content || session.title || `Development work on ${project.name}`,
    400,
  );

  // Extract key requirements from user turns
  const keyRequirements = Array.from(
    new Set(
      userMessages
        .map((m) => sanitizeMemoryText(m.content, 240))
        .filter((text) => text.length >= 10),
    ),
  ).slice(0, 8);

  // Extract implementation decisions from assistant messages & architecture lines
  const implementationDecisions: string[] = [];
  for (const m of assistantMessages) {
    const clean = sanitizeMemoryText(m.content, 1200);
    const lines = clean
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 16);
    for (const line of lines) {
      if (
        /architecture|decision|implement|using|adopted|modified files|staged/i.test(line) &&
        !implementationDecisions.includes(line)
      ) {
        implementationDecisions.push(line.slice(0, 220));
      }
      if (implementationDecisions.length >= 8) break;
    }
    if (implementationDecisions.length >= 8) break;
  }

  // Extract unresolved questions (lines ending with '?' from recent user/assistant turns)
  const unresolvedQuestions: string[] = [];
  for (const m of messages.slice(-16)) {
    const clean = sanitizeMemoryText(m.content, 1000);
    const matches = clean.match(/[^.!?\n]{12,180}\?/g) || [];
    for (const q of matches) {
      const trimmed = q.trim();
      if (!unresolvedQuestions.includes(trimmed)) {
        unresolvedQuestions.push(trimmed);
      }
      if (unresolvedQuestions.length >= 6) break;
    }
  }

  const completedTasks = allRelevantTasks
    .filter((t) => t.status === 'completed')
    .map((t) => sanitizeMemoryText(t.title, 180))
    .slice(0, 10);

  const pendingTasks = allRelevantTasks
    .filter((t) => t.status !== 'completed')
    .map((t) => `[${t.status}] ${sanitizeMemoryText(t.title, 180)}`)
    .slice(0, 10);

  // Gather related files from session metadata, messages, and tasks (strictly excluding secret files)
  const fileCandidates: string[] = [...(session.relatedFiles || [])];
  for (const t of allRelevantTasks) {
    fileCandidates.push(...t.filesTouched);
  }
  for (const m of messages) {
    if (m.metadata && Array.isArray(m.metadata['appliedFiles'])) {
      fileCandidates.push(...(m.metadata['appliedFiles'] as string[]));
    }
  }
  const relatedFiles = sanitizeRelatedFiles(fileCandidates).slice(0, 25);

  const summarySections = [
    `Objective: ${objective}`,
    keyRequirements.length ? `User Requirements:\n- ${keyRequirements.join('\n- ')}` : '',
    implementationDecisions.length
      ? `Implementation Decisions:\n- ${implementationDecisions.join('\n- ')}`
      : '',
    completedTasks.length ? `Completed Tasks:\n- ${completedTasks.join('\n- ')}` : '',
    pendingTasks.length ? `Pending / Unverified Work:\n- ${pendingTasks.join('\n- ')}` : '',
    unresolvedQuestions.length
      ? `Unresolved Questions:\n- ${unresolvedQuestions.join('\n- ')}`
      : '',
    relatedFiles.length ? `Related Workspace Files: ${relatedFiles.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const summaryText = sanitizeMemoryText(summarySections, 6000);
  const estimatedTokens = estimateTextTokens(summaryText);

  const db = getDb();
  const id = newId('csum');
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO conversation_summaries
      (id, project_id, session_id, objective, key_requirements_json, implementation_decisions_json,
       unresolved_questions_json, completed_tasks_json, pending_tasks_json, related_files_json,
       summary_text, estimated_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    projectId,
    sessionId,
    objective,
    JSON.stringify(keyRequirements),
    JSON.stringify(implementationDecisions),
    JSON.stringify(unresolvedQuestions),
    JSON.stringify(completedTasks),
    JSON.stringify(pendingTasks),
    JSON.stringify(relatedFiles),
    summaryText,
    estimatedTokens,
    createdAt,
  );

  updateAiSession(sessionId, {
    summary: summaryText.slice(0, 3800),
    relatedFiles,
  });

  logActivity(
    projectId,
    'sessions',
    `Generated structured conversation summary for "${session.title}" (~${estimatedTokens} tokens)`,
    'info',
  );

  return getConversationSummaryById(projectId, id)!;
}

/**
 * Continues a long conversation cleanly in a new linked provider session without discarding
 * prior requirements, decisions, pending work, or relevant project memory.
 */
export function continueConversationInNewSession(
  projectId: string,
  sourceSessionId: string,
  opts?: {
    title?: string;
    provider?: AiProviderId;
    model?: string;
    recentMessagesCount?: number;
  },
): {
  newSession: AiSessionRecord;
  parentSession: AiSessionRecord;
  summary: ConversationSummaryRecord;
  handoffMessage: SessionMessageRecord;
  disclaimer: string;
} {
  assertSessionBelongsToProject(sourceSessionId, projectId);
  const parentSession = getAiSessionById(sourceSessionId)!;
  const legacyMemory = getProjectMemory(projectId);
  const summary = generateStructuredConversationSummary(projectId, sourceSessionId);

  const retrieved = retrieveRelevantMemories(projectId, {
    query: `${summary.objective} ${summary.keyRequirements.join(' ')}`,
    relatedFiles: summary.relatedFiles,
    maxItems: 8,
    maxChars: 2400,
  });

  const recentLimit = Math.max(0, Math.min(8, opts?.recentMessagesCount ?? 4));
  const recentMessages = listSessionMessages(sourceSessionId)
    .slice(-recentLimit)
    .map((m) => `[${m.role.toUpperCase()}]: ${sanitizeMemoryText(m.content, 450)}`);

  const provider = opts?.provider || normalizeProvider(parentSession.provider);
  const model = opts?.model || parentSession.model || getProviderAdapter(provider).getDescriptor().model;
  const nextTitle =
    opts?.title?.trim() || `${parentSession.title.replace(/\s*\(cont\.\s*\d*\)$/i, '')} (cont.)`;

  // Pause parent session without deleting it, preserving full history
  const updatedParent = updateAiSession(sourceSessionId, {
    status: 'paused',
    contextWarning: null,
  });

  const newSession = createAiSession(projectId, nextTitle, provider, {
    model,
    parentSessionId: sourceSessionId,
    continuationSummaryId: summary.id,
    relatedFiles: summary.relatedFiles,
    summary: summary.summaryText.slice(0, 3500),
  });

  const handoffBody = sanitizeMemoryText(
    [
      `Continued from previous session: "${parentSession.title}" (${sourceSessionId})`,
      `Notice: ${CONTINUATION_LIMIT_DISCLAIMER}`,
      `--- Original Task Objective ---\n${summary.objective}`,
      `--- Structured Conversation Summary ---\n${summary.summaryText}`,
      retrieved.formattedBlock
        ? `--- Important Retrieved Project Memory ---\n${retrieved.formattedBlock}`
        : '',
      legacyMemory?.lastWorkingState
        ? `--- Current Implementation State ---\n${sanitizeMemoryText(legacyMemory.lastWorkingState, 400)}`
        : '',
      recentMessages.length
        ? `--- Relevant Recent Messages (${recentMessages.length}) ---\n${recentMessages.join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    9000,
  );

  const handoffMessage = addSessionMessage(newSession.id, 'system', handoffBody, {
    kind: 'continuation_handoff',
    parentSessionId: sourceSessionId,
    parentSessionTitle: parentSession.title,
    summaryId: summary.id,
    retrievedMemoryIds: retrieved.matches.map((m) => m.memory.id),
    disclaimer: CONTINUATION_LIMIT_DISCLAIMER,
  });

  const refreshedNewSession = updateAiSession(newSession.id, {
    contextTokens: estimateTextTokens(handoffBody),
    contextWarning: null,
  });

  logActivity(
    projectId,
    'sessions',
    `Continued "${parentSession.title}" in new linked session "${refreshedNewSession.title}"`,
    'success',
  );

  return {
    newSession: refreshedNewSession,
    parentSession: updatedParent,
    summary,
    handoffMessage,
    disclaimer: CONTINUATION_LIMIT_DISCLAIMER,
  };
}
