import {
  assertTaskBelongsToProject,
  createTask,
  getExecutionPolicy,
  getProjectById,
  listTasks,
  logActivity,
  updateTask,
} from '../db.ts';
import { analyzeProjectContext } from '../contextEngine.ts';
import { syncProjectKnowledgeGraph } from '../knowledgeGraph.ts';
import { createMemoryEntry, retrieveRelevantMemories } from '../memoryEngine.ts';
import { redactSecrets } from '../security.ts';
import { wrapUntrustedContent } from './aiSecurity.ts';
import { invokeOrchestratedAi } from './orchestrator.ts';
import type { AiProviderId, TaskRecord } from '../../src/types/smartcode.ts';

function computeBlockedReason(
  dependsOnTaskIds: string[],
  taskById: Map<string, TaskRecord>,
): string | null {
  if (!dependsOnTaskIds || dependsOnTaskIds.length === 0) return null;
  const incomplete: string[] = [];
  for (const depId of dependsOnTaskIds) {
    const dep = taskById.get(depId);
    if (!dep) continue;
    if (dep.status !== 'completed') {
      incomplete.push(`"${dep.title}" (${dep.status})`);
    }
  }
  if (incomplete.length === 0) return null;
  return `Waiting on prerequisite task(s): ${incomplete.join(', ')}`;
}

function splitRequirementDeterministic(
  requirement: string,
  candidateFiles: string[],
): Array<{
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high';
  filesTouched: string[];
}> {
  const clean = requirement.trim();
  const clauses = clean
    .split(/(?:\r?\n|;|(?:\s+(?:and then|then)\s+)|(?:\.\s+))/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 6)
    .slice(0, 6);

  if (clauses.length >= 2) {
    return clauses.map((clause, idx) => ({
      title: clause.slice(0, 120),
      description: `Subtask ${idx + 1} decomposed from requirement: ${clause}`,
      priority: idx === 0 ? 'high' : 'medium',
      filesTouched: candidateFiles.slice(0, 3),
    }));
  }

  return [
    {
      title: `Analyze architecture & prepare scope: ${clean.slice(0, 72)}`,
      description: `Inspect existing workspace modules, types, and Project Memory relevant to "${clean}".`,
      priority: 'high',
      filesTouched: candidateFiles.slice(0, 3),
    },
    {
      title: `Implement core changes: ${clean.slice(0, 78)}`,
      description: `Build modular implementation for: ${clean}`,
      priority: 'high',
      filesTouched: candidateFiles.slice(0, 4),
    },
    {
      title: `Add tests & run verification for: ${clean.slice(0, 72)}`,
      description: `Write regression/unit tests and verify with approved workspace test commands.`,
      priority: 'medium',
      filesTouched: candidateFiles.slice(0, 2),
    },
  ];
}

/**
 * Converts a natural-language requirement into a parent feature task + ordered dependent
 * subtasks in SQLite, links with Project Memory, and synchronizes Knowledge Graph relations.
 */
export async function decomposeRequirementIntoTasks(input: {
  projectId: string;
  sessionId?: string | null;
  requirement: string;
  planId?: string | null;
  preferredProvider?: AiProviderId;
  mockExecutor?: Parameters<typeof invokeOrchestratedAi>[0]['mockExecutor'];
}): Promise<{
  parentTask: TaskRecord;
  subtasks: TaskRecord[];
  blockedCount: number;
  aiUsed: boolean;
}> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const requirement = input.requirement.trim();
  if (!requirement) throw new Error('Requirement cannot be empty.');

  const overview = analyzeProjectContext(project.id);
  const memories = retrieveRelevantMemories(project.id, { query: requirement, maxItems: 6 });
  const candidateFiles = Array.from(
    new Set([
      ...overview.importantFiles.map((f) => f.path),
      ...memories.matches.flatMap((m) => m.memory.relatedFiles),
    ]),
  ).slice(0, 8);

  let plannedItems = splitRequirementDeterministic(requirement, candidateFiles);
  let aiUsed = false;

  const policy = getExecutionPolicy();
  if ((policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) || input.mockExecutor) {
    try {
      const wrappedReq = wrapUntrustedContent('user-requirement', requirement, 3000).wrappedText;
      const resp = await invokeOrchestratedAi({
        projectId: project.id,
        sessionId: input.sessionId ?? null,
        workspaceRoot: project.rootPath,
        taskKind: 'planning',
        complexity: 'standard',
        preferredProvider: input.preferredProvider,
        systemPrompt:
          'You decompose software requirements into 2-6 ordered engineering subtasks. Output strictly valid JSON: {"subtasks": [{"title": string, "description": string, "priority": "low"|"medium"|"high", "filesTouched": string[]}]}.',
        prompt: `Project: ${project.name} (${overview.frameworks.join(', ') || 'General'})\nCandidate files: ${candidateFiles.join(', ')}\nExisting memory hints:\n${memories.formattedBlock.slice(0, 1400)}\n\nRequirement:\n${wrappedReq}`,
        mockExecutor: input.mockExecutor,
        timeoutMs: 25_000,
      });

      const match = resp.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { subtasks?: Array<Record<string, unknown>> };
        if (Array.isArray(parsed.subtasks) && parsed.subtasks.length > 0) {
          plannedItems = parsed.subtasks.slice(0, 6).map((item) => ({
            title: redactSecrets(String(item['title'] || 'Subtask')).slice(0, 140),
            description: redactSecrets(String(item['description'] || '')).slice(0, 600),
            priority: (item['priority'] === 'high' || item['priority'] === 'low'
              ? item['priority']
              : 'medium') as 'low' | 'medium' | 'high',
            filesTouched: Array.isArray(item['filesTouched'])
              ? item['filesTouched'].map((f) => String(f)).slice(0, 6)
              : candidateFiles.slice(0, 3),
          }));
          aiUsed = true;
        }
      }
    } catch {
      // Fall back cleanly to deterministic decomposition if AI unavailable
    }
  }

  const parentTask = createTask({
    projectId: project.id,
    sessionId: input.sessionId ?? null,
    title: redactSecrets(requirement.slice(0, 130)),
    description: `Epic task decomposed into ${plannedItems.length} dependent subtask(s).`,
    status: 'pending',
    priority: 'high',
    filesTouched: candidateFiles.slice(0, 6),
    planId: input.planId ?? null,
  });

  const subtasks: TaskRecord[] = [];
  let prevTask: TaskRecord | null = null;
  for (let i = 0; i < plannedItems.length; i++) {
    const item = plannedItems[i]!;
    const deps = prevTask ? [prevTask.id] : [];
    const blockedReason = prevTask
      ? `Waiting on prerequisite task(s): "${prevTask.title}" (${prevTask.status})`
      : null;

    const created = createTask({
      projectId: project.id,
      sessionId: input.sessionId ?? null,
      title: item.title,
      description: item.description,
      status: 'pending',
      priority: item.priority,
      filesTouched: item.filesTouched,
      parentTaskId: parentTask.id,
      dependsOnTaskIds: deps,
      blockedReason,
      planId: input.planId ?? null,
    });
    subtasks.push(created);
    prevTask = created;
  }

  // Link parent requirement into structured memory + knowledge graph
  try {
    createMemoryEntry({
      projectId: project.id,
      category: 'user_requirements',
      title: `Planned Requirement: ${parentTask.title.slice(0, 80)}`,
      content: [
        `Requirement: ${requirement}`,
        `Subtasks (${subtasks.length}):`,
        ...subtasks.map((s, idx) => `${idx + 1}. ${s.title}`),
      ].join('\n'),
      sourceReference: `task:${parentTask.id}`,
      importanceScore: 72,
      verificationStatus: 'user_requirement',
      relatedFiles: candidateFiles,
      relatedTaskIds: [parentTask.id, ...subtasks.map((s) => s.id)],
      changedBy: 'task_planner',
      changeReason: 'Recorded structured task decomposition',
    });
    syncProjectKnowledgeGraph(project.id);
  } catch {
    // non-fatal
  }

  logActivity(
    project.id,
    'tasks',
    `Decomposed requirement into parent task + ${subtasks.length} subtask(s) (aiUsed=${aiUsed})`,
    'info',
  );

  const blockedCount = subtasks.filter((s) => Boolean(s.blockedReason)).length;
  return { parentTask, subtasks, blockedCount, aiUsed };
}

/**
 * Updates dependency links for a task while rejecting cycles and automatically refreshing blockedReason.
 */
export function updateTaskDependencies(
  projectId: string,
  taskId: string,
  dependsOnTaskIds: string[],
): TaskRecord {
  assertTaskBelongsToProject(taskId, projectId);
  const allTasks = listTasks(projectId);
  const byId = new Map(allTasks.map((t) => [t.id, t]));

  const cleanDeps = Array.from(new Set(dependsOnTaskIds.map((d) => String(d).trim()).filter(Boolean)));
  for (const depId of cleanDeps) {
    if (depId === taskId) {
      throw new Error('A task cannot depend on itself.');
    }
    if (!byId.has(depId)) {
      throw new Error(`Dependency task "${depId}" does not belong to this project.`);
    }
  }

  // Cycle detection via BFS/DFS from cleanDeps
  const visited = new Set<string>();
  const stack = [...cleanDeps];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === taskId) {
      throw new Error('Circular task dependency detected.');
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = byId.get(cur);
    if (node) {
      for (const parentDep of node.dependsOnTaskIds || []) {
        stack.push(parentDep);
      }
    }
  }

  const blockedReason = computeBlockedReason(cleanDeps, byId);
  return updateTask(taskId, {
    dependsOnTaskIds: cleanDeps,
    blockedReason,
  });
}

/**
 * Refreshes blocked statuses across all tasks in a project and resumes an interrupted or
 * previously blocked task if its prerequisite dependencies are satisfied.
 */
export function resumeInterruptedTask(
  projectId: string,
  taskId: string,
): { task: TaskRecord; resumed: boolean; reason: string } {
  assertTaskBelongsToProject(taskId, projectId);
  const allTasks = listTasks(projectId);
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const target = byId.get(taskId);
  if (!target) throw new Error('Task not found.');

  const blockedReason = computeBlockedReason(target.dependsOnTaskIds || [], byId);
  if (blockedReason) {
    const updated = updateTask(taskId, { blockedReason });
    return {
      task: updated,
      resumed: false,
      reason: blockedReason,
    };
  }

  const nextStatus =
    target.status === 'completed' ? 'completed' : 'in_progress';
  const updated = updateTask(taskId, {
    status: nextStatus,
    blockedReason: null,
  });

  logActivity(
    projectId,
    'tasks',
    `Resumed task "${updated.title}" -> status "${updated.status}"`,
    'info',
  );

  return {
    task: updated,
    resumed: true,
    reason:
      target.status === 'completed'
        ? 'Task is already completed.'
        : 'All prerequisite dependencies are satisfied; task resumed cleanly.',
  };
}

/**
 * Re-evaluates blocked reasons across all tasks in a project (e.g. after a task completes).
 */
export function refreshProjectTaskBlockStates(projectId: string): TaskRecord[] {
  const tasks = listTasks(projectId);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const updated: TaskRecord[] = [];
  for (const t of tasks) {
    if (t.status === 'completed') {
      if (t.blockedReason) {
        updated.push(updateTask(t.id, { blockedReason: null }));
      } else {
        updated.push(t);
      }
      continue;
    }
    const nextBlocked = computeBlockedReason(t.dependsOnTaskIds || [], byId);
    if ((t.blockedReason || null) !== nextBlocked) {
      updated.push(updateTask(t.id, { blockedReason: nextBlocked }));
    } else {
      updated.push(t);
    }
  }
  return updated;
}
