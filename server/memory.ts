import fs from 'node:fs';
import path from 'node:path';
import {
  getProjectById,
  getProjectMemory,
  getProjectSettings,
  listAiSessions,
  listTasks,
  newId,
  nowIso,
  updateProjectMemory,
} from './db.ts';
import { isPathIgnored, isSensitiveSecretFile, loadWorkspaceIgnoreRules } from './fileIndex.ts';
import {
  retrieveRelevantMemories,
  seedStructuredMemoryFromProjectIfEmpty,
} from './memoryEngine.ts';
import type { MemoryRetrievalMatch, ProjectMemoryRecord } from '../src/types/smartcode.ts';

export function scanFolderStructure(
  workspaceRoot: string,
  maxFiles = 120,
  extraPatterns: string[] = [],
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(workspaceRoot)) return results;
  const rules = loadWorkspaceIgnoreRules(workspaceRoot, extraPatterns);

  function walk(dir: string, relBase: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      if (isPathIgnored(rel, isDir, rules)) continue;
      const full = path.join(dir, entry.name);
      if (isDir) {
        walk(full, rel);
      } else if (!isSensitiveSecretFile(rel)) {
        results.push(rel);
      }
    }
  }

  walk(workspaceRoot, '');
  return results;
}

export function refreshProjectFolderMemory(projectId: string): ProjectMemoryRecord | null {
  const project = getProjectById(projectId);
  if (!project) return null;
  const settings = getProjectSettings(projectId);
  const files = scanFolderStructure(project.rootPath, 120, settings.excludedPatterns);
  return updateProjectMemory(projectId, { folderStructure: files });
}

export function recordProjectError(
  projectId: string,
  source: string,
  message: string,
  resolution?: string,
): ProjectMemoryRecord | null {
  const memory = getProjectMemory(projectId);
  if (!memory) return null;

  const entry = {
    id: newId('err'),
    source,
    message: message.slice(0, 600),
    resolution,
    occurredAt: nowIso(),
  };

  const nextHistory = [entry, ...memory.errorHistory].slice(0, 25);
  return updateProjectMemory(projectId, { errorHistory: nextHistory });
}

export interface RetrievedProjectContext {
  projectId: string;
  projectName: string;
  query: string;
  matchedFiles: string[];
  relevantRequirements: string[];
  relevantDecisions: string[];
  activeTasks: string[];
  recentErrors: string[];
  sessionSummaries: string[];
  structuredMemories: MemoryRetrievalMatch[];
  assembledPromptContext: string;
  estimatedTokens: number;
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((token) => token.length >= 2);
}

function scoreMatch(text: string, tokens: string[]): number {
  if (tokens.length === 0) return 1;
  const lower = text.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (lower.includes(token)) score += 1;
  }
  return score;
}

/**
 * Selective context retrieval combining SQLite FTS5 structured memories, workspace structure,
 * active tasks, errors, and recent session summaries strictly within the context budget.
 */
export function retrieveProjectContext(
  projectId: string,
  query: string,
  maxChars = 5400,
  relatedFiles?: string[],
): RetrievedProjectContext {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found');
  }

  const memory = refreshProjectFolderMemory(projectId) || getProjectMemory(projectId);
  if (!memory) {
    throw new Error('Project memory not found');
  }

  // Ensure structured memory records exist for existing/legacy projects
  seedStructuredMemoryFromProjectIfEmpty(projectId);

  const tasks = listTasks(projectId);
  const sessions = listAiSessions(projectId, { includeArchived: false, limit: 20 });
  const tokens = tokenizeQuery(query);

  const matchedFiles = memory.folderStructure
    .map((file) => ({ file, score: scoreMatch(file, tokens) }))
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, 20)
    .map((item) => item.file);

  const relevantRequirements = memory.requirements
    .map((req) => ({ req, score: scoreMatch(req, tokens) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((item) => item.req);

  const relevantDecisions = memory.decisions
    .map((dec) => ({
      text: `${dec.title}: ${dec.rationale}`,
      score: scoreMatch(`${dec.title} ${dec.rationale}`, tokens),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => item.text);

  const activeTasks = tasks
    .filter((t) => t.status !== 'completed')
    .slice(0, 8)
    .map((t) => `[${t.status}] ${t.title} (${t.priority})`);

  const recentErrors = memory.errorHistory
    .slice(0, 5)
    .map((e) => `[${e.source}] ${e.message}${e.resolution ? ` -> ${e.resolution}` : ''}`);

  const sessionSummaries = sessions
    .filter((s) => s.summary.trim().length > 0)
    .slice(0, 4)
    .map((s) => `${s.title}: ${s.summary.slice(0, 240)}`);

  const structured = retrieveRelevantMemories(projectId, {
    query,
    relatedFiles: relatedFiles?.length ? relatedFiles : matchedFiles.slice(0, 6),
    maxItems: 8,
    maxChars: Math.min(2400, Math.floor(maxChars * 0.45)),
  });

  const sections = [
    `Project: ${project.name}`,
    `Overview: ${memory.overview}`,
    `Tech Stack: ${memory.techStack.join(', ')}`,
    `Architecture: ${memory.architecture}`,
    `Last Working State: ${memory.lastWorkingState || 'Unverified'}`,
    matchedFiles.length ? `Relevant Workspace Files:\n- ${matchedFiles.join('\n- ')}` : '',
    relevantRequirements.length ? `Requirements:\n- ${relevantRequirements.join('\n- ')}` : '',
    activeTasks.length ? `Pending / Active Tasks:\n- ${activeTasks.join('\n- ')}` : '',
    relevantDecisions.length ? `Key Architecture Decisions:\n- ${relevantDecisions.join('\n- ')}` : '',
    structured.formattedBlock
      ? `Retrieved Structured Project Memory (FTS5 Ranked):\n${structured.formattedBlock}`
      : '',
    recentErrors.length ? `Recent Errors:\n- ${recentErrors.join('\n- ')}` : '',
    sessionSummaries.length ? `Recent Session Summaries:\n- ${sessionSummaries.join('\n- ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxChars);

  return {
    projectId,
    projectName: project.name,
    query,
    matchedFiles,
    relevantRequirements,
    relevantDecisions,
    activeTasks,
    recentErrors,
    sessionSummaries,
    structuredMemories: structured.matches,
    assembledPromptContext: sections,
    estimatedTokens: Math.ceil(sections.length / 4),
  };
}
