import { getDb, getProjectById, getProjectMemory, logActivity, newId, nowIso } from './db.ts';
import { isSensitiveSecretFile } from './fileIndex.ts';
import { containsSensitiveSecret, redactSecrets } from './security.ts';
import type {
  MemoryCategory,
  MemoryEntryRecord,
  MemoryProposalRecord,
  MemoryRetrievalMatch,
  MemoryVerificationStatus,
  MemoryVersionRecord,
} from '../src/types/smartcode.ts';

export const ALL_MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  'project_overview',
  'project_objectives',
  'architecture_decisions',
  'technology_stack',
  'coding_conventions',
  'important_files',
  'database_structure',
  'api_structure',
  'dependencies',
  'completed_features',
  'pending_features',
  'known_bugs',
  'resolved_bugs',
  'technical_limitations',
  'user_requirements',
  'implementation_decisions',
  'deployment_config',
  'testing_verification',
] as const;

export const ALL_VERIFICATION_STATUSES: readonly MemoryVerificationStatus[] = [
  'verified_fact',
  'ai_assumption',
  'user_requirement',
  'pending_decision',
  'outdated',
  'superseded',
] as const;

export const MAX_MEMORY_TITLE_CHARS = 240;
export const MAX_MEMORY_CONTENT_CHARS = 16000;
export const MAX_MEMORY_ENTRIES_PER_PROJECT = 5000;

const CATEGORY_SET = new Set<string>(ALL_MEMORY_CATEGORIES);
const STATUS_SET = new Set<string>(ALL_VERIFICATION_STATUSES);

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeMemoryCategory(raw: unknown): MemoryCategory {
  if (typeof raw === 'string' && CATEGORY_SET.has(raw)) {
    return raw as MemoryCategory;
  }
  return 'implementation_decisions';
}

export function normalizeVerificationStatus(raw: unknown): MemoryVerificationStatus {
  if (typeof raw === 'string' && STATUS_SET.has(raw)) {
    return raw as MemoryVerificationStatus;
  }
  return 'ai_assumption';
}

export function clampImportanceScore(raw: unknown, fallback = 50): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(100, Math.round(n)));
}

/**
 * Scrubs API keys, tokens, passwords, and PEM private keys before persisting memory or summaries,
 * and filters out secret filenames (.env, .pem, .key, etc.) from related file lists.
 */
export function sanitizeMemoryText(text: string, maxChars = MAX_MEMORY_CONTENT_CHARS): string {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return '';
  const scrubbed = redactSecrets(trimmed);
  return scrubbed.slice(0, maxChars);
}

export function sanitizeRelatedFiles(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const item of files) {
    const rel = String(item || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('\0')) continue;
    if (isSensitiveSecretFile(rel)) continue;
    if (!seen.has(rel)) {
      seen.add(rel);
      clean.push(rel.slice(0, 300));
    }
    if (clean.length >= 40) break;
  }
  return clean;
}

function sanitizeIdList(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return Array.from(
    new Set(
      ids
        .map((v) => String(v || '').trim())
        .filter((v) => v.length > 0 && v.length <= 80),
    ),
  ).slice(0, 40);
}

/**
 * Converts arbitrary user/query text into a safe SQLite FTS5 MATCH expression using quoted tokens
 * so punctuation, operators, or malformed queries can never cause FTS5 syntax errors.
 */
export function buildSafeFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

function mapMemoryEntryRow(row: Record<string, unknown>): MemoryEntryRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    category: normalizeMemoryCategory(row['category']),
    title: String(row['title']),
    content: String(row['content']),
    sourceReference: String(row['source_reference'] ?? ''),
    importanceScore: clampImportanceScore(row['importance_score'], 50),
    verificationStatus: normalizeVerificationStatus(row['verification_status']),
    relatedFiles: safeJsonParse<string[]>(row['related_files_json'], []),
    relatedTaskIds: safeJsonParse<string[]>(row['related_task_ids_json'], []),
    relatedSessionIds: safeJsonParse<string[]>(row['related_session_ids_json'], []),
    relatedRunId: row['related_run_id'] ? String(row['related_run_id']) : null,
    conflictWithIds: safeJsonParse<string[]>(row['conflict_with_ids_json'], []),
    supersededById: row['superseded_by_id'] ? String(row['superseded_by_id']) : null,
    outdatedReason: row['outdated_reason'] ? String(row['outdated_reason']) : null,
    version: Math.max(1, Number(row['version'] ?? 1)),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

function mapMemoryVersionRow(row: Record<string, unknown>): MemoryVersionRecord {
  return {
    id: String(row['id']),
    memoryId: String(row['memory_id']),
    projectId: String(row['project_id']),
    version: Number(row['version'] ?? 1),
    category: normalizeMemoryCategory(row['category']),
    title: String(row['title']),
    content: String(row['content']),
    importanceScore: clampImportanceScore(row['importance_score'], 50),
    verificationStatus: normalizeVerificationStatus(row['verification_status']),
    relatedFiles: safeJsonParse<string[]>(row['related_files_json'], []),
    changeReason: String(row['change_reason'] ?? ''),
    changedBy: String(row['changed_by'] ?? 'user'),
    createdAt: String(row['created_at']),
  };
}

function mapMemoryProposalRow(row: Record<string, unknown>): MemoryProposalRecord {
  const status =
    row['status'] === 'approved' || row['status'] === 'rejected' ? row['status'] : 'pending';
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    runId: row['run_id'] ? String(row['run_id']) : null,
    targetMemoryId: row['target_memory_id'] ? String(row['target_memory_id']) : null,
    category: normalizeMemoryCategory(row['category']),
    title: String(row['title']),
    content: String(row['content']),
    sourceReference: String(row['source_reference'] ?? ''),
    importanceScore: clampImportanceScore(row['importance_score'], 50),
    verificationStatus: normalizeVerificationStatus(row['verification_status']),
    relatedFiles: safeJsonParse<string[]>(row['related_files_json'], []),
    relatedTaskIds: safeJsonParse<string[]>(row['related_task_ids_json'], []),
    contradictionReason: row['contradiction_reason'] ? String(row['contradiction_reason']) : null,
    conflictingMemoryIds: safeJsonParse<string[]>(row['conflicting_memory_ids_json'], []),
    status,
    createdAt: String(row['created_at']),
    resolvedAt: row['resolved_at'] ? String(row['resolved_at']) : null,
  };
}

function syncMemoryFts(entry: MemoryEntryRecord): void {
  const db = getDb();
  db.prepare('DELETE FROM memory_entries_fts WHERE memory_id = ?').run(entry.id);
  db.prepare(
    `INSERT INTO memory_entries_fts
      (memory_id, project_id, category, title, content, related_files, source_reference)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.id,
    entry.projectId,
    entry.category,
    entry.title,
    entry.content,
    entry.relatedFiles.join(' '),
    entry.sourceReference,
  );
}

function recordMemoryVersionSnapshot(
  entry: MemoryEntryRecord,
  changeReason: string,
  changedBy: string,
): MemoryVersionRecord {
  const db = getDb();
  const id = newId('mver');
  const createdAt = nowIso();
  const cleanReason = sanitizeMemoryText(changeReason || 'Memory snapshot', 500);
  db.prepare(
    `INSERT INTO memory_versions
      (id, memory_id, project_id, version, category, title, content, importance_score,
       verification_status, related_files_json, change_reason, changed_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    entry.id,
    entry.projectId,
    entry.version,
    entry.category,
    entry.title,
    entry.content,
    entry.importanceScore,
    entry.verificationStatus,
    JSON.stringify(entry.relatedFiles),
    cleanReason,
    changedBy.slice(0, 80),
    createdAt,
  );

  return {
    id,
    memoryId: entry.id,
    projectId: entry.projectId,
    version: entry.version,
    category: entry.category,
    title: entry.title,
    content: entry.content,
    importanceScore: entry.importanceScore,
    verificationStatus: entry.verificationStatus,
    relatedFiles: entry.relatedFiles,
    changeReason: cleanReason,
    changedBy: changedBy.slice(0, 80),
    createdAt,
  };
}

const MUTUALLY_EXCLUSIVE_TECH_GROUPS: string[][] = [
  ['sqlite', 'postgresql', 'postgres', 'mysql', 'mongodb', 'dynamodb'],
  ['rest api', 'graphql', 'grpc'],
  ['jwt', 'cookie session', 'session cookie'],
  ['npm', 'yarn', 'pnpm', 'bun'],
];

const NEGATION_MARKERS = [
  /\bdo not use\b/i,
  /\bdon't use\b/i,
  /\bnever use\b/i,
  /\binstead of\b/i,
  /\bdeprecated\b/i,
  /\bno longer\b/i,
  /\bprohibit(?:ed)?\b/i,
  /\bdisable(?:d)?\b/i,
  /\bremove(?:d)?\b/i,
];

function extractSignificantWords(text: string): Set<string> {
  const stop = new Set([
    'the',
    'and',
    'for',
    'with',
    'that',
    'this',
    'from',
    'into',
    'have',
    'will',
    'must',
    'should',
    'use',
    'using',
    'all',
    'are',
    'was',
    'not',
    'only',
  ]);
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return new Set(words);
}

/**
 * Detects potential contradictions against active structured memories in the same project.
 */
export function detectMemoryContradictions(
  projectId: string,
  candidate: {
    id?: string;
    category: MemoryCategory;
    title: string;
    content: string;
    relatedFiles?: string[];
  },
): { conflictingIds: string[]; reason: string | null } {
  const db = getDb();
  const candidateRows = db
    .prepare(
      `SELECT * FROM memory_entries
       WHERE project_id = ?
         AND verification_status NOT IN ('outdated', 'superseded')
         AND (category = ? OR category IN ('architecture_decisions', 'technology_stack', 'database_structure', 'coding_conventions', 'user_requirements', 'implementation_decisions'))
       ORDER BY importance_score DESC, updated_at DESC
       LIMIT 120`,
    )
    .all(projectId, candidate.category) as Record<string, unknown>[];

  const existingEntries = candidateRows.map(mapMemoryEntryRow).filter((e) => e.id !== candidate.id);
  const candText = `${candidate.title} ${candidate.content}`.toLowerCase();
  const candWords = extractSignificantWords(candText);
  const candHasNegation = NEGATION_MARKERS.some((rx) => rx.test(candText));
  const candFiles = new Set(candidate.relatedFiles || []);

  const conflictingIds: string[] = [];
  const reasons: string[] = [];

  for (const existing of existingEntries) {
    const exText = `${existing.title} ${existing.content}`.toLowerCase();
    const exWords = extractSignificantWords(exText);
    const sharedWords = [...candWords].filter((w) => exWords.has(w));
    const sharedFiles = existing.relatedFiles.filter((f) => candFiles.has(f));

    // 1. Mutually exclusive technology/architecture choice in overlapping topic or category
    if (
      existing.category === candidate.category ||
      sharedWords.length >= 2 ||
      sharedFiles.length > 0
    ) {
      for (const group of MUTUALLY_EXCLUSIVE_TECH_GROUPS) {
        const candHits = group.filter((term) => candText.includes(term));
        const exHits = group.filter((term) => exText.includes(term));
        if (candHits.length > 0 && exHits.length > 0) {
          const disjoint = candHits.some((t) => !exHits.includes(t)) && exHits.some((t) => !candHits.includes(t));
          if (disjoint) {
            conflictingIds.push(existing.id);
            reasons.push(
              `Conflicts with "${existing.title}" (${exHits.join('/')} vs ${candHits.join('/')})`,
            );
            break;
          }
        }
      }
      if (conflictingIds.includes(existing.id)) continue;
    }

    // 2. Direct negation polarity reversal on overlapping subject
    const exHasNegation = NEGATION_MARKERS.some((rx) => rx.test(exText));
    if (candHasNegation !== exHasNegation && (sharedWords.length >= 2 || sharedFiles.length > 0)) {
      conflictingIds.push(existing.id);
      reasons.push(
        `Opposing guidance detected against "${existing.title}" on shared terms (${sharedWords.slice(0, 4).join(', ')})`,
      );
      continue;
    }

    // 3. Same category + matching title with substantively changed content
    if (
      existing.category === candidate.category &&
      existing.title.trim().toLowerCase() === candidate.title.trim().toLowerCase() &&
      existing.content.trim().toLowerCase() !== candidate.content.trim().toLowerCase()
    ) {
      conflictingIds.push(existing.id);
      reasons.push(`Diverges from existing "${existing.title}" memory entry in ${existing.category}`);
    }
  }

  return {
    conflictingIds: Array.from(new Set(conflictingIds)).slice(0, 10),
    reason: reasons.length > 0 ? reasons.slice(0, 3).join('; ') : null,
  };
}

export function getMemoryEntryById(memoryId: string): MemoryEntryRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM memory_entries WHERE id = ?')
    .get(memoryId) as Record<string, unknown> | undefined;
  return row ? mapMemoryEntryRow(row) : null;
}

export function assertMemoryEntryBelongsToProject(
  memoryId: string,
  projectId: string,
): MemoryEntryRecord {
  const entry = getMemoryEntryById(memoryId);
  if (!entry || entry.projectId !== projectId) {
    throw new Error('Workspace isolation violation: memory entry does not belong to the requested project.');
  }
  return entry;
}

export function createMemoryEntry(input: {
  projectId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  sourceReference?: string;
  importanceScore?: number;
  verificationStatus?: MemoryVerificationStatus;
  relatedFiles?: string[];
  relatedTaskIds?: string[];
  relatedSessionIds?: string[];
  relatedRunId?: string | null;
  changedBy?: string;
  changeReason?: string;
}): MemoryEntryRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const db = getDb();
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM memory_entries WHERE project_id = ?')
    .get(input.projectId) as Record<string, unknown>;
  if (Number(countRow?.['cnt'] ?? 0) >= MAX_MEMORY_ENTRIES_PER_PROJECT) {
    throw new Error(
      `Project memory limit (${MAX_MEMORY_ENTRIES_PER_PROJECT} entries) reached. Archive or supersede outdated entries first.`,
    );
  }

  const title = sanitizeMemoryText(input.title, MAX_MEMORY_TITLE_CHARS);
  const content = sanitizeMemoryText(input.content, MAX_MEMORY_CONTENT_CHARS);
  if (!title || !content) {
    throw new Error('Memory title and content are required.');
  }

  const category = normalizeMemoryCategory(input.category);
  const verificationStatus = normalizeVerificationStatus(input.verificationStatus ?? 'user_requirement');
  const importanceScore = clampImportanceScore(input.importanceScore, 60);
  const sourceReference = sanitizeMemoryText(input.sourceReference || 'manual_entry', 300);
  const relatedFiles = sanitizeRelatedFiles(input.relatedFiles);
  const relatedTaskIds = sanitizeIdList(input.relatedTaskIds);
  const relatedSessionIds = sanitizeIdList(input.relatedSessionIds);
  const relatedRunId = input.relatedRunId ? String(input.relatedRunId).slice(0, 80) : null;

  const { conflictingIds } = detectMemoryContradictions(input.projectId, {
    category,
    title,
    content,
    relatedFiles,
  });

  const id = newId('mem');
  const ts = nowIso();

  db.prepare(
    `INSERT INTO memory_entries
      (id, project_id, category, title, content, source_reference, importance_score,
       verification_status, related_files_json, related_task_ids_json, related_session_ids_json,
       related_run_id, conflict_with_ids_json, superseded_by_id, outdated_reason, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, ?)`,
  ).run(
    id,
    input.projectId,
    category,
    title,
    content,
    sourceReference,
    importanceScore,
    verificationStatus,
    JSON.stringify(relatedFiles),
    JSON.stringify(relatedTaskIds),
    JSON.stringify(relatedSessionIds),
    relatedRunId,
    JSON.stringify(conflictingIds),
    ts,
    ts,
  );

  // Back-link conflict IDs on existing conflicting records so both sides surface in conflict audits
  for (const conflictId of conflictingIds) {
    const existing = getMemoryEntryById(conflictId);
    if (existing && existing.projectId === input.projectId) {
      const merged = Array.from(new Set([...existing.conflictWithIds, id])).slice(0, 20);
      db.prepare('UPDATE memory_entries SET conflict_with_ids_json = ? WHERE id = ?').run(
        JSON.stringify(merged),
        conflictId,
      );
    }
  }

  const created = getMemoryEntryById(id)!;
  syncMemoryFts(created);
  recordMemoryVersionSnapshot(
    created,
    input.changeReason || 'Initial memory record created',
    input.changedBy || 'user',
  );

  return created;
}

export function updateMemoryEntry(
  memoryId: string,
  projectId: string,
  patch: {
    category?: MemoryCategory;
    title?: string;
    content?: string;
    sourceReference?: string;
    importanceScore?: number;
    verificationStatus?: MemoryVerificationStatus;
    relatedFiles?: string[];
    relatedTaskIds?: string[];
    relatedSessionIds?: string[];
    supersededById?: string | null;
    outdatedReason?: string | null;
    changeReason?: string;
    changedBy?: string;
  },
): MemoryEntryRecord {
  const existing = assertMemoryEntryBelongsToProject(memoryId, projectId);
  const db = getDb();

  const nextCategory = patch.category ? normalizeMemoryCategory(patch.category) : existing.category;
  const nextTitle =
    patch.title !== undefined
      ? sanitizeMemoryText(patch.title, MAX_MEMORY_TITLE_CHARS) || existing.title
      : existing.title;
  const nextContent =
    patch.content !== undefined
      ? sanitizeMemoryText(patch.content, MAX_MEMORY_CONTENT_CHARS) || existing.content
      : existing.content;
  const nextSource =
    patch.sourceReference !== undefined
      ? sanitizeMemoryText(patch.sourceReference, 300)
      : existing.sourceReference;
  const nextImportance =
    patch.importanceScore !== undefined
      ? clampImportanceScore(patch.importanceScore, existing.importanceScore)
      : existing.importanceScore;
  const nextStatus =
    patch.verificationStatus !== undefined
      ? normalizeVerificationStatus(patch.verificationStatus)
      : existing.verificationStatus;
  const nextFiles =
    patch.relatedFiles !== undefined
      ? sanitizeRelatedFiles(patch.relatedFiles)
      : existing.relatedFiles;
  const nextTaskIds =
    patch.relatedTaskIds !== undefined
      ? sanitizeIdList(patch.relatedTaskIds)
      : existing.relatedTaskIds;
  const nextSessionIds =
    patch.relatedSessionIds !== undefined
      ? sanitizeIdList(patch.relatedSessionIds)
      : existing.relatedSessionIds;
  const nextSupersededById =
    patch.supersededById !== undefined ? patch.supersededById : existing.supersededById;
  const nextOutdatedReason =
    patch.outdatedReason !== undefined
      ? patch.outdatedReason
        ? sanitizeMemoryText(patch.outdatedReason, 500)
        : null
      : existing.outdatedReason;

  // Ensure initial version exists in memory_versions before advancing
  const existingVersions = listMemoryVersions(memoryId, projectId);
  if (existingVersions.length === 0) {
    recordMemoryVersionSnapshot(existing, 'Baseline snapshot before update', 'system');
  }

  const { conflictingIds } =
    nextStatus === 'outdated' || nextStatus === 'superseded'
      ? { conflictingIds: [] }
      : detectMemoryContradictions(projectId, {
          id: memoryId,
          category: nextCategory,
          title: nextTitle,
          content: nextContent,
          relatedFiles: nextFiles,
        });

  const nextVersion = existing.version + 1;
  const ts = nowIso();

  db.prepare(
    `UPDATE memory_entries
     SET category = ?, title = ?, content = ?, source_reference = ?, importance_score = ?,
         verification_status = ?, related_files_json = ?, related_task_ids_json = ?,
         related_session_ids_json = ?, conflict_with_ids_json = ?, superseded_by_id = ?,
         outdated_reason = ?, version = ?, updated_at = ?
     WHERE id = ? AND project_id = ?`,
  ).run(
    nextCategory,
    nextTitle,
    nextContent,
    nextSource,
    nextImportance,
    nextStatus,
    JSON.stringify(nextFiles),
    JSON.stringify(nextTaskIds),
    JSON.stringify(nextSessionIds),
    JSON.stringify(conflictingIds),
    nextSupersededById,
    nextOutdatedReason,
    nextVersion,
    ts,
    memoryId,
    projectId,
  );

  const updated = getMemoryEntryById(memoryId)!;
  syncMemoryFts(updated);
  recordMemoryVersionSnapshot(
    updated,
    patch.changeReason || `Updated to version ${nextVersion}`,
    patch.changedBy || 'user',
  );

  return updated;
}

export function listMemoryVersions(memoryId: string, projectId: string): MemoryVersionRecord[] {
  assertMemoryEntryBelongsToProject(memoryId, projectId);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM memory_versions
       WHERE memory_id = ? AND project_id = ?
       ORDER BY version DESC, created_at DESC`,
    )
    .all(memoryId, projectId) as Record<string, unknown>[];
  return rows.map(mapMemoryVersionRow);
}

export function restoreMemoryVersion(
  memoryId: string,
  projectId: string,
  targetVersion: number,
  reason?: string,
): MemoryEntryRecord {
  assertMemoryEntryBelongsToProject(memoryId, projectId);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM memory_versions
       WHERE memory_id = ? AND project_id = ? AND version = ?
       LIMIT 1`,
    )
    .get(memoryId, projectId, targetVersion) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error(`Version ${targetVersion} not found for memory "${memoryId}".`);
  }

  const ver = mapMemoryVersionRow(row);
  return updateMemoryEntry(memoryId, projectId, {
    category: ver.category,
    title: ver.title,
    content: ver.content,
    importanceScore: ver.importanceScore,
    verificationStatus: ver.verificationStatus,
    relatedFiles: ver.relatedFiles,
    outdatedReason: null,
    supersededById: null,
    changeReason: reason?.trim() || `Restored from version ${targetVersion}`,
    changedBy: 'user_restore',
  });
}

export function markMemorySuperseded(
  memoryId: string,
  projectId: string,
  supersededById: string,
  reason: string,
): MemoryEntryRecord {
  assertMemoryEntryBelongsToProject(memoryId, projectId);
  assertMemoryEntryBelongsToProject(supersededById, projectId);
  return updateMemoryEntry(memoryId, projectId, {
    verificationStatus: 'superseded',
    supersededById,
    outdatedReason: reason || `Superseded by ${supersededById}`,
    changeReason: reason || `Marked superseded by ${supersededById}`,
    changedBy: 'user',
  });
}

export function deleteMemoryEntry(memoryId: string, projectId: string): { deleted: boolean } {
  assertMemoryEntryBelongsToProject(memoryId, projectId);
  const db = getDb();
  db.prepare('DELETE FROM memory_entries_fts WHERE memory_id = ?').run(memoryId);
  db.prepare('DELETE FROM memory_entries WHERE id = ? AND project_id = ?').run(memoryId, projectId);
  return { deleted: true };
}

export function listMemoryEntries(
  projectId: string,
  opts?: {
    category?: MemoryCategory | 'all';
    verificationStatus?: MemoryVerificationStatus | 'all';
    search?: string;
    conflictsOnly?: boolean;
    outdatedOnly?: boolean;
    limit?: number;
    offset?: number;
  },
): { entries: MemoryEntryRecord[]; total: number; categoryCounts: Record<string, number> } {
  const db = getDb();
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
  const offset = Math.max(0, opts?.offset ?? 0);

  const countRows = db
    .prepare(
      `SELECT category, COUNT(*) AS cnt FROM memory_entries WHERE project_id = ? GROUP BY category`,
    )
    .all(projectId) as Array<Record<string, unknown>>;
  const categoryCounts: Record<string, number> = {};
  for (const r of countRows) {
    categoryCounts[String(r['category'])] = Number(r['cnt'] ?? 0);
  }

  const conditions: string[] = ['e.project_id = ?'];
  const params: Array<string | number> = [projectId];

  if (opts?.category && opts.category !== 'all' && CATEGORY_SET.has(opts.category)) {
    conditions.push('e.category = ?');
    params.push(opts.category);
  }

  if (
    opts?.verificationStatus &&
    opts.verificationStatus !== 'all' &&
    STATUS_SET.has(opts.verificationStatus)
  ) {
    conditions.push('e.verification_status = ?');
    params.push(opts.verificationStatus);
  }

  if (opts?.conflictsOnly) {
    conditions.push("e.conflict_with_ids_json != '[]'");
  }

  if (opts?.outdatedOnly) {
    conditions.push("e.verification_status IN ('outdated', 'superseded')");
  }

  const ftsQuery = opts?.search?.trim() ? buildSafeFtsQuery(opts.search.trim()) : '';

  if (ftsQuery) {
    const whereClause = conditions.join(' AND ');
    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM memory_entries_fts f
         JOIN memory_entries e ON e.id = f.memory_id
         WHERE memory_entries_fts MATCH ? AND ${whereClause}`,
      )
      .get(ftsQuery, ...params) as Record<string, unknown>;

    const rows = db
      .prepare(
        `SELECT e.*, bm25(memory_entries_fts) AS fts_rank
         FROM memory_entries_fts f
         JOIN memory_entries e ON e.id = f.memory_id
         WHERE memory_entries_fts MATCH ? AND ${whereClause}
         ORDER BY fts_rank ASC, e.importance_score DESC, e.updated_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(ftsQuery, ...params, limit, offset) as Record<string, unknown>[];

    return {
      entries: rows.map(mapMemoryEntryRow),
      total: Number(totalRow?.['cnt'] ?? 0),
      categoryCounts,
    };
  }

  const whereClause = conditions.join(' AND ');
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM memory_entries e WHERE ${whereClause}`)
    .get(...params) as Record<string, unknown>;

  const rows = db
    .prepare(
      `SELECT e.*
       FROM memory_entries e
       WHERE ${whereClause}
       ORDER BY e.importance_score DESC, e.updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Record<string, unknown>[];

  return {
    entries: rows.map(mapMemoryEntryRow),
    total: Number(totalRow?.['cnt'] ?? 0),
    categoryCounts,
  };
}

/**
 * Ensures initial structured memory records exist from the legacy project_memory overview
 * when a project has no structured entries yet.
 */
export function seedStructuredMemoryFromProjectIfEmpty(projectId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM memory_entries WHERE project_id = ?')
    .get(projectId) as Record<string, unknown>;
  if (Number(row?.['cnt'] ?? 0) > 0) return;

  const project = getProjectById(projectId);
  const legacy = getProjectMemory(projectId);
  if (!project || !legacy) return;

  if (legacy.overview.trim()) {
    createMemoryEntry({
      projectId,
      category: 'project_overview',
      title: `${project.name} Overview`,
      content: legacy.overview,
      sourceReference: 'project_initialization',
      importanceScore: 85,
      verificationStatus: 'verified_fact',
      changedBy: 'system_seed',
      changeReason: 'Seeded from project initialization',
    });
  }

  if (legacy.techStack.length > 0) {
    createMemoryEntry({
      projectId,
      category: 'technology_stack',
      title: 'Core Technology Stack',
      content: `Primary technologies: ${legacy.techStack.join(', ')}.`,
      sourceReference: 'project_initialization',
      importanceScore: 80,
      verificationStatus: 'verified_fact',
      changedBy: 'system_seed',
      changeReason: 'Seeded from workspace configuration',
    });
  }

  if (legacy.architecture.trim()) {
    createMemoryEntry({
      projectId,
      category: 'architecture_decisions',
      title: 'Workspace Architecture Overview',
      content: legacy.architecture,
      sourceReference: 'project_initialization',
      importanceScore: 85,
      verificationStatus: 'verified_fact',
      changedBy: 'system_seed',
      changeReason: 'Seeded from project architecture',
    });
  }

  for (const req of legacy.requirements.slice(0, 12)) {
    if (!req.trim()) continue;
    createMemoryEntry({
      projectId,
      category: 'user_requirements',
      title: req.slice(0, 90),
      content: req,
      sourceReference: 'project_requirements',
      importanceScore: 82,
      verificationStatus: 'user_requirement',
      changedBy: 'system_seed',
      changeReason: 'Seeded from project requirements',
    });
  }

  for (const dec of legacy.decisions.slice(0, 12)) {
    if (!dec.title.trim()) continue;
    createMemoryEntry({
      projectId,
      category: 'architecture_decisions',
      title: dec.title,
      content: dec.rationale || dec.title,
      sourceReference: `decision:${dec.id}`,
      importanceScore: 88,
      verificationStatus: 'verified_fact',
      changedBy: 'system_seed',
      changeReason: 'Seeded from architecture decisions',
    });
  }

  for (const issue of legacy.knownIssues.slice(0, 10)) {
    if (!issue.title.trim()) continue;
    createMemoryEntry({
      projectId,
      category: issue.status === 'resolved' ? 'resolved_bugs' : 'known_bugs',
      title: issue.title,
      content: issue.notes || issue.title,
      sourceReference: `issue:${issue.id}`,
      importanceScore: issue.severity === 'high' ? 88 : issue.severity === 'medium' ? 72 : 55,
      verificationStatus: 'verified_fact',
      changedBy: 'system_seed',
      changeReason: 'Seeded from known issues',
    });
  }
}

/**
 * Intelligent bounded memory retrieval using SQLite FTS5 + importance + recency + related-file +
 * verification-trust weighting. Never scans or transmits the entire memory table.
 */
export function retrieveRelevantMemories(
  projectId: string,
  opts: {
    query: string;
    relatedFiles?: string[];
    categories?: MemoryCategory[];
    includeOutdated?: boolean;
    maxItems?: number;
    maxChars?: number;
  },
): {
  matches: MemoryRetrievalMatch[];
  formattedBlock: string;
  estimatedTokens: number;
  totalCandidateCount: number;
} {
  const db = getDb();
  const maxItems = Math.max(1, Math.min(30, opts.maxItems ?? 10));
  const maxChars = Math.max(400, Math.min(12000, opts.maxChars ?? 3600));
  const ftsQuery = buildSafeFtsQuery(opts.query || '');
  const queryTokens = (opts.query || '')
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 2);
  const targetFiles = new Set(sanitizeRelatedFiles(opts.relatedFiles || []));
  const categoryFilter =
    opts.categories && opts.categories.length > 0 ? new Set(opts.categories) : null;

  const candidateMap = new Map<string, { entry: MemoryEntryRecord; ftsScore: number }>();

  // 1. Indexed FTS5 retrieval (fast even with thousands of memories)
  if (ftsQuery) {
    const ftsRows = db
      .prepare(
        `SELECT e.*, bm25(memory_entries_fts) AS rank
         FROM memory_entries_fts f
         JOIN memory_entries e ON e.id = f.memory_id
         WHERE memory_entries_fts MATCH ? AND e.project_id = ?
         ORDER BY rank ASC
         LIMIT 60`,
      )
      .all(ftsQuery, projectId) as Record<string, unknown>[];

    for (const row of ftsRows) {
      const entry = mapMemoryEntryRow(row);
      const rawRank = Number(row['rank'] ?? 0);
      // bm25 returns negative values (more negative = stronger match)
      const normalizedFts = Math.min(40, Math.max(4, Math.abs(rawRank) * 6 + 12));
      candidateMap.set(entry.id, { entry, ftsScore: normalizedFts });
    }
  }

  // 2. High-importance core anchor memories via indexed importance query (bounded to 25)
  const coreRows = db
    .prepare(
      `SELECT * FROM memory_entries
       WHERE project_id = ?
         AND verification_status NOT IN ('outdated', 'superseded')
       ORDER BY importance_score DESC, updated_at DESC
       LIMIT 25`,
    )
    .all(projectId) as Record<string, unknown>[];

  for (const row of coreRows) {
    const entry = mapMemoryEntryRow(row);
    if (!candidateMap.has(entry.id)) {
      candidateMap.set(entry.id, { entry, ftsScore: 0 });
    }
  }

  const nowMs = Date.now();
  const scored: MemoryRetrievalMatch[] = [];

  for (const { entry, ftsScore } of candidateMap.values()) {
    if (!opts.includeOutdated && (entry.verificationStatus === 'outdated' || entry.verificationStatus === 'superseded')) {
      continue;
    }
    if (categoryFilter && !categoryFilter.has(entry.category)) {
      continue;
    }

    let score = ftsScore;
    const matchedTerms: string[] = [];
    const reasons: string[] = [];

    if (ftsScore > 0) {
      reasons.push('FTS5 keyword match');
    }

    const haystack = `${entry.title} ${entry.content} ${entry.relatedFiles.join(' ')}`.toLowerCase();
    for (const token of queryTokens) {
      if (haystack.includes(token)) {
        matchedTerms.push(token);
        score += 3;
      }
    }

    // Related file overlap boost
    const overlappedFiles = entry.relatedFiles.filter((f) => targetFiles.has(f));
    if (overlappedFiles.length > 0) {
      score += overlappedFiles.length * 14;
      reasons.push(`linked file(s): ${overlappedFiles.slice(0, 2).join(', ')}`);
    }

    // Importance score weighting (0 - 25 pts)
    const importancePts = (entry.importanceScore / 100) * 25;
    score += importancePts;
    if (entry.importanceScore >= 80) {
      reasons.push(`high importance (${entry.importanceScore})`);
    }

    // Recency weighting (0 - 10 pts, decays over 30 days)
    const ageMs = Math.max(0, nowMs - Date.parse(entry.updatedAt || entry.createdAt));
    const ageDays = ageMs / (1000 * 60 * 60 * 24);
    const recencyPts = Math.max(0, 10 * Math.exp(-ageDays / 30));
    score += recencyPts;

    // Verification trust adjustment (verified facts & user requirements outrank AI assumptions)
    if (entry.verificationStatus === 'verified_fact' || entry.verificationStatus === 'user_requirement') {
      score += 10;
    } else if (entry.verificationStatus === 'ai_assumption') {
      score -= 4;
      reasons.push('unverified AI assumption');
    } else if (entry.verificationStatus === 'outdated' || entry.verificationStatus === 'superseded') {
      score -= 20;
      reasons.push(entry.verificationStatus);
    }

    if (entry.category === 'architecture_decisions' || entry.category === 'known_bugs' || entry.category === 'coding_conventions') {
      score += 4;
    }

    scored.push({
      memory: entry,
      score: Math.round(score * 10) / 10,
      matchedTerms: Array.from(new Set(matchedTerms)).slice(0, 8),
      reasons,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.memory.importanceScore - a.memory.importanceScore ||
      b.memory.updatedAt.localeCompare(a.memory.updatedAt),
  );

  // Pack strictly within maxItems & maxChars budget
  const selected: MemoryRetrievalMatch[] = [];
  const lines: string[] = [];
  let charCount = 0;

  for (const match of scored) {
    if (selected.length >= maxItems) break;
    const statusTag = match.memory.verificationStatus.toUpperCase();
    const filesSuffix = match.memory.relatedFiles.length
      ? ` [files: ${match.memory.relatedFiles.slice(0, 4).join(', ')}]`
      : '';
    const line = `- [${match.memory.category} | ${statusTag} | imp:${match.memory.importanceScore}] ${match.memory.title}: ${match.memory.content.slice(0, 420)}${filesSuffix}`;
    if (charCount + line.length + 1 > maxChars && selected.length > 0) {
      break;
    }
    selected.push(match);
    lines.push(line);
    charCount += line.length + 1;
  }

  const formattedBlock = lines.join('\n');
  return {
    matches: selected,
    formattedBlock,
    estimatedTokens: Math.ceil(Buffer.byteLength(formattedBlock, 'utf8') / 4),
    totalCandidateCount: candidateMap.size,
  };
}

export function createMemoryProposal(input: {
  projectId: string;
  sessionId?: string | null;
  runId?: string | null;
  targetMemoryId?: string | null;
  category: MemoryCategory;
  title: string;
  content: string;
  sourceReference?: string;
  importanceScore?: number;
  verificationStatus?: MemoryVerificationStatus;
  relatedFiles?: string[];
  relatedTaskIds?: string[];
}): MemoryProposalRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const title = sanitizeMemoryText(input.title, MAX_MEMORY_TITLE_CHARS);
  const content = sanitizeMemoryText(input.content, MAX_MEMORY_CONTENT_CHARS);
  if (!title || !content) {
    throw new Error('Proposal title and content are required.');
  }

  const category = normalizeMemoryCategory(input.category);
  const verificationStatus = normalizeVerificationStatus(input.verificationStatus ?? 'ai_assumption');
  const importanceScore = clampImportanceScore(input.importanceScore, 60);
  const sourceReference = sanitizeMemoryText(input.sourceReference || 'ai_extraction', 300);
  const relatedFiles = sanitizeRelatedFiles(input.relatedFiles);
  const relatedTaskIds = sanitizeIdList(input.relatedTaskIds);

  const { conflictingIds, reason } = detectMemoryContradictions(input.projectId, {
    category,
    title,
    content,
    relatedFiles,
  });

  const db = getDb();
  const id = newId('mprop');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO memory_proposals
      (id, project_id, session_id, run_id, target_memory_id, category, title, content,
       source_reference, importance_score, verification_status, related_files_json,
       related_task_ids_json, contradiction_reason, conflicting_memory_ids_json,
       status, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
  ).run(
    id,
    input.projectId,
    input.sessionId ?? null,
    input.runId ?? null,
    input.targetMemoryId ?? null,
    category,
    title,
    content,
    sourceReference,
    importanceScore,
    verificationStatus,
    JSON.stringify(relatedFiles),
    JSON.stringify(relatedTaskIds),
    reason,
    JSON.stringify(conflictingIds),
    ts,
  );

  return getMemoryProposalById(id)!;
}

export function getMemoryProposalById(proposalId: string): MemoryProposalRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM memory_proposals WHERE id = ?')
    .get(proposalId) as Record<string, unknown> | undefined;
  return row ? mapMemoryProposalRow(row) : null;
}

export function listMemoryProposals(
  projectId: string,
  status?: 'pending' | 'approved' | 'rejected' | 'all',
  limit = 50,
): MemoryProposalRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const rows =
    status && status !== 'all'
      ? (db
          .prepare(
            `SELECT * FROM memory_proposals WHERE project_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, status, safeLimit) as Record<string, unknown>[])
      : (db
          .prepare(
            `SELECT * FROM memory_proposals WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`,
          )
          .all(projectId, safeLimit) as Record<string, unknown>[]);
  return rows.map(mapMemoryProposalRow);
}

/**
 * User review action for an extracted memory proposal: approve (with optional edits), or reject.
 */
export function reviewMemoryProposal(
  proposalId: string,
  projectId: string,
  input: {
    decision: 'approve' | 'reject';
    editedTitle?: string;
    editedContent?: string;
    editedCategory?: MemoryCategory;
    editedImportanceScore?: number;
    editedVerificationStatus?: MemoryVerificationStatus;
    changeReason?: string;
    supersedeConflicting?: boolean;
  },
): { proposal: MemoryProposalRecord; savedMemory: MemoryEntryRecord | null } {
  const proposal = getMemoryProposalById(proposalId);
  if (!proposal || proposal.projectId !== projectId) {
    throw new Error('Workspace isolation violation: memory proposal does not belong to the requested project.');
  }
  if (proposal.status !== 'pending') {
    throw new Error(`Memory proposal "${proposalId}" is already ${proposal.status}.`);
  }

  const db = getDb();
  const ts = nowIso();

  if (input.decision === 'reject') {
    db.prepare('UPDATE memory_proposals SET status = ?, resolved_at = ? WHERE id = ?').run(
      'rejected',
      ts,
      proposalId,
    );
    logActivity(projectId, 'memory', `Rejected proposed memory "${proposal.title}"`, 'info');
    return { proposal: getMemoryProposalById(proposalId)!, savedMemory: null };
  }

  const finalTitle = input.editedTitle?.trim() || proposal.title;
  const finalContent = input.editedContent?.trim() || proposal.content;
  const finalCategory = input.editedCategory || proposal.category;
  const finalImportance =
    input.editedImportanceScore !== undefined
      ? clampImportanceScore(input.editedImportanceScore, proposal.importanceScore)
      : proposal.importanceScore;
  const finalStatus = input.editedVerificationStatus || proposal.verificationStatus;

  let savedMemory: MemoryEntryRecord;
  if (proposal.targetMemoryId) {
    savedMemory = updateMemoryEntry(proposal.targetMemoryId, projectId, {
      category: finalCategory,
      title: finalTitle,
      content: finalContent,
      importanceScore: finalImportance,
      verificationStatus: finalStatus,
      relatedFiles: proposal.relatedFiles,
      relatedTaskIds: proposal.relatedTaskIds,
      changeReason: input.changeReason || `Approved memory proposal (${proposal.id})`,
      changedBy: 'user_approval',
    });
  } else {
    savedMemory = createMemoryEntry({
      projectId,
      category: finalCategory,
      title: finalTitle,
      content: finalContent,
      sourceReference: proposal.sourceReference,
      importanceScore: finalImportance,
      verificationStatus: finalStatus,
      relatedFiles: proposal.relatedFiles,
      relatedTaskIds: proposal.relatedTaskIds,
      relatedSessionIds: proposal.sessionId ? [proposal.sessionId] : [],
      relatedRunId: proposal.runId,
      changedBy: 'user_approval',
      changeReason: input.changeReason || `Approved extracted memory proposal (${proposal.id})`,
    });
  }

  if (input.supersedeConflicting && proposal.conflictingMemoryIds.length > 0) {
    for (const conflictId of proposal.conflictingMemoryIds) {
      try {
        markMemorySuperseded(
          conflictId,
          projectId,
          savedMemory.id,
          input.changeReason || `Superseded by approved memory "${savedMemory.title}"`,
        );
      } catch {
        // ignore if already removed
      }
    }
  }

  db.prepare('UPDATE memory_proposals SET status = ?, resolved_at = ? WHERE id = ?').run(
    'approved',
    ts,
    proposalId,
  );
  logActivity(
    projectId,
    'memory',
    `Approved project memory "${savedMemory.title}" (${savedMemory.category}, ${savedMemory.verificationStatus})`,
    'success',
  );

  return { proposal: getMemoryProposalById(proposalId)!, savedMemory };
}

/**
 * Automatically extracts structured memory proposals after an AI coding turn without blindly saving
 * raw AI responses as permanent facts. Strictly distinguishes verified facts from AI assumptions,
 * user-provided requirements, and pending work.
 */
export function extractMemoryProposalsFromRun(input: {
  projectId: string;
  sessionId: string;
  runId: string;
  userPrompt: string;
  analysis: string;
  architectureNotes: string;
  tasks: Array<{ id: string; title: string; description: string; status: string }>;
  appliedFiles: string[];
  stagedFiles: string[];
  verified: boolean;
  verificationCommand?: string;
  verificationFailed?: boolean;
  verificationError?: string;
}): MemoryProposalRecord[] {
  const proposals: MemoryProposalRecord[] = [];
  const touchedFiles = sanitizeRelatedFiles([...input.appliedFiles, ...input.stagedFiles]);
  const taskIds = input.tasks.map((t) => t.id);

  // 1. User-provided requirement (only if prompt is concrete & non-trivial)
  const cleanPrompt = sanitizeMemoryText(input.userPrompt, 1200);
  if (cleanPrompt.length >= 20 && !containsSensitiveSecret(input.userPrompt)) {
    proposals.push(
      createMemoryProposal({
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId: input.runId,
        category: 'user_requirements',
        title: cleanPrompt.slice(0, 96),
        content: cleanPrompt,
        sourceReference: `run:${input.runId}:user_prompt`,
        importanceScore: 76,
        verificationStatus: 'user_requirement',
        relatedFiles: touchedFiles,
        relatedTaskIds: taskIds,
      }),
    );
  }

  // 2. Architecture / implementation notes from AI -> explicitly labeled as AI_ASSUMPTION (or pending_decision),
  // NEVER promoted to verified_fact automatically.
  const cleanArch = sanitizeMemoryText(input.architectureNotes || '', 2500);
  if (cleanArch.length >= 20) {
    proposals.push(
      createMemoryProposal({
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId: input.runId,
        category: 'architecture_decisions',
        title: `Proposed Architecture Note (${touchedFiles[0] || input.runId})`,
        content: cleanArch,
        sourceReference: `run:${input.runId}:ai_architecture_notes`,
        importanceScore: 72,
        verificationStatus: 'ai_assumption',
        relatedFiles: touchedFiles,
        relatedTaskIds: taskIds,
      }),
    );
  }

  // 3. Verified completion ONLY when verification genuinely passed (exit 0) and files were applied
  if (input.verified && input.appliedFiles.length > 0) {
    const completedTitles = input.tasks.map((t) => t.title).slice(0, 4).join('; ');
    proposals.push(
      createMemoryProposal({
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId: input.runId,
        category: 'completed_features',
        title: completedTitles ? completedTitles.slice(0, 120) : `Verified changes in ${touchedFiles[0] || 'workspace'}`,
        content: `Verified via \`${input.verificationCommand || 'local tests'}\` (exit 0). Applied files: ${input.appliedFiles.join(', ')}.`,
        sourceReference: `run:${input.runId}:verified_test_pass`,
        importanceScore: 84,
        verificationStatus: 'verified_fact',
        relatedFiles: sanitizeRelatedFiles(input.appliedFiles),
        relatedTaskIds: taskIds,
      }),
    );
  } else if (input.tasks.length > 0) {
    // Unverified or staged tasks remain pending_features / pending_decision
    const pendingTitles = input.tasks.map((t) => t.title).slice(0, 5);
    proposals.push(
      createMemoryProposal({
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId: input.runId,
        category: 'pending_features',
        title: `Pending implementation: ${pendingTitles[0]?.slice(0, 80) || 'AI task'}`,
        content: `Planned tasks (not yet verified by passing tests): ${pendingTitles.join('; ')}.${
          input.stagedFiles.length > 0 ? ` Staged for diff review: ${input.stagedFiles.join(', ')}.` : ''
        }`,
        sourceReference: `run:${input.runId}:pending_tasks`,
        importanceScore: 68,
        verificationStatus: 'pending_decision',
        relatedFiles: touchedFiles,
        relatedTaskIds: taskIds,
      }),
    );
  }

  // 4. Verified test failure -> known_bugs proposal
  if (input.verificationFailed && input.verificationError) {
    proposals.push(
      createMemoryProposal({
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId: input.runId,
        category: 'known_bugs',
        title: `Verification failure: ${input.verificationCommand || 'test run'}`.slice(0, 120),
        content: sanitizeMemoryText(input.verificationError, 1800),
        sourceReference: `run:${input.runId}:verification_failure`,
        importanceScore: 86,
        verificationStatus: 'verified_fact',
        relatedFiles: touchedFiles,
        relatedTaskIds: taskIds,
      }),
    );
  }

  return proposals;
}

/**
 * Integrates memory with Phase 4 file sync and Phase 5 accepted code changes:
 * - Identifies affected modules from changed file paths
 * - Marks memories referencing those files as potentially outdated while preserving historical decisions
 * - Records verified implementation status ONLY when verification explicitly passed
 */
export function handleAcceptedCodeChangesForMemory(input: {
  projectId: string;
  files: string[];
  runId?: string | null;
  sessionId?: string | null;
  verified?: boolean;
  verificationCommand?: string;
  source?: string;
}): {
  affectedModules: string[];
  flaggedOutdatedMemoryIds: string[];
  createdVerificationMemoryId: string | null;
} {
  const cleanFiles = sanitizeRelatedFiles(input.files);
  if (cleanFiles.length === 0) {
    return { affectedModules: [], flaggedOutdatedMemoryIds: [], createdVerificationMemoryId: null };
  }

  const affectedModules = Array.from(
    new Set(
      cleanFiles.map((f) => {
        const parts = f.split('/');
        return parts.length > 1 ? parts.slice(0, -1).join('/') : '(root)';
      }),
    ),
  );

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM memory_entries
       WHERE project_id = ?
         AND verification_status NOT IN ('outdated', 'superseded')
         AND related_files_json != '[]'`,
    )
    .all(input.projectId) as Record<string, unknown>[];

  const flaggedOutdatedMemoryIds: string[] = [];
  const fileSet = new Set(cleanFiles);

  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    // Preserve immutable historical architecture decisions from being silently deleted;
    // mark code-coupled entries as potentially outdated so users can review & re-verify them.
    if (entry.relatedRunId && input.runId && entry.relatedRunId === input.runId) continue;
    const overlapping = entry.relatedFiles.filter((f) => fileSet.has(f));
    if (overlapping.length === 0) continue;

    if (entry.category === 'architecture_decisions') {
      // Preserve historical decision status, annotate outdatedReason only without losing decision
      const note = `Linked file(s) changed (${overlapping.join(', ')})${input.runId ? ` in run ${input.runId}` : ''}; review whether this architecture decision still applies.`;
      db.prepare('UPDATE memory_entries SET outdated_reason = ?, updated_at = ? WHERE id = ?').run(
        note,
        nowIso(),
        entry.id,
      );
      flaggedOutdatedMemoryIds.push(entry.id);
    } else {
      updateMemoryEntry(entry.id, input.projectId, {
        verificationStatus: 'outdated',
        outdatedReason: `Affected by accepted code change to ${overlapping.join(', ')}${input.runId ? ` (run ${input.runId})` : ''}.`,
        changeReason: `Flagged potentially outdated after change to ${overlapping.join(', ')}`,
        changedBy: 'file_change_awareness',
      });
      flaggedOutdatedMemoryIds.push(entry.id);
    }
  }

  // Only record a verified testing/implementation fact when verification genuinely passed
  let createdVerificationMemoryId: string | null = null;
  if (input.verified === true) {
    const entry = createMemoryEntry({
      projectId: input.projectId,
      category: 'testing_verification',
      title: `Verified update across ${affectedModules.slice(0, 2).join(', ')}`,
      content: `Accepted changes to ${cleanFiles.join(', ')} verified via \`${
        input.verificationCommand || 'workspace tests'
      }\` (exit 0).`,
      sourceReference: input.runId ? `run:${input.runId}` : input.source || 'verified_change',
      importanceScore: 78,
      verificationStatus: 'verified_fact',
      relatedFiles: cleanFiles,
      relatedSessionIds: input.sessionId ? [input.sessionId] : [],
      relatedRunId: input.runId ?? null,
      changedBy: 'verification_engine',
      changeReason: 'Recorded after verified test pass',
    });
    createdVerificationMemoryId = entry.id;
  }

  return {
    affectedModules,
    flaggedOutdatedMemoryIds,
    createdVerificationMemoryId,
  };
}
