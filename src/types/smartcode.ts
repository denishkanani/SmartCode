export type NavSection =
  | 'dashboard'
  | 'projects'
  | 'assistant'
  | 'multi_agent'
  | 'dev_intelligence'
  | 'ai_workbench'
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
  provider:
    | 'local_agents'
    | 'chatgpt_manual'
    | 'openai_codex'
    | 'openai_api'
    | 'vscode'
    | 'github'
    | 'gemini';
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
  | 'test'
  | 'commit'
  | 'branch'
  | 'issue'
  | 'pull_request'
  | 'route'
  | 'model'
  | 'symbol';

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
  parentTaskId?: string | null;
  dependsOnTaskIds?: string[];
  blockedReason?: string | null;
  planId?: string | null;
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
  actionType:
    | 'terminal_command'
    | 'file_delete'
    | 'file_write'
    | 'git_push'
    | 'git_push_force'
    | 'git_branch_delete'
    | 'github_pr'
    | 'github_pr_merge'
    | 'github_issue_write';
  title: string;
  description: string;
  payload: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt: string | null;
}

export type CommandClassification = 'safe' | 'review_required' | 'high_risk';

export type TerminalApprovalPolicy = 'auto_safe' | 'standard' | 'strict_review_all';

export type TerminalSessionStatus = 'ready' | 'running' | 'closed' | 'crashed';

export interface TerminalSessionRecord {
  id: string;
  projectId: string;
  title: string;
  shell: string;
  cwd: string;
  status: TerminalSessionStatus;
  pid: number | null;
  activeLogId: string | null;
  lastExitCode: number | null;
  lastCommand: string | null;
  cols?: number;
  rows?: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface TerminalLogRecord {
  id: string;
  projectId: string;
  terminalSessionId?: string | null;
  cwd?: string;
  pid?: number | null;
  command: string;
  shell: string;
  classification?: CommandClassification;
  status: 'pending_approval' | 'running' | 'completed' | 'failed' | 'cancelled' | 'rejected';
  requiresApproval: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  stdoutTotalBytes?: number;
  stderrTotalBytes?: number;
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
  terminalApprovalPolicy?: TerminalApprovalPolicy;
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
  terminalSessionId?: string | null;
  projectId: string;
  pid?: number | null;
  cwd?: string;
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

export interface GitInstallationInfo {
  installed: boolean;
  version: string | null;
}

export interface GitChangedFileEntry {
  status: string;
  indexStatus: string;
  workTreeStatus: string;
  path: string;
  previousPath?: string | null;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitCommitSummary {
  hash: string;
  fullHash?: string;
  message: string;
  author: string;
  authorEmail?: string;
  date: string;
}

export interface GitRemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface GitBranchDetail {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface GitLocalStatus {
  gitInstalled?: boolean;
  gitVersion?: string | null;
  isGitRepo: boolean;
  gitRoot?: string | null;
  isSubdirectoryOfRepo?: boolean;
  branch: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  branches: string[];
  branchDetails?: GitBranchDetail[];
  remotes?: GitRemoteInfo[];
  changedFiles: Array<{ status: string; path: string }>;
  stagedFiles?: GitChangedFileEntry[];
  unstagedFiles?: GitChangedFileEntry[];
  untrackedFiles?: GitChangedFileEntry[];
  conflictedFiles?: GitChangedFileEntry[];
  inMergeConflict?: boolean;
  diffStats?: { additions: number; deletions: number; filesChanged: number };
  commits: GitCommitSummary[];
  remoteUrl: string | null;
  ownerRepo?: string | null;
}

export interface GitFileDiffResult {
  filePath: string;
  staged: boolean;
  baseRef?: string | null;
  targetRef?: string | null;
  additions: number;
  deletions: number;
  diffText: string;
  lines: DiffLine[];
  truncated: boolean;
}

export interface GitCommitDetail {
  hash: string;
  fullHash: string;
  author: string;
  authorEmail: string;
  date: string;
  subject: string;
  body: string;
  files: Array<{ status: string; path: string; additions: number; deletions: number }>;
  diffText: string;
}

export interface GitConflictDetail {
  path: string;
  workingContent: string;
  oursContent: string | null;
  theirsContent: string | null;
  baseContent: string | null;
  conflictBlockCount: number;
}

export interface GitHubIssueComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: string;
  body: string;
  labels: string[];
  assignees?: string[];
  author?: string;
  commentsCount?: number;
  htmlUrl: string;
  createdAt: string;
  updatedAt?: string;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  name: string;
  owner?: string;
  description?: string | null;
  private: boolean;
  defaultBranch: string;
  htmlUrl: string;
  cloneUrl: string;
  openIssuesCount: number;
  stargazersCount?: number;
  updatedAt: string;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  body: string;
  headRef: string;
  baseRef: string;
  author: string;
  merged: boolean;
  mergeable: boolean | null;
  mergeableState: string | null;
  reviewState: string | null;
  ciState: string | null;
  changedFilesCount: number;
  commitsCount: number;
  additions: number;
  deletions: number;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubPullRequestDetail extends GitHubPullRequestSummary {
  files: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
  commits: Array<{ sha: string; message: string; author: string; date: string }>;
  comments: GitHubIssueComment[];
  checks: Array<{ name: string; status: string; conclusion: string | null; detailsUrl?: string | null }>;
}

export interface GitHubAuthStatus {
  connected: boolean;
  accountLogin: string | null;
  accountName?: string | null;
  grantedScopes: string[];
  requiredScopes: string[];
  oauthConfigured: boolean;
  pkceSupported: boolean;
  tokenValid: boolean | null;
  tokenState: 'connected' | 'disconnected' | 'expired_or_revoked' | 'unconfigured';
  callbackUrl: string;
  warning?: string | null;
}

export interface GitHubIssueRunRecord {
  id: string;
  projectId: string;
  ownerRepo: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl: string;
  taskId: string | null;
  status: 'analyzing' | 'staged' | 'verifying' | 'verified' | 'failed';
  analysis: string;
  plan: string[];
  affectedFiles: string[];
  stagedChangeIds: string[];
  verificationCommand: string | null;
  verificationPassed: boolean;
  verificationOutput: string | null;
  prNumber: number | null;
  prUrl: string | null;
  memoryEntryId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubPrDraftRecord {
  id: string;
  projectId: string;
  ownerRepo: string;
  headBranch: string;
  baseBranch: string;
  title: string;
  description: string;
  changedFiles: string[];
  verificationSummary: string;
  risks: string[];
  linkedIssues: number[];
  status: 'draft' | 'approval_pending' | 'published';
  prNumber: number | null;
  prUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitPrPreflight {
  isGitRepo: boolean;
  ownerRepo: string;
  currentBranch: string | null;
  headBranch: string;
  baseBranch: string;
  workingTreeClean: boolean;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  inMergeConflict: boolean;
  commitsCount: number;
  aheadOfBase: number;
  hasRemote: boolean;
  remoteBranchExists: boolean;
  warnings: string[];
  ready: boolean;
}

export interface GitHubWebhookEventRecord {
  id: string;
  deliveryId: string;
  projectId: string | null;
  eventType: string;
  repoFullName: string;
  action: string | null;
  summary: string;
  verifiedSignature: boolean;
  receivedAt: string;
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
  recentProjects?: ProjectRecord[];
  recentlyOpenedFiles?: Array<{ path: string; openedAt: string }>;
  failedTestsCount?: number;
  openTerminalSessionsCount?: number;
  recentWorkflowRuns?: AutomationWorkflowRunRecord[];
  projectHealthSnapshot?: ProjectHealthSnapshot | null;
  diagnosticsSummary?: {
    errors: number;
    warnings: number;
    info: number;
    total: number;
  } | null;
}

// --- Phase 7: Error Detection, Test Automation & Autonomous Debugging ---

export type DetectedErrorCategory =
  | 'typescript_error'
  | 'javascript_runtime_error'
  | 'python_exception'
  | 'python_import_error'
  | 'missing_dependency'
  | 'npm_error'
  | 'build_failure'
  | 'test_failure'
  | 'lint_failure'
  | 'port_conflict'
  | 'missing_env_config'
  | 'database_error'
  | 'permission_error'
  | 'git_error'
  | 'vscode_extension_error'
  | 'unknown_error';

export type DetectedErrorSeverity = 'fatal' | 'error' | 'warning';

export interface DetectedErrorItem {
  id: string;
  category: DetectedErrorCategory;
  code: string | null;
  message: string;
  filePath: string | null;
  line: number | null;
  column: number | null;
  stackTrace: string | null;
  command: string;
  taskId: string | null;
  severity: DetectedErrorSeverity;
  suggestedNextStep: string;
}

export interface ErrorDetectionReport {
  hasErrors: boolean;
  primaryCategory: DetectedErrorCategory | null;
  errors: DetectedErrorItem[];
  warnings: DetectedErrorItem[];
  summary: string;
}

export type DebuggingResolutionStatus =
  | 'unresolved'
  | 'analyzing'
  | 'staged'
  | 'partially_resolved'
  | 'resolved'
  | 'failed'
  | 'retry_limit_reached';

export interface DebuggingIncidentRecord {
  id: string;
  projectId: string;
  taskId: string | null;
  terminalSessionId: string | null;
  terminalLogId: string | null;
  agentRunId: string | null;
  commandExecuted: string;
  errorCategory: DetectedErrorCategory;
  errorDetails: DetectedErrorItem[];
  rootCauseAnalysis: string;
  repairPlan: string[];
  proposedSolution: string;
  stagedChangeIds: string[];
  appliedChanges: string[];
  verificationCommand: string | null;
  verificationResult: string | null;
  verificationExitCode: number | null;
  attemptCount: number;
  maxRetries: number;
  resolutionStatus: DebuggingResolutionStatus;
  memoryEntryId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface DetectedVerificationWorkflow {
  id: string;
  label: string;
  category: 'test' | 'lint' | 'build' | 'typecheck' | 'git' | 'script';
  command: string;
  cwd: string;
  sourceManifest: string;
  classification: CommandClassification;
  requiresApproval: boolean;
  approvalReason: string[];
}

export interface VerificationRunResult {
  workflowId: string | null;
  command: string;
  cwd: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  exitCode: number | null;
  passed: boolean;
  status: TerminalLogRecord['status'];
  output: string;
  stderr: string;
  log: TerminalLogRecord;
  approval?: ApprovalRecord;
  errorReport: ErrorDetectionReport;
}

// --- Phase 9: Advanced AI Model Orchestration, Codebase Intelligence, Coding Agent, Review, Debugging, Planning & Testing ---

export type AiTaskKind =
  | 'quick_qa'
  | 'chat'
  | 'coding'
  | 'planning'
  | 'debugging'
  | 'code_review'
  | 'test_generation'
  | 'architecture_analysis';

export type AiTaskComplexity = 'basic' | 'standard' | 'complex' | 'deep_reasoning';

export interface OrchestratorModelCapability {
  id: string;
  provider: AiProviderId;
  displayName: string;
  tier: 'lightweight' | 'balanced' | 'flagship';
  maxContextTokens: number;
  supportsStreaming: boolean;
  supportsStructuredJson: boolean;
  supportsSessionContinuity: boolean;
  recommendedFor: AiTaskKind[];
  available: boolean;
  unavailableReason: string | null;
}

export interface ModelSelectionDecision {
  taskKind: AiTaskKind;
  complexity: AiTaskComplexity;
  executionMode: ExecutionMode;
  selectedProvider: AiProviderId;
  selectedModel: string;
  fallbackChain: Array<{ provider: AiProviderId; model: string; reason: string }>;
  reason: string;
  cloudTransmissionAllowed: boolean;
  capability: OrchestratorModelCapability | null;
}

export interface AiModelUsageRecord {
  id: string;
  projectId: string | null;
  sessionId: string | null;
  taskKind: string;
  provider: AiProviderId;
  model: string;
  executionMode: ExecutionMode;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number;
  succeeded: boolean;
  fallbackUsed: boolean;
  errorCode: string | null;
  createdAt: string;
}

export interface AiUsageSummary {
  totalCalls: number;
  successfulCalls: number;
  failedCalls: number;
  fallbackCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  byProvider: Array<{
    provider: AiProviderId;
    calls: number;
    totalTokens: number;
    avgDurationMs: number;
  }>;
  recentRecords: AiModelUsageRecord[];
}

export interface CodeSymbolInfo {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'method' | 'route' | 'model';
  filePath: string;
  line: number;
  exported: boolean;
}

export interface ApiRouteInfo {
  method: string;
  path: string;
  filePath: string;
  line: number;
  framework: string;
}

export interface DatabaseModelInfo {
  name: string;
  kind: 'sql_table' | 'orm_model' | 'schema';
  filePath: string;
  line: number;
  fields: string[];
}

export interface FileDependencyEdge {
  fromFile: string;
  toTarget: string;
  resolvedFile: string | null;
  kind: 'internal' | 'external';
}

export interface ArchitecturalProblem {
  id: string;
  severity: 'high' | 'medium' | 'low';
  category:
    | 'circular_dependency'
    | 'oversized_module'
    | 'missing_tests'
    | 'high_coupling'
    | 'error_hotspot'
    | 'security_hygiene'
    | 'duplication';
  title: string;
  description: string;
  affectedFiles: string[];
  recommendation: string;
}

export interface DuplicateCodeCluster {
  id: string;
  fingerprint: string;
  lineCount: number;
  snippetPreview: string;
  occurrences: Array<{ filePath: string; startLine: number; endLine: number }>;
}

export interface DatabaseRelationInfo {
  fromTable: string;
  toTable: string;
  filePath: string;
  line: number;
  kind: 'foreign_key' | 'orm_reference';
}

export interface CodebaseIntelligenceReport {
  projectId: string;
  generatedAt: string;
  incrementalCacheHits: number;
  filesAnalyzed: number;
  totalLinesOfCode: number;
  languages: ProjectContextOverview['languages'];
  frameworks: string[];
  entryPoints: string[];
  symbols: CodeSymbolInfo[];
  apiRoutes: ApiRouteInfo[];
  databaseModels: DatabaseModelInfo[];
  databaseRelations?: DatabaseRelationInfo[];
  duplicateBlocks?: DuplicateCodeCluster[];
  dependencies: FileDependencyEdge[];
  circularDependencies: string[][];
  architecturalProblems: ArchitecturalProblem[];
  architectureSummary: string;
  knowledgeGraphSynced: { nodeCount: number; edgeCount: number } | null;
}

export type DebuggingHypothesisCertainty =
  | 'confirmed_root_cause'
  | 'probable_cause'
  | 'unverified_hypothesis';

export interface DebuggingHypothesis {
  id: string;
  certainty: DebuggingHypothesisCertainty;
  confidence: number;
  title: string;
  explanation: string;
  evidence: string[];
  relatedFiles: Array<{ path: string; line: number | null; snippet?: string }>;
  suggestedSolutions: Array<{
    title: string;
    description: string;
    riskLevel: 'low' | 'medium' | 'high';
    verified: boolean;
  }>;
}

export interface AdvancedDebugInvestigation {
  incident: DebuggingIncidentRecord;
  errorReport: ErrorDetectionReport;
  hypotheses: DebuggingHypothesis[];
  relatedSourceFiles: Array<{ path: string; line: number | null; excerpt: string }>;
  dependencyClues: string[];
  stagedChanges: StagedChangeRecord[];
  verificationStatus: 'unverified' | 'passed' | 'failed';
  aiUsed: boolean;
  providerNotice: string | null;
}

export type CodeReviewScope = 'unstaged' | 'staged' | 'commit' | 'pr' | 'files';

export interface CodeReviewFinding {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  category:
    | 'quality'
    | 'maintainability'
    | 'readability'
    | 'performance'
    | 'security'
    | 'error_handling'
    | 'duplication'
    | 'architecture'
    | 'potential_bug'
    | 'missing_tests';
  filePath: string;
  lineStart: number | null;
  lineEnd: number | null;
  title: string;
  explanation: string;
  suggestedFix: string;
  confidence: number;
}

export interface AiCodeReviewRecord {
  id: string;
  projectId: string;
  scope: CodeReviewScope;
  targetRef: string | null;
  filesReviewed: string[];
  summary: string;
  overallScore: number;
  findings: CodeReviewFinding[];
  aiUsed: boolean;
  provider: string | null;
  model: string | null;
  createdAt: string;
}

export type AgentPlanStepStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface AiExecutionPlanRecord {
  id: string;
  projectId: string;
  sessionId: string | null;
  title: string;
  userRequest: string;
  requirements: string[];
  steps: Array<{
    id: string;
    order: number;
    title: string;
    description: string;
    targetFiles: string[];
    status: AgentPlanStepStatus;
  }>;
  targetFiles: string[];
  status: 'planned' | 'running' | 'waiting_for_review' | 'completed' | 'failed' | 'interrupted';
  iterationCount: number;
  maxIterations: number;
  runId: string | null;
  finalReport: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiExecutionCheckpointRecord {
  id: string;
  planId: string;
  projectId: string;
  iteration: number;
  phase: string;
  summary: string;
  stagedChangeIds: string[];
  verificationPassed: boolean | null;
  stateSnapshot: Record<string, unknown>;
  createdAt: string;
}

export interface AiGeneratedTestProposal {
  id: string;
  projectId: string;
  testType: 'unit' | 'integration' | 'regression';
  targetFiles: string[];
  testFilePath: string;
  framework: string;
  rationale: string;
  edgeCasesCovered: string[];
  stagedChange: StagedChangeRecord | null;
  proposedCode: string;
  executed: boolean;
  executionNote: string;
}

export interface TestCoverageGapReport {
  projectId: string;
  totalSourceFiles: number;
  totalTestFiles: number;
  untestedFiles: Array<{ path: string; reason: string; suggestedTestPath: string }>;
  failedTestHints: string[];
}

// --- Phase 10: Local-First Multi-Agent Software Engineering System & ChatGPT Free Manual Bridge ---

export type LocalAgentRole =
  | 'architect'
  | 'developer'
  | 'tester'
  | 'security_auditor'
  | 'code_reviewer';

export interface LocalAgentProfile {
  role: LocalAgentRole;
  name: string;
  description: string;
  mode: 'read_only' | 'staging_only' | 'verification_only';
  capabilities: string[];
  requiresApprovalForMutations: boolean;
  usesExternalAiApi: false;
}

export type MultiAgentWorkflowStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_review'
  | 'awaiting_chatgpt'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type MultiAgentStepStatus =
  | 'pending'
  | 'in_progress'
  | 'waiting_for_review'
  | 'awaiting_chatgpt'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'interrupted';

export interface MultiAgentStepRecord {
  id: string;
  workflowId: string;
  projectId: string;
  stepOrder: number;
  agentRole: LocalAgentRole;
  title: string;
  instruction: string;
  dependsOnStepIds: string[];
  status: MultiAgentStepStatus;
  outputSummary: string;
  artifacts: Record<string, unknown>;
  stagedChangeIds: string[];
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AgentMessageRecord {
  id: string;
  workflowId: string;
  projectId: string;
  fromAgent: LocalAgentRole | 'orchestrator' | 'user';
  toAgent: LocalAgentRole | 'orchestrator' | 'user';
  messageType: 'handoff' | 'finding' | 'proposal' | 'verification' | 'gate' | 'error';
  content: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MultiAgentWorkflowRecord {
  id: string;
  projectId: string;
  title: string;
  userRequest: string;
  status: MultiAgentWorkflowStatus;
  iterationCount: number;
  maxIterations: number;
  currentStepId: string | null;
  selectedFiles: string[];
  requiresHumanReview: boolean;
  bridgeSessionId: string | null;
  verificationPassed: boolean | null;
  finalReport: string | null;
  steps: MultiAgentStepRecord[];
  messages: AgentMessageRecord[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type ChatGptBridgeStatus =
  | 'awaiting_response'
  | 'staged_for_review'
  | 'approved'
  | 'applied'
  | 'verified'
  | 'verification_failed'
  | 'rejected';

export interface ChatGptBridgeSessionRecord {
  id: string;
  projectId: string;
  workflowId: string | null;
  title: string;
  taskDescription: string;
  selectedFiles: string[];
  exportedPrompt: string;
  importedResponse: string | null;
  parsedOperations: Array<{
    action: 'create' | 'modify' | 'delete';
    path: string;
    content?: string;
    reason: string;
  }>;
  stagedChangeIds: string[];
  rejectedPaths: Array<{ path: string; reason: string }>;
  injectionDetected: boolean;
  injectionReasons: string[];
  secretsRedacted: boolean;
  status: ChatGptBridgeStatus;
  verificationCommand: string | null;
  verificationPassed: boolean | null;
  verificationOutput: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SecurityAuditSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface SecurityAuditFinding {
  id: string;
  severity: SecurityAuditSeverity;
  category:
    | 'exposed_secret'
    | 'insecure_config'
    | 'unsafe_sink'
    | 'command_injection_risk'
    | 'xss_risk'
    | 'sql_injection_risk'
    | 'dependency_risk'
    | 'filesystem_permission';
  filePath: string;
  line: number | null;
  title: string;
  description: string;
  evidencePreview: string;
  remediation: string;
}

export interface SecurityAuditReport {
  id: string;
  projectId: string;
  filesScanned: number;
  score: number;
  summary: string;
  findings: SecurityAuditFinding[];
  countsBySeverity: Record<SecurityAuditSeverity, number>;
  createdAt: string;
}

// --- Phase 11: Advanced Local Development Intelligence & Automation ---

export interface ProjectConfigFileInfo {
  path: string;
  kind: 'package_manifest' | 'tsconfig' | 'bundler' | 'linter' | 'ci_workflow' | 'container' | 'other';
}

export interface OrphanedFileInfo {
  path: string;
  extension: string;
  sizeBytes: number;
  reason: string;
}

export interface ProjectMapReport {
  id: string;
  projectId: string;
  generatedAt: string;
  workspaceRoot: string;
  incrementalMeta: {
    totalIndexedFiles: number;
    analyzedCodeFiles: number;
    cacheHits: number;
    cacheMisses: number;
    skippedSecretFiles: number;
    truncated: boolean;
  };
  languages: ProjectContextOverview['languages'];
  frameworks: string[];
  entryPoints: string[];
  configFiles: ProjectConfigFileInfo[];
  testWorkflows: DetectedVerificationWorkflow[];
  orphanedFiles: OrphanedFileInfo[];
  symbols: CodeSymbolInfo[];
  apiRoutes: ApiRouteInfo[];
  databaseModels: DatabaseModelInfo[];
  databaseRelations: DatabaseRelationInfo[];
  dependencies: FileDependencyEdge[];
  circularDependencies: string[][];
  architecturalProblems: ArchitecturalProblem[];
  duplicateBlocks: DuplicateCodeCluster[];
  architectureSummary: string;
  knowledgeGraphSynced: { nodeCount: number; edgeCount: number } | null;
  usesExternalAiApi: false;
}

export type DependencyRiskLevel = 'critical' | 'high' | 'medium' | 'low' | 'none';
export type DependencyItemKind =
  | 'direct'
  | 'dev'
  | 'transitive'
  | 'missing'
  | 'duplicate'
  | 'unused'
  | 'conflict';

export interface DependencyItem {
  name: string;
  version: string;
  resolvedVersion: string | null;
  kind: DependencyItemKind;
  scope: 'dependencies' | 'devDependencies' | 'peerDependencies' | 'transitive' | 'unresolved';
  usageCount: number;
  usedInFiles: string[];
  riskClassification: DependencyRiskLevel;
  riskReasons: string[];
  evidence: string;
  suggestedAction: string;
  license: string | null;
}

export interface DependencyAnalysisReport {
  id: string;
  projectId: string;
  generatedAt: string;
  manifestsInspected: string[];
  lockfilePresent: boolean;
  nodeModulesInspected: boolean;
  totalDirect: number;
  totalDev: number;
  totalTransitive: number;
  unusedCount: number;
  missingCount: number;
  duplicateCount: number;
  circularImportCount: number;
  highRiskCount: number;
  items: DependencyItem[];
  circularDependencies: string[][];
  missingImports: Array<{ specifier: string; importedBy: string; line: number }>;
  riskyScripts: Array<{
    manifestPath: string;
    scriptName: string;
    command: string;
    reason: string;
    severity: 'high' | 'medium';
  }>;
  summary: string;
  usesExternalAiApi: false;
}

export type RefactorKind =
  | 'rename_symbol'
  | 'extract_function'
  | 'extract_class'
  | 'remove_duplicate_code'
  | 'simplify_function'
  | 'organize_imports'
  | 'remove_dead_code'
  | 'split_oversized_module';

export type RefactoringProposalStatus =
  | 'pending_approval'
  | 'approved_applied'
  | 'applied_verified'
  | 'verification_failed'
  | 'rejected';

export interface RefactorDiffPreview {
  filePath: string;
  action: 'create' | 'modify';
  beforePreview: string;
  afterPreview: string;
  diffLines: Array<{ type: 'context' | 'add' | 'remove'; text: string }>;
}

export interface RefactoringProposalRecord {
  id: string;
  projectId: string;
  kind: RefactorKind;
  title: string;
  description: string;
  targetFiles: string[];
  symbolName: string | null;
  replacementName: string | null;
  affectedFileCount: number;
  stagedChangeIds: string[];
  previews: RefactorDiffPreview[];
  status: RefactoringProposalStatus;
  backupId: string | null;
  verificationPassed: boolean | null;
  verificationOutput: string | null;
  warnings: string[];
  createdAt: string;
  updatedAt: string;
}

export type RegressionCertainty = 'confirmed_failure' | 'possible_risk';
export type RegressionSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface RegressionFinding {
  id: string;
  certainty: RegressionCertainty;
  severity: RegressionSeverity;
  category:
    | 'removed_export'
    | 'signature_change'
    | 'api_route_change'
    | 'schema_change'
    | 'broken_import'
    | 'test_failure'
    | 'high_blast_radius';
  filePath: string;
  symbolName: string | null;
  title: string;
  description: string;
  evidence: string;
  impactedModules: string[];
  impactedTests: string[];
  recommendedChecks: string[];
}

export interface RegressionReportRecord {
  id: string;
  projectId: string;
  generatedAt: string;
  comparisonMode: 'working_tree' | 'staged' | 'commit_range';
  baseRef: string | null;
  targetRef: string | null;
  changedFiles: string[];
  impactedModules: string[];
  impactedTests: string[];
  confirmedFailures: RegressionFinding[];
  possibleRisks: RegressionFinding[];
  countsBySeverity: Record<RegressionSeverity, number>;
  riskScore: number;
  summary: string;
  usesExternalAiApi: false;
}

export type PerformanceCategory =
  | 'oversized_module'
  | 'high_complexity'
  | 'deep_nesting'
  | 'nested_loop'
  | 'blocking_sync_io'
  | 'memory_leak_risk'
  | 'db_query_pattern'
  | 'repeated_loop_work'
  | 'bundle_size'
  | 'heavy_dependency';

export interface PerformanceFinding {
  id: string;
  kind: 'measured_issue' | 'static_warning' | 'optimization_suggestion';
  severity: 'high' | 'medium' | 'low' | 'info';
  category: PerformanceCategory;
  filePath: string;
  line: number | null;
  metricLabel: string;
  metricValue: string;
  title: string;
  description: string;
  evidence: string;
  verified: boolean;
}

export interface BundleAssetStat {
  filePath: string;
  sizeBytes: number;
  kind: 'js' | 'css' | 'asset' | 'other';
}

export interface PerformanceReportRecord {
  id: string;
  projectId: string;
  generatedAt: string;
  filesAnalyzed: number;
  bundleInspected: boolean;
  totalBundleBytes: number;
  bundleAssets: BundleAssetStat[];
  measuredIssues: PerformanceFinding[];
  staticWarnings: PerformanceFinding[];
  optimizationSuggestions: PerformanceFinding[];
  hotspots: Array<{
    filePath: string;
    lines: number;
    maxComplexity: number;
    maxNesting: number;
  }>;
  summary: string;
  usesExternalAiApi: false;
}

export type DocumentationSectionKey =
  | 'architecture_overview'
  | 'module_index'
  | 'api_reference'
  | 'database_schema'
  | 'exports_reference'
  | 'dependencies_guide'
  | 'setup_testing_security'
  | 'recent_changes';

export interface DocumentationSection {
  key: DocumentationSectionKey;
  title: string;
  markdown: string;
  verifiedFactCount: number;
  unverifiedNotesCount: number;
  sourceFiles: string[];
}

export interface DocumentationArtifactRecord {
  id: string;
  projectId: string;
  targetPath: string;
  title: string;
  sectionsIncluded: DocumentationSectionKey[];
  markdown: string;
  sections: DocumentationSection[];
  stagedChangeId: string | null;
  requiresApproval: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ErrorCorrelationCluster {
  id: string;
  signature: string;
  category: DetectedErrorCategory;
  occurrences: number;
  unresolvedCount: number;
  status: 'unresolved' | 'recurring' | 'resolved';
  firstSeenAt: string;
  latestSeenAt: string;
  messageSample: string;
  affectedFiles: string[];
  linkedCommits: Array<{
    hash: string;
    subject: string;
    date: string;
    matchedFiles: string[];
  }>;
  linkedTerminalLogIds: string[];
  linkedIncidentIds: string[];
  linkedWorkflowIds: string[];
  suggestedTests: string[];
  possibleCauses: Array<{ description: string; verified: boolean }>;
}

export interface ErrorCorrelationReport {
  projectId: string;
  generatedAt: string;
  totalErrorsAnalyzed: number;
  unresolvedIncidentCount: number;
  recurringPatternCount: number;
  clusters: ErrorCorrelationCluster[];
  summary: string;
  syncedToGraph: boolean;
  usesExternalAiApi: false;
}

export type AllowlistedAutomationStepType =
  | 'map_project'
  | 'analyze_dependencies'
  | 'detect_regressions'
  | 'analyze_performance'
  | 'security_audit'
  | 'correlate_errors'
  | 'propose_dead_code_cleanup'
  | 'generate_docs_preview'
  | 'run_approved_verification'
  | 'compute_health_snapshot'
  | 'sync_memory_and_graph';

export interface AutomationStepDefinition {
  id: string;
  stepType: AllowlistedAutomationStepType;
  title: string;
  requiresApproval?: boolean;
  params?: Record<string, unknown>;
}

export interface AutomationWorkflowDefinitionRecord {
  id: string;
  projectId: string;
  key: string;
  name: string;
  description: string;
  isBuiltIn: boolean;
  steps: AutomationStepDefinition[];
  createdAt: string;
  updatedAt: string;
}

export interface AutomationStepRunRecord {
  id: string;
  stepOrder: number;
  stepType: AllowlistedAutomationStepType;
  title: string;
  status:
    | 'pending'
    | 'in_progress'
    | 'waiting_for_approval'
    | 'completed'
    | 'failed'
    | 'skipped'
    | 'cancelled'
    | 'interrupted';
  outputSummary: string;
  reportRefId: string | null;
  requiresApproval: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AutomationWorkflowRunRecord {
  id: string;
  projectId: string;
  definitionId: string;
  workflowName: string;
  status:
    | 'pending'
    | 'running'
    | 'waiting_for_approval'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted';
  currentStepIndex: number;
  steps: AutomationStepRunRecord[];
  summary: string;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type HealthMetricStatus = 'pass' | 'warn' | 'fail' | 'stale' | 'unavailable';

export interface HealthBreakdownItem {
  key:
    | 'verification_build_test'
    | 'security_audit'
    | 'dependencies'
    | 'regression_risk'
    | 'architecture_duplication'
    | 'performance'
    | 'documentation'
    | 'technical_debt_errors';
  label: string;
  score: number | null;
  maxScore: number;
  status: HealthMetricStatus;
  detail: string;
  targetTab: string;
  lastCheckedAt: string | null;
}

export interface ProjectHealthSnapshot {
  id: string;
  projectId: string;
  generatedAt: string;
  overallScore: number | null;
  scoredRatioLabel: string;
  hasCompleteVerification: boolean;
  lastVerificationAt: string | null;
  lastVerificationCommand: string | null;
  breakdown: HealthBreakdownItem[];
  counts: {
    circularDependencies: number;
    duplicateBlocks: number;
    orphanedFiles: number;
    dependencyRisks: number;
    securityCriticalHigh: number;
    performanceWarnings: number;
    regressionRisks: number;
    technicalDebtEntries: number;
    unresolvedErrors: number;
    missingDocsCount: number;
  };
  usesExternalAiApi: false;
  summary: string;
}

// --- Phase 12: Professional IDE Experience & Advanced Developer Productivity ---

export interface IdeEditorTab {
  path: string;
  pinned: boolean;
  readOnly?: boolean;
  scrollTop?: number;
  cursorLine?: number;
  cursorCol?: number;
}

export interface IdeWorkspaceStateRecord {
  projectId: string;
  favorites: string[];
  recentOpens: Array<{ path: string; openedAt: string }>;
  openTabs: IdeEditorTab[];
  activeTabPath: string | null;
  updatedAt: string;
}

export interface WorkspaceSearchMatchLine {
  path: string;
  line: number;
  column: number;
  lineText: string;
  matchText: string;
  beforeContext: string[];
  afterContext: string[];
}

export interface WorkspaceSearchResult {
  query: string;
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  filesSearched: number;
  totalMatches: number;
  truncated: boolean;
  durationMs: number;
  matches: WorkspaceSearchMatchLine[];
}

export interface WorkspaceReplacePreviewItem {
  path: string;
  occurrences: number;
  beforeSnippet: string;
  afterSnippet: string;
}

export interface WorkspaceReplaceResult {
  backupId: string | null;
  filesModified: string[];
  totalReplacements: number;
  previews: WorkspaceReplacePreviewItem[];
}

export type SymbolKindExt =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'const'
  | 'method'
  | 'route'
  | 'model'
  | 'section'
  | 'property';

export interface FileSymbolOutlineItem {
  name: string;
  kind: SymbolKindExt;
  filePath: string;
  line: number;
  endLine?: number;
  column: number;
  exported: boolean;
  containerName?: string;
}

export interface FileImportLink {
  specifier: string;
  line: number;
  resolvedPath: string | null;
  kind: 'internal' | 'external' | 'unresolved';
  importedNames: string[];
}

export interface CodeReferenceMatch {
  filePath: string;
  line: number;
  column: number;
  lineText: string;
  isDefinition: boolean;
}

export interface CodeNavigationResult {
  supported: boolean;
  language: string;
  unsupportedReason: string | null;
  definitions: FileSymbolOutlineItem[];
  references: CodeReferenceMatch[];
}

export interface FileOutlineResponse {
  filePath: string;
  language: string;
  supported: boolean;
  unsupportedReason: string | null;
  symbols: FileSymbolOutlineItem[];
  imports: FileImportLink[];
}

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'syntax_error'
  | 'typescript'
  | 'missing_dependency'
  | 'broken_import'
  | 'unused_file'
  | 'circular_dependency'
  | 'large_file'
  | 'duplicate_code'
  | 'workspace_config';

export interface DiagnosticItem {
  id: string;
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  code: string;
  filePath: string;
  line: number;
  column: number;
  message: string;
  source: string;
}

export interface WorkspaceDiagnosticsReport {
  projectId: string;
  generatedAt: string;
  durationMs: number;
  filesScanned: number;
  typeCheckAttempted: boolean;
  typeCheckSupported: boolean;
  typeCheckNote: string | null;
  counts: {
    error: number;
    warning: number;
    info: number;
    total: number;
  };
  items: DiagnosticItem[];
  usesExternalAiApi: false;
}

export type ExtensionPermission =
  | 'workspace:read'
  | 'editor:commands'
  | 'ui:panels'
  | 'diagnostics:read'
  | 'templates:register';

export interface ExtensionSettingField {
  key: string;
  label: string;
  type: 'boolean' | 'string' | 'number' | 'select';
  defaultValue: boolean | string | number;
  options?: string[];
  description?: string;
}

export interface LocalExtensionManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minSmartCodeVersion: string;
  permissions: ExtensionPermission[];
  contributes?: {
    commands?: Array<{ id: string; title: string; shortcut?: string }>;
    settings?: ExtensionSettingField[];
  };
}

export interface LocalExtensionRecord {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minSmartCodeVersion: string;
  sourceType: 'builtin' | 'local_package';
  sourcePath: string;
  permissions: ExtensionPermission[];
  manifest: LocalExtensionManifest;
  settingsValues: Record<string, boolean | string | number>;
  enabled: boolean;
  executionNotice: string;
  installedAt: string;
  updatedAt: string;
}

export type ProjectTemplateId =
  | 'nodejs'
  | 'react_vite'
  | 'express'
  | 'python'
  | 'python_fastapi'
  | 'html_css_js'
  | 'typescript';

export interface ProjectTemplateFilePreview {
  path: string;
  content: string;
}

export interface ProjectTemplateDefinition {
  id: ProjectTemplateId;
  name: string;
  description: string;
  techStack: string[];
  defaultCommand: string;
  files: ProjectTemplateFilePreview[];
}

export interface ProjectTemplatePreviewResponse {
  template: ProjectTemplateDefinition;
  projectName: string;
  slug: string;
  targetPath: string;
  exists: boolean;
  conflicts: string[];
  canCreate: boolean;
}

export interface IdeLayoutPreferences {
  sidebarWidth: number;
  explorerWidth: number;
  bottomPanelHeight: number;
  rightPanelWidth: number;
  showSidebar: boolean;
  showExplorer: boolean;
  showBottomPanel: boolean;
  bottomPanelTab: 'terminal' | 'diagnostics' | 'problems';
  showRightPanel: boolean;
  rightPanelTab: 'outline' | 'search' | 'git' | 'intelligence';
  editorFocusMode: boolean;
  fullscreenWorkspace: boolean;
}

export interface KeyboardShortcutBinding {
  commandId: string;
  label: string;
  category: string;
  keys: string;
  defaultKeys: string;
}




