import { analyzeTestCoverageGaps, generateTestProposal } from '../ai/testGenerator.ts';
import { getProjectById, logActivity } from '../db.ts';
import { detectErrorsFromOutput } from '../errorDetector.ts';
import {
  detectProjectVerificationWorkflows,
  runVerificationWorkflow,
} from '../testAutomation.ts';
import type {
  AiGeneratedTestProposal,
  DetectedVerificationWorkflow,
  ErrorDetectionReport,
  TestCoverageGapReport,
  VerificationRunResult,
} from '../../src/types/smartcode.ts';

export interface TesterAgentReport {
  projectId: string;
  discoveredWorkflows: DetectedVerificationWorkflow[];
  coverageGaps: TestCoverageGapReport;
  generatedProposals: AiGeneratedTestProposal[];
  executionResult: VerificationRunResult | null;
  failureAnalysis: ErrorDetectionReport | null;
  verified: boolean;
  summary: string;
}

/**
 * Local-First AI Tester Agent.
 * Discovers real verification workflows, detects missing test coverage, stages starter
 * test templates on request, and executes approved tests without ever faking passes.
 */
export async function runTesterAgent(input: {
  projectId: string;
  executeTests?: boolean;
  approved?: boolean;
  workflowId?: string;
  command?: string;
  generateTemplatesForUntested?: boolean;
  targetFiles?: string[];
  timeoutMs?: number;
}): Promise<TesterAgentReport> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const discoveredWorkflows = detectProjectVerificationWorkflows(project.id);
  const coverageGaps = analyzeTestCoverageGaps(project.id);
  const generatedProposals: AiGeneratedTestProposal[] = [];

  if (input.generateTemplatesForUntested) {
    const targets =
      input.targetFiles && input.targetFiles.length > 0
        ? input.targetFiles.slice(0, 3)
        : coverageGaps.untestedFiles.slice(0, 2).map((u) => u.path);

    for (const targetFile of targets) {
      try {
        const proposal = await generateTestProposal({
          projectId: project.id,
          targetFiles: [targetFile],
          testType: 'unit',
          stageProposal: true,
        });
        generatedProposals.push(proposal);
      } catch {
        // skip invalid or non-testable path
      }
    }
  }

  let executionResult: VerificationRunResult | null = null;
  let failureAnalysis: ErrorDetectionReport | null = null;
  let verified = false;

  if (input.executeTests) {
    const selectedWorkflow =
      (input.workflowId
        ? discoveredWorkflows.find((w) => w.id === input.workflowId)
        : discoveredWorkflows.find((w) => w.category === 'test') || discoveredWorkflows[0]) || null;

    const commandToRun = input.command?.trim() || selectedWorkflow?.command;
    if (commandToRun) {
      executionResult = await runVerificationWorkflow(project.id, {
        workflowId: !input.command && selectedWorkflow ? selectedWorkflow.id : undefined,
        command: input.command?.trim() ? input.command.trim() : undefined,
        approved: Boolean(input.approved),
        timeoutMs: input.timeoutMs ?? 60_000,
      });

      verified = executionResult.passed;
      if (!executionResult.passed) {
        failureAnalysis =
          executionResult.errorReport ||
          detectErrorsFromOutput({
            command: executionResult.command,
            stdout: executionResult.output,
            stderr: executionResult.stderr,
            exitCode: executionResult.exitCode,
          });
      }
    }
  }

  let summary = `Discovered ${discoveredWorkflows.length} verification workflow(s) and ${coverageGaps.untestedFiles.length} untested source module(s).`;
  if (generatedProposals.length > 0) {
    summary += ` Staged ${generatedProposals.length} test template(s) for review.`;
  }
  if (executionResult) {
    if (executionResult.approval) {
      summary += ` Execution of "${executionResult.command}" is paused pending explicit command approval.`;
    } else if (executionResult.passed) {
      summary += ` Executed "${executionResult.command}" and PASSED (exit code 0).`;
    } else {
      summary += ` Executed "${executionResult.command}" and FAILED (exit ${executionResult.exitCode ?? 'unknown'}): ${failureAnalysis?.summary || 'Inspect failure output'}.`;
    }
  } else {
    summary += ' No test suite executed yet; verification remains pending until real tests pass.';
  }

  logActivity(project.id, 'testing', `AI Tester Agent: ${summary}`, verified ? 'success' : 'info');

  return {
    projectId: project.id,
    discoveredWorkflows,
    coverageGaps,
    generatedProposals,
    executionResult,
    failureAnalysis,
    verified,
    summary,
  };
}
