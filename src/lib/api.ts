import type {
  AdvancedDebugInvestigation,
  AiCodeReviewRecord,
  AiExecutionCheckpointRecord,
  AiExecutionPlanRecord,
  AiGeneratedTestProposal,
  AiProviderId,
  AiTaskComplexity,
  AiTaskKind,
  AiUsageSummary,
  ChatGptBridgeSessionRecord,
  CodebaseIntelligenceReport,
  CodeReviewScope,
  LocalAgentProfile,
  ModelSelectionDecision,
  MultiAgentWorkflowRecord,
  OrchestratorModelCapability,
  ProviderDescriptor,
  SecurityAuditReport,
  StagedChangeRecord,
  TaskRecord,
  TestCoverageGapReport,
  AllowlistedAutomationStepType,
  AutomationWorkflowDefinitionRecord,
  AutomationWorkflowRunRecord,
  DependencyAnalysisReport,
  DocumentationArtifactRecord,
  DocumentationSectionKey,
  ErrorCorrelationReport,
  PerformanceReportRecord,
  ProjectHealthSnapshot,
  ProjectMapReport,
  RefactorKind,
  RefactoringProposalRecord,
  RegressionReportRecord,
  CodeNavigationResult,
  FileOutlineResponse,
  FileSymbolOutlineItem,
  IdeEditorTab,
  IdeLayoutPreferences,
  IdeWorkspaceStateRecord,
  KeyboardShortcutBinding,
  LocalExtensionManifest,
  LocalExtensionRecord,
  ProjectRecord,
  ProjectTemplateDefinition,
  ProjectTemplateId,
  ProjectTemplatePreviewResponse,
  TerminalSessionRecord,
  WorkspaceDiagnosticsReport,
  WorkspaceReplaceResult,
  WorkspaceSearchResult,
} from '../types/smartcode';

let memoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (memoryAuthToken) {
    headers['Authorization'] = `Bearer ${memoryAuthToken}`;
  }

  const resp = await fetch(path, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const message =
      typeof data['error'] === 'string'
        ? data['error']
        : `Request failed with status ${resp.status}`;
    throw new ApiError(message, resp.status, data);
  }
  return data as T;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return date.toLocaleDateString();
}

export interface ContextualChatResponsePayload {
  reply: string;
  sessionId: string;
  providerUsed: string;
  modelUsed: string;
  executionMode: 'local' | 'cloud_ai';
  aiCalled: boolean;
  contextFiles: string[];
  estimatedTokens: number;
  promptInjectionDetected: boolean;
  localContextNotice: string | null;
}

export const phase9Api = {
  getOrchestratorModels() {
    return apiRequest<{
      executionMode: 'local' | 'cloud_ai';
      cloudAiAuthorized: boolean;
      providers: ProviderDescriptor[];
      models: OrchestratorModelCapability[];
    }>('/api/ai/orchestrator/models');
  },

  getOrchestratorUsage(projectId?: string, limit = 30) {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    params.set('limit', String(limit));
    return apiRequest<{ usage: AiUsageSummary }>(`/api/ai/orchestrator/usage?${params.toString()}`);
  },

  selectOptimalModel(payload: {
    taskKind: AiTaskKind;
    complexity?: AiTaskComplexity;
    preferredProvider?: AiProviderId;
    preferredModel?: string;
  }) {
    return apiRequest<{
      decision: ModelSelectionDecision;
      catalog: OrchestratorModelCapability[];
    }>('/api/ai/orchestrator/select', {
      method: 'POST',
      body: payload,
    });
  },

  getCodebaseIntelligence(projectId: string) {
    return apiRequest<{ report: CodebaseIntelligenceReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/intelligence`,
    );
  },

  analyzeCodebaseIntelligence(projectId: string, forceRefresh = true) {
    return apiRequest<{ report: CodebaseIntelligenceReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/intelligence/analyze`,
      {
        method: 'POST',
        body: { forceRefresh },
      },
    );
  },

  runContextualChat(
    projectId: string,
    payload: {
      sessionId?: string;
      message: string;
      selectedFiles?: string[];
      includeGit?: boolean;
      includeErrors?: boolean;
      preferredProvider?: AiProviderId;
      preferredModel?: string;
    },
  ) {
    return apiRequest<{ result: ContextualChatResponsePayload }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/chat`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },

  startContextualChatStream(
    projectId: string,
    payload: {
      sessionId?: string;
      message: string;
      selectedFiles?: string[];
      includeGit?: boolean;
      includeErrors?: boolean;
      preferredProvider?: AiProviderId;
      preferredModel?: string;
    },
  ) {
    return apiRequest<{ streamId: string; sessionId: string; streamUrl: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/chat/stream`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },

  listAgentPlans(projectId: string) {
    return apiRequest<{ plans: AiExecutionPlanRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/agent/plans`,
    );
  },

  createAgentPlan(
    projectId: string,
    payload: {
      sessionId?: string | null;
      userRequest: string;
      selectedFiles?: string[];
      maxIterations?: number;
    },
  ) {
    return apiRequest<{
      plan: AiExecutionPlanRecord;
      checkpoint: AiExecutionCheckpointRecord;
      promptInjectionAlert: boolean;
    }>(`/api/projects/${encodeURIComponent(projectId)}/ai/agent/plans`, {
      method: 'POST',
      body: payload,
    });
  },

  executeAgentPlan(
    projectId: string,
    planId: string,
    payload: {
      sessionId?: string | null;
      provider?: AiProviderId;
      model?: string;
      applyApprovedChanges?: boolean;
      verify?: boolean;
      verificationCommand?: string;
      maxIterationsOverride?: number;
    },
  ) {
    return apiRequest<{
      plan: AiExecutionPlanRecord;
      checkpoints: AiExecutionCheckpointRecord[];
      finalReport: string;
    }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/agent/plans/${encodeURIComponent(planId)}/execute`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },

  listAgentCheckpoints(projectId: string, planId?: string) {
    const qs = planId ? `?planId=${encodeURIComponent(planId)}` : '';
    return apiRequest<{ checkpoints: AiExecutionCheckpointRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/agent/checkpoints${qs}`,
    );
  },

  investigateDebugError(
    projectId: string,
    payload: {
      terminalLogId?: string | null;
      command?: string;
      stdout?: string;
      stderr?: string;
      exitCode?: number | null;
      stackTrace?: string;
      taskId?: string | null;
      provider?: AiProviderId;
    },
  ) {
    return apiRequest<{ investigation: AdvancedDebugInvestigation }>(
      `/api/projects/${encodeURIComponent(projectId)}/debugging/investigate`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },

  listAiReviews(projectId: string) {
    return apiRequest<{ reviews: AiCodeReviewRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/reviews`,
    );
  },

  runAiCodeReview(
    projectId: string,
    payload: {
      scope: CodeReviewScope;
      targetRef?: string | null;
      filePaths?: string[];
      prDraftId?: string | null;
      provider?: AiProviderId;
    },
  ) {
    return apiRequest<{ review: AiCodeReviewRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/reviews`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },

  decomposeTasks(
    projectId: string,
    payload: {
      requirement: string;
      sessionId?: string | null;
      planId?: string | null;
      preferredProvider?: AiProviderId;
    },
  ) {
    return apiRequest<{
      parentTask: TaskRecord;
      subtasks: TaskRecord[];
      blockedCount: number;
      aiUsed: boolean;
    }>(`/api/projects/${encodeURIComponent(projectId)}/tasks/plan`, {
      method: 'POST',
      body: payload,
    });
  },

  updateTaskDependencies(taskId: string, projectId: string, dependsOnTaskIds: string[]) {
    return apiRequest<{ task: TaskRecord }>(
      `/api/tasks/${encodeURIComponent(taskId)}/dependencies`,
      {
        method: 'PATCH',
        body: { projectId, dependsOnTaskIds },
      },
    );
  },

  resumeTask(projectId: string, taskId: string) {
    return apiRequest<{ task: TaskRecord; resumed: boolean; reason: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/resume`,
      {
        method: 'POST',
        body: {},
      },
    );
  },

  getTestCoverageGaps(projectId: string) {
    return apiRequest<{ report: TestCoverageGapReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/tests/coverage-gaps`,
    );
  },

  generateTestProposal(
    projectId: string,
    payload: {
      targetFiles: string[];
      testType?: 'unit' | 'integration' | 'regression';
      failureOutput?: string;
      stageProposal?: boolean;
      preferredProvider?: AiProviderId;
    },
  ) {
    return apiRequest<{ proposal: AiGeneratedTestProposal }>(
      `/api/projects/${encodeURIComponent(projectId)}/ai/tests/generate`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
};

export const phase10Api = {
  listAgentRegistry() {
    return apiRequest<{ agents: LocalAgentProfile[] }>('/api/agents/registry');
  },

  listWorkflows(projectId: string) {
    return apiRequest<{ workflows: MultiAgentWorkflowRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/workflows`,
    );
  },

  createWorkflow(
    projectId: string,
    payload: {
      title?: string;
      userRequest: string;
      targetFiles?: string[];
      templateKind?: 'module' | 'route' | 'service' | 'test' | 'custom';
      maxIterations?: number;
      requiresHumanReview?: boolean;
      useChatGptBridge?: boolean;
      executeApprovedTests?: boolean;
      approvedCommandExecution?: boolean;
      autoStart?: boolean;
    },
  ) {
    return apiRequest<{ workflow: MultiAgentWorkflowRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/workflows`,
      { method: 'POST', body: payload },
    );
  },

  advanceWorkflow(
    projectId: string,
    workflowId: string,
    payload: {
      useChatGptBridge?: boolean;
      templateKind?: 'module' | 'route' | 'service' | 'test' | 'custom';
      executeApprovedTests?: boolean;
      approvedCommandExecution?: boolean;
      bypassReviewGate?: boolean;
      verificationCommand?: string;
    } = {},
  ) {
    return apiRequest<{ workflow: MultiAgentWorkflowRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/workflows/${encodeURIComponent(workflowId)}/advance`,
      { method: 'POST', body: payload },
    );
  },

  cancelWorkflow(projectId: string, workflowId: string) {
    return apiRequest<{ workflow: MultiAgentWorkflowRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/workflows/${encodeURIComponent(workflowId)}/cancel`,
      { method: 'POST', body: {} },
    );
  },

  recoverWorkflow(projectId: string, workflowId: string) {
    return apiRequest<{ workflow: MultiAgentWorkflowRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/workflows/${encodeURIComponent(workflowId)}/recover`,
      { method: 'POST', body: {} },
    );
  },

  runArchitect(
    projectId: string,
    payload: { userRequest: string; targetFiles?: string[]; createTasks?: boolean },
  ) {
    return apiRequest<{ result: Record<string, unknown> }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/agents/architect`,
      { method: 'POST', body: payload },
    );
  },

  runDeveloper(
    projectId: string,
    payload: {
      goal: string;
      targetFiles?: string[];
      templateKind?: 'module' | 'route' | 'service' | 'test' | 'custom';
    },
  ) {
    return apiRequest<{
      result: {
        projectId: string;
        goal: string;
        templateKind: string;
        stagedChanges: StagedChangeRecord[];
        rejectedOperations: Array<{ path: string; reason: string }>;
        gitDiffPreview: string;
        manualChatGptPrompt: string;
        notes: string[];
      };
    }>(`/api/projects/${encodeURIComponent(projectId)}/multi-agent/agents/developer`, {
      method: 'POST',
      body: payload,
    });
  },

  runTester(
    projectId: string,
    payload: {
      executeTests?: boolean;
      approved?: boolean;
      workflowId?: string;
      command?: string;
      generateTemplatesForUntested?: boolean;
      targetFiles?: string[];
    },
  ) {
    return apiRequest<{ report: Record<string, unknown> }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/agents/tester`,
      { method: 'POST', body: payload },
    );
  },

  listSecurityAudits(projectId: string) {
    return apiRequest<{ reports: SecurityAuditReport[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/security-audits`,
    );
  },

  runSecurityAudit(projectId: string) {
    return apiRequest<{ report: SecurityAuditReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/agents/security-audit`,
      { method: 'POST', body: {} },
    );
  },

  runCodeReview(
    projectId: string,
    payload: { scope: CodeReviewScope; targetRef?: string | null; filePaths?: string[] },
  ) {
    return apiRequest<{ review: AiCodeReviewRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/multi-agent/agents/code-review`,
      { method: 'POST', body: payload },
    );
  },

  listBridgeSessions(projectId: string) {
    return apiRequest<{ sessions: ChatGptBridgeSessionRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/chatgpt-bridge/sessions`,
    );
  },

  createBridgeSession(
    projectId: string,
    payload: {
      title?: string;
      taskDescription: string;
      targetFiles?: string[];
      workflowId?: string | null;
      debugIncidentId?: string | null;
    },
  ) {
    return apiRequest<{ session: ChatGptBridgeSessionRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/chatgpt-bridge/sessions`,
      { method: 'POST', body: payload },
    );
  },

  importBridgeResponse(projectId: string, sessionId: string, rawResponse: string) {
    return apiRequest<{
      session: ChatGptBridgeSessionRecord;
      stagedChanges: StagedChangeRecord[];
    }>(
      `/api/projects/${encodeURIComponent(projectId)}/chatgpt-bridge/sessions/${encodeURIComponent(sessionId)}/import`,
      { method: 'POST', body: { rawResponse } },
    );
  },

  approveBridgeSession(
    projectId: string,
    sessionId: string,
    payload: {
      stagedChangeIds?: string[];
      forceOverwrite?: boolean;
      runVerification?: boolean;
      verificationCommand?: string;
      approvedCommandExecution?: boolean;
    } = {},
  ) {
    return apiRequest<{
      session: ChatGptBridgeSessionRecord;
      applied: StagedChangeRecord[];
      verification: Record<string, unknown> | null;
    }>(
      `/api/projects/${encodeURIComponent(projectId)}/chatgpt-bridge/sessions/${encodeURIComponent(sessionId)}/approve`,
      { method: 'POST', body: payload },
    );
  },

  rejectBridgeSession(projectId: string, sessionId: string) {
    return apiRequest<{ session: ChatGptBridgeSessionRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/chatgpt-bridge/sessions/${encodeURIComponent(sessionId)}/reject`,
      { method: 'POST', body: {} },
    );
  },

  exportDebugPrompt(
    projectId: string,
    payload: { incidentId?: string | null; command?: string; stderr?: string },
  ) {
    return apiRequest<{ prompt: string; excludedSecretFilesCount: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/debugging/export-prompt`,
      { method: 'POST', body: payload },
    );
  },
};

export const phase11Api = {
  getOverview(projectId: string) {
    return apiRequest<{
      health: ProjectHealthSnapshot;
      mapReport: ProjectMapReport | null;
      dependencyReport: DependencyAnalysisReport | null;
      regressionReport: RegressionReportRecord | null;
      performanceReport: PerformanceReportRecord | null;
      refactoringProposals: RefactoringProposalRecord[];
      docs: DocumentationArtifactRecord[];
      workflowDefinitions: AutomationWorkflowDefinitionRecord[];
      workflowRuns: AutomationWorkflowRunRecord[];
      allowlistedSteps: AllowlistedAutomationStepType[];
      usesExternalAiApi: false;
    }>(`/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/overview`);
  },

  refreshHealth(projectId: string, refreshAll = false) {
    return apiRequest<{ health: ProjectHealthSnapshot }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/health/refresh`,
      { method: 'POST', body: { refreshAll } },
    );
  },

  getHealthHistory(projectId: string) {
    return apiRequest<{ snapshots: ProjectHealthSnapshot[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/health/history`,
    );
  },

  runProjectMap(projectId: string, forceRefresh = false) {
    return apiRequest<{ report: ProjectMapReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/map`,
      { method: 'POST', body: { forceRefresh } },
    );
  },

  runDependencyAnalysis(projectId: string) {
    return apiRequest<{ report: DependencyAnalysisReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/dependencies`,
      { method: 'POST', body: {} },
    );
  },

  listRefactorProposals(projectId: string) {
    return apiRequest<{ proposals: RefactoringProposalRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/refactor/proposals`,
    );
  },

  proposeRefactoring(
    projectId: string,
    payload: {
      kind: RefactorKind;
      targetFile?: string;
      targetFiles?: string[];
      symbolName?: string;
      replacementName?: string;
      startLine?: number;
      endLine?: number;
      helperName?: string;
      description?: string;
    },
  ) {
    return apiRequest<{ proposal: RefactoringProposalRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/refactor/propose`,
      { method: 'POST', body: payload },
    );
  },

  applyRefactoringProposal(
    projectId: string,
    proposalId: string,
    payload: {
      approved: boolean;
      forceOverwrite?: boolean;
      runVerification?: boolean;
      approvedCommandExecution?: boolean;
      verificationCommand?: string;
    },
  ) {
    return apiRequest<{ proposal: RefactoringProposalRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/refactor/proposals/${encodeURIComponent(proposalId)}/apply`,
      { method: 'POST', body: payload },
    );
  },

  rejectRefactoringProposal(projectId: string, proposalId: string) {
    return apiRequest<{ proposal: RefactoringProposalRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/refactor/proposals/${encodeURIComponent(proposalId)}/reject`,
      { method: 'POST', body: {} },
    );
  },

  runRegressionAnalysis(
    projectId: string,
    payload: { comparisonMode?: 'working_tree' | 'staged' | 'commit_range'; baseRef?: string; targetRef?: string } = {},
  ) {
    return apiRequest<{ report: RegressionReportRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/regression`,
      { method: 'POST', body: payload },
    );
  },

  runPerformanceAnalysis(projectId: string) {
    return apiRequest<{ report: PerformanceReportRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/performance`,
      { method: 'POST', body: {} },
    );
  },

  listDocs(projectId: string) {
    return apiRequest<{ docs: DocumentationArtifactRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/docs`,
    );
  },

  generateDocs(
    projectId: string,
    payload: {
      sections?: DocumentationSectionKey[];
      targetPath?: string;
      stageChange?: boolean;
      existingArtifactId?: string;
    } = {},
  ) {
    return apiRequest<{ doc: DocumentationArtifactRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/docs/generate`,
      { method: 'POST', body: payload },
    );
  },

  correlateErrors(projectId: string) {
    return apiRequest<{ report: ErrorCorrelationReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/errors/correlate`,
      { method: 'POST', body: {} },
    );
  },

  syncMemoryIntelligence(projectId: string) {
    return apiRequest<{
      result: {
        projectId: string;
        syncedAt: string;
        createdCount: number;
        updatedCount: number;
        deduplicatedCount: number;
        knowledgeGraphSynced: { nodeCount: number; edgeCount: number };
      };
    }>(`/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/memory/sync`, {
      method: 'POST',
      body: {},
    });
  },

  listWorkflows(projectId: string) {
    return apiRequest<{
      definitions: AutomationWorkflowDefinitionRecord[];
      runs: AutomationWorkflowRunRecord[];
      allowlistedSteps: AllowlistedAutomationStepType[];
    }>(`/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows`);
  },

  createCustomWorkflow(
    projectId: string,
    payload: {
      name: string;
      description?: string;
      steps: Array<{ stepType: AllowlistedAutomationStepType; title?: string; requiresApproval?: boolean }>;
    },
  ) {
    return apiRequest<{ definition: AutomationWorkflowDefinitionRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows/custom`,
      { method: 'POST', body: payload },
    );
  },

  runWorkflow(
    projectId: string,
    definitionId: string,
    payload: { autoAdvance?: boolean; approvedCommandExecution?: boolean; verificationCommand?: string } = {},
  ) {
    return apiRequest<{ run: AutomationWorkflowRunRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows/${encodeURIComponent(definitionId)}/run`,
      { method: 'POST', body: payload },
    );
  },

  advanceWorkflowRun(
    projectId: string,
    runId: string,
    payload: { approveStep?: boolean; skipApprovalStep?: boolean; approvedCommandExecution?: boolean; verificationCommand?: string } = {},
  ) {
    return apiRequest<{ run: AutomationWorkflowRunRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows/runs/${encodeURIComponent(runId)}/advance`,
      { method: 'POST', body: payload },
    );
  },

  cancelWorkflowRun(projectId: string, runId: string) {
    return apiRequest<{ run: AutomationWorkflowRunRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST', body: {} },
    );
  },

  recoverWorkflowRun(projectId: string, runId: string) {
    return apiRequest<{ run: AutomationWorkflowRunRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/dev-intelligence/workflows/runs/${encodeURIComponent(runId)}/recover`,
      { method: 'POST', body: {} },
    );
  },
};

export const phase12Api = {
  copyPath(projectId: string, from: string, to: string) {
    return apiRequest<{ from: string; to: string; copiedFiles: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/files/copy`,
      { method: 'POST', body: { from, to } },
    );
  },

  movePath(projectId: string, from: string, to: string) {
    return apiRequest<{ from: string; to: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/files/move`,
      { method: 'POST', body: { from, to } },
    );
  },

  getIdeState(projectId: string) {
    return apiRequest<{ state: IdeWorkspaceStateRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/state`,
    );
  },

  recordRecentOpen(projectId: string, path: string) {
    return apiRequest<{ state: IdeWorkspaceStateRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/recent-open`,
      { method: 'POST', body: { path } },
    );
  },

  toggleFavorite(projectId: string, path: string) {
    return apiRequest<{ state: IdeWorkspaceStateRecord; favorited: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/favorite`,
      { method: 'POST', body: { path } },
    );
  },

  saveOpenTabs(projectId: string, tabs: IdeEditorTab[], activeTabPath: string | null) {
    return apiRequest<{ state: IdeWorkspaceStateRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/tabs`,
      { method: 'PUT', body: { tabs, activeTabPath } },
    );
  },

  searchWorkspace(
    projectId: string,
    payload: {
      query: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      isRegex?: boolean;
      extensions?: string[];
      excludePatterns?: string[];
      maxMatches?: number;
    },
  ) {
    return apiRequest<{ result: WorkspaceSearchResult }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/search`,
      { method: 'POST', body: payload },
    );
  },

  previewReplace(
    projectId: string,
    payload: {
      query: string;
      replacement: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      isRegex?: boolean;
      extensions?: string[];
      excludePatterns?: string[];
      targetPath?: string;
      targetLine?: number;
      targetColumn?: number;
    },
  ) {
    return apiRequest<{ preview: WorkspaceReplaceResult }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/replace-preview`,
      { method: 'POST', body: payload },
    );
  },

  executeReplace(
    projectId: string,
    payload: {
      query: string;
      replacement: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      isRegex?: boolean;
      extensions?: string[];
      excludePatterns?: string[];
      targetPath?: string;
      targetLine?: number;
      targetColumn?: number;
    },
  ) {
    return apiRequest<{ result: WorkspaceReplaceResult }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/replace`,
      { method: 'POST', body: payload },
    );
  },

  getFileOutline(projectId: string, path: string) {
    return apiRequest<{ outline: FileOutlineResponse }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/outline?path=${encodeURIComponent(path)}`,
    );
  },

  searchSymbols(projectId: string, query: string, limit = 80) {
    return apiRequest<{ symbols: FileSymbolOutlineItem[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/symbols?q=${encodeURIComponent(query)}&limit=${limit}`,
    );
  },

  findDefinition(projectId: string, path: string, symbol: string) {
    return apiRequest<{ result: CodeNavigationResult }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/definition?path=${encodeURIComponent(path)}&symbol=${encodeURIComponent(symbol)}`,
    );
  },

  findReferences(projectId: string, path: string, symbol: string) {
    return apiRequest<{ result: CodeNavigationResult }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/references?path=${encodeURIComponent(path)}&symbol=${encodeURIComponent(symbol)}`,
    );
  },

  runDiagnostics(projectId: string, includeTypeCheck = false) {
    return apiRequest<{ report: WorkspaceDiagnosticsReport }>(
      `/api/projects/${encodeURIComponent(projectId)}/ide/diagnostics?typeCheck=${includeTypeCheck ? '1' : '0'}`,
    );
  },

  updateTerminalSession(
    projectId: string,
    sessionId: string,
    payload: { title?: string; cols?: number; rows?: number },
  ) {
    return apiRequest<{ session: TerminalSessionRecord }>(
      `/api/projects/${encodeURIComponent(projectId)}/terminal/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'PATCH', body: payload },
    );
  },

  getTerminalHistory(projectId: string, opts?: { terminalSessionId?: string; search?: string; limit?: number }) {
    const params = new URLSearchParams();
    if (opts?.terminalSessionId) params.set('terminalSessionId', opts.terminalSessionId);
    if (opts?.search) params.set('search', opts.search);
    if (opts?.limit) params.set('limit', String(opts.limit));
    return apiRequest<{
      history: Array<{
        command: string;
        shell: string;
        cwd: string;
        status: string;
        startedAt: string;
        exitCode: number | null;
      }>;
    }>(`/api/projects/${encodeURIComponent(projectId)}/terminal/history?${params.toString()}`);
  },

  getLayoutPreferences() {
    return apiRequest<{ preferences: IdeLayoutPreferences }>('/api/ide/preferences');
  },

  saveLayoutPreferences(patch: Partial<IdeLayoutPreferences>) {
    return apiRequest<{ preferences: IdeLayoutPreferences }>('/api/ide/preferences', {
      method: 'PUT',
      body: patch,
    });
  },

  resetLayoutPreferences() {
    return apiRequest<{ preferences: IdeLayoutPreferences }>('/api/ide/preferences/reset', {
      method: 'POST',
      body: {},
    });
  },

  getKeyboardShortcuts() {
    return apiRequest<{ shortcuts: KeyboardShortcutBinding[] }>('/api/ide/shortcuts');
  },

  saveKeyboardShortcuts(bindings: Array<{ commandId: string; keys: string }>) {
    return apiRequest<{ shortcuts: KeyboardShortcutBinding[] }>('/api/ide/shortcuts', {
      method: 'PUT',
      body: { bindings },
    });
  },

  resetKeyboardShortcuts() {
    return apiRequest<{ shortcuts: KeyboardShortcutBinding[] }>('/api/ide/shortcuts/reset', {
      method: 'POST',
      body: {},
    });
  },

  listExtensions() {
    return apiRequest<{ extensions: LocalExtensionRecord[] }>('/api/extensions');
  },

  installExtension(manifest: LocalExtensionManifest | Record<string, unknown>, sourcePath?: string) {
    return apiRequest<{ extension: LocalExtensionRecord }>('/api/extensions/install', {
      method: 'POST',
      body: { manifest, sourcePath },
    });
  },

  updateExtension(
    id: string,
    payload: { enabled?: boolean; settingsValues?: Record<string, boolean | string | number> },
  ) {
    return apiRequest<{ extension: LocalExtensionRecord }>(
      `/api/extensions/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: payload },
    );
  },

  uninstallExtension(id: string) {
    return apiRequest<{ deleted: boolean }>(`/api/extensions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listTemplates() {
    return apiRequest<{ templates: ProjectTemplateDefinition[] }>('/api/templates');
  },

  previewTemplate(payload: {
    templateId: ProjectTemplateId;
    projectName: string;
    destinationDirName?: string;
  }) {
    return apiRequest<{ preview: ProjectTemplatePreviewResponse }>('/api/templates/preview', {
      method: 'POST',
      body: payload,
    });
  },

  createFromTemplate(payload: {
    templateId: ProjectTemplateId;
    projectName: string;
    destinationDirName?: string;
    confirmed: boolean;
    description?: string;
  }) {
    return apiRequest<{ project: ProjectRecord; createdFiles: string[] }>('/api/templates/create', {
      method: 'POST',
      body: payload,
    });
  },
};




