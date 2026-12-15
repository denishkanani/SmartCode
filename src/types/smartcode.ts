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
  | 'test'
  | 'commit'
  | 'branch'
  | 'issue'
  | 'pull_request';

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
