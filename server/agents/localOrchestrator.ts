import {
  appendAgentMessageRecord,
  assertMultiAgentWorkflowBelongsToProject,
  createMultiAgentWorkflowRecord,
  getChatGptBridgeSessionById,
  getProjectById,
  listStagedChanges,
  logActivity,
  newId,
  nowIso,
  updateMultiAgentStepRecord,
  updateMultiAgentWorkflowRecord,
} from '../db.ts';
import { runArchitectAgent } from './architectAgent.ts';
import { createChatGptBridgeSession } from './chatgptBridge.ts';
import { runCodeReviewerAgent } from './codeReviewerAgent.ts';
import { runDeveloperAgent, type DeveloperTemplateKind } from './developerAgent.ts';
import { runSecurityAuditorAgent } from './securityAuditorAgent.ts';
import { runTesterAgent } from './testerAgent.ts';
import type {
  LocalAgentProfile,
  LocalAgentRole,
  MultiAgentStepRecord,
  MultiAgentWorkflowRecord,
} from '../../src/types/smartcode.ts';

export const MAX_MULTI_AGENT_ITERATIONS = 5;

const AGENT_REGISTRY: LocalAgentProfile[] = [
  {
    role: 'architect',
    name: 'AI Architect Agent',
    description:
      'Analyzes workspace structure, dependency graphs, duplicate blocks, database relations, and architectural inconsistencies to prepare an implementation plan.',
    mode: 'read_only',
    capabilities: [
      'project_structure_analysis',
      'dependency_and_cycle_detection',
      'duplicate_block_detection',
      'database_relation_mapping',
      'implementation_blueprint',
    ],
    requiresApprovalForMutations: false,
    usesExternalAiApi: false,
  },
  {
    role: 'developer',
    name: 'AI Developer Agent',
    description:
      'Prepares code modification plans, deterministic templates, boundary-checked file proposals, Git diffs, and Manual ChatGPT Free prompts.',
    mode: 'staging_only',
    capabilities: [
      'code_modification_planning',
      'starter_templates',
      'workspace_boundary_validation',
      'staged_diff_generation',
      'chatgpt_manual_prompt_export',
    ],
    requiresApprovalForMutations: true,
    usesExternalAiApi: false,
  },
  {
    role: 'tester',
    name: 'AI Tester Agent',
    description:
      'Discovers test workflows, detects coverage gaps, stages test templates, and executes approved verification suites without faking test passes.',
    mode: 'verification_only',
    capabilities: [
      'test_discovery',
      'coverage_gap_analysis',
      'test_template_staging',
      'approved_test_execution',
      'failure_root_cause_analysis',
    ],
    requiresApprovalForMutations: true,
    usesExternalAiApi: false,
  },
  {
    role: 'security_auditor',
    name: 'AI Security Auditor Agent',
    description:
      'Scans workspace source and configuration locally for exposed credentials, unsafe sinks, injection risks, insecure TLS/CORS flags, and dependency hazards.',
    mode: 'read_only',
    capabilities: [
      'secret_pattern_detection',
      'unsafe_sink_detection',
      'injection_vector_audit',
      'insecure_config_audit',
      'dependency_hygiene_audit',
    ],
    requiresApprovalForMutations: false,
    usesExternalAiApi: false,
  },
  {
    role: 'code_reviewer',
    name: 'AI Code Reviewer Agent',
    description:
      'Performs read-only quality, maintainability, error-handling, and cross-file duplication review over diffs, commits, PR drafts, or workspace files.',
    mode: 'read_only',
    capabilities: [
      'diff_and_commit_review',
      'maintainability_scoring',
      'duplication_detection',
      'error_handling_inspection',
      'regression_risk_report',
    ],
    requiresApprovalForMutations: false,
    usesExternalAiApi: false,
  },
];

export function listRegisteredLocalAgents(): LocalAgentProfile[] {
  return AGENT_REGISTRY.map((a) => ({ ...a, capabilities: [...a.capabilities] }));
}

export function validateWorkflowDag(
  steps: Array<{ id: string; dependsOnStepIds: string[] }>,
): void {
  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const step of steps) {
    for (const dep of step.dependsOnStepIds) {
      if (dep === step.id) {
        throw new Error(`Invalid workflow DAG: step "${step.id}" cannot depend on itself.`);
      }
      if (!byId.has(dep)) {
        throw new Error(
          `Invalid workflow DAG: step "${step.id}" references missing dependency "${dep}".`,
        );
      }
    }
  }

  // Cycle detection via 3-color DFS
  const state = new Map<string, 'visiting' | 'visited'>();
  const visit = (id: string) => {
    const st = state.get(id);
    if (st === 'visiting') {
      throw new Error(`Invalid workflow DAG: circular dependency detected involving step "${id}".`);
    }
    if (st === 'visited') return;
    state.set(id, 'visiting');
    const step = byId.get(id)!;
    for (const dep of step.dependsOnStepIds) {
      visit(dep);
    }
    state.set(id, 'visited');
  };
  for (const step of steps) {
    visit(step.id);
  }
}

export interface CreateWorkflowInput {
  projectId: string;
  title?: string;
  userRequest: string;
  targetFiles?: string[];
  templateKind?: DeveloperTemplateKind;
  maxIterations?: number;
  requiresHumanReview?: boolean;
  useChatGptBridge?: boolean;
  executeApprovedTests?: boolean;
  customSteps?: Array<{
    id?: string;
    agentRole: LocalAgentRole;
    title: string;
    instruction: string;
    dependsOnStepIds?: string[];
  }>;
}

export function createMultiAgentWorkflow(input: CreateWorkflowInput): MultiAgentWorkflowRecord {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  const req = String(input.userRequest || '').trim();
  if (!req) throw new Error('Workflow userRequest cannot be empty.');

  const maxIterations = Math.max(
    1,
    Math.min(MAX_MULTI_AGENT_ITERATIONS, Math.round(input.maxIterations ?? 5)),
  );

  let stepsToBuild: Array<{
    id: string;
    stepOrder: number;
    agentRole: LocalAgentRole;
    title: string;
    instruction: string;
    dependsOnStepIds: string[];
  }>;

  if (input.customSteps && input.customSteps.length > 0) {
    stepsToBuild = input.customSteps.map((s, idx) => ({
      id: s.id || newId('mastep'),
      stepOrder: idx + 1,
      agentRole: s.agentRole,
      title: s.title,
      instruction: s.instruction,
      dependsOnStepIds: s.dependsOnStepIds || [],
    }));
  } else {
    const s1 = newId('mastep');
    const s2 = newId('mastep');
    const s3 = newId('mastep');
    const s4 = newId('mastep');
    const s5 = newId('mastep');
    stepsToBuild = [
      {
        id: s1,
        stepOrder: 1,
        agentRole: 'architect',
        title: 'Architecture & Dependency Analysis',
        instruction: `Analyze project structure, affected modules, and implementation plan for: ${req}`,
        dependsOnStepIds: [],
      },
      {
        id: s2,
        stepOrder: 2,
        agentRole: 'developer',
        title: 'Staged Proposal & Manual ChatGPT Handoff',
        instruction: req,
        dependsOnStepIds: [s1],
      },
      {
        id: s3,
        stepOrder: 3,
        agentRole: 'security_auditor',
        title: 'Static Security & Credential Audit',
        instruction: 'Audit workspace code, dependencies, and config for security findings.',
        dependsOnStepIds: [s2],
      },
      {
        id: s4,
        stepOrder: 4,
        agentRole: 'code_reviewer',
        title: 'Read-Only Code Quality & Duplication Review',
        instruction: 'Review affected files, diffs, and duplicate code clusters.',
        dependsOnStepIds: [s2],
      },
      {
        id: s5,
        stepOrder: 5,
        agentRole: 'tester',
        title: 'Test Discovery & Approved Verification',
        instruction: 'Discover test workflows, detect coverage gaps, and execute approved tests.',
        dependsOnStepIds: [s3, s4],
      },
    ];
  }

  validateWorkflowDag(stepsToBuild);

  const workflow = createMultiAgentWorkflowRecord({
    projectId: project.id,
    title: input.title?.trim() || req.slice(0, 90),
    userRequest: req,
    maxIterations,
    selectedFiles: input.targetFiles || [],
    requiresHumanReview: input.requiresHumanReview !== false,
    steps: stepsToBuild,
  });

  appendAgentMessageRecord({
    workflowId: workflow.id,
    projectId: project.id,
    fromAgent: 'orchestrator',
    toAgent: stepsToBuild[0]!.agentRole,
    messageType: 'handoff',
    content: `Created bounded ${stepsToBuild.length}-step local multi-agent workflow (maxIterations=${maxIterations}, Zero-API Mode).`,
    payload: {
      selectedFiles: workflow.selectedFiles,
      useChatGptBridge: Boolean(input.useChatGptBridge),
    },
  });

  logActivity(
    project.id,
    'multi_agent',
    `Created multi-agent workflow "${workflow.title}" (${stepsToBuild.length} steps, maxIterations=${maxIterations}).`,
    'info',
  );

  return assertMultiAgentWorkflowBelongsToProject(workflow.id, project.id);
}

/**
 * Runs or advances ready DAG steps cleanly with SQLite checkpoints on every step,
 * strict iteration cap (<= 5), inter-agent bus handoffs, and explicit human review /
 * Manual ChatGPT Free pause gates.
 */
export async function runOrAdvanceMultiAgentWorkflow(input: {
  projectId: string;
  workflowId: string;
  useChatGptBridge?: boolean;
  templateKind?: DeveloperTemplateKind;
  executeApprovedTests?: boolean;
  approvedCommandExecution?: boolean;
  bypassReviewGate?: boolean;
  verificationCommand?: string;
}): Promise<MultiAgentWorkflowRecord> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');
  let wf = assertMultiAgentWorkflowBelongsToProject(input.workflowId, project.id);

  if (wf.status === 'cancelled') {
    throw new Error('Cancelled multi-agent workflow cannot be executed.');
  }
  if (wf.status === 'completed') {
    return wf;
  }

  if (wf.iterationCount >= wf.maxIterations) {
    const report = `Stopped: reached bounded maximum iteration limit (${wf.iterationCount}/${wf.maxIterations}). Review current step outputs and create a follow-up workflow if needed.`;
    appendAgentMessageRecord({
      workflowId: wf.id,
      projectId: project.id,
      fromAgent: 'orchestrator',
      toAgent: 'user',
      messageType: 'error',
      content: report,
    });
    return updateMultiAgentWorkflowRecord(wf.id, {
      status: 'failed',
      finalReport: report,
      finishedAt: nowIso(),
    });
  }

  wf = updateMultiAgentWorkflowRecord(wf.id, {
    status: 'running',
    iterationCount: wf.iterationCount + 1,
  });

  // Track shared findings from architect to downstream steps
  let discoveredFiles = [...wf.selectedFiles];

  for (const step of wf.steps) {
    // Re-check cancellation before each step
    const latest = assertMultiAgentWorkflowBelongsToProject(wf.id, project.id);
    if (latest.status === 'cancelled') {
      return latest;
    }

    if (step.status === 'completed' || step.status === 'skipped') {
      if (
        step.agentRole === 'architect' &&
        Array.isArray(step.artifacts['affectedFiles'])
      ) {
        discoveredFiles = Array.from(
          new Set([
            ...discoveredFiles,
            ...(step.artifacts['affectedFiles'] as string[]),
          ]),
        );
      }
      continue;
    }

    // Check dependencies
    const refreshedSteps = assertMultiAgentWorkflowBelongsToProject(wf.id, project.id).steps;
    const byId = new Map<string, MultiAgentStepRecord>(refreshedSteps.map((s) => [s.id, s]));
    const depsReady = step.dependsOnStepIds.every((id) => byId.get(id)?.status === 'completed');
    if (!depsReady) {
      continue;
    }

    updateMultiAgentWorkflowRecord(wf.id, { currentStepId: step.id });
    updateMultiAgentStepRecord(step.id, {
      status: 'in_progress',
      startedAt: step.startedAt || nowIso(),
    });

    try {
      if (step.agentRole === 'architect') {
        const arch = await runArchitectAgent({
          projectId: project.id,
          userRequest: wf.userRequest,
          targetFiles: discoveredFiles,
          createTasks: false,
        });
        discoveredFiles = Array.from(new Set([...discoveredFiles, ...arch.affectedFiles]));
        const summary = `${arch.architectureSummary} Identified ${arch.affectedFiles.length} affected file(s) and ${arch.inconsistencies.length} architectural finding(s).`;
        updateMultiAgentStepRecord(step.id, {
          status: 'completed',
          outputSummary: summary,
          artifacts: {
            affectedFiles: arch.affectedFiles,
            frameworks: arch.frameworks,
            inconsistenciesCount: arch.inconsistencies.length,
            duplicateBlocksCount: arch.duplicateBlocks.length,
            recommendedVerificationCommand: arch.recommendedVerificationCommand,
          },
          finishedAt: nowIso(),
        });
        appendAgentMessageRecord({
          workflowId: wf.id,
          projectId: project.id,
          fromAgent: 'architect',
          toAgent: 'developer',
          messageType: 'handoff',
          content: summary,
          payload: { affectedFiles: arch.affectedFiles.slice(0, 8) },
        });
      } else if (step.agentRole === 'developer') {
        if (input.useChatGptBridge) {
          let bridgeId = latest.bridgeSessionId;
          let bridge = bridgeId ? getChatGptBridgeSessionById(bridgeId) : null;
          if (!bridge) {
            bridge = createChatGptBridgeSession({
              projectId: project.id,
              workflowId: wf.id,
              title: `${wf.title} (ChatGPT Bridge)`,
              taskDescription: wf.userRequest,
              targetFiles: discoveredFiles.slice(0, 6),
            });
            bridgeId = bridge.id;
            updateMultiAgentWorkflowRecord(wf.id, { bridgeSessionId: bridgeId });
          }

          if (bridge.status === 'awaiting_response') {
            const msg = `Paused at Manual ChatGPT Free Bridge (${bridge.id}). Copy the generated secret-free prompt into ChatGPT Free, paste the response back, and approve staged diffs before resuming.`;
            updateMultiAgentStepRecord(step.id, {
              status: 'awaiting_chatgpt',
              outputSummary: msg,
              artifacts: { bridgeSessionId: bridge.id },
            });
            appendAgentMessageRecord({
              workflowId: wf.id,
              projectId: project.id,
              fromAgent: 'developer',
              toAgent: 'user',
              messageType: 'gate',
              content: msg,
              payload: { bridgeSessionId: bridge.id },
            });
            return updateMultiAgentWorkflowRecord(wf.id, {
              status: 'awaiting_chatgpt',
              bridgeSessionId: bridge.id,
            });
          }

          if (bridge.status === 'staged_for_review') {
            const msg = `ChatGPT Bridge (${bridge.id}) staged ${bridge.stagedChangeIds.length} file edit(s). Inspect diffs and approve/reject before verification continues.`;
            updateMultiAgentStepRecord(step.id, {
              status: 'waiting_for_review',
              outputSummary: msg,
              stagedChangeIds: bridge.stagedChangeIds,
              artifacts: { bridgeSessionId: bridge.id },
            });
            appendAgentMessageRecord({
              workflowId: wf.id,
              projectId: project.id,
              fromAgent: 'developer',
              toAgent: 'user',
              messageType: 'gate',
              content: msg,
              payload: { bridgeSessionId: bridge.id, stagedChangeIds: bridge.stagedChangeIds },
            });
            return updateMultiAgentWorkflowRecord(wf.id, {
              status: 'waiting_for_review',
              bridgeSessionId: bridge.id,
            });
          }

          if (bridge.status === 'rejected') {
            throw new Error('Linked ChatGPT Bridge session was rejected by user.');
          }

          updateMultiAgentStepRecord(step.id, {
            status: 'completed',
            outputSummary: `ChatGPT Bridge session ${bridge.id} completed (${bridge.status}, ${bridge.stagedChangeIds.length} change(s)).`,
            stagedChangeIds: bridge.stagedChangeIds,
            artifacts: { bridgeSessionId: bridge.id, bridgeStatus: bridge.status },
            finishedAt: nowIso(),
          });
          appendAgentMessageRecord({
            workflowId: wf.id,
            projectId: project.id,
            fromAgent: 'developer',
            toAgent: 'security_auditor',
            messageType: 'proposal',
            content: `Applied user-approved ChatGPT Bridge proposal (${bridge.stagedChangeIds.length} file(s)). Handing off for security audit and code review.`,
          });
        } else {
          // Local deterministic Developer Agent
          const existingStepStaged = step.stagedChangeIds || [];
          const pendingForStep = listStagedChanges(project.id, 'pending').filter((sc) =>
            existingStepStaged.includes(sc.id),
          );

          if (existingStepStaged.length > 0 && pendingForStep.length > 0 && !input.bypassReviewGate) {
            return updateMultiAgentWorkflowRecord(wf.id, {
              status: 'waiting_for_review',
            });
          }

          if (existingStepStaged.length === 0) {
            const devRes = runDeveloperAgent({
              projectId: project.id,
              goal: wf.userRequest,
              targetFiles: wf.selectedFiles.length > 0 ? wf.selectedFiles : undefined,
              templateKind: input.templateKind || 'module',
              workflowId: wf.id,
            });
            const stagedIds = devRes.stagedChanges.map((s) => s.id);
            const summary = devRes.notes.join(' ');
            if (stagedIds.length > 0 && wf.requiresHumanReview && !input.bypassReviewGate) {
              updateMultiAgentStepRecord(step.id, {
                status: 'waiting_for_review',
                outputSummary: summary,
                stagedChangeIds: stagedIds,
                artifacts: {
                  rejectedCount: devRes.rejectedOperations.length,
                  hasGitDiff: Boolean(devRes.gitDiffPreview),
                },
              });
              appendAgentMessageRecord({
                workflowId: wf.id,
                projectId: project.id,
                fromAgent: 'developer',
                toAgent: 'user',
                messageType: 'gate',
                content: `Developer Agent staged ${stagedIds.length} file diff(s) for explicit user review before continuing.`,
                payload: { stagedChangeIds: stagedIds },
              });
              return updateMultiAgentWorkflowRecord(wf.id, {
                status: 'waiting_for_review',
              });
            }

            updateMultiAgentStepRecord(step.id, {
              status: 'completed',
              outputSummary: summary,
              stagedChangeIds: stagedIds,
              artifacts: {
                rejectedCount: devRes.rejectedOperations.length,
                hasGitDiff: Boolean(devRes.gitDiffPreview),
              },
              finishedAt: nowIso(),
            });
          } else {
            updateMultiAgentStepRecord(step.id, {
              status: 'completed',
              outputSummary: `Developer step reviewed (${existingStepStaged.length} staged change(s) resolved).`,
              finishedAt: nowIso(),
            });
          }

          appendAgentMessageRecord({
            workflowId: wf.id,
            projectId: project.id,
            fromAgent: 'developer',
            toAgent: 'security_auditor',
            messageType: 'proposal',
            content: 'Developer planning/staging phase complete. Handing off to Security Auditor & Code Reviewer.',
          });
        }
      } else if (step.agentRole === 'security_auditor') {
        const audit = runSecurityAuditorAgent({ projectId: project.id });
        updateMultiAgentStepRecord(step.id, {
          status: 'completed',
          outputSummary: audit.summary,
          artifacts: {
            reportId: audit.id,
            score: audit.score,
            countsBySeverity: audit.countsBySeverity,
          },
          finishedAt: nowIso(),
        });
        appendAgentMessageRecord({
          workflowId: wf.id,
          projectId: project.id,
          fromAgent: 'security_auditor',
          toAgent: 'tester',
          messageType: 'finding',
          content: audit.summary,
          payload: { reportId: audit.id, score: audit.score },
        });
      } else if (step.agentRole === 'code_reviewer') {
        const review = await runCodeReviewerAgent({
          projectId: project.id,
          scope: 'files',
          filePaths: discoveredFiles.slice(0, 8),
        });
        updateMultiAgentStepRecord(step.id, {
          status: 'completed',
          outputSummary: review.summary,
          artifacts: {
            reviewId: review.id,
            overallScore: review.overallScore,
            findingsCount: review.findings.length,
          },
          finishedAt: nowIso(),
        });
        appendAgentMessageRecord({
          workflowId: wf.id,
          projectId: project.id,
          fromAgent: 'code_reviewer',
          toAgent: 'tester',
          messageType: 'finding',
          content: review.summary,
          payload: { reviewId: review.id, overallScore: review.overallScore },
        });
      } else if (step.agentRole === 'tester') {
        const testRes = await runTesterAgent({
          projectId: project.id,
          executeTests: Boolean(input.executeApprovedTests),
          approved: Boolean(input.approvedCommandExecution),
          command: input.verificationCommand,
          generateTemplatesForUntested: false,
          targetFiles: discoveredFiles.slice(0, 4),
        });
        const stepFailed = Boolean(
          testRes.executionResult &&
            !testRes.executionResult.approval &&
            !testRes.executionResult.passed,
        );
        updateMultiAgentStepRecord(step.id, {
          status: stepFailed ? 'failed' : 'completed',
          outputSummary: testRes.summary,
          artifacts: {
            workflowsCount: testRes.discoveredWorkflows.length,
            untestedFilesCount: testRes.coverageGaps.untestedFiles.length,
            verified: testRes.verified,
            executedCommand: testRes.executionResult?.command || null,
          },
          finishedAt: nowIso(),
        });
        appendAgentMessageRecord({
          workflowId: wf.id,
          projectId: project.id,
          fromAgent: 'tester',
          toAgent: 'orchestrator',
          messageType: 'verification',
          content: testRes.summary,
          payload: { verified: testRes.verified },
        });

        updateMultiAgentWorkflowRecord(wf.id, {
          verificationPassed: testRes.executionResult ? testRes.verified : null,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent step failed';
      updateMultiAgentStepRecord(step.id, {
        status: 'failed',
        outputSummary: msg,
        finishedAt: nowIso(),
      });
      appendAgentMessageRecord({
        workflowId: wf.id,
        projectId: project.id,
        fromAgent: step.agentRole,
        toAgent: 'orchestrator',
        messageType: 'error',
        content: msg,
      });
      return updateMultiAgentWorkflowRecord(wf.id, {
        status: 'failed',
        finalReport: `Workflow stopped at step ${step.stepOrder} (${step.agentRole}): ${msg}`,
        finishedAt: nowIso(),
      });
    }
  }

  const finalState = assertMultiAgentWorkflowBelongsToProject(wf.id, project.id);
  const allCompleted = finalState.steps.every(
    (s) => s.status === 'completed' || s.status === 'skipped',
  );
  const anyFailed = finalState.steps.some((s) => s.status === 'failed');

  const finalReport = [
    `Multi-Agent Workflow "${finalState.title}" finished with ${finalState.steps.filter((s) => s.status === 'completed').length}/${finalState.steps.length} completed step(s) in ${finalState.iterationCount}/${finalState.maxIterations} iteration(s).`,
    finalState.verificationPassed === true
      ? 'Verification: Real workspace tests executed and PASSED.'
      : finalState.verificationPassed === false
        ? 'Verification: Executed workspace tests FAILED — review failure output before considering complete.'
        : 'Verification: No test command was executed automatically (kept strictly unverified until tests run).',
    ...finalState.steps.map((s) => `- [${s.agentRole}] (${s.status}): ${s.outputSummary}`),
  ].join('\n');

  return updateMultiAgentWorkflowRecord(finalState.id, {
    status: anyFailed ? 'failed' : allCompleted ? 'completed' : 'waiting_for_review',
    currentStepId: null,
    finalReport,
    finishedAt: allCompleted || anyFailed ? nowIso() : null,
  });
}

export function cancelMultiAgentWorkflow(
  projectId: string,
  workflowId: string,
): MultiAgentWorkflowRecord {
  const wf = assertMultiAgentWorkflowBelongsToProject(workflowId, projectId);
  if (wf.status === 'completed' || wf.status === 'cancelled') {
    return wf;
  }
  appendAgentMessageRecord({
    workflowId: wf.id,
    projectId,
    fromAgent: 'user',
    toAgent: 'orchestrator',
    messageType: 'gate',
    content: 'Workflow cancelled explicitly by user.',
  });
  return updateMultiAgentWorkflowRecord(wf.id, {
    status: 'cancelled',
    finalReport: 'Workflow cancelled by user.',
    finishedAt: nowIso(),
  });
}

export function recoverMultiAgentWorkflow(
  projectId: string,
  workflowId: string,
): MultiAgentWorkflowRecord {
  const wf = assertMultiAgentWorkflowBelongsToProject(workflowId, projectId);
  if (wf.status !== 'interrupted' && wf.status !== 'failed') {
    return wf;
  }
  for (const s of wf.steps) {
    if (s.status === 'interrupted' || s.status === 'failed' || s.status === 'in_progress') {
      updateMultiAgentStepRecord(s.id, { status: 'pending' });
    }
  }
  appendAgentMessageRecord({
    workflowId: wf.id,
    projectId,
    fromAgent: 'orchestrator',
    toAgent: 'user',
    messageType: 'handoff',
    content: 'Recovered interrupted workflow checkpoints for safe resumption.',
  });
  return updateMultiAgentWorkflowRecord(wf.id, {
    status: 'pending',
    finishedAt: null,
  });
}
