export type NavSection =
  | 'dashboard'
  | 'projects'
  | 'assistant'
  | 'workspace'
  | 'sessions'
  | 'memory'
  | 'github'
  | 'tasks'
  | 'terminal'
  | 'backups'
  | 'setup'
  | 'settings';

export interface SmartCodeUser {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
}

export type AiProviderId = 'openai_codex' | 'openai_api' | 'gemini';

export type CodexAuthState =
  | 'authenticated'
  | 'unauthenticated'
  | 'expired'
  | 'revoked'
  | 'invalid'
  | 'cli_missing'
  | 'unknown';

export type ProviderErrorCode =
  | 'CODEX_CLI_NOT_INSTALLED'
  | 'CODEX_NOT_AUTHENTICATED'
  | 'AUTH_EXPIRED'
  | 'PROVIDER_UNAVAILABLE'
  | 'INVALID_API_KEY'
  | 'RATE_LIMIT_EXCEEDED'
  | 'INSUFFICIENT_QUOTA'
  | 'NETWORK_TIMEOUT'
  | 'CONNECTION_INTERRUPTED'
  | 'CONTEXT_LIMIT_EXCEEDED'
  | 'UNSUPPORTED_MODEL'
  | 'MALFORMED_RESPONSE'
  | 'CANCELLED'
  | 'PROVIDER_PROCESS_CRASH'
  | 'LOCAL_MODE_BLOCKED'
  | 'UNKNOWN_PROVIDER_ERROR';

export interface StructuredProviderError {
  code: ProviderErrorCode;
  provider: AiProviderId | string;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
  recoverySteps: string[];
}

export interface ProviderUsageMetadata {
  provider: AiProviderId;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  durationMs: number;
}

export interface ProviderDescriptor {
  id: AiProviderId;
  name: string;
  authMethodLabel: string;
  cliInstalled?: boolean;
  cliVersion?: string | null;
  configured: boolean;
  authenticated: boolean;
  operational: boolean;
  model: string;
  supportsStreaming: boolean;
  supportsSessionContinuity: boolean;
  supportsCancellation: boolean;
  maxContextTokens: number;
  statusLabel: string;
  billingDisclosure: string;
  lastVerifiedAt: string;
  lastRequestSucceeded: boolean | null;
  lastRequestAt: string | null;
  lastError: string | null;
  recoverySteps: string[];
}

export type AgentRunState =
  | 'queued'
  | 'analyzing'
  | 'waiting_for_authorization'
  | 'running'
  | 'waiting_for_review'
  | 'applying_changes'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AgentRunRecord {
  id: string;
  projectId: string;
  sessionId: string;
  provider: AiProviderId;
  model: string;
  prompt: string;
  state: AgentRunState;
  planSteps: string[];
  contextTokens: number;
  contextLimit: number;
  contextTrimmed: boolean;
  contextWarning: string | null;
  usage: ProviderUsageMetadata | null;
  errorCode: ProviderErrorCode | null;
  errorMessage: string | null;
  recoverySteps: string[];
  stagedCount: number;
  appliedCount: number;
  verified: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface IntegrationStatus {
  provider: 'openai_codex' | 'openai_api' | 'vscode' | 'github' | 'gemini';
  name: string;
  status: 'connected' | 'ready' | 'disconnected' | 'unconfigured' | 'error';
  accountLabel: string | null;
  details: string;
  requiresSetup?: string[];
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  description: string;
  techStack: string[];
  status: 'active' | 'archived';
  activeSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryDecision {
  id: string;
  title: string;
  rationale: string;
  createdAt: string;
}

export interface MemoryIssue {
  id: string;
  title: string;
  severity: 'low' | 'medium' | 'high';
  status: 'open' | 'resolved';
  notes: string;
}

export interface ErrorHistoryEntry {
  id: string;
  source: string;
  message: string;
  resolution?: string;
  occurredAt: string;
}

export type MemoryCategory =
  | 'project_overview'
  | 'project_objectives'
  | 'architecture_decisions'
  | 'technology_stack'
  | 'coding_conventions'
  | 'important_files'
  | 'database_structure'
  | 'api_structure'
  | 'dependencies'
  | 'completed_features'
  | 'pending_features'
  | 'known_bugs'
  | 'resolved_bugs'
  | 'technical_limitations'
  | 'user_requirements'
  | 'implementation_decisions'
  | 'deployment_config'
  | 'testing_verification';

export type MemoryVerificationStatus =
  | 'verified_fact'
  | 'ai_assumption'
  | 'user_requirement'
  | 'pending_decision'
  | 'outdated'
  | 'superseded';

export interface MemoryEntryRecord {
  id: string;
  projectId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  sourceReference: string;
  importanceScore: number;
  verificationStatus: MemoryVerificationStatus;
  relatedFiles: string[];
  relatedTaskIds: string[];
  relatedSessionIds: string[];
  relatedRunId: string | null;
  conflictWithIds: string[];
  supersededById: string | null;
  outdatedReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryVersionRecord {
  id: string;
  memoryId: string;
  projectId: string;
  version: number;
  category: MemoryCategory;
  title: string;
  content: string;
  importanceScore: number;
  verificationStatus: MemoryVerificationStatus;
  relatedFiles: string[];
  changeReason: string;
  changedBy: string;
  createdAt: string;
}

export interface MemoryProposalRecord {
  id: string;
  projectId: string;
  sessionId: string | null;
  runId: string | null;
  targetMemoryId: string | null;
  category: MemoryCategory;
  title: string;
  content: string;
  sourceReference: string;
  importanceScore: number;
  verificationStatus: MemoryVerificationStatus;
  relatedFiles: string[];
  relatedTaskIds: string[];
  contradictionReason: string | null;
  conflictingMemoryIds: string[];
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt: string | null;
}

export interface MemoryRetrievalMatch {
  memory: MemoryEntryRecord;
  score: number;
  matchedTerms: string[];
  reasons: string[];
}

export interface ConversationSummaryRecord {
  id: string;
  projectId: string;
  sessionId: string;
  objective: string;
  keyRequirements: string[];
  implementationDecisions: string[];
  unresolvedQuestions: string[];
  completedTasks: string[];
  pendingTasks: string[];
  relatedFiles: string[];
  summaryText: string;
  estimatedTokens: number;
  createdAt: string;
}

export interface SessionContextHealth {
  sessionId: string;
  provider: AiProviderId;
  estimatedTokens: number;
  contextLimit: number;
  usagePercent: number;
  approachingLimit: boolean;
  needsContinuation: boolean;
  messageCount: number;
  notice: string | null;
  limitDisclaimer: string;
}

export type KnowledgeNodeType =
  | 'project'
  | 'file'
  | 'module'
  | 'dependency'
  | 'feature'
  | 'task'
  | 'conversation'
  | 'decision'
  | 'bug'
  | 'test';

export interface KnowledgeNodeRecord {
  id: string;
  projectId: string;
  nodeType: KnowledgeNodeType;
  label: string;
  externalRef: string;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEdgeRecord {
  id: string;
  projectId: string;
  fromNodeId: string;
  toNodeId: string;
  relation: string;
  weight: number;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface KnowledgeQueryResult {
  projectId: string;
  focusNode: KnowledgeNodeRecord | null;
  nodes: KnowledgeNodeRecord[];
  edges: KnowledgeEdgeRecord[];
  grouped: {
    files: KnowledgeNodeRecord[];
    modules: KnowledgeNodeRecord[];
    dependencies: KnowledgeNodeRecord[];
    features: KnowledgeNodeRecord[];
    tasks: KnowledgeNodeRecord[];
    conversations: KnowledgeNodeRecord[];
    decisions: KnowledgeNodeRecord[];
    bugs: KnowledgeNodeRecord[];
    tests: KnowledgeNodeRecord[];
  };
}

export interface ProjectMemoryRecord {
  projectId: string;
  overview: string;
  requirements: string[];
  techStack: string[];
  folderStructure: string[];
  architecture: string;
  decisions: MemoryDecision[];
  knownIssues: MemoryIssue[];
  errorHistory: ErrorHistoryEntry[];
  lastWorkingState: string;
  currentTaskId: string | null;
  updatedAt: string;
}

export interface TaskRecord {
  id: string;
  projectId: string;
  sessionId: string | null;
  title: string;
  description: string;
  status:
    | 'pending'
    | 'queued'
    | 'analyzing'
    | 'waiting_for_authorization'
    | 'running'
    | 'in_progress'
    | 'waiting_for_review'
    | 'applying_changes'
    | 'verifying'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted';
  priority: 'low' | 'medium' | 'high';
  filesTouched: string[];
  verificationOutput: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiSessionRecord {
  id: string;
  projectId: string;
  title: string;
  provider: string;
  model?: string;
  status: 'active' | 'paused' | 'completed' | 'interrupted';
  summary: string;
  currentTaskId: string | null;
  providerThreadId?: string | null;
  contextTokens?: number;
  contextLimit?: number;
  contextWarning?: string | null;
  pinned?: boolean;
  archived?: boolean;
  archivedAt?: string | null;
  parentSessionId?: string | null;
  continuationSummaryId?: string | null;
  relatedFiles?: string[];
  lastTaskStatus?: TaskRecord['status'] | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SessionMessageRecord {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ApprovalRecord {
  id: string;
  projectId: string;
  sessionId: string | null;
  actionType: 'terminal_command' | 'file_delete' | 'file_write' | 'git_push' | 'github_pr';
  title: string;
  description: string;
  payload: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt: string | null;
}

export interface TerminalLogRecord {
  id: string;
  projectId: string;
  command: string;
  shell: string;
  status: 'pending_approval' | 'running' | 'completed' | 'failed' | 'cancelled' | 'rejected';
  requiresApproval: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs?: number | null;
}

export interface BackupRecord {
  id: string;
  projectId: string;
  label: string;
  triggerType: 'auto_checkpoint' | 'before_change' | 'manual' | 'crash_recovery' | 'upgrade_backup';
  fileCount: number;
  summary: string;
  createdAt: string;
}

export interface BackupRestoreConflict {
  path: string;
  workspaceModifiedAt: string;
  backupCreatedAt: string;
  reason: string;
}

export interface ActivityLogRecord {
  id: string;
  projectId: string | null;
  category: string;
  message: string;
  severity: 'info' | 'success' | 'warning' | 'error';
  createdAt: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modifiedAt?: string;
  hasChildren?: boolean;
  loaded?: boolean;
  excludedFromAi?: boolean;
  children?: FileTreeNode[];
}

export interface FileSearchMatch {
  path: string;
  line: number;
  preview: string;
}

export interface RecentFileEntry {
  path: string;
  size: number;
  modifiedAt: string;
  excludedFromAi?: boolean;
}

export interface FileChangeHistoryRecord {
  id: string;
  projectId: string;
  path: string;
  eventType: 'created' | 'modified' | 'deleted' | 'renamed' | 'folder_created';
  source: 'smartcode' | 'vscode' | 'ai_agent' | 'external';
  previousPath: string | null;
  contentHash: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

export interface FileConflictDetail {
  path: string;
  expectedHash: string;
  currentHash: string;
  currentModifiedAt: string;
  diskContent: string;
  diff: DiffLine[];
  message: string;
}

export interface ProjectSettingsRecord {
  projectId: string;
  excludedPatterns: string[];
  autoSyncVSCode: boolean;
  reviewChangesBeforeApply: boolean;
  defaultProvider: AiProviderId;
  defaultShell: string;
  maxIndexFiles: number;
  updatedAt: string;
}

export interface StagedChangeRecord {
  id: string;
  projectId: string;
  sessionId: string | null;
  runId: string | null;
  action: 'write' | 'delete';
  path: string;
  proposedContent: string | null;
  baseHash: string | null;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  diff: DiffLine[];
  createdAt: string;
  resolvedAt: string | null;
}

export interface ProjectContextOverview {
  projectId: string;
  projectName: string;
  rootPath: string;
  generatedAt: string;
  totalIndexedFiles: number;
  truncatedIndex: boolean;
  languages: Array<{ language: string; fileCount: number; percentage: number }>;
  frameworks: string[];
  packageManagers: string[];
  manifests: Array<{ path: string; name?: string; version?: string; scripts: string[] }>;
  dependencies: string[];
  devDependencies: string[];
  entryPoints: string[];
  configFiles: string[];
  testFiles: string[];
  importantFiles: Array<{ path: string; reason: string; size: number }>;
  excludedSecretFilesCount: number;
  gitSummary: {
    isGitRepo: boolean;
    branch: string | null;
    changedFilesCount: number;
    latestCommit: string | null;
  };
  summaryText: string;
}

export interface VSCodeWorkspaceFolderInfo {
  name: string;
  path: string;
}

export interface VSCodeInboundAction {
  id: string;
  command:
    | 'analyze_project'
    | 'explain_selection'
    | 'fix_selection'
    | 'send_selection_to_ai'
    | 'continue_current_task'
    | 'view_project_memory';
  projectId: string | null;
  workspacePath: string;
  filePath?: string;
  selectionText?: string;
  startLine?: number;
  endLine?: number;
  diagnosticsSummary?: string;
  summary: string;
  createdAt: string;
}

export interface DiffLine {
  type: 'context' | 'added' | 'removed';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export type ExecutionMode = 'local' | 'cloud_ai';

export interface ExecutionPolicy {
  executionMode: ExecutionMode;
  cloudAiAuthorized: boolean;
  authorizedAt: string | null;
  authorizedProvider: AiProviderId | 'any' | null;
}

export interface TransmissionDisclosure {
  executionMode: ExecutionMode;
  cloudAiAuthorized: boolean;
  provider: AiProviderId;
  model?: string;
  destinationHost: string;
  smartcodeHostedServerUpload: false;
  filesIncluded: Array<{ path: string; bytesSent: number }>;
  excludedSecretFilesCount?: number;
  memorySummaryChars: number;
  estimatedTokens: number;
  contextLimit?: number;
  contextPercent?: number;
  willTrimContext?: boolean;
  contextWarning?: string | null;
  billingNote?: string;
  policyNote: string;
}

export interface CodexDetailedStatus {
  cliInstalled: boolean;
  cliVersion: string | null;
  chatGptOAuthAuthenticated: boolean;
  chatGptOAuthStatusText: string;
  authState: CodexAuthState;
  operational: boolean;
  connectionStatus: 'connected' | 'not_authenticated' | 'expired' | 'revoked' | 'cli_missing' | 'error';
  lastVerifiedAt: string;
  lastRequestSucceeded: boolean | null;
  lastRequestAt: string | null;
  lastError: string | null;
  loginInProgress: boolean;
  loginNotice: string | null;
  sdkAvailable: boolean;
  apiKeyConfigured: boolean;
  preferredAuthMethod: 'chatgpt_oauth_cli' | 'openai_api_key' | 'unauthenticated';
  model: string;
  billingNote: string;
  setupInstructions: string[];
  recoveryInstructions: string[];
}

export interface RunningCommandSummary {
  logId: string;
  projectId: string;
  command: string;
  startedAt: string;
}

export interface SetupDependencyCheck {
  id: 'node' | 'git' | 'vscode' | 'codex_cli' | 'codex_auth';
  name: string;
  status: 'ready' | 'missing' | 'unauthenticated' | 'outdated';
  detectedVersion: string | null;
  details: string;
  requiredFor: string;
  installCommands: string[];
}

export interface SetupWorkspaceCandidate {
  path: string;
  label: string;
  exists: boolean;
  writable: boolean;
  projectCount: number;
}

export interface SetupEnvironmentReport {
  platform: string;
  arch: string;
  appVersion: string;
  setupCompleted: boolean;
  setupCompletedAt: string | null;
  dataDir: string;
  workspacesDir: string;
  dependencies: SetupDependencyCheck[];
  workspaceDirectories: SetupWorkspaceCandidate[];
  checkedAt: string;
}

export interface VSCodeBridgeStatus {
  vscodeInstalled: boolean;
  vscodeVersion: string | null;
  extensionConnected: boolean;
  authRequired: boolean;
  connectedWorkspaces: Array<{
    clientId: string;
    workspaceName: string;
    workspacePath: string;
    workspaceFolders: VSCodeWorkspaceFolderInfo[];
    connectedAt: string;
    diagnosticsCount: number;
  }>;
  diagnostics: Array<{
    file: string;
    line: number;
    severity: 'error' | 'warning' | 'info';
    message: string;
    source?: string;
  }>;
  recentEvents: Array<{
    timestamp: string;
    type: string;
    detail: string;
  }>;
  recentCommands: VSCodeInboundAction[];
  bridgeEndpoint: string;
}

export interface GitLocalStatus {
  isGitRepo: boolean;
  branch: string | null;
  branches: string[];
  changedFiles: Array<{ status: string; path: string }>;
  commits: Array<{ hash: string; message: string; author: string; date: string }>;
  remoteUrl: string | null;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: string;
  body: string;
  labels: string[];
  htmlUrl: string;
  createdAt: string;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  cloneUrl: string;
  openIssuesCount: number;
  updatedAt: string;
}

export interface DashboardSummary {
  activeProject: ProjectRecord | null;
  projectsCount: number;
  executionPolicy: ExecutionPolicy;
  integrations: IntegrationStatus[];
  taskStats: {
    total: number;
    completed: number;
    pending: number;
    inProgress: number;
    failed: number;
    interrupted: number;
    progressPercent: number;
  };
  currentTask: TaskRecord | null;
  activeSession: AiSessionRecord | null;
  pendingApprovalsCount: number;
  runningCommands: RunningCommandSummary[];
  recentFileChanges: ActivityLogRecord[];
  recentActivity: ActivityLogRecord[];
  gitStatus: GitLocalStatus | null;
  backupsCount: number;
}
