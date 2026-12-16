import { analyzeProjectContext } from '../contextEngine.ts';
import { getProjectById } from '../db.ts';
import { isSensitiveSecretFile, searchIndexedFilenames } from '../fileIndex.ts';
import { readWorkspaceFile } from '../files.ts';
import { getLocalGitStatus } from '../git.ts';
import { queryRelatedKnowledge } from '../knowledgeGraph.ts';
import { retrieveRelevantMemories } from '../memoryEngine.ts';
import { redactSecrets } from '../security.ts';
import { assertAiFileScopeSafe, wrapUntrustedContent } from './aiSecurity.ts';

export interface AssembledAiContext {
  projectId: string;
  projectName: string;
  overviewText: string;
  memoryContext: string;
  knowledgeSummary: string;
  gitSummary: string;
  fileExcerpts: Array<{ path: string; bytesSent: number; promptInjectionFlagged: boolean }>;
  excludedSecretFilesCount: number;
  promptInjectionWarnings: string[];
  assembledPrompt: string;
  estimatedTokens: number;
}

/**
 * Selectively assembles bounded project context from Project Memory, Knowledge Graph,
 * Git status, and relevant workspace files — excluding `.env`/secret files and wrapping
 * untrusted repository text cleanly to prevent prompt injection.
 */
export function assembleSelectiveAiContext(input: {
  projectId: string;
  query: string;
  targetFiles?: string[];
  includeGit?: boolean;
  includeKnowledgeGraph?: boolean;
  maxFiles?: number;
  maxCharsPerFile?: number;
  maxTotalChars?: number;
}): AssembledAiContext {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const maxFiles = Math.max(1, Math.min(10, input.maxFiles ?? 5));
  const maxCharsPerFile = Math.max(400, Math.min(8000, input.maxCharsPerFile ?? 3200));
  const maxTotalChars = Math.max(3000, Math.min(48000, input.maxTotalChars ?? 22000));

  const overview = analyzeProjectContext(project.id);
  const memoryResult = retrieveRelevantMemories(project.id, {
    query: input.query,
    relatedFiles: input.targetFiles,
    maxItems: 10,
    maxChars: 4200,
  });

  // Knowledge Graph retrieval
  let knowledgeSummary = '';
  if (input.includeKnowledgeGraph !== false) {
    try {
      const kg = queryRelatedKnowledge(project.id, {
        query: input.query || input.targetFiles?.[0] || '',
        limit: 20,
      });
      if (kg.nodes.length > 0) {
        const groupedLines: string[] = [];
        if (kg.grouped.decisions.length) {
          groupedLines.push(
            `Decisions: ${kg.grouped.decisions.slice(0, 4).map((n) => n.label).join('; ')}`,
          );
        }
        if (kg.grouped.bugs.length) {
          groupedLines.push(`Known Bugs: ${kg.grouped.bugs.slice(0, 4).map((n) => n.label).join('; ')}`);
        }
        if (kg.grouped.features.length) {
          groupedLines.push(
            `Features: ${kg.grouped.features.slice(0, 4).map((n) => n.label).join('; ')}`,
          );
        }
        if (kg.grouped.files.length) {
          groupedLines.push(
            `Related Files: ${kg.grouped.files.slice(0, 6).map((n) => n.label).join(', ')}`,
          );
        }
        knowledgeSummary = groupedLines.join('\n');
      }
    } catch {
      // ignore KG optional lookup error
    }
  }

  // Git context
  let gitSummary = '';
  if (input.includeGit !== false) {
    try {
      const git = getLocalGitStatus(project.rootPath, project.id);
      if (git.isGitRepo) {
        const changed = (git.changedFiles || []).slice(0, 10).map((c) => `${c.status} ${c.path}`);
        gitSummary = [
          `Branch: ${git.branch || 'HEAD'} (ahead ${git.ahead ?? 0}, behind ${git.behind ?? 0})`,
          changed.length ? `Working Tree Changes: ${changed.join(', ')}` : 'Working Tree: clean',
          git.commits[0] ? `Latest Commit: ${git.commits[0].hash} ${git.commits[0].message}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
    } catch {
      // ignore git optional error
    }
  }

  // Select candidate workspace files without dumping huge or secret files
  const candidatePool = new Set<string>();
  const scopeCheck = assertAiFileScopeSafe(project.rootPath, input.targetFiles || []);
  for (const p of scopeCheck.allowedPaths) {
    candidatePool.add(p);
  }
  for (const m of memoryResult.matches) {
    for (const f of m.memory.relatedFiles) {
      if (!isSensitiveSecretFile(f)) candidatePool.add(f);
    }
  }

  // Filename heuristic search from query tokens
  const tokens = input.query
    .split(/[^a-zA-Z0-9_.-]+/)
    .filter((t) => t.length >= 3)
    .slice(0, 4);
  for (const tok of tokens) {
    for (const hit of searchIndexedFilenames(project.rootPath, tok, { maxResults: 3 })) {
      if (!hit.excludedFromAi && !isSensitiveSecretFile(hit.path)) {
        candidatePool.add(hit.path);
      }
    }
  }

  // Fallback to top entry points if nothing matched
  if (candidatePool.size === 0) {
    for (const ep of overview.entryPoints.slice(0, 3)) {
      if (!isSensitiveSecretFile(ep)) candidatePool.add(ep);
    }
    for (const imp of overview.importantFiles.slice(0, 3)) {
      if (!isSensitiveSecretFile(imp.path)) candidatePool.add(imp.path);
    }
  }

  const promptInjectionWarnings: string[] = [];
  const fileExcerpts: AssembledAiContext['fileExcerpts'] = [];
  const fileBlocks: string[] = [];
  let remainingChars = maxTotalChars - overview.summaryText.length - memoryResult.formattedBlock.length - 1200;

  for (const rel of Array.from(candidatePool).slice(0, maxFiles)) {
    if (remainingChars < 300) break;
    if (isSensitiveSecretFile(rel)) continue;
    try {
      const read = readWorkspaceFile(project.rootPath, rel);
      const sliceLimit = Math.min(maxCharsPerFile, remainingChars);
      let excerpt = read.content;
      if (excerpt.length > sliceLimit) {
        const headSize = Math.floor(sliceLimit * 0.72);
        const tailSize = Math.max(0, sliceLimit - headSize - 80);
        excerpt =
          excerpt.slice(0, headSize) +
          `\n/* ... truncated (${read.content.length - sliceLimit} chars omitted) ... */\n` +
          (tailSize > 0 ? excerpt.slice(-tailSize) : '');
      }
      const wrapped = wrapUntrustedContent(`workspace-file:${read.path}`, excerpt, sliceLimit + 100);
      if (wrapped.injectionCheck.flagged) {
        promptInjectionWarnings.push(
          `Prompt injection signature detected in ${read.path}: ${wrapped.injectionCheck.matches
            .map((m) => m.category)
            .join(', ')}`,
        );
      }
      fileBlocks.push(`### File: ${read.path}\n${wrapped.wrappedText}`);
      const bytesSent = Buffer.byteLength(excerpt, 'utf8');
      fileExcerpts.push({
        path: read.path,
        bytesSent,
        promptInjectionFlagged: wrapped.injectionCheck.flagged,
      });
      remainingChars -= excerpt.length;
    } catch {
      // Skip binary/missing/unreadable files
    }
  }

  const assembledPrompt = [
    `=== WORKSPACE OVERVIEW ===\n${overview.summaryText}`,
    memoryResult.formattedBlock
      ? `=== STRUCTURED PROJECT MEMORY ===\n${redactSecrets(memoryResult.formattedBlock)}`
      : '',
    knowledgeSummary ? `=== KNOWLEDGE GRAPH RELATIONS ===\n${knowledgeSummary}` : '',
    gitSummary ? `=== GIT STATUS ===\n${gitSummary}` : '',
    fileBlocks.length > 0 ? `=== RELEVANT WORKSPACE FILES ===\n${fileBlocks.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxTotalChars);

  return {
    projectId: project.id,
    projectName: project.name,
    overviewText: overview.summaryText,
    memoryContext: memoryResult.formattedBlock,
    knowledgeSummary,
    gitSummary,
    fileExcerpts,
    excludedSecretFilesCount: overview.excludedSecretFilesCount,
    promptInjectionWarnings,
    assembledPrompt,
    estimatedTokens: Math.ceil(Buffer.byteLength(assembledPrompt, 'utf8') / 4),
  };
}
