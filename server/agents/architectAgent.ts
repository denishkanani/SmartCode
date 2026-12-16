import { analyzeCodebaseIntelligence } from '../ai/codebaseIntelligence.ts';
import { assembleSelectiveAiContext } from '../ai/contextManager.ts';
import { decomposeRequirementIntoTasks } from '../ai/taskPlanner.ts';
import { getProjectById, logActivity } from '../db.ts';
import { retrieveRelevantMemories } from '../memoryEngine.ts';
import { redactSecrets } from '../security.ts';
import { detectProjectVerificationWorkflows } from '../testAutomation.ts';
import type {
  ArchitecturalProblem,
  CodebaseIntelligenceReport,
  DuplicateCodeCluster,
  TaskRecord,
} from '../../src/types/smartcode.ts';

export interface ArchitectAnalysisResult {
  projectId: string;
  userRequest: string;
  architectureSummary: string;
  frameworks: string[];
  entryPoints: string[];
  affectedFiles: string[];
  inconsistencies: ArchitecturalProblem[];
  duplicateBlocks: DuplicateCodeCluster[];
  circularDependencies: string[][];
  implementationPlan: Array<{
    order: number;
    title: string;
    description: string;
    targetFiles: string[];
    agentHint: 'architect' | 'developer' | 'security_auditor' | 'code_reviewer' | 'tester';
  }>;
  recommendedVerificationCommand: string | null;
  memoryHints: string[];
  createdTasks?: { parentTask: TaskRecord; subtasks: TaskRecord[] };
  intelligence: CodebaseIntelligenceReport;
}

/**
 * Local-First AI Architect Agent (Strictly Read-Only unless createTasks is requested).
 * Inspects codebase structure, dependencies, duplicates, DB relations, Knowledge Graph,
 * and Project Memory to produce an actionable, secret-free implementation blueprint.
 */
export async function runArchitectAgent(input: {
  projectId: string;
  userRequest: string;
  targetFiles?: string[];
  createTasks?: boolean;
  syncKnowledgeGraph?: boolean;
}): Promise<ArchitectAnalysisResult> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const request = redactSecrets((input.userRequest || 'Analyze project architecture').trim());
  const intel = analyzeCodebaseIntelligence(project.id, {
    forceRefresh: true,
    syncKnowledgeGraph: input.syncKnowledgeGraph !== false,
  });

  const context = assembleSelectiveAiContext({
    projectId: project.id,
    query: request,
    targetFiles: input.targetFiles,
    maxFiles: 8,
  });

  const memories = retrieveRelevantMemories(project.id, {
    query: request,
    relatedFiles: input.targetFiles,
    maxItems: 6,
  });

  const requestTokens = request
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 3);

  const matchedByTokens = intel.symbols
    .filter((sym) =>
      requestTokens.some(
        (tok) => sym.name.toLowerCase().includes(tok) || sym.filePath.toLowerCase().includes(tok),
      ),
    )
    .map((s) => s.filePath);

  const affectedFiles = Array.from(
    new Set([
      ...(input.targetFiles || []),
      ...context.fileExcerpts.map((f) => f.path),
      ...matchedByTokens,
      ...intel.entryPoints,
    ]),
  ).slice(0, 12);

  const workflows = detectProjectVerificationWorkflows(project.id);
  const testWf = workflows.find((w) => w.category === 'test') || workflows[0] || null;

  const implementationPlan: ArchitectAnalysisResult['implementationPlan'] = [
    {
      order: 1,
      title: 'Inspect architecture boundaries & impacted dependencies',
      description: `Review ${affectedFiles.length} affected file(s), ${intel.databaseModels.length} data model(s), and ${intel.apiRoutes.length} API route(s) related to: ${request.slice(0, 160)}.`,
      targetFiles: affectedFiles.slice(0, 5),
      agentHint: 'architect',
    },
    {
      order: 2,
      title: 'Stage bounded implementation or import ChatGPT Free patch',
      description:
        'Generate deterministic starter changes or export a secret-free prompt to ChatGPT Free, validate paths inside the workspace sandbox, and stage diffs for human inspection.',
      targetFiles: affectedFiles.slice(0, 5),
      agentHint: 'developer',
    },
    {
      order: 3,
      title: 'Run static security audit & read-only code review',
      description:
        'Verify staged/workspace changes contain no exposed credentials, unsafe sinks, SQL/command injection patterns, or maintainability regressions.',
      targetFiles: affectedFiles.slice(0, 5),
      agentHint: 'security_auditor',
    },
    {
      order: 4,
      title: 'Execute approved verification suite after explicit approval',
      description: testWf
        ? `Run "${testWf.command}" via Phase 7 verification workflow after staged changes are reviewed.`
        : 'Discover or add unit/integration tests and execute approved verification before marking work verified.',
      targetFiles: affectedFiles.slice(0, 4),
      agentHint: 'tester',
    },
  ];

  let createdTasks: ArchitectAnalysisResult['createdTasks'];
  if (input.createTasks) {
    const decomposed = await decomposeRequirementIntoTasks({
      projectId: project.id,
      requirement: request,
    });
    createdTasks = {
      parentTask: decomposed.parentTask,
      subtasks: decomposed.subtasks,
    };
  }

  logActivity(
    project.id,
    'multi_agent',
    `AI Architect Agent analyzed ${intel.filesAnalyzed} files (${intel.architecturalProblems.length} architectural finding(s), ${affectedFiles.length} affected files).`,
    'info',
  );

  return {
    projectId: project.id,
    userRequest: request,
    architectureSummary: intel.architectureSummary,
    frameworks: intel.frameworks,
    entryPoints: intel.entryPoints,
    affectedFiles,
    inconsistencies: intel.architecturalProblems,
    duplicateBlocks: intel.duplicateBlocks || [],
    circularDependencies: intel.circularDependencies,
    implementationPlan,
    recommendedVerificationCommand: testWf ? testWf.command : null,
    memoryHints: memories.matches.map((m) => `${m.memory.category}: ${m.memory.title}`).slice(0, 6),
    createdTasks,
    intelligence: intel,
  };
}
