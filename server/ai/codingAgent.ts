import {
  assertAiExecutionPlanBelongsToProject,
  createAiExecutionCheckpoint,
  createAiExecutionPlan,
  getExecutionPolicy,
  getProjectById,
  listAiExecutionCheckpoints,
  listStagedChanges,
  logActivity,
  updateAiExecutionPlan,
} from '../db.ts';
import {
  applyStagedChange,
  runAutonomousCodingTurn,
  type AgentPlanResult,
} from '../aiEngine.ts';
import { runVerificationWorkflow } from '../testAutomation.ts';
import { redactSecrets } from '../security.ts';
import { auditAiAction, detectPromptInjectionRisks } from './aiSecurity.ts';
import { analyzeCodebaseIntelligence } from './codebaseIntelligence.ts';
import { assembleSelectiveAiContext } from './contextManager.ts';
import { investigateDebuggingIncident } from './debuggingAgent.ts';
import { selectOptimalModel } from './orchestrator.ts';
import type {
  AiExecutionCheckpointRecord,
  AiExecutionPlanRecord,
  AiProviderId,
} from '../../src/types/smartcode.ts';

function buildDeterministicPlanSteps(
  userRequest: string,
  targetFiles: string[],
): {
  title: string;
  requirements: string[];
  steps: AiExecutionPlanRecord['steps'];
} {
  const clean = userRequest.trim();
  const title = clean.slice(0, 120) || 'Autonomous Coding Plan';
  const requirements = clean
    .split(/(?:\r?\n|;|(?:\.\s+))/)
    .map((r) => r.trim())
    .filter((r) => r.length >= 5)
    .slice(0, 6);
  if (requirements.length === 0) requirements.push(clean);

  const steps: AiExecutionPlanRecord['steps'] = [
    {
      id: 'step-1',
      order: 1,
      title: 'Analyze workspace structure, symbols, and Project Memory',
      description: 'Inspect dependencies, routes, and related source files via Codebase Intelligence.',
      targetFiles: targetFiles.slice(0, 4),
      status: 'completed',
    },
    {
      id: 'step-2',
      order: 2,
      title: 'Generate code changes and stage diffs for review',
      description: `Synthesize edits for: ${clean.slice(0, 180)}`,
      targetFiles: targetFiles.slice(0, 6),
      status: 'pending',
    },
    {
      id: 'step-3',
      order: 3,
      title: 'Apply approved edits with backup snapshot',
      description: 'Write approved staged changes to disk after user review and automatic snapshot.',
      targetFiles: targetFiles.slice(0, 6),
      status: 'pending',
    },
    {
      id: 'step-4',
      order: 4,
      title: 'Execute verification and diagnose any failures',
      description: 'Run approved Phase 7 verification workflow and perform bounded correction if needed.',
      targetFiles: [],
      status: 'pending',
    },
  ];

  return { title, requirements, steps };
}

/**
 * Step 1-4 of the Phase 9 AI Coding Agent:
 * Interprets the user's request, analyzes project context & architecture intelligence,
 * creates a persistent multi-step execution plan in SQLite, and records the initial checkpoint.
 */
export function createCodingExecutionPlan(input: {
  projectId: string;
  sessionId?: string | null;
  userRequest: string;
  selectedFiles?: string[];
  maxIterations?: number;
}): {
  plan: AiExecutionPlanRecord;
  checkpoint: AiExecutionCheckpointRecord;
  promptInjectionAlert: boolean;
} {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const userRequest = input.userRequest.trim();
  if (!userRequest) throw new Error('User request cannot be empty.');

  const injection = detectPromptInjectionRisks(userRequest);
  if (injection.flagged) {
    auditAiAction(
      project.id,
      'prompt_injection_alert',
      `Flagged potential prompt injection in coding agent request: ${injection.matches
        .map((m) => m.category)
        .join(', ')}`,
      'warning',
    );
  }

  const intel = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: false });
  const ctx = assembleSelectiveAiContext({
    projectId: project.id,
    query: userRequest,
    targetFiles: input.selectedFiles,
    maxFiles: 6,
  });

  const targetFiles = Array.from(
    new Set([
      ...(input.selectedFiles || []),
      ...ctx.fileExcerpts.map((f) => f.path),
      ...intel.entryPoints.slice(0, 2),
    ]),
  ).slice(0, 10);

  const built = buildDeterministicPlanSteps(userRequest, targetFiles);
  const maxIterations = Math.max(1, Math.min(5, Math.round(input.maxIterations ?? 3)));

  const plan = createAiExecutionPlan({
    projectId: project.id,
    sessionId: input.sessionId ?? project.activeSessionId ?? null,
    title: built.title,
    userRequest: redactSecrets(userRequest),
    requirements: built.requirements,
    steps: built.steps,
    targetFiles,
    status: 'planned',
    maxIterations,
  });

  const checkpoint = createAiExecutionCheckpoint({
    planId: plan.id,
    projectId: project.id,
    iteration: 0,
    phase: 'planned',
    summary: `Analyzed ${intel.filesAnalyzed} files (${intel.symbols.length} symbols, ${intel.apiRoutes.length} routes). Identified ${targetFiles.length} target file(s).`,
    stateSnapshot: {
      frameworks: intel.frameworks,
      architecturalProblems: intel.architecturalProblems.length,
      excludedSecretFiles: ctx.excludedSecretFilesCount,
    },
  });

  return { plan, checkpoint, promptInjectionAlert: injection.flagged };
}

/**
 * Executes a bounded Phase 9 Coding Agent plan:
 * - Enforces `maxIterations` (1..5, never infinite).
 * - Stages changes by default (`reviewRequired = true`) and pauses cleanly in `waiting_for_review`.
 * - Only applies & verifies if explicit approval is granted (`applyApprovedOnly: true`).
 * - Diagnoses verification failures via Phase 9 Debugging Agent and halts honestly if unresolved.
 */
export async function executeCodingPlan(input: {
  projectId: string;
  planId: string;
  sessionId?: string | null;
  provider?: AiProviderId;
  model?: string;
  applyApprovedChanges?: boolean;
  verify?: boolean;
  verificationCommand?: string;
  maxIterationsOverride?: number;
  plannerOverride?: (opts: {
    promptPayload: string;
    signal?: AbortSignal;
    onAiChunk?: (delta: string) => void;
  }) => Promise<AgentPlanResult>;
}): Promise<{
  plan: AiExecutionPlanRecord;
  checkpoints: AiExecutionCheckpointRecord[];
  finalReport: string;
}> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  let plan = assertAiExecutionPlanBelongsToProject(input.planId, project.id);

  const maxIterations = Math.max(
    1,
    Math.min(5, input.maxIterationsOverride ?? plan.maxIterations ?? 3),
  );
  if (plan.iterationCount >= maxIterations) {
    const report = `Bounded execution limit reached (${plan.iterationCount}/${maxIterations} iteration(s)). Review existing staged changes or checkpoints before continuing manually.`;
    plan = updateAiExecutionPlan(plan.id, {
      status: 'failed',
      finalReport: report,
    });
    createAiExecutionCheckpoint({
      planId: plan.id,
      projectId: project.id,
      iteration: plan.iterationCount,
      phase: 'iteration_limit_reached',
      summary: report,
    });
    return {
      plan,
      checkpoints: listAiExecutionCheckpoints(project.id, plan.id),
      finalReport: report,
    };
  }

  const sessionId = input.sessionId || plan.sessionId || project.activeSessionId;
  if (!sessionId) {
    throw new Error('Project has no active AI session for Coding Agent execution.');
  }

  const selection = selectOptimalModel({
    taskKind: 'coding',
    complexity: 'complex',
    preferredProvider: input.provider,
    preferredModel: input.model,
  });
  const provider = selection.selectedProvider;
  const model = input.model || selection.selectedModel;

  // Check if plan already has pending staged changes ready to apply when user explicitly approved
  const pendingStaged = listStagedChanges(project.id, 'pending').filter((s) =>
    plan.runId ? s.runId === plan.runId : true,
  );

  if (input.applyApprovedChanges && pendingStaged.length > 0) {
    const appliedPaths: string[] = [];
    for (const sc of pendingStaged) {
      const res = applyStagedChange(project.id, sc.id);
      appliedPaths.push(res.staged.path);
    }

    const updatedSteps = plan.steps.map((s) =>
      s.order === 3 ? { ...s, status: 'completed' as const } : s,
    );
    plan = updateAiExecutionPlan(plan.id, {
      steps: updatedSteps,
      status: input.verify ? 'running' : 'completed',
    });

    createAiExecutionCheckpoint({
      planId: plan.id,
      projectId: project.id,
      iteration: plan.iterationCount,
      phase: 'applied_approved_changes',
      summary: `Applied ${appliedPaths.length} approved file edit(s) with pre-change backup: ${appliedPaths.join(', ')}`,
      stateSnapshot: { appliedPaths },
    });

    if (input.verify) {
      const verif = await runVerificationWorkflow(project.id, {
        command: input.verificationCommand,
        approved: true,
      });
      const step4Status = verif.passed ? ('completed' as const) : ('failed' as const);
      const nextSteps = updatedSteps.map((s) =>
        s.order === 4 ? { ...s, status: step4Status } : s,
      );

      let debugSummary = '';
      if (!verif.passed) {
        const inv = await investigateDebuggingIncident({
          projectId: project.id,
          command: verif.command,
          stdout: verif.output,
          stderr: verif.stderr,
          exitCode: verif.exitCode,
        });
        debugSummary = ` Diagnosis (${inv.hypotheses[0]?.certainty || 'unverified_hypothesis'}): ${inv.hypotheses[0]?.title || verif.errorReport.summary}`;
      }

      const finalReport = verif.passed
        ? `Applied ${appliedPaths.length} file(s) (${appliedPaths.join(', ')}) and verification passed (${verif.command}, exit 0).`
        : `Applied ${appliedPaths.length} file(s), but verification failed (${verif.command}, exit ${verif.exitCode}).${debugSummary}`;

      plan = updateAiExecutionPlan(plan.id, {
        steps: nextSteps,
        status: verif.passed ? 'completed' : 'failed',
        finalReport,
      });
      createAiExecutionCheckpoint({
        planId: plan.id,
        projectId: project.id,
        iteration: plan.iterationCount,
        phase: verif.passed ? 'verified' : 'verification_failed',
        summary: finalReport,
        verificationPassed: verif.passed,
      });

      return {
        plan,
        checkpoints: listAiExecutionCheckpoints(project.id, plan.id),
        finalReport,
      };
    }

    const report = `Applied ${appliedPaths.length} approved file(s): ${appliedPaths.join(', ')}. Verification was not executed.`;
    plan = updateAiExecutionPlan(plan.id, { status: 'completed', finalReport: report });
    return {
      plan,
      checkpoints: listAiExecutionCheckpoints(project.id, plan.id),
      finalReport: report,
    };
  }

  // Otherwise run a bounded autonomous coding iteration (staging diffs for review by default!)
  const policy = getExecutionPolicy();
  if (!input.plannerOverride && (policy.executionMode === 'local' || !policy.cloudAiAuthorized)) {
    const errMsg =
      'LOCAL MODE active: Coding Agent cannot call an external AI provider to synthesize edits. Switch to CLOUD AI MODE and authorize transmission, or review the architectural plan locally.';
    plan = updateAiExecutionPlan(plan.id, {
      status: 'interrupted',
      finalReport: errMsg,
    });
    createAiExecutionCheckpoint({
      planId: plan.id,
      projectId: project.id,
      iteration: plan.iterationCount,
      phase: 'blocked_local_mode',
      summary: errMsg,
    });
    throw new Error(errMsg);
  }

  const nextIter = plan.iterationCount + 1;
  plan = updateAiExecutionPlan(plan.id, {
    status: 'running',
    iterationCount: nextIter,
    steps: plan.steps.map((s) => (s.order === 2 ? { ...s, status: 'running' as const } : s)),
  });

  const outcome = await runAutonomousCodingTurn({
    projectId: project.id,
    sessionId,
    prompt: plan.userRequest,
    provider,
    model,
    applyChanges: true,
    stageChanges: true,
    selectedFiles: plan.targetFiles,
    runVerification: false,
    plannerOverride: input.plannerOverride,
  });

  const hasStaged = outcome.stagedChanges.length > 0;
  const step2Status = hasStaged ? ('waiting_for_approval' as const) : ('completed' as const);
  const nextStatus: AiExecutionPlanRecord['status'] = hasStaged ? 'waiting_for_review' : 'completed';

  const finalReport = [
    `Iteration ${nextIter}/${maxIterations} (${outcome.providerUsed}/${outcome.model}): ${outcome.analysis}`,
    hasStaged
      ? `Staged ${outcome.stagedChanges.length} file edit(s) (${outcome.stagedChanges
          .map((s) => s.path)
          .join(', ')}) awaiting diff approval before writing to disk.`
      : 'No file changes proposed.',
    outcome.rejectedFileOperations.length > 0
      ? `Blocked ${outcome.rejectedFileOperations.length} unsafe file path(s).`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  plan = updateAiExecutionPlan(plan.id, {
    status: nextStatus,
    runId: outcome.runId,
    steps: plan.steps.map((s) => (s.order === 2 ? { ...s, status: step2Status } : s)),
    finalReport,
  });

  createAiExecutionCheckpoint({
    planId: plan.id,
    projectId: project.id,
    iteration: nextIter,
    phase: hasStaged ? 'staged_for_review' : 'iteration_completed',
    summary: finalReport,
    stagedChangeIds: outcome.stagedChanges.map((s) => s.id),
    verificationPassed: outcome.verified ? true : null,
    stateSnapshot: {
      runId: outcome.runId,
      stagedCount: outcome.stagedChanges.length,
      rejectedCount: outcome.rejectedFileOperations.length,
    },
  });

  logActivity(
    project.id,
    'ai_agent',
    `Coding Agent plan ${plan.id} iteration ${nextIter}/${maxIterations} -> ${nextStatus}`,
    'info',
  );

  return {
    plan,
    checkpoints: listAiExecutionCheckpoints(project.id, plan.id),
    finalReport,
  };
}
