import {
  assertAutomationDefinitionBelongsToProject,
  assertAutomationRunBelongsToProject,
  createAutomationWorkflowRunRecord,
  getProjectById,
  listAutomationWorkflowDefinitions,
  logActivity,
  newId,
  nowIso,
  updateAutomationWorkflowRunRecord,
  upsertAutomationWorkflowDefinition,
} from '../db.ts';
import { runSecurityAuditorAgent } from '../agents/securityAuditorAgent.ts';
import { detectProjectVerificationWorkflows, runVerificationWorkflow } from '../testAutomation.ts';
import type {
  AllowlistedAutomationStepType,
  AutomationStepDefinition,
  AutomationStepRunRecord,
  AutomationWorkflowDefinitionRecord,
  AutomationWorkflowRunRecord,
} from '../../src/types/smartcode.ts';
import { runDependencyAnalysis } from './dependencyAnalyzer.ts';
import { generateProjectDocumentation } from './documentationGenerator.ts';
import { runErrorCorrelation } from './errorCorrelation.ts';
import { syncProjectMemoryIntelligence } from './memoryIntelligence.ts';
import { runPerformanceAnalysis } from './performanceAnalyzer.ts';
import { computeProjectHealthSnapshot } from './projectHealth.ts';
import { runProjectMappingEngine } from './projectMapper.ts';
import { proposeRefactoring } from './refactoringEngine.ts';
import { runRegressionAnalysis } from './regressionAnalyzer.ts';

export const ALLOWLISTED_AUTOMATION_STEPS: readonly AllowlistedAutomationStepType[] = [
  'map_project',
  'analyze_dependencies',
  'detect_regressions',
  'analyze_performance',
  'security_audit',
  'correlate_errors',
  'propose_dead_code_cleanup',
  'generate_docs_preview',
  'run_approved_verification',
  'compute_health_snapshot',
  'sync_memory_and_graph',
] as const;

const ALLOWLIST_SET = new Set<string>(ALLOWLISTED_AUTOMATION_STEPS);

export function ensureBuiltInAutomationWorkflows(projectId: string): AutomationWorkflowDefinitionRecord[] {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const builtIns: Array<{
    key: string;
    name: string;
    description: string;
    steps: AutomationStepDefinition[];
  }> = [
    {
      key: 'before_commit',
      name: 'Before Commit',
      description: 'Maps workspace changes, checks regressions & security hygiene, runs approved verification tests, and refreshes project health.',
      steps: [
        { id: 'bc_1', stepType: 'map_project', title: 'Map Workspace Structure' },
        { id: 'bc_2', stepType: 'detect_regressions', title: 'Inspect Git Diff Regressions' },
        { id: 'bc_3', stepType: 'security_audit', title: 'Run Local Security Audit' },
        { id: 'bc_4', stepType: 'run_approved_verification', title: 'Run Test & Typecheck Suite', requiresApproval: true },
        { id: 'bc_5', stepType: 'compute_health_snapshot', title: 'Compute Health Snapshot' },
      ],
    },
    {
      key: 'new_feature_prep',
      name: 'New Feature Preparation',
      description: 'Maps codebase modules, checks dependencies, syncs Project Memory & Knowledge Graph, and refreshes verified doc preview.',
      steps: [
        { id: 'nf_1', stepType: 'map_project', title: 'Map Project Modules' },
        { id: 'nf_2', stepType: 'analyze_dependencies', title: 'Analyze Dependencies' },
        { id: 'nf_3', stepType: 'sync_memory_and_graph', title: 'Sync Memory & Knowledge Graph' },
        { id: 'nf_4', stepType: 'generate_docs_preview', title: 'Generate Architecture & API Docs Preview' },
      ],
    },
    {
      key: 'bug_investigation',
      name: 'Bug Investigation',
      description: 'Correlates repeated terminal/debug errors with Git commits, inspects regressions, and refreshes Memory & Knowledge Graph.',
      steps: [
        { id: 'bi_1', stepType: 'correlate_errors', title: 'Correlate Errors & Git Commits' },
        { id: 'bi_2', stepType: 'detect_regressions', title: 'Check Breaking Change Risks' },
        { id: 'bi_3', stepType: 'map_project', title: 'Refresh Codebase Map' },
        { id: 'bi_4', stepType: 'sync_memory_and_graph', title: 'Sync Memory & Knowledge Graph' },
      ],
    },
    {
      key: 'project_health_check',
      name: 'Project Health Check',
      description: 'Executes full local engineering audit (map, dependencies, performance, security, error correlation, and health scorecard).',
      steps: [
        { id: 'ph_1', stepType: 'map_project', title: 'Map Workspace & Orphaned Files' },
        { id: 'ph_2', stepType: 'analyze_dependencies', title: 'Inspect Dependencies' },
        { id: 'ph_3', stepType: 'analyze_performance', title: 'Analyze Performance & Complexity' },
        { id: 'ph_4', stepType: 'security_audit', title: 'Run Local Security Audit' },
        { id: 'ph_5', stepType: 'correlate_errors', title: 'Correlate Error Clusters' },
        { id: 'ph_6', stepType: 'compute_health_snapshot', title: 'Compute Health Dashboard Snapshot' },
      ],
    },
  ];

  for (const def of builtIns) {
    upsertAutomationWorkflowDefinition({
      projectId,
      key: def.key,
      name: def.name,
      description: def.description,
      isBuiltIn: true,
      steps: def.steps,
    });
  }

  return listAutomationWorkflowDefinitions(projectId);
}

export function createCustomAutomationWorkflow(input: {
  projectId: string;
  name: string;
  description?: string;
  steps: Array<{ stepType: string; title?: string; requiresApproval?: boolean; params?: Record<string, unknown> }>;
}): AutomationWorkflowDefinitionRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found.');
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Workflow name is required.');
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new Error('At least one allowlisted automation step is required.');
  }
  if (input.steps.length > 12) {
    throw new Error('Custom workflows cannot exceed 12 steps.');
  }

  const sanitizedSteps: AutomationStepDefinition[] = input.steps.map((s, idx) => {
    const stepType = String(s.stepType || '').trim();
    if (!ALLOWLIST_SET.has(stepType)) {
      throw new Error(
        `Blocked non-allowlisted automation step "${stepType}". Custom workflows only permit safe local allowlisted operations.`,
      );
    }
    if (s.params && (typeof (s.params as Record<string, unknown>)['shellCommand'] === 'string' || typeof (s.params as Record<string, unknown>)['rawCommand'] === 'string')) {
      throw new Error('Arbitrary shell commands are prohibited in automation workflow definitions.');
    }
    const typed = stepType as AllowlistedAutomationStepType;
    return {
      id: `cstep_${idx + 1}`,
      stepType: typed,
      title: String(s.title || typed.replace(/_/g, ' ')).slice(0, 120),
      requiresApproval: typed === 'run_approved_verification' ? true : Boolean(s.requiresApproval),
      params: s.params,
    };
  });

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

  return upsertAutomationWorkflowDefinition({
    projectId: project.id,
    key: `custom_${slug || 'workflow'}_${newId('k').slice(2, 6)}`,
    name,
    description: String(input.description || 'User-defined allowlisted local automation workflow.'),
    isBuiltIn: false,
    steps: sanitizedSteps,
  });
}

async function executeAllowlistedStep(
  projectId: string,
  step: AutomationStepRunRecord,
  options: { approvedCommandExecution?: boolean; verificationCommand?: string },
): Promise<{ summary: string; reportRefId: string | null }> {
  switch (step.stepType) {
    case 'map_project': {
      const rep = await runProjectMappingEngine({ projectId, persist: true });
      return {
        summary: `Mapped ${rep.incrementalMeta.analyzedCodeFiles} code file(s), ${rep.orphanedFiles.length} orphaned file(s), ${rep.circularDependencies.length} circular cycle(s).`,
        reportRefId: rep.id,
      };
    }
    case 'analyze_dependencies': {
      const rep = await runDependencyAnalysis({ projectId, persist: true });
      return {
        summary: rep.summary,
        reportRefId: rep.id,
      };
    }
    case 'detect_regressions': {
      const rep = await runRegressionAnalysis({ projectId, persist: true });
      return {
        summary: rep.summary,
        reportRefId: rep.id,
      };
    }
    case 'analyze_performance': {
      const rep = runPerformanceAnalysis({ projectId, persist: true });
      return {
        summary: rep.summary,
        reportRefId: rep.id,
      };
    }
    case 'security_audit': {
      const rep = runSecurityAuditorAgent({ projectId, forceRefresh: true });
      return {
        summary: `Security audit score ${rep.score}/100 across ${rep.filesScanned} file(s).`,
        reportRefId: rep.id,
      };
    }
    case 'correlate_errors': {
      const rep = runErrorCorrelation({ projectId, syncGraph: true });
      return {
        summary: rep.summary,
        reportRefId: null,
      };
    }
    case 'propose_dead_code_cleanup': {
      try {
        const prop = await proposeRefactoring({
          projectId,
          kind: 'remove_dead_code',
          description: 'Proposed via workflow automation (staged for user review).',
        });
        return {
          summary: `Staged dead-code cleanup proposal "${prop.title}" (${prop.affectedFileCount} file(s), awaiting approval).`,
          reportRefId: prop.id,
        };
      } catch (err) {
        return {
          summary: err instanceof Error ? err.message : 'No dead code candidates found.',
          reportRefId: null,
        };
      }
    }
    case 'generate_docs_preview': {
      const doc = await generateProjectDocumentation({ projectId, stageChange: false });
      return {
        summary: `Generated ${doc.sections.length} verified documentation section(s) for preview (not written to disk).`,
        reportRefId: doc.id,
      };
    }
    case 'run_approved_verification': {
      if (!options.approvedCommandExecution) {
        throw new Error('Verification step requires explicit command execution approval.');
      }
      const workflows = detectProjectVerificationWorkflows(projectId);
      const chosen =
        workflows.find((w) => w.category === 'test') ||
        workflows.find((w) => w.category === 'typecheck') ||
        workflows[0];
      const cmd = options.verificationCommand?.trim() || chosen?.command;
      if (!cmd) {
        return {
          summary: 'No runnable local verification workflow detected in workspace.',
          reportRefId: null,
        };
      }
      const res = await runVerificationWorkflow(projectId, { command: cmd, approved: true });
      if (!res.passed) {
        throw new Error(`Verification command "${cmd}" failed (exit ${res.exitCode ?? 'null'}).`);
      }
      return {
        summary: `Verification passed: "${cmd}" (exit 0 in ${res.durationMs}ms).`,
        reportRefId: res.log.id,
      };
    }
    case 'compute_health_snapshot': {
      const snap = await computeProjectHealthSnapshot({ projectId, persist: true });
      return {
        summary: snap.summary,
        reportRefId: snap.id,
      };
    }
    case 'sync_memory_and_graph': {
      const syncRes = syncProjectMemoryIntelligence(projectId);
      return {
        summary: `Memory synced (${syncRes.createdCount} created, ${syncRes.updatedCount} updated, ${syncRes.deduplicatedCount} deduplicated); KG ${syncRes.knowledgeGraphSynced.nodeCount} nodes.`,
        reportRefId: null,
      };
    }
  }
}

export async function startAutomationWorkflowRun(options: {
  projectId: string;
  definitionId: string;
  autoAdvance?: boolean;
  approvedCommandExecution?: boolean;
  verificationCommand?: string;
}): Promise<AutomationWorkflowRunRecord> {
  ensureBuiltInAutomationWorkflows(options.projectId);
  const def = assertAutomationDefinitionBelongsToProject(options.definitionId, options.projectId);

  const steps: AutomationStepRunRecord[] = def.steps.map((s, idx) => ({
    id: newId('astep'),
    stepOrder: idx + 1,
    stepType: s.stepType,
    title: s.title,
    status: 'pending',
    outputSummary: '',
    reportRefId: null,
    requiresApproval: Boolean(s.requiresApproval || s.stepType === 'run_approved_verification'),
    startedAt: null,
    finishedAt: null,
  }));

  const run = createAutomationWorkflowRunRecord({
    projectId: options.projectId,
    definitionId: def.id,
    workflowName: def.name,
    steps,
  });

  if (options.autoAdvance !== false) {
    return advanceAutomationWorkflowRun({
      projectId: options.projectId,
      runId: run.id,
      approvedCommandExecution: options.approvedCommandExecution,
      verificationCommand: options.verificationCommand,
    });
  }

  return run;
}

export async function advanceAutomationWorkflowRun(options: {
  projectId: string;
  runId: string;
  approveStep?: boolean;
  skipApprovalStep?: boolean;
  approvedCommandExecution?: boolean;
  verificationCommand?: string;
}): Promise<AutomationWorkflowRunRecord> {
  let run = assertAutomationRunBelongsToProject(options.runId, options.projectId);
  if (run.status === 'completed' || run.status === 'cancelled') {
    return run;
  }

  run = updateAutomationWorkflowRunRecord(run.id, { status: 'running' });
  const steps = [...run.steps];

  for (let idx = run.currentStepIndex; idx < steps.length; idx++) {
    // Re-check DB status for mid-run cancellation
    const latest = assertAutomationRunBelongsToProject(run.id, options.projectId);
    if (latest.status === 'cancelled') {
      return latest;
    }

    const step = steps[idx]!;
    if (step.status === 'completed' || step.status === 'skipped') {
      continue;
    }

    if (step.requiresApproval && !options.approveStep) {
      if (options.skipApprovalStep) {
        steps[idx] = {
          ...step,
          status: 'skipped',
          outputSummary: 'Approval step skipped by user.',
          finishedAt: nowIso(),
        };
        updateAutomationWorkflowRunRecord(run.id, {
          currentStepIndex: idx + 1,
          steps,
          summary: `Skipped approval step "${step.title}".`,
        });
        continue;
      }

      steps[idx] = {
        ...step,
        status: 'waiting_for_approval',
        outputSummary: 'Paused waiting for explicit user approval before continuing.',
      };
      return updateAutomationWorkflowRunRecord(run.id, {
        status: 'waiting_for_approval',
        currentStepIndex: idx,
        steps,
        summary: `Paused at step "${step.title}" awaiting user approval.`,
      });
    }

    const startedAt = nowIso();
    steps[idx] = { ...step, status: 'in_progress', startedAt };
    updateAutomationWorkflowRunRecord(run.id, {
      status: 'running',
      currentStepIndex: idx,
      steps,
    });

    try {
      const outcome = await executeAllowlistedStep(options.projectId, steps[idx]!, {
        approvedCommandExecution: options.approvedCommandExecution ?? options.approveStep,
        verificationCommand: options.verificationCommand,
      });
      steps[idx] = {
        ...steps[idx]!,
        status: 'completed',
        outputSummary: outcome.summary,
        reportRefId: outcome.reportRefId,
        finishedAt: nowIso(),
      };
      updateAutomationWorkflowRunRecord(run.id, {
        currentStepIndex: idx + 1,
        steps,
        summary: outcome.summary,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Automation step failed';
      steps[idx] = {
        ...steps[idx]!,
        status: 'failed',
        outputSummary: msg,
        finishedAt: nowIso(),
      };
      const failedRun = updateAutomationWorkflowRunRecord(run.id, {
        status: 'failed',
        currentStepIndex: idx,
        steps,
        summary: `Workflow failed at step "${step.title}": ${msg}`,
        finishedAt: nowIso(),
      });
      logActivity(options.projectId, 'automation', failedRun.summary, 'warning');
      return failedRun;
    }
  }

  const completed = updateAutomationWorkflowRunRecord(run.id, {
    status: 'completed',
    currentStepIndex: steps.length,
    steps,
    summary: `Completed workflow "${run.workflowName}" (${steps.filter((s) => s.status === 'completed').length}/${steps.length} steps executed).`,
    finishedAt: nowIso(),
  });
  logActivity(options.projectId, 'automation', completed.summary, 'success');
  return completed;
}

export function cancelAutomationWorkflowRun(projectId: string, runId: string): AutomationWorkflowRunRecord {
  const run = assertAutomationRunBelongsToProject(runId, projectId);
  if (run.status === 'completed' || run.status === 'cancelled') return run;
  const ts = nowIso();
  const nextSteps = run.steps.map((s) =>
    s.status === 'pending' || s.status === 'in_progress' || s.status === 'waiting_for_approval'
      ? { ...s, status: 'cancelled' as const, finishedAt: ts }
      : s,
  );
  return updateAutomationWorkflowRunRecord(run.id, {
    status: 'cancelled',
    steps: nextSteps,
    summary: `Workflow "${run.workflowName}" cancelled by user.`,
    finishedAt: ts,
  });
}

export function recoverAutomationWorkflowRun(projectId: string, runId: string): AutomationWorkflowRunRecord {
  const run = assertAutomationRunBelongsToProject(runId, projectId);
  if (run.status !== 'interrupted' && run.status !== 'failed') {
    return run;
  }
  const nextSteps = run.steps.map((s) =>
    s.status === 'interrupted' || s.status === 'failed'
      ? { ...s, status: 'pending' as const, finishedAt: null }
      : s,
  );
  const firstPendingIdx = nextSteps.findIndex((s) => s.status === 'pending');
  return updateAutomationWorkflowRunRecord(run.id, {
    status: 'pending',
    currentStepIndex: firstPendingIdx >= 0 ? firstPendingIdx : 0,
    steps: nextSteps,
    summary: `Recovered "${run.workflowName}" from interrupted/failed checkpoint; ready to resume.`,
    finishedAt: null,
  });
}
