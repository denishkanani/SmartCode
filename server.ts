import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import {
  addSessionMessage,
  assertAgentRunBelongsToProject,
  assertBackupBelongsToProject,
  assertGitHubIssueRunBelongsToProject,
  assertGitHubPrDraftBelongsToProject,
  assertMultiAgentWorkflowBelongsToProject,
  assertSessionBelongsToProject,
  assertTaskBelongsToProject,
  assertTerminalLogBelongsToProject,
  assertTerminalSessionBelongsToProject,
  createAiSession,
  createApproval,
  createProjectRecord,
  createTask,
  ensureStarterWorkspace,
  getAgentRunById,
  getAiUsageSummary,
  getApprovalById,
  getDataDir,
  getDb,
  getExecutionPolicy,
  getIdeLayoutPreferences,
  getIdeWorkspaceState,
  getKeyboardShortcuts,
  getLatestDependencyReport,
  getLatestHealthSnapshot,
  getLatestPerformanceReport,
  getLatestProjectAnalysisReport,
  getLatestRegressionReport,
  getOrCreateVSCodeBridgeToken,
  getProjectById,
  getProjectMemory,
  getProjectSettings,
  getTerminalLogById,
  getUserCount,
  getWorkspacesDir,
  listActivity,
  listAgentRuns,
  listAiCodeReviews,
  listAiExecutionCheckpoints,
  listAiExecutionPlans,
  listAiSessions,
  listApprovals,
  listAutomationWorkflowRuns,
  listBackups,
  listChatGptBridgeSessions,
  listDebuggingIncidents as listDbDebuggingIncidents,
  listDocumentationArtifacts,
  listFileChangeHistory,
  listGitHubIssueRuns,
  listGitHubPrDrafts,
  listGitHubWebhookEvents,
  listHealthSnapshots,
  listMultiAgentWorkflows,
  listProjectAnalysisHistory,
  listProjects,
  listRecentFileChanges,
  listRefactoringProposals,
  listSecurityAuditReports,
  listSessionMessages,
  listStagedChanges,
  listTasks,
  listTerminalLogs,
  listTerminalSessions,
  logActivity,
  recordIdeRecentOpen,
  recoverInterruptedStateOnStartup,
  resetIdeLayoutPreferences,
  resetKeyboardShortcuts,
  resolveApprovalStatus,
  rotateVSCodeBridgeToken,
  saveIdeLayoutPreferences,
  saveKeyboardShortcuts,
  toggleIdeFavorite,
  updateAiSession,
  updateExecutionPolicy,
  updateGitHubIssueRun,
  updateGitHubPrDraft,
  updateIdeOpenTabs,
  updateProjectMemory,
  updateProjectSettings,
  updateTask,
} from './server/db.ts';
import {
  loginSmartCodeUser,
  registerSmartCodeUser,
  requireAuth,
  revokeAuthToken,
  verifyAuthToken,
  extractBearerToken,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  buildFileTree,
  compareWorkspaceFiles,
  computeLineDiff,
  copyWorkspacePath,
  createWorkspaceFolder,
  deleteWorkspacePath,
  FileConflictError,
  moveWorkspacePath,
  readWorkspaceFile,
  renameWorkspacePath,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from './server/files.ts';
import {
  getRecentlyModifiedFiles,
  invalidateWorkspaceIndex,
  listDirectoryLazy,
  searchIndexedFilenames,
} from './server/fileIndex.ts';
import { analyzeProjectContext } from './server/contextEngine.ts';
import {
  analyzeBackupRestoreConflicts,
  BackupConflictError,
  createBackupSnapshot,
  diffBackupFileAgainstWorkspace,
  listBackupFiles,
  restoreFileFromBackup,
  restoreFullProjectBackup,
} from './server/backups.ts';
import { refreshProjectFolderMemory, retrieveProjectContext } from './server/memory.ts';
import {
  ALL_MEMORY_CATEGORIES,
  createMemoryEntry,
  deleteMemoryEntry,
  listMemoryEntries,
  listMemoryProposals,
  listMemoryVersions,
  markMemorySuperseded,
  normalizeMemoryCategory,
  normalizeVerificationStatus,
  restoreMemoryVersion,
  retrieveRelevantMemories,
  reviewMemoryProposal,
  seedStructuredMemoryFromProjectIfEmpty,
  updateMemoryEntry,
} from './server/memoryEngine.ts';
import {
  archiveProjectChat,
  continueConversationInNewSession,
  deleteProjectChatSafely,
  generateStructuredConversationSummary,
  getSessionContextHealth,
  listConversationSummaries,
  listProjectChats,
  listSessionMessagesPaginated,
  renameProjectChat,
  searchConversations,
  togglePinProjectChat,
} from './server/conversationEngine.ts';
import { queryRelatedKnowledge, syncProjectKnowledgeGraph } from './server/knowledgeGraph.ts';
import {
  cancelRunningProcess,
  closeTerminalSession,
  createTerminalSession,
  detectShellCapabilities,
  executeWorkspaceCommand,
  getTerminalCommandHistory,
  getTerminalLogOutputPage,
  getTerminalSessionStreamId,
  getTerminalStreamId,
  listRunningProcesses,
  markTerminalLogRejected,
  renameTerminalSession,
  resizeTerminalSession,
  restartTerminalSession,
  runApprovedTerminalLog,
  shutdownAllTerminalProcesses,
  startStreamingWorkspaceCommand,
  updateTerminalSessionCwd,
} from './server/terminal.ts';
import {
  executeWorkspaceReplace,
  previewWorkspaceReplace,
  searchWorkspaceAdvanced,
} from './server/ideSearch.ts';
import {
  findSymbolDefinition,
  findSymbolReferences,
  getFileOutline,
  searchWorkspaceSymbols,
} from './server/codeNavigation.ts';
import { runWorkspaceDiagnostics } from './server/diagnostics.ts';
import {
  getRegisteredExtensions,
  installLocalExtensionManifest,
  saveExtensionSettings,
  toggleExtensionState,
  uninstallLocalExtension,
} from './server/extensions.ts';
import {
  createProjectFromTemplate,
  listProjectTemplates,
  previewProjectFromTemplate,
} from './server/templates.ts';
import {
  detectProjectVerificationWorkflows,
  runVerificationWorkflow,
} from './server/testAutomation.ts';
import {
  applyDebugIncidentFix,
  createOrAnalyzeDebugIncident,
  listDebuggingIncidents,
  retryDebugIncident,
  verifyDebugIncidentFix,
} from './server/debugEngine.ts';
import type { DebuggingResolutionStatus, DetectedErrorCategory } from './src/types/smartcode.ts';
import {
  abortGitMerge,
  checkoutGitBranch,
  cloneGitHubRepoToWorkspace,
  commitGitChanges,
  compareGitRefs,
  connectGitRemote,
  continueGitMerge,
  createGitBranch,
  deleteGitBranch,
  discardGitChanges,
  executeApprovedGitPush,
  fetchGitRemote,
  generateAiCommitMessage,
  getGitCommitDetail,
  getGitFileAtRef,
  getGitFileDiff,
  getLocalGitStatus,
  getPullRequestPreflight,
  initLocalGitRepo,
  listGitConflicts,
  previewCloneDestination,
  proposeAiConflictResolution,
  pullGitChanges,
  renameGitBranch,
  resolveGitConflictFile,
  revertGitCommit,
  setGitBranchUpstream,
  stageGitFiles,
  stageGitPatch,
  suggestCommitMessage,
  unstageGitFiles,
} from './server/git.ts';
import {
  addGitHubIssueComment,
  compareGitHubBranches,
  createGitHubIssue,
  createGitHubPullRequest,
  createGitHubRepo,
  fetchGitHubProfile,
  getGitHubIssue,
  getGitHubPullRequestDetail,
  getGitHubRepo,
  GitHubApiError,
  listGitHubIssues,
  listGitHubPullRequests,
  listGitHubRepoBranches,
  listGitHubRepos,
  mergeGitHubPullRequest,
  processGitHubWebhookDelivery,
  requestGitHubPullRequestReviewers,
  revokeGitHubOAuthToken,
  updateGitHubIssue,
  updateGitHubPullRequest,
  verifyGitHubToken,
} from './server/github.ts';
import {
  prepareAiPullRequestDraft,
  prepareAndSolveGitHubIssue,
  verifyGitHubIssueSolution,
} from './server/githubAi.ts';
import {
  REQUIRED_GITHUB_SCOPES,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthStateWithPkce,
  createOAuthState,
  deleteGitHubSession,
  getGitHubSession,
  getRedirectUri,
  getRequestRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveGitHubSession,
  updateGitHubSessionMetadata,
} from './server/oauthHelpers.ts';
import {
  attachVSCodeWebSocketBridge,
  disconnectVSCodeClient,
  getVSCodeBridgeStatus,
  requestVSCodeAction,
  sendCommandToVSCode,
} from './server/vscodeBridge.ts';
import {
  applyStagedChange,
  buildTransmissionDisclosure,
  cancelAutonomousRun,
  getAgentRunStreamId,
  normalizeProviderId,
  rejectStagedChange,
  runAutonomousCodingTurn,
  startStreamingAutonomousRun,
} from './server/aiEngine.ts';
import {
  broadcastWorkspaceFileChange,
  ensureWorkspaceEventChannel,
  initializeWorkspaceSyncBridge,
  openProjectInVSCode,
} from './server/workspaceSync.ts';
import {
  cancelCodexConnect,
  connectCodexCli,
  disconnectCodexCli,
  getCodexDetailedStatus,
  logoutCodexCli,
} from './server/codex.ts';
import { listProviderDescriptors, verifyProviderConnection } from './server/providers.ts';
import { buildIntegrationStatuses } from './server/integrations.ts';
import { validateExistingWorkspacePath } from './server/security.ts';
import { markSetupWizardCompleted, probeHostEnvironment } from './server/setupProbe.ts';
import { attachSseResponse, getStreamChannelMetadata } from './server/streamHub.ts';
import { analyzeCodebaseIntelligence } from './server/ai/codebaseIntelligence.ts';
import { runAiCodeReview } from './server/ai/codeReview.ts';
import { createCodingExecutionPlan, executeCodingPlan } from './server/ai/codingAgent.ts';
import { runContextualChatTurn, startStreamingContextualChat } from './server/ai/contextualChat.ts';
import { investigateDebuggingIncident } from './server/ai/debuggingAgent.ts';
import {
  getOrchestratorHealthSummary,
  listOrchestratorModelCapabilities,
  selectOptimalModel,
} from './server/ai/orchestrator.ts';
import {
  decomposeRequirementIntoTasks,
  resumeInterruptedTask,
  updateTaskDependencies,
} from './server/ai/taskPlanner.ts';
import { analyzeTestCoverageGaps, generateTestProposal } from './server/ai/testGenerator.ts';
import { runArchitectAgent } from './server/agents/architectAgent.ts';
import {
  applyDeveloperStagedChanges,
  buildDeveloperChatGptPrompt,
  runDeveloperAgent,
  type DeveloperTemplateKind,
} from './server/agents/developerAgent.ts';
import { runTesterAgent } from './server/agents/testerAgent.ts';
import { runSecurityAuditorAgent } from './server/agents/securityAuditorAgent.ts';
import { runCodeReviewerAgent } from './server/agents/codeReviewerAgent.ts';
import {
  approveChatGptBridgeSession,
  buildDebuggingChatGptPrompt,
  createChatGptBridgeSession,
  importChatGptBridgeResponse,
  rejectChatGptBridgeSession,
} from './server/agents/chatgptBridge.ts';
import {
  cancelMultiAgentWorkflow,
  createMultiAgentWorkflow,
  listRegisteredLocalAgents,
  recoverMultiAgentWorkflow,
  runOrAdvanceMultiAgentWorkflow,
} from './server/agents/localOrchestrator.ts';
import { runProjectMappingEngine } from './server/intelligence/projectMapper.ts';
import { runDependencyAnalysis } from './server/intelligence/dependencyAnalyzer.ts';
import {
  applyRefactoringProposal,
  proposeRefactoring,
  rejectRefactoringProposal,
} from './server/intelligence/refactoringEngine.ts';
import { runRegressionAnalysis } from './server/intelligence/regressionAnalyzer.ts';
import { runPerformanceAnalysis } from './server/intelligence/performanceAnalyzer.ts';
import { generateProjectDocumentation } from './server/intelligence/documentationGenerator.ts';
import { runErrorCorrelation } from './server/intelligence/errorCorrelation.ts';
import { syncProjectMemoryIntelligence } from './server/intelligence/memoryIntelligence.ts';
import {
  ALLOWLISTED_AUTOMATION_STEPS,
  advanceAutomationWorkflowRun,
  cancelAutomationWorkflowRun,
  createCustomAutomationWorkflow,
  ensureBuiltInAutomationWorkflows,
  recoverAutomationWorkflowRun,
  startAutomationWorkflowRun,
} from './server/intelligence/workflowAutomation.ts';
import { computeProjectHealthSnapshot } from './server/intelligence/projectHealth.ts';
import type {
  AiProviderId,
  AiSessionRecord,
  AiTaskComplexity,
  AiTaskKind,
  CodeReviewScope,
  DashboardSummary,
  DocumentationSectionKey,
  ExecutionMode,
  ProjectMemoryRecord,
  RefactorKind,
  TaskRecord,
} from './src/types/smartcode.ts';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_SCOPE = 'read:user repo';

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function getGitHubTokenUrl(): string {
  return process.env['SMARTCODE_GITHUB_OAUTH_TOKEN_URL']?.trim() || GITHUB_TOKEN_URL;
}

function sendGitHubRouteError(res: express.Response, err: unknown, fallback = 'GitHub API request failed'): void {
  if (err instanceof GitHubApiError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      rateLimitRemaining: err.rateLimitRemaining,
      rateLimitReset: err.rateLimitReset,
      requiredScopes: err.requiredScopes,
      grantedScopes: err.grantedScopes,
    });
    return;
  }
  res.status(400).json({ error: err instanceof Error ? err.message : fallback });
}

export function createApp() {
  // Initialize SQLite, recover any interrupted tasks/commands from crashes, and ensure starter workspace exists
  getDb();
  recoverInterruptedStateOnStartup();
  initializeWorkspaceSyncBridge();
  const starter = ensureStarterWorkspace();
  if (listBackups(starter.id).length === 0) {
    createBackupSnapshot(
      starter.id,
      'Initial verified workspace checkpoint',
      'auto_checkpoint',
      'Baseline snapshot captured automatically on workspace initialization.',
    );
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '4mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  // --- Health & Auth Bootstrap (public) ---
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      platform: process.platform,
      dataDirIsolated: true,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/auth/bootstrap', (req, res) => {
    const token = extractBearerToken(req);
    const user = verifyAuthToken(token);
    res.json({
      hasUsers: getUserCount() > 0,
      authenticated: Boolean(user),
      user,
      platform: process.platform,
    });
  });

  app.post('/api/auth/register', (req, res) => {
    try {
      const { name, email, password } = req.body as {
        name?: string;
        email?: string;
        password?: string;
      };
      const result = registerSmartCodeUser({
        name: String(name || ''),
        email: String(email || ''),
        password: String(password || ''),
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed' });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      const result = loginSmartCodeUser({
        email: String(email || ''),
        password: String(password || ''),
      });
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Login failed' });
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    revokeAuthToken(req.authToken);
    res.json({ ok: true });
  });

  // --- Official GitHub OAuth 2.0 Callback Routes (must be public for OAuth redirect) ---
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

    const stateValidation = consumeOAuthStateWithPkce(state, stateNonce);
    if (error || !code || !stateValidation.valid) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokenParams = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env['GITHUB_CLIENT_ID'] || '',
        client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
        code,
        redirect_uri: getRequestRedirectUri(req, '/auth/callback'),
      });
      if (stateValidation.codeVerifier) {
        tokenParams.set('code_verifier', stateValidation.codeVerifier);
      }

      const tokenResp = await fetch(getGitHubTokenUrl(), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: tokenParams,
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        scope?: string;
        error?: string;
      };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'GitHub token exchange failed');
      }

      const tokenScopes = tokenData.scope
        ? tokenData.scope
            .split(/[,\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      let login: string | undefined;
      let accountName: string | null = null;
      let profileScopes: string[] = [];
      try {
        const profile = await fetchGitHubProfile(tokenData.access_token);
        login = profile.login;
        accountName = profile.name;
        profileScopes = profile.grantedScopes;
      } catch {
        login = undefined;
      }

      const grantedScopes = Array.from(new Set([...tokenScopes, ...profileScopes]));
      const sessionId = crypto.randomBytes(32).toString('hex');
      saveGitHubSession(sessionId, tokenData.access_token, login, {
        accountName,
        grantedScopes,
      });
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      logActivity(null, 'github', `Connected GitHub account${login ? ` (@${login})` : ''} via OAuth PKCE`, 'success');
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('GitHub OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'GitHub token exchange failed'));
    }
  });

  // --- Official GitHub Webhook Receiver (HMAC-SHA256 signature verified, replay-protected) ---
  app.post('/api/github/webhooks', (req, res) => {
    const reqWithRaw = req as express.Request & { rawBody?: Buffer };
    const rawBody = reqWithRaw.rawBody ?? Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const deliveryId = req.header('x-github-delivery') || undefined;
    const eventType = req.header('x-github-event') || undefined;
    const signatureHeader = req.header('x-hub-signature-256') || undefined;

    const result = processGitHubWebhookDelivery({
      deliveryId,
      eventType,
      signatureHeader,
      rawBody,
      payload: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
    });

    if (!result.accepted) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    res.status(result.statusCode).json({
      accepted: true,
      duplicate: result.duplicate,
      event: result.event,
    });
  });

  // --- Protected API Routes ---
  app.get('/api/github/auth/url', requireAuth, (req, res) => {
    const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
    const clientSecret = process.env['GITHUB_CLIENT_SECRET']?.trim();
    const callbackUrl = getRequestRedirectUri(req, '/auth/callback');
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          'GitHub OAuth is not configured on this server. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in server environment secrets.',
        callbackUrl,
        requiredScopes: REQUIRED_GITHUB_SCOPES,
      });
      return;
    }

    const { state, nonce, codeChallenge } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: GITHUB_SCOPE,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    res.json({
      url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}`,
      pkceSupported: true,
      callbackUrl,
      requiredScopes: REQUIRED_GITHUB_SCOPES,
    });
  });

  app.get('/api/github/status', requireAuth, async (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubSession(sid);
    const oauthConfigured = Boolean(
      process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
    );
    const callbackUrl = getRequestRedirectUri(req, '/auth/callback');

    if (!session) {
      res.json({
        connected: false,
        accountLogin: null,
        accountName: null,
        grantedScopes: [],
        requiredScopes: REQUIRED_GITHUB_SCOPES,
        oauthConfigured,
        pkceSupported: true,
        tokenValid: null,
        tokenState: oauthConfigured ? 'disconnected' : 'unconfigured',
        callbackUrl,
        warning: null,
      });
      return;
    }

    const shouldVerify = req.query['verify'] === 'true' || req.query['verify'] === '1';
    if (!shouldVerify) {
      res.json({
        connected: true,
        accountLogin: session.accountLogin || null,
        accountName: session.accountName ?? null,
        grantedScopes: session.grantedScopes,
        requiredScopes: REQUIRED_GITHUB_SCOPES,
        oauthConfigured,
        pkceSupported: true,
        tokenValid: null,
        tokenState: 'connected',
        callbackUrl,
        warning: null,
      });
      return;
    }

    const verification = await verifyGitHubToken(session.accessToken);
    if (verification.expiredOrRevoked) {
      deleteGitHubSession(sid);
      res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
      res.json({
        connected: false,
        accountLogin: null,
        accountName: null,
        grantedScopes: [],
        requiredScopes: REQUIRED_GITHUB_SCOPES,
        oauthConfigured,
        pkceSupported: true,
        tokenValid: false,
        tokenState: 'expired_or_revoked',
        callbackUrl,
        warning: verification.warning,
      });
      return;
    }

    if (verification.valid && sid) {
      updateGitHubSessionMetadata(sid, {
        accountLogin: verification.accountLogin ?? session.accountLogin,
        accountName: verification.accountName,
        grantedScopes:
          verification.grantedScopes.length > 0 ? verification.grantedScopes : session.grantedScopes,
      });
    }

    res.json({
      connected: true,
      accountLogin: verification.accountLogin ?? session.accountLogin ?? null,
      accountName: verification.accountName ?? session.accountName ?? null,
      grantedScopes:
        verification.grantedScopes.length > 0 ? verification.grantedScopes : session.grantedScopes,
      requiredScopes: REQUIRED_GITHUB_SCOPES,
      oauthConfigured,
      pkceSupported: true,
      tokenValid: verification.valid,
      tokenState: 'connected',
      callbackUrl,
      warning: verification.warning,
    });
  });

  app.post('/api/github/disconnect', requireAuth, async (req, res) => {
    if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubSession(sid);
    let remoteRevoked = false;
    if (session) {
      remoteRevoked = await revokeGitHubOAuthToken(session.accessToken);
    }
    deleteGitHubSession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    logActivity(null, 'github', 'Disconnected and purged GitHub OAuth session', 'info');
    res.json({ ok: true, remoteRevoked });
  });

  // --- Execution Mode (LOCAL MODE vs CLOUD AI MODE) & Codex Official Status ---
  app.get('/api/settings/execution-mode', requireAuth, (_req, res) => {
    res.json({ executionPolicy: getExecutionPolicy() });
  });

  app.put('/api/settings/execution-mode', requireAuth, (req, res) => {
    try {
      const body = req.body as {
        executionMode?: unknown;
        cloudAiAuthorized?: unknown;
        authorizedProvider?: unknown;
      };
      if (body.executionMode !== 'local' && body.executionMode !== 'cloud_ai') {
        res.status(400).json({ error: 'executionMode must be "local" or "cloud_ai".' });
        return;
      }
      const mode: ExecutionMode = body.executionMode;
      const provider =
        body.authorizedProvider === 'openai_codex' ||
        body.authorizedProvider === 'openai_api' ||
        body.authorizedProvider === 'gemini' ||
        body.authorizedProvider === 'any'
          ? body.authorizedProvider
          : null;

      if (mode === 'cloud_ai' && body.cloudAiAuthorized !== true) {
        res.status(400).json({
          error:
            'Enabling CLOUD AI MODE requires explicit user confirmation (cloudAiAuthorized: true).',
        });
        return;
      }

      const executionPolicy = updateExecutionPolicy({
        executionMode: mode,
        cloudAiAuthorized: mode === 'cloud_ai' ? true : false,
        authorizedProvider: mode === 'cloud_ai' ? provider || 'any' : null,
      });
      res.json({ executionPolicy });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update mode' });
    }
  });

  // --- Modular AI Providers & Official Codex Authentication ---
  app.get('/api/providers', requireAuth, (_req, res) => {
    res.json({
      providers: listProviderDescriptors(),
      codex: getCodexDetailedStatus(),
      executionPolicy: getExecutionPolicy(),
    });
  });

  app.post('/api/providers/:providerId/verify', requireAuth, async (req, res) => {
    const rawId = String(req.params['providerId'] || '');
    if (rawId !== 'openai_codex' && rawId !== 'openai_api' && rawId !== 'gemini') {
      res.status(400).json({ error: 'Unsupported providerId. Must be openai_codex, openai_api, or gemini.' });
      return;
    }
    const provider = await verifyProviderConnection(rawId as AiProviderId);
    res.json({
      provider,
      codex: rawId === 'openai_codex' ? getCodexDetailedStatus() : undefined,
    });
  });

  app.get('/api/codex/status', requireAuth, (_req, res) => {
    res.json({ codex: getCodexDetailedStatus() });
  });

  app.post('/api/codex/connect', requireAuth, async (_req, res) => {
    const result = await connectCodexCli();
    logActivity(
      null,
      'security',
      result.authenticated
        ? 'Connected official OpenAI Codex CLI (ChatGPT OAuth)'
        : result.started
          ? 'Launched official `codex login` authentication flow'
          : `Codex connect failed: ${result.message}`,
      result.ok ? 'info' : 'warning',
    );
    res.status(result.ok ? 200 : 400).json({
      ok: result.ok,
      started: result.started,
      authenticated: result.authenticated,
      message: result.message,
      authNotice: result.authNotice,
      codex: result.status,
      providers: listProviderDescriptors(),
    });
  });

  app.post('/api/codex/connect/cancel', requireAuth, (_req, res) => {
    const result = cancelCodexConnect();
    res.json({
      ok: result.ok,
      message: result.message,
      codex: result.status,
      providers: listProviderDescriptors(),
    });
  });

  app.post('/api/codex/disconnect', requireAuth, (_req, res) => {
    const result = disconnectCodexCli();
    if (!result.ok) {
      res.status(400).json({ error: result.message, codex: result.status || getCodexDetailedStatus() });
      return;
    }
    logActivity(null, 'security', 'Disconnected official OpenAI Codex CLI session', 'info');
    res.json({
      ok: true,
      message: result.message,
      codex: result.status || getCodexDetailedStatus(),
      providers: listProviderDescriptors(),
    });
  });

  app.post('/api/codex/logout', requireAuth, (_req, res) => {
    const result = logoutCodexCli();
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    logActivity(null, 'security', 'Signed out of official OpenAI Codex CLI', 'info');
    res.json({
      ok: true,
      message: result.message,
      codex: result.status || getCodexDetailedStatus(),
      providers: listProviderDescriptors(),
    });
  });

  // --- Integrations & System Info ---
  app.get('/api/integrations', requireAuth, (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    res.json({
      integrations: buildIntegrationStatuses(sid),
      executionPolicy: getExecutionPolicy(),
      codex: getCodexDetailedStatus(),
      shell: detectShellCapabilities(),
      dataDir: getDataDir(),
      workspacesDir: getWorkspacesDir(),
      callbackUrl: getRequestRedirectUri(req, '/auth/callback'),
    });
  });

  // --- First-Run Setup Wizard Environment Probe ---
  app.get('/api/setup/status', requireAuth, (_req, res) => {
    res.json({ report: probeHostEnvironment() });
  });

  app.post('/api/setup/complete', requireAuth, (req, res) => {
    const completed = (req.body as { completed?: boolean } | undefined)?.completed !== false;
    const report = markSetupWizardCompleted(completed);
    logActivity(
      null,
      'setup',
      completed ? 'Marked First-Run Setup Wizard complete' : 'Reopened First-Run Setup Wizard',
      'info',
    );
    res.json({ report });
  });

  // --- Dashboard Summary ---
  app.get('/api/dashboard', requireAuth, (req, res) => {
    const projects = listProjects();
    const requestedProjectId =
      typeof req.query['projectId'] === 'string' ? req.query['projectId'] : undefined;
    const activeProject =
      (requestedProjectId ? getProjectById(requestedProjectId) : null) || projects[0] || null;
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;

    const tasks = activeProject ? listTasks(activeProject.id) : [];
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const pending = tasks.filter((t) => t.status === 'pending' || t.status === 'queued').length;
    const inProgress = tasks.filter((t) =>
      [
        'in_progress',
        'analyzing',
        'waiting_for_authorization',
        'running',
        'waiting_for_review',
        'applying_changes',
        'verifying',
      ].includes(t.status),
    ).length;
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const interrupted = tasks.filter(
      (t) => t.status === 'interrupted' || t.status === 'cancelled',
    ).length;
    const progressPercent = tasks.length > 0 ? Math.round((completed / tasks.length) * 100) : 0;

    const sessions = activeProject ? listAiSessions(activeProject.id) : [];
    const activeSession =
      sessions.find((s) => s.id === activeProject?.activeSessionId) || sessions[0] || null;
    const currentTask =
      tasks.find((t) =>
        ['running', 'in_progress', 'applying_changes', 'verifying', 'waiting_for_review'].includes(
          t.status,
        ),
      ) ||
      tasks.find((t) => t.status === 'failed' || t.status === 'interrupted') ||
      tasks.find((t) => t.status === 'pending' || t.status === 'queued') ||
      null;

    const pendingApprovals = activeProject
      ? listApprovals(activeProject.id).filter((a) => a.status === 'pending')
      : [];

    const ideState = activeProject ? getIdeWorkspaceState(activeProject.id) : null;
    const termSessions = activeProject ? listTerminalSessions(activeProject.id) : [];
    const termLogs = activeProject ? listTerminalLogs(activeProject.id, 60) : [];
    const failedTestRuns = termLogs.filter(
      (l) => l.status === 'failed' && /\b(?:test|vitest|pytest|unittest|jest|mocha|lint|tsc)\b/i.test(l.command),
    ).length;
    const unresolvedIncidents = activeProject
      ? listDbDebuggingIncidents(activeProject.id, { status: 'unresolved', limit: 50 }).length
      : 0;
    const latestHealth = activeProject ? getLatestHealthSnapshot(activeProject.id) : null;
    const latestMap = activeProject ? getLatestProjectAnalysisReport(activeProject.id) : null;
    const latestDeps = activeProject ? getLatestDependencyReport(activeProject.id) : null;
    const recentWorkflowRuns = activeProject ? listAutomationWorkflowRuns(activeProject.id, 6) : [];
    const recentFileChanges = listRecentFileChanges(activeProject?.id ?? null, 10);

    const summary: DashboardSummary = {
      activeProject,
      projectsCount: projects.length,
      executionPolicy: getExecutionPolicy(),
      integrations: buildIntegrationStatuses(sid),
      taskStats: {
        total: tasks.length,
        completed,
        pending,
        inProgress,
        failed,
        interrupted,
        progressPercent,
      },
      currentTask,
      activeSession,
      pendingApprovalsCount: pendingApprovals.length,
      runningCommands: listRunningProcesses(activeProject?.id),
      recentFileChanges,
      recentActivity: listActivity(activeProject?.id ?? null, 18),
      gitStatus: activeProject ? getLocalGitStatus(activeProject.rootPath) : null,
      backupsCount: activeProject ? listBackups(activeProject.id).length : 0,
      recentProjects: projects.slice(0, 8),
      recentlyOpenedFiles: ideState?.recentOpens.slice(0, 12) ?? [],
      failedTestsCount: failedTestRuns + unresolvedIncidents,
      openTerminalSessionsCount: termSessions.length,
      recentWorkflowRuns,
      projectHealthSnapshot: latestHealth,
      diagnosticsSummary:
        latestHealth || latestMap || latestDeps
          ? (() => {
              const errors = (latestDeps?.missingCount ?? 0) + unresolvedIncidents;
              const warnings =
                (latestMap?.circularDependencies.length ?? 0) +
                (latestDeps?.duplicateCount ?? 0) +
                (latestHealth?.counts.performanceWarnings ?? 0);
              const info = latestMap?.orphanedFiles.length ?? 0;
              return {
                errors,
                warnings,
                info,
                total: errors + warnings + info,
              };
            })()
          : null,
    };

    res.json(summary);
  });

  // --- Projects ---
  app.get('/api/projects', requireAuth, (_req, res) => {
    res.json({ projects: listProjects() });
  });

  app.post('/api/projects', requireAuth, (req, res) => {
    try {
      const { name, description, techStack, overview, requirements, architecture, existingPath } =
        req.body as {
          name?: string;
          description?: string;
          techStack?: string[];
          overview?: string;
          requirements?: string[];
          architecture?: string;
          existingPath?: string;
        };
      if (!name || name.trim().length < 2) {
        res.status(400).json({ error: 'Project name must be at least 2 characters.' });
        return;
      }

      let validatedCustomPath: string | undefined;
      if (typeof existingPath === 'string' && existingPath.trim().length > 0) {
        validatedCustomPath = validateExistingWorkspacePath(existingPath, getDataDir());
      }

      const project = createProjectRecord({
        name,
        description,
        techStack: Array.isArray(techStack) ? techStack.map((s) => String(s)).slice(0, 20) : undefined,
        customPath: validatedCustomPath,
        overview,
        requirements: Array.isArray(requirements)
          ? requirements.map((r) => String(r)).slice(0, 50)
          : undefined,
        architecture,
      });
      refreshProjectFolderMemory(project.id);
      createBackupSnapshot(project.id, 'Initial project checkpoint', 'auto_checkpoint');
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create project' });
    }
  });

  // --- Project Memory & Context Retrieval ---
  app.get('/api/projects/:id/memory', requireAuth, (req, res) => {
    const projectId = String(req.params['id']);
    const memory = refreshProjectFolderMemory(projectId) || getProjectMemory(projectId);
    if (!memory) {
      res.status(404).json({ error: 'Project memory not found' });
      return;
    }
    res.json({ memory });
  });

  app.put('/api/projects/:id/memory', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const raw = (req.body || {}) as Record<string, unknown>;
      const patch: Partial<Omit<ProjectMemoryRecord, 'projectId' | 'updatedAt'>> = {};

      if (typeof raw['overview'] === 'string') patch.overview = raw['overview'].slice(0, 8000);
      if (typeof raw['architecture'] === 'string') patch.architecture = raw['architecture'].slice(0, 8000);
      if (typeof raw['lastWorkingState'] === 'string') {
        patch.lastWorkingState = raw['lastWorkingState'].slice(0, 4000);
      }
      if (raw['currentTaskId'] === null || typeof raw['currentTaskId'] === 'string') {
        patch.currentTaskId = raw['currentTaskId'];
      }
      if (Array.isArray(raw['requirements'])) {
        patch.requirements = raw['requirements'].map((r) => String(r).slice(0, 500)).slice(0, 100);
      }
      if (Array.isArray(raw['techStack'])) {
        patch.techStack = raw['techStack'].map((t) => String(t).slice(0, 80)).slice(0, 30);
      }
      if (Array.isArray(raw['decisions'])) {
        patch.decisions = raw['decisions'].slice(0, 100).map((d) => {
          const obj = (d || {}) as Record<string, unknown>;
          return {
            id: String(obj['id'] || `dec_${crypto.randomBytes(4).toString('hex')}`),
            title: String(obj['title'] || '').slice(0, 300),
            rationale: String(obj['rationale'] || '').slice(0, 2000),
            createdAt: String(obj['createdAt'] || new Date().toISOString()),
          };
        });
      }
      if (Array.isArray(raw['knownIssues'])) {
        patch.knownIssues = raw['knownIssues'].slice(0, 100).map((i) => {
          const obj = (i || {}) as Record<string, unknown>;
          const sev =
            obj['severity'] === 'high' || obj['severity'] === 'medium' ? obj['severity'] : 'low';
          const status = obj['status'] === 'resolved' ? 'resolved' : 'open';
          return {
            id: String(obj['id'] || `iss_${crypto.randomBytes(4).toString('hex')}`),
            title: String(obj['title'] || '').slice(0, 300),
            severity: sev,
            status,
            notes: String(obj['notes'] || '').slice(0, 2000),
          };
        });
      }

      const memory = updateProjectMemory(projectId, patch);
      logActivity(projectId, 'memory', 'Updated persistent SQLite project memory', 'info');
      res.json({ memory });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update memory' });
    }
  });

  app.post('/api/projects/:id/memory/retrieve', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        query?: string;
        relatedFiles?: string[];
        categories?: string[];
        maxItems?: number;
        maxChars?: number;
      };
      const query = String(body.query || '');
      const relatedFiles = Array.isArray(body.relatedFiles)
        ? body.relatedFiles.map((f) => String(f)).slice(0, 12)
        : undefined;
      const context = retrieveProjectContext(projectId, query, body.maxChars || 5400, relatedFiles);
      const structured = retrieveRelevantMemories(projectId, {
        query,
        relatedFiles,
        categories: Array.isArray(body.categories)
          ? body.categories.map((c) => normalizeMemoryCategory(c))
          : undefined,
        maxItems: body.maxItems,
        maxChars: body.maxChars,
      });
      res.json({ context, structured });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Context retrieval failed' });
    }
  });

  // --- Phase 6: Advanced Structured Project Memory, Versioning & Proposals ---
  app.get('/api/projects/:id/memory/entries', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    seedStructuredMemoryFromProjectIfEmpty(project.id);
    const category =
      typeof req.query['category'] === 'string' && req.query['category'] !== 'all'
        ? normalizeMemoryCategory(req.query['category'])
        : 'all';
    const verificationStatus =
      typeof req.query['verificationStatus'] === 'string' && req.query['verificationStatus'] !== 'all'
        ? normalizeVerificationStatus(req.query['verificationStatus'])
        : 'all';
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const conflictsOnly = req.query['conflictsOnly'] === '1' || req.query['conflictsOnly'] === 'true';
    const outdatedOnly = req.query['outdatedOnly'] === '1' || req.query['outdatedOnly'] === 'true';
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 50)));
    const offset = Math.max(0, Number(req.query['offset'] || 0));

    const result = listMemoryEntries(project.id, {
      category,
      verificationStatus,
      search,
      conflictsOnly,
      outdatedOnly,
      limit,
      offset,
    });
    res.json({ ...result, categories: ALL_MEMORY_CATEGORIES });
  });

  app.post('/api/projects/:id/memory/entries', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const raw = (req.body || {}) as Record<string, unknown>;
      const entry = createMemoryEntry({
        projectId: project.id,
        category: normalizeMemoryCategory(raw['category']),
        title: String(raw['title'] || ''),
        content: String(raw['content'] || ''),
        sourceReference: typeof raw['sourceReference'] === 'string' ? raw['sourceReference'] : 'manual_ui',
        importanceScore: raw['importanceScore'] !== undefined ? Number(raw['importanceScore']) : 65,
        verificationStatus: raw['verificationStatus']
          ? normalizeVerificationStatus(raw['verificationStatus'])
          : 'user_requirement',
        relatedFiles: Array.isArray(raw['relatedFiles']) ? (raw['relatedFiles'] as string[]) : [],
        relatedTaskIds: Array.isArray(raw['relatedTaskIds']) ? (raw['relatedTaskIds'] as string[]) : [],
        relatedSessionIds: Array.isArray(raw['relatedSessionIds'])
          ? (raw['relatedSessionIds'] as string[])
          : [],
        changeReason: typeof raw['changeReason'] === 'string' ? raw['changeReason'] : 'Created by user',
      });
      syncProjectKnowledgeGraph(project.id);
      logActivity(project.id, 'memory', `Added structured memory "${entry.title}" (${entry.category})`, 'success');
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create memory entry' });
    }
  });

  app.patch('/api/projects/:id/memory/entries/:memoryId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const memoryId = String(req.params['memoryId']);
      const raw = (req.body || {}) as Record<string, unknown>;
      const entry = updateMemoryEntry(memoryId, projectId, {
        category: raw['category'] ? normalizeMemoryCategory(raw['category']) : undefined,
        title: typeof raw['title'] === 'string' ? raw['title'] : undefined,
        content: typeof raw['content'] === 'string' ? raw['content'] : undefined,
        sourceReference: typeof raw['sourceReference'] === 'string' ? raw['sourceReference'] : undefined,
        importanceScore: raw['importanceScore'] !== undefined ? Number(raw['importanceScore']) : undefined,
        verificationStatus: raw['verificationStatus']
          ? normalizeVerificationStatus(raw['verificationStatus'])
          : undefined,
        relatedFiles: Array.isArray(raw['relatedFiles']) ? (raw['relatedFiles'] as string[]) : undefined,
        outdatedReason:
          raw['outdatedReason'] === null || typeof raw['outdatedReason'] === 'string'
            ? (raw['outdatedReason'] as string | null)
            : undefined,
        changeReason: typeof raw['changeReason'] === 'string' ? raw['changeReason'] : 'Edited by user',
      });
      syncProjectKnowledgeGraph(projectId);
      res.json({ entry });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update memory entry';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.delete('/api/projects/:id/memory/entries/:memoryId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const memoryId = String(req.params['memoryId']);
      const result = deleteMemoryEntry(memoryId, projectId);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete memory entry';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/memory/entries/:memoryId/versions', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const memoryId = String(req.params['memoryId']);
      res.json({ versions: listMemoryVersions(memoryId, projectId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load memory versions';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/memory/entries/:memoryId/restore', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const memoryId = String(req.params['memoryId']);
      const { version, reason } = (req.body || {}) as { version?: number; reason?: string };
      if (!Number.isInteger(version) || Number(version) < 1) {
        res.status(400).json({ error: 'Valid positive integer version is required.' });
        return;
      }
      const entry = restoreMemoryVersion(memoryId, projectId, Number(version), reason);
      syncProjectKnowledgeGraph(projectId);
      logActivity(projectId, 'memory', `Restored memory "${entry.title}" to version ${version}`, 'info');
      res.json({ entry });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Restore failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/memory/entries/:memoryId/supersede', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const memoryId = String(req.params['memoryId']);
      const { supersededById, reason } = (req.body || {}) as {
        supersededById?: string;
        reason?: string;
      };
      if (!supersededById) {
        res.status(400).json({ error: 'supersededById is required.' });
        return;
      }
      const entry = markMemorySuperseded(memoryId, projectId, supersededById, reason || 'Superseded by newer decision');
      res.json({ entry });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to supersede memory';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/memory/proposals', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const rawStatus = req.query['status'];
    const status =
      rawStatus === 'pending' || rawStatus === 'approved' || rawStatus === 'rejected' || rawStatus === 'all'
        ? rawStatus
        : 'pending';
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 50)));
    res.json({ proposals: listMemoryProposals(project.id, status, limit) });
  });

  app.post('/api/projects/:id/memory/proposals/:proposalId/review', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const proposalId = String(req.params['proposalId']);
      const raw = (req.body || {}) as Record<string, unknown>;
      const decision = raw['decision'] === 'approve' ? 'approve' : raw['decision'] === 'reject' ? 'reject' : null;
      if (!decision) {
        res.status(400).json({ error: 'decision must be "approve" or "reject".' });
        return;
      }
      const result = reviewMemoryProposal(proposalId, projectId, {
        decision,
        editedTitle: typeof raw['editedTitle'] === 'string' ? raw['editedTitle'] : undefined,
        editedContent: typeof raw['editedContent'] === 'string' ? raw['editedContent'] : undefined,
        editedCategory: raw['editedCategory'] ? normalizeMemoryCategory(raw['editedCategory']) : undefined,
        editedImportanceScore:
          raw['editedImportanceScore'] !== undefined ? Number(raw['editedImportanceScore']) : undefined,
        editedVerificationStatus: raw['editedVerificationStatus']
          ? normalizeVerificationStatus(raw['editedVerificationStatus'])
          : undefined,
        changeReason: typeof raw['changeReason'] === 'string' ? raw['changeReason'] : undefined,
        supersedeConflicting: Boolean(raw['supersedeConflicting']),
      });
      if (result.savedMemory) {
        syncProjectKnowledgeGraph(projectId);
      }
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Proposal review failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // --- Phase 6: Lightweight SQLite Project Knowledge Graph ---
  app.get('/api/projects/:id/knowledge', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const nodeId = typeof req.query['nodeId'] === 'string' && req.query['nodeId'].trim()
        ? req.query['nodeId'].trim()
        : undefined;
      const query =
        typeof req.query['q'] === 'string'
          ? req.query['q']
          : typeof req.query['query'] === 'string'
            ? req.query['query']
            : undefined;
      const limit = Math.max(5, Math.min(120, Number(req.query['limit'] || 50)));
      const knowledge = queryRelatedKnowledge(project.id, { nodeId, query, limit });
      res.json({ knowledge });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Knowledge graph query failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/knowledge/sync', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const stats = syncProjectKnowledgeGraph(project.id);
      const knowledge = queryRelatedKnowledge(project.id);
      res.json({ stats, knowledge });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Knowledge graph sync failed' });
    }
  });

  // --- Project Context Engine & Per-Workspace Settings ---
  app.get('/api/projects/:id/context', requireAuth, (req, res) => {
    try {
      const overview = analyzeProjectContext(String(req.params['id']));
      res.json({ overview });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Project context unavailable' });
    }
  });

  app.post('/api/projects/:id/context/refresh', requireAuth, (req, res) => {
    try {
      const overview = analyzeProjectContext(String(req.params['id']), { forceRefresh: true });
      refreshProjectFolderMemory(String(req.params['id']));
      res.json({ overview });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Context refresh failed' });
    }
  });

  app.get('/api/projects/:id/settings', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ settings: getProjectSettings(project.id) });
  });

  app.put('/api/projects/:id/settings', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const settings = updateProjectSettings(project.id, (req.body || {}) as Record<string, unknown>);
      invalidateWorkspaceIndex(project.rootPath);
      logActivity(project.id, 'project', `Updated isolated workspace settings for "${project.name}"`, 'info');
      res.json({ settings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update settings' });
    }
  });

  // Real-time SSE stream for bidirectional file sync & inbound VS Code commands
  app.get('/api/projects/:id/workspace/events', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const streamId = ensureWorkspaceEventChannel(project.id);
    const headerLastId = Number(req.headers['last-event-id'] || 0);
    const queryLastId = Number(req.query['lastEventId'] || 0);
    const lastEventId = Math.max(
      Number.isFinite(headerLastId) ? headerLastId : 0,
      Number.isFinite(queryLastId) ? queryLastId : 0,
    );
    attachSseResponse(streamId, res, lastEventId);
  });

  app.post('/api/projects/:id/vscode/open', requireAuth, (req, res) => {
    try {
      const result = openProjectInVSCode(String(req.params['id']));
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to open VS Code' });
    }
  });

  // --- Workspace File Management ---
  app.get('/api/projects/:id/files/tree', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const settings = getProjectSettings(project.id);
      const lazy = req.query['lazy'] === '1' || req.query['lazy'] === 'true';
      const relDir = typeof req.query['dir'] === 'string' ? req.query['dir'] : '';
      const showHidden = req.query['showHidden'] !== 'false' && req.query['showHidden'] !== '0';
      const includeGitStatus = req.query['includeGitStatus'] === '1' || req.query['includeGitStatus'] === 'true';
      const tree = lazy
        ? listDirectoryLazy(project.rootPath, relDir, { extraPatterns: settings.excludedPatterns, showHidden })
        : buildFileTree(project.rootPath, relDir, { extraPatterns: settings.excludedPatterns, showHidden });
      let gitStatusMap: Record<string, string> | undefined;
      if (includeGitStatus) {
        const git = getLocalGitStatus(project.rootPath);
        if (git.isGitRepo) {
          gitStatusMap = {};
          for (const ch of git.changedFiles) {
            gitStatusMap[ch.path] = ch.status;
          }
          for (const ch of git.untrackedFiles || []) {
            gitStatusMap[ch.path] = '??';
          }
          for (const ch of git.conflictedFiles || []) {
            gitStatusMap[ch.path] = 'U';
          }
        }
      }
      res.json({ rootPath: project.rootPath, dir: relDir, lazy, showHidden, tree, gitStatusMap });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list files' });
    }
  });

  app.get('/api/projects/:id/files/recent', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const settings = getProjectSettings(project.id);
    const limit = Math.max(1, Math.min(50, Number(req.query['limit'] || 15)));
    res.json({
      files: getRecentlyModifiedFiles(project.rootPath, {
        extraPatterns: settings.excludedPatterns,
        maxIndexFiles: settings.maxIndexFiles,
        limit,
      }),
    });
  });

  app.get('/api/projects/:id/files/find', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const settings = getProjectSettings(project.id);
    const query = String(req.query['q'] || '');
    res.json({
      files: searchIndexedFilenames(project.rootPath, query, {
        extraPatterns: settings.excludedPatterns,
        maxIndexFiles: settings.maxIndexFiles,
      }),
    });
  });

  app.get('/api/projects/:id/files/history', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const filePath = typeof req.query['path'] === 'string' && req.query['path'].trim()
      ? req.query['path'].trim()
      : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 40)));
    res.json({ history: listFileChangeHistory(project.id, { path: filePath, limit }) });
  });

  app.post('/api/projects/:id/files/compare', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { leftPath, rightPath } = req.body as { leftPath?: string; rightPath?: string };
      if (!leftPath || !rightPath) {
        res.status(400).json({ error: 'leftPath and rightPath are required.' });
        return;
      }
      res.json(compareWorkspaceFiles(project.rootPath, leftPath, rightPath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Comparison failed' });
    }
  });

  app.get('/api/projects/:id/files/read', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const relPath = String(req.query['path'] || '');
      const file = readWorkspaceFile(project.rootPath, relPath);
      res.json({ file });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read file';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/files/write', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const {
        path: relPath,
        content,
        createCheckpoint = true,
        expectedHash,
        forceOverwrite = false,
      } = req.body as {
        path?: string;
        content?: string;
        createCheckpoint?: boolean;
        expectedHash?: string;
        forceOverwrite?: boolean;
      };
      if (!relPath || typeof content !== 'string') {
        res.status(400).json({ error: 'File path and content are required.' });
        return;
      }
      if (createCheckpoint) {
        createBackupSnapshot(
          project.id,
          `Before editing ${relPath}`,
          'before_change',
          `Automatic safety snapshot before saving ${relPath}`,
        );
      }
      const result = writeWorkspaceFile(project.rootPath, relPath, content, {
        expectedHash,
        forceOverwrite: Boolean(forceOverwrite),
      });
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: result.path,
        eventType: result.created ? 'created' : 'modified',
        source: 'smartcode',
        contentHash: result.hash,
        sizeBytes: result.size,
      });
      refreshProjectFolderMemory(project.id);
      logActivity(project.id, 'files', `Saved workspace file "${result.path}"`, 'success');
      res.json({ file: result });
    } catch (err) {
      if (err instanceof FileConflictError) {
        res.status(409).json({
          error: err.message,
          conflict: err.conflict,
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to write file' });
    }
  });

  app.post('/api/projects/:id/files/mkdir', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const relPath = String((req.body as { path?: string }).path || '');
      const created = createWorkspaceFolder(project.rootPath, relPath);
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: created,
        eventType: 'folder_created',
        source: 'smartcode',
      });
      refreshProjectFolderMemory(project.id);
      logActivity(project.id, 'files', `Created folder "${created}"`, 'info');
      res.status(201).json({ path: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create folder' });
    }
  });

  app.post('/api/projects/:id/files/rename', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { from, to } = req.body as { from?: string; to?: string };
      if (!from || !to) {
        res.status(400).json({ error: 'Both source and destination paths are required.' });
        return;
      }
      createBackupSnapshot(project.id, `Before rename ${from} -> ${to}`, 'before_change');
      const result = renameWorkspacePath(project.rootPath, from, to);
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: result.to,
        previousPath: result.from,
        eventType: 'renamed',
        source: 'smartcode',
      });
      refreshProjectFolderMemory(project.id);
      logActivity(project.id, 'files', `Renamed "${result.from}" to "${result.to}"`, 'info');
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rename failed' });
    }
  });

  app.post('/api/projects/:id/files/delete', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { path: relPath, confirmed = false } = req.body as {
        path?: string;
        confirmed?: boolean;
      };
      if (!relPath) {
        res.status(400).json({ error: 'Path is required.' });
        return;
      }

      if (!confirmed) {
        const approval = createApproval({
          projectId: project.id,
          actionType: 'file_delete',
          title: `Delete workspace path: ${relPath}`,
          description: `Confirm deletion of "${relPath}" inside ${project.name}. A before-change backup will be captured first.`,
          payload: { path: relPath },
          riskLevel: 'high',
        });
        res.status(202).json({ requiresApproval: true, approval });
        return;
      }

      createBackupSnapshot(project.id, `Before deleting ${relPath}`, 'before_change');
      deleteWorkspacePath(project.rootPath, relPath);
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: relPath,
        eventType: 'deleted',
        source: 'smartcode',
      });
      refreshProjectFolderMemory(project.id);
      logActivity(project.id, 'files', `Deleted workspace path "${relPath}"`, 'warning');
      res.json({ deleted: relPath });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.get('/api/projects/:id/files/search', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const settings = getProjectSettings(project.id);
    const query = String(req.query['q'] || '');
    res.json({ matches: searchWorkspaceFiles(project.rootPath, query, 80, settings.excludedPatterns) });
  });

  app.post('/api/projects/:id/files/diff', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { path: relPath, proposedContent } = req.body as {
        path?: string;
        proposedContent?: string;
      };
      if (!relPath || typeof proposedContent !== 'string') {
        res.status(400).json({ error: 'path and proposedContent are required.' });
        return;
      }
      let current = '';
      try {
        current = readWorkspaceFile(project.rootPath, relPath).content;
      } catch {
        current = '';
      }
      res.json({ diff: computeLineDiff(current, proposedContent) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Diff failed' });
    }
  });

  // --- Staged AI Changes (Inspect Before Accept) ---
  app.get('/api/projects/:id/staged-changes', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const rawStatus = req.query['status'];
    const status =
      rawStatus === 'pending' || rawStatus === 'accepted' || rawStatus === 'rejected'
        ? rawStatus
        : undefined;
    res.json({ changes: listStagedChanges(project.id, status) });
  });

  app.post('/api/projects/:id/staged-changes/:changeId/accept', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const changeId = String(req.params['changeId']);
      const forceOverwrite = Boolean((req.body as { forceOverwrite?: boolean } | undefined)?.forceOverwrite);
      const result = applyStagedChange(projectId, changeId, { forceOverwrite });
      res.json(result);
    } catch (err) {
      if (err instanceof FileConflictError) {
        res.status(409).json({ error: err.message, conflict: err.conflict });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to apply staged change';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/staged-changes/:changeId/reject', requireAuth, (req, res) => {
    try {
      const staged = rejectStagedChange(String(req.params['id']), String(req.params['changeId']));
      res.json({ staged });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reject staged change';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/staged-changes/accept-all', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const pending = listStagedChanges(projectId, 'pending');
      const applied = [];
      const conflicts = [];
      for (const item of pending) {
        try {
          applied.push(applyStagedChange(projectId, item.id));
        } catch (err) {
          if (err instanceof FileConflictError) {
            conflicts.push(err.conflict);
          } else {
            throw err;
          }
        }
      }
      res.status(conflicts.length > 0 ? 409 : 200).json({ applied, conflicts });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to apply staged changes' });
    }
  });

  // --- Backups & Recovery ---
  app.get('/api/projects/:id/backups', requireAuth, (req, res) => {
    res.json({ backups: listBackups(String(req.params['id'])) });
  });

  app.post('/api/projects/:id/backups', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { label, summary } = req.body as { label?: string; summary?: string };
      const backup = createBackupSnapshot(
        projectId,
        label || 'Manual Checkpoint',
        'manual',
        summary || '',
      );
      res.status(201).json({ backup });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backup failed' });
    }
  });

  app.get('/api/backups/:backupId/files', requireAuth, (req, res) => {
    try {
      res.json({ files: listBackupFiles(String(req.params['backupId'])) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Backup not found' });
    }
  });

  app.get('/api/backups/:backupId/diff', requireAuth, (req, res) => {
    try {
      const relPath = String(req.query['path'] || '');
      if (!relPath) {
        res.status(400).json({ error: 'Query param path is required.' });
        return;
      }
      res.json(diffBackupFileAgainstWorkspace(String(req.params['backupId']), relPath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Diff failed' });
    }
  });

  app.get('/api/backups/:backupId/conflicts', requireAuth, (req, res) => {
    try {
      const backupId = String(req.params['backupId']);
      const relPath = typeof req.query['path'] === 'string' && req.query['path'].trim()
        ? req.query['path'].trim()
        : undefined;
      const conflicts = analyzeBackupRestoreConflicts(backupId, relPath);
      res.json({ conflicts });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Conflict check failed' });
    }
  });

  app.post('/api/backups/:backupId/restore', requireAuth, (req, res) => {
    try {
      const backupId = String(req.params['backupId']);
      const body = (req.body || {}) as { path?: string; overwriteNewer?: boolean; projectId?: string };
      if (body.projectId) {
        assertBackupBelongsToProject(backupId, body.projectId);
      }
      const overwriteNewer = Boolean(body.overwriteNewer);
      if (body.path) {
        const result = restoreFileFromBackup(backupId, body.path, { overwriteNewer });
        res.json(result);
      } else {
        const result = restoreFullProjectBackup(backupId, { overwriteNewer });
        res.json(result);
      }
    } catch (err) {
      if (err instanceof BackupConflictError) {
        res.status(409).json({
          error: err.message,
          requiresOverwriteApproval: true,
          conflicts: err.conflicts,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Restore failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // --- Tasks ---
  app.get('/api/projects/:id/tasks', requireAuth, (req, res) => {
    res.json({ tasks: listTasks(String(req.params['id'])) });
  });

  app.post('/api/projects/:id/tasks', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { title, description, priority, sessionId } = req.body as {
        title?: string;
        description?: string;
        priority?: 'low' | 'medium' | 'high';
        sessionId?: string | null;
      };
      if (!title || title.trim().length < 2) {
        res.status(400).json({ error: 'Task title is required.' });
        return;
      }
      const task = createTask({ projectId, title, description, priority, sessionId });
      logActivity(projectId, 'tasks', `Added task "${task.title}"`, 'info');
      res.status(201).json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Task creation failed' });
    }
  });

  app.patch('/api/tasks/:taskId', requireAuth, (req, res) => {
    try {
      const raw = (req.body || {}) as Record<string, unknown>;
      const taskId = String(req.params['taskId']);
      if (typeof raw['projectId'] === 'string' && raw['projectId'].trim()) {
        assertTaskBelongsToProject(taskId, raw['projectId'].trim());
      }
      const allowedStatuses = new Set<TaskRecord['status']>([
        'pending',
        'queued',
        'analyzing',
        'waiting_for_authorization',
        'running',
        'in_progress',
        'waiting_for_review',
        'applying_changes',
        'verifying',
        'completed',
        'failed',
        'cancelled',
        'interrupted',
      ]);
      const allowedPriorities = new Set<TaskRecord['priority']>(['low', 'medium', 'high']);
      const patch: Parameters<typeof updateTask>[1] = {};

      if (typeof raw['title'] === 'string' && raw['title'].trim().length >= 2) {
        patch.title = raw['title'].trim().slice(0, 300);
      }
      if (typeof raw['description'] === 'string') {
        patch.description = raw['description'].slice(0, 4000);
      }
      if (typeof raw['status'] === 'string') {
        if (!allowedStatuses.has(raw['status'] as TaskRecord['status'])) {
          res.status(400).json({ error: 'Invalid task status value.' });
          return;
        }
        patch.status = raw['status'] as TaskRecord['status'];
      }
      if (typeof raw['priority'] === 'string') {
        if (!allowedPriorities.has(raw['priority'] as TaskRecord['priority'])) {
          res.status(400).json({ error: 'Invalid task priority value.' });
          return;
        }
        patch.priority = raw['priority'] as TaskRecord['priority'];
      }
      if (Array.isArray(raw['filesTouched'])) {
        patch.filesTouched = raw['filesTouched'].map((f) => String(f)).slice(0, 50);
      }
      if (raw['verificationOutput'] === null || typeof raw['verificationOutput'] === 'string') {
        patch.verificationOutput = raw['verificationOutput'];
      }

      const task = updateTask(String(req.params['taskId']), patch);
      res.json({ task });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Task update failed' });
    }
  });

  // --- AI Sessions, Multi-Chat Management & Conversation Continuation ---
  app.get('/api/projects/:id/sessions', requireAuth, (req, res) => {
    const projectId = String(req.params['id']);
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const includeArchived = req.query['includeArchived'] === '1' || req.query['includeArchived'] === 'true';
    const archivedOnly = req.query['archivedOnly'] === '1' || req.query['archivedOnly'] === 'true';
    const limit = Math.max(1, Math.min(100, Number(req.query['limit'] || 50)));
    const offset = Math.max(0, Number(req.query['offset'] || 0));

    const result = listProjectChats(projectId, {
      search,
      includeArchived,
      archivedOnly,
      limit,
      offset,
    });
    res.json(result);
  });

  app.get('/api/projects/:id/sessions/search', requireAuth, (req, res) => {
    const projectId = String(req.params['id']);
    const q = String(req.query['q'] || '');
    const includeArchived = req.query['includeArchived'] === '1' || req.query['includeArchived'] === 'true';
    const limit = Math.max(1, Math.min(100, Number(req.query['limit'] || 25)));
    const offset = Math.max(0, Number(req.query['offset'] || 0));
    res.json(searchConversations(projectId, q, { includeArchived, limit, offset }));
  });

  app.post('/api/projects/:id/sessions', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { title, provider, model } = req.body as {
        title?: string;
        provider?: string;
        model?: string;
      };
      const session = createAiSession(projectId, title || 'New AI Session', provider || 'gemini', {
        model: model || '',
      });
      logActivity(projectId, 'sessions', `Started AI session "${session.title}"`, 'info');
      res.status(201).json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Session creation failed' });
    }
  });

  app.post('/api/projects/:id/sessions/:sessionId/rename', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const { title } = (req.body || {}) as { title?: string };
      const session = renameProjectChat(projectId, sessionId, String(title || ''));
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Rename failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/sessions/:sessionId/archive', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const archived = (req.body as { archived?: boolean } | undefined)?.archived !== false;
      const session = archiveProjectChat(projectId, sessionId, archived);
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Archive failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/sessions/:sessionId/pin', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const pinned = Boolean((req.body as { pinned?: boolean } | undefined)?.pinned);
      const session = togglePinProjectChat(projectId, sessionId, pinned);
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pin toggle failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.delete('/api/projects/:id/sessions/:sessionId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const result = deleteProjectChatSafely(projectId, sessionId);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Delete failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/sessions/:sessionId/health', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const rawProv = req.query['provider'];
      const providerOverride =
        rawProv === 'openai_codex' || rawProv === 'openai_api' || rawProv === 'gemini'
          ? rawProv
          : undefined;
      const health = getSessionContextHealth(projectId, sessionId, providerOverride);
      res.json({ health });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to compute session health';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/sessions/:sessionId/summaries', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      assertSessionBelongsToProject(sessionId, projectId);
      res.json({ summaries: listConversationSummaries(projectId, sessionId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load summaries';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/sessions/:sessionId/summarize', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const summary = generateStructuredConversationSummary(projectId, sessionId);
      res.status(201).json({ summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Summary generation failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/sessions/:sessionId/continue', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const body = (req.body || {}) as {
        title?: string;
        provider?: AiProviderId;
        model?: string;
        recentMessagesCount?: number;
      };
      const result = continueConversationInNewSession(projectId, sessionId, {
        title: body.title,
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
        model: body.model,
        recentMessagesCount: body.recentMessagesCount,
      });
      syncProjectKnowledgeGraph(projectId);
      res.status(201).json({ ...result, session: result.newSession });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Session continuation failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.patch('/api/sessions/:sessionId', requireAuth, (req, res) => {
    try {
      const raw = (req.body || {}) as Record<string, unknown>;
      const allowedStatuses = new Set<AiSessionRecord['status']>([
        'active',
        'paused',
        'completed',
        'interrupted',
      ]);
      const patch: Parameters<typeof updateAiSession>[1] = {};

      if (typeof raw['title'] === 'string' && raw['title'].trim().length > 0) {
        patch.title = raw['title'].trim().slice(0, 200);
      }
      if (typeof raw['summary'] === 'string') {
        patch.summary = raw['summary'].slice(0, 4000);
      }
      if (typeof raw['provider'] === 'string') {
        patch.provider = raw['provider'].slice(0, 60);
      }
      if (typeof raw['model'] === 'string') {
        patch.model = raw['model'].slice(0, 100);
      }
      if (typeof raw['pinned'] === 'boolean') {
        patch.pinned = raw['pinned'];
      }
      if (typeof raw['archived'] === 'boolean') {
        patch.archived = raw['archived'];
      }
      if (typeof raw['status'] === 'string') {
        if (!allowedStatuses.has(raw['status'] as AiSessionRecord['status'])) {
          res.status(400).json({ error: 'Invalid session status value.' });
          return;
        }
        patch.status = raw['status'] as AiSessionRecord['status'];
      }
      if (raw['currentTaskId'] === null || typeof raw['currentTaskId'] === 'string') {
        patch.currentTaskId = raw['currentTaskId'];
      }

      const session = updateAiSession(String(req.params['sessionId']), patch);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Session update failed' });
    }
  });

  app.get('/api/sessions/:sessionId/messages', requireAuth, (req, res) => {
    try {
      const sessionId = String(req.params['sessionId']);
      const scopedProjectId =
        typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
          ? req.query['projectId'].trim()
          : null;
      if (scopedProjectId) {
        assertSessionBelongsToProject(sessionId, scopedProjectId);
      }
      const limit = req.query['limit'] !== undefined ? Number(req.query['limit']) : undefined;
      const offset = req.query['offset'] !== undefined ? Number(req.query['offset']) : undefined;
      res.json({ messages: listSessionMessages(sessionId, { limit, offset }) });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Forbidden session access' });
    }
  });

  app.get('/api/projects/:id/sessions/:sessionId/messages', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const limit = req.query['limit'] !== undefined ? Number(req.query['limit']) : 100;
      const offset = req.query['offset'] !== undefined ? Number(req.query['offset']) : 0;
      res.json(listSessionMessagesPaginated(projectId, sessionId, { limit, offset }));
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Forbidden session access' });
    }
  });

  app.post('/api/projects/:id/agent/disclosure', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { prompt = '', provider = 'gemini', selectedFiles } = req.body as {
        prompt?: string;
        provider?: AiProviderId;
        selectedFiles?: string[];
      };
      const cleanProvider = normalizeProviderId(provider);
      const disclosure = buildTransmissionDisclosure(
        projectId,
        String(prompt),
        cleanProvider,
        Array.isArray(selectedFiles) ? selectedFiles.map((f) => String(f)).slice(0, 12) : undefined,
      );
      res.json({ disclosure });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Disclosure failed' });
    }
  });

  app.get('/api/projects/:id/agent/runs', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const limit = Math.max(1, Math.min(100, Number(req.query['limit'] || 25)));
    res.json({ runs: listAgentRuns(project.id, limit) });
  });

  app.get('/api/projects/:id/agent/runs/:runId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const runId = String(req.params['runId']);
      const run = assertAgentRunBelongsToProject(runId, projectId);
      res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent run not found';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/agent/run', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const {
        sessionId,
        prompt,
        provider = 'gemini',
        model,
        applyChanges = true,
        stageChanges = true,
        selectedFiles,
        runVerification = true,
      } = req.body as {
        sessionId?: string;
        prompt?: string;
        provider?: AiProviderId;
        model?: string;
        applyChanges?: boolean;
        stageChanges?: boolean;
        selectedFiles?: string[];
        runVerification?: boolean;
      };

      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      if (sessionId) {
        assertSessionBelongsToProject(sessionId, project.id);
      }

      const cleanProvider = normalizeProviderId(provider);
      const activeSessionId =
        sessionId ||
        project.activeSessionId ||
        createAiSession(project.id, 'Autonomous Run', cleanProvider).id;

      const outcome = await runAutonomousCodingTurn({
        projectId: project.id,
        sessionId: activeSessionId,
        prompt: String(prompt || ''),
        provider: cleanProvider,
        model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
        applyChanges: Boolean(applyChanges),
        stageChanges: Boolean(stageChanges),
        selectedFiles: Array.isArray(selectedFiles) ? selectedFiles.map((f) => String(f)).slice(0, 12) : undefined,
        runVerification: Boolean(runVerification),
      });
      res.json({ sessionId: activeSessionId, outcome });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI agent execution failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // Real-time SSE AI agent run endpoints
  app.post('/api/projects/:id/agent/runs', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const {
        sessionId,
        prompt,
        provider = 'gemini',
        model,
        applyChanges = true,
        stageChanges = true,
        selectedFiles,
        runVerification = true,
      } = req.body as {
        sessionId?: string;
        prompt?: string;
        provider?: AiProviderId;
        model?: string;
        applyChanges?: boolean;
        stageChanges?: boolean;
        selectedFiles?: string[];
        runVerification?: boolean;
      };

      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      if (sessionId) {
        assertSessionBelongsToProject(sessionId, project.id);
      }

      const cleanProvider = normalizeProviderId(provider);
      const activeSessionId =
        sessionId ||
        project.activeSessionId ||
        createAiSession(project.id, 'Autonomous Run', cleanProvider).id;

      const started = startStreamingAutonomousRun({
        projectId: project.id,
        sessionId: activeSessionId,
        prompt: String(prompt || ''),
        provider: cleanProvider,
        model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
        applyChanges: Boolean(applyChanges),
        stageChanges: Boolean(stageChanges),
        selectedFiles: Array.isArray(selectedFiles) ? selectedFiles.map((f) => String(f)).slice(0, 12) : undefined,
        runVerification: Boolean(runVerification),
      });

      res.status(202).json({
        runId: started.runId,
        sessionId: started.sessionId,
        streamUrl: started.streamUrl,
        scopedStreamUrl: `/api/projects/${encodeURIComponent(project.id)}/agent/runs/${encodeURIComponent(started.runId)}/stream`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start AI run';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/agent/runs/:runId/stream', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const runId = String(req.params['runId']);
      const meta = getStreamChannelMetadata(getAgentRunStreamId(runId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== projectId) {
        res.status(403).json({ error: 'Project isolation violation: stream belongs to another project.' });
        return;
      }
      if (!meta) {
        assertAgentRunBelongsToProject(runId, projectId);
      }
      const headerLastId = Number(req.headers['last-event-id'] || 0);
      const queryLastId = Number(req.query['lastEventId'] || 0);
      const lastEventId = Math.max(
        Number.isFinite(headerLastId) ? headerLastId : 0,
        Number.isFinite(queryLastId) ? queryLastId : 0,
      );
      const attached = attachSseResponse(getAgentRunStreamId(runId), res, lastEventId);
      if (!attached) {
        res.status(404).json({ error: 'AI run stream not found or expired.' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Forbidden stream access';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/agent/runs/:runId/cancel', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const runId = String(req.params['runId']);
      const meta = getStreamChannelMetadata(getAgentRunStreamId(runId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== projectId) {
        res.status(403).json({ error: 'Project isolation violation: cannot cancel another project run.' });
        return;
      }
      if (getAgentRunById(runId)) {
        assertAgentRunBelongsToProject(runId, projectId);
      }
      const cancelled = cancelAutonomousRun(runId);
      res.json({ runId, cancelled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel failed';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.get('/api/agent/runs/:runId/stream', requireAuth, (req, res) => {
    const runId = String(req.params['runId']);
    const scopedProjectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : null;
    if (scopedProjectId) {
      const meta = getStreamChannelMetadata(getAgentRunStreamId(runId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== scopedProjectId) {
        res.status(403).json({ error: 'Project isolation violation: stream belongs to another project.' });
        return;
      }
      const run = getAgentRunById(runId);
      if (run && run.projectId !== scopedProjectId) {
        res.status(403).json({ error: 'Project isolation violation: stream belongs to another project.' });
        return;
      }
    }
    const headerLastId = Number(req.headers['last-event-id'] || 0);
    const queryLastId = Number(req.query['lastEventId'] || 0);
    const lastEventId = Math.max(
      Number.isFinite(headerLastId) ? headerLastId : 0,
      Number.isFinite(queryLastId) ? queryLastId : 0,
    );

    const attached = attachSseResponse(getAgentRunStreamId(runId), res, lastEventId);
    if (!attached) {
      res.status(404).json({ error: 'AI run stream not found or expired.' });
    }
  });

  app.post('/api/agent/runs/:runId/cancel', requireAuth, (req, res) => {
    const runId = String(req.params['runId']);
    const scopedProjectId =
      typeof (req.body as { projectId?: unknown } | undefined)?.projectId === 'string'
        ? String((req.body as { projectId?: string }).projectId).trim()
        : null;
    if (scopedProjectId) {
      const meta = getStreamChannelMetadata(getAgentRunStreamId(runId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== scopedProjectId) {
        res.status(403).json({ error: 'Project isolation violation: cannot cancel another project run.' });
        return;
      }
      const run = getAgentRunById(runId);
      if (run && run.projectId !== scopedProjectId) {
        res.status(403).json({ error: 'Project isolation violation: cannot cancel another project run.' });
        return;
      }
    }
    const cancelled = cancelAutonomousRun(runId);
    res.json({ runId, cancelled });
  });

  // --- Terminal Agent & Sessions ---
  app.get('/api/projects/:id/terminal/sessions', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const includeClosed = req.query['includeClosed'] === '1' || req.query['includeClosed'] === 'true';
    res.json({
      sessions: listTerminalSessions(project.id, { includeClosed }),
      capabilities: detectShellCapabilities(),
    });
  });

  app.post('/api/projects/:id/terminal/sessions', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { title, shell, cwd } = (req.body || {}) as {
        title?: string;
        shell?: string;
        cwd?: string;
      };
      const session = createTerminalSession({ projectId, title, shell, cwd });
      res.status(201).json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create terminal session' });
    }
  });

  app.post('/api/projects/:id/terminal/sessions/:sessionId/restart', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const { shell, title } = (req.body || {}) as { shell?: string; title?: string };
      const session = restartTerminalSession(projectId, sessionId, { shell, title });
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to restart terminal session';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/terminal/sessions/:sessionId/close', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const session = closeTerminalSession(projectId, sessionId);
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to close terminal session';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/terminal/sessions/:sessionId/cwd', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const cwd = String((req.body as { cwd?: string } | undefined)?.cwd || '');
      const session = updateTerminalSessionCwd(projectId, sessionId, cwd);
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update working directory';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/terminal/sessions/:sessionId/stream', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      assertTerminalSessionBelongsToProject(sessionId, projectId);
      const streamId = getTerminalSessionStreamId(sessionId);
      const headerLastId = Number(req.headers['last-event-id'] || 0);
      const queryLastId = Number(req.query['lastEventId'] || 0);
      const lastEventId = Math.max(
        Number.isFinite(headerLastId) ? headerLastId : 0,
        Number.isFinite(queryLastId) ? queryLastId : 0,
      );
      const attached = attachSseResponse(streamId, res, lastEventId);
      if (!attached) {
        res.status(404).json({ error: 'Terminal session stream not active.' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Forbidden terminal session stream';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/terminal/logs', requireAuth, (req, res) => {
    const projectId = String(req.params['id']);
    const terminalSessionId =
      typeof req.query['terminalSessionId'] === 'string' && req.query['terminalSessionId'].trim()
        ? req.query['terminalSessionId'].trim()
        : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 50)));
    res.json({
      logs: listTerminalLogs(projectId, limit, terminalSessionId),
      running: listRunningProcesses(projectId),
      sessions: listTerminalSessions(projectId),
      capabilities: detectShellCapabilities(),
    });
  });

  app.get('/api/projects/:id/terminal/logs/:logId/output', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const logId = String(req.params['logId']);
      const stream = req.query['stream'] === 'stderr' ? 'stderr' : 'stdout';
      const offset = Number(req.query['offset'] || 0);
      const limit = Number(req.query['limit'] || 64000);
      res.json(getTerminalLogOutputPage(logId, projectId, { stream, offset, limit }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read terminal output page';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/terminal/exec', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { command, shell, sessionId, terminalSessionId, cwd } = req.body as {
        command?: string;
        shell?: string;
        sessionId?: string | null;
        terminalSessionId?: string | null;
        cwd?: string;
      };
      const result = await executeWorkspaceCommand({
        projectId,
        command: String(command || ''),
        shell,
        sessionId,
        terminalSessionId,
        cwd,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Command failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // Real-time SSE terminal start & stream endpoints
  app.post('/api/projects/:id/terminal/start', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { command, shell, sessionId, terminalSessionId, cwd, timeoutMs } = req.body as {
        command?: string;
        shell?: string;
        sessionId?: string | null;
        terminalSessionId?: string | null;
        cwd?: string;
        timeoutMs?: number;
      };
      const started = startStreamingWorkspaceCommand({
        projectId,
        command: String(command || ''),
        shell,
        sessionId,
        terminalSessionId,
        cwd,
        timeoutMs: typeof timeoutMs === 'number' && timeoutMs >= 1000 && timeoutMs <= 600000 ? timeoutMs : undefined,
      });
      res.status(202).json({
        log: started.log,
        approval: started.approval,
        terminalSessionId: started.terminalSessionId,
        cwd: started.cwd,
        classification: started.classification,
        streamUrl: started.streamUrl,
        scopedStreamUrl: `/api/projects/${encodeURIComponent(projectId)}/terminal/logs/${encodeURIComponent(started.log.id)}/stream`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Command failed to start';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/terminal/logs/:logId/stream', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const logId = String(req.params['logId']);
      const meta = getStreamChannelMetadata(getTerminalStreamId(logId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== projectId) {
        res.status(403).json({ error: 'Workspace isolation violation: terminal stream belongs to another project.' });
        return;
      }
      if (!meta) {
        assertTerminalLogBelongsToProject(logId, projectId);
      }
      const headerLastId = Number(req.headers['last-event-id'] || 0);
      const queryLastId = Number(req.query['lastEventId'] || 0);
      const lastEventId = Math.max(
        Number.isFinite(headerLastId) ? headerLastId : 0,
        Number.isFinite(queryLastId) ? queryLastId : 0,
      );
      const attached = attachSseResponse(getTerminalStreamId(logId), res, lastEventId);
      if (!attached) {
        res.status(404).json({ error: 'Terminal stream not found or already closed.' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Forbidden terminal stream';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/terminal/logs/:logId/cancel', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const logId = String(req.params['logId']);
      const ok = cancelRunningProcess(logId, projectId);
      res.json({ cancelled: ok });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/terminal/:logId/stream', requireAuth, (req, res) => {
    const logId = String(req.params['logId']);
    const scopedProjectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : null;
    if (scopedProjectId) {
      const meta = getStreamChannelMetadata(getTerminalStreamId(logId));
      if (meta && typeof meta['projectId'] === 'string' && meta['projectId'] !== scopedProjectId) {
        res.status(403).json({ error: 'Workspace isolation violation: terminal stream belongs to another project.' });
        return;
      }
      const log = getTerminalLogById(logId);
      if (log && log.projectId !== scopedProjectId) {
        res.status(403).json({ error: 'Workspace isolation violation: terminal stream belongs to another project.' });
        return;
      }
    }
    const headerLastId = Number(req.headers['last-event-id'] || 0);
    const queryLastId = Number(req.query['lastEventId'] || 0);
    const lastEventId = Math.max(
      Number.isFinite(headerLastId) ? headerLastId : 0,
      Number.isFinite(queryLastId) ? queryLastId : 0,
    );

    const attached = attachSseResponse(getTerminalStreamId(logId), res, lastEventId);
    if (!attached) {
      res.status(404).json({ error: 'Terminal stream not found or already closed.' });
    }
  });

  app.post('/api/terminal/:logId/cancel', requireAuth, (req, res) => {
    try {
      const logId = String(req.params['logId']);
      const scopedProjectId =
        typeof (req.body as { projectId?: unknown } | undefined)?.projectId === 'string'
          ? String((req.body as { projectId?: string }).projectId).trim()
          : undefined;
      const ok = cancelRunningProcess(logId, scopedProjectId);
      res.json({ cancelled: ok });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // --- Phase 7: Verification Workflows & Autonomous Debugging ---
  app.get('/api/projects/:id/verification/workflows', requireAuth, (req, res) => {
    try {
      res.json({ workflows: detectProjectVerificationWorkflows(String(req.params['id'])) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Project not found' });
    }
  });

  app.post('/api/projects/:id/verification/run', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        workflowId?: string;
        command?: string;
        cwd?: string;
        approved?: boolean;
        terminalSessionId?: string | null;
        sessionId?: string | null;
        taskId?: string | null;
        timeoutMs?: number;
      };
      const result = await runVerificationWorkflow(projectId, body);
      res.json({ result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification workflow failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/debugging/incidents', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const status =
      typeof req.query['status'] === 'string'
        ? (req.query['status'] as DebuggingResolutionStatus | 'all')
        : 'all';
    const category =
      typeof req.query['category'] === 'string'
        ? (req.query['category'] as DetectedErrorCategory | 'all')
        : 'all';
    const taskId =
      typeof req.query['taskId'] === 'string' && req.query['taskId'].trim()
        ? req.query['taskId'].trim()
        : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 50)));
    res.json({
      incidents: listDebuggingIncidents(project.id, { search, status, category, taskId, limit }),
    });
  });

  app.post('/api/projects/:id/debugging/incidents', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        terminalLogId?: string | null;
        command?: string;
        stdout?: string;
        stderr?: string;
        exitCode?: number | null;
        taskId?: string | null;
        agentRunId?: string | null;
        terminalSessionId?: string | null;
        provider?: AiProviderId;
        maxRetries?: number;
      };
      const result = await createOrAnalyzeDebugIncident({
        projectId,
        terminalLogId: body.terminalLogId,
        command: body.command,
        stdout: body.stdout,
        stderr: body.stderr,
        exitCode: body.exitCode,
        taskId: body.taskId,
        agentRunId: body.agentRunId,
        terminalSessionId: body.terminalSessionId,
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
        maxRetries: body.maxRetries,
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Debugging analysis failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/debugging/incidents/:incidentId/apply', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const incidentId = String(req.params['incidentId']);
      const forceOverwrite = Boolean((req.body as { forceOverwrite?: boolean } | undefined)?.forceOverwrite);
      const result = applyDebugIncidentFix(incidentId, projectId, { forceOverwrite });
      res.json(result);
    } catch (err) {
      if (err instanceof FileConflictError) {
        res.status(409).json({ error: err.message, conflict: err.conflict });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to apply debug fix';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/debugging/incidents/:incidentId/verify', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const incidentId = String(req.params['incidentId']);
      const body = (req.body || {}) as { command?: string; approved?: boolean };
      const result = await verifyDebugIncidentFix(incidentId, projectId, body);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/debugging/incidents/:incidentId/retry', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const incidentId = String(req.params['incidentId']);
      const body = (req.body || {}) as { provider?: AiProviderId };
      const result = await retryDebugIncident(incidentId, projectId, {
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Retry failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // --- Approvals Queue ---
  app.get('/api/projects/:id/approvals', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ approvals: listApprovals(project.id) });
  });

  app.post('/api/approvals/:id/resolve', requireAuth, async (req, res) => {
    try {
      const approvalId = String(req.params['id']);
      const { decision } = req.body as { decision?: 'approved' | 'rejected' };
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
        return;
      }

      const approval = getApprovalById(approvalId);
      if (!approval) {
        res.status(404).json({ error: 'Approval request not found' });
        return;
      }
      if (approval.status !== 'pending') {
        res.status(400).json({ error: `Approval is already ${approval.status}.` });
        return;
      }

      const updated = resolveApprovalStatus(approvalId, decision);
      let executionResult: unknown = null;

      if (decision === 'rejected') {
        if (approval.actionType === 'terminal_command' && approval.payload['terminalLogId']) {
          markTerminalLogRejected(String(approval.payload['terminalLogId']));
        }
        logActivity(approval.projectId, 'security', `Rejected approval: ${approval.title}`, 'info');
        res.json({ approval: updated, executionResult: null });
        return;
      }

      // Execute approved action safely
      if (approval.actionType === 'terminal_command') {
        executionResult = await runApprovedTerminalLog(
          String(approval.payload['terminalLogId']),
          approval.projectId,
          String(approval.payload['command']),
          String(approval.payload['shell'] || 'bash'),
          {
            cwd: approval.payload['cwd'] ? String(approval.payload['cwd']) : undefined,
            terminalSessionId: approval.payload['terminalSessionId']
              ? String(approval.payload['terminalSessionId'])
              : null,
          },
        );
      } else if (approval.actionType === 'file_delete') {
        const project = getProjectById(approval.projectId);
        const relPath = String(approval.payload['path'] || '');
        if (project && relPath) {
          createBackupSnapshot(project.id, `Before approved delete: ${relPath}`, 'before_change');
          deleteWorkspacePath(project.rootPath, relPath);
          broadcastWorkspaceFileChange({
            projectId: project.id,
            path: relPath,
            eventType: 'deleted',
            source: 'smartcode',
          });
          refreshProjectFolderMemory(project.id);
          executionResult = { deleted: relPath };
        }
      } else if (approval.actionType === 'git_push' || approval.actionType === 'git_push_force') {
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const gh = getGitHubSession(sid);
        const isForce = approval.actionType === 'git_push_force';
        executionResult = executeApprovedGitPush(
          approval.projectId,
          String(approval.payload['remote'] || 'origin'),
          approval.payload['branch'] ? String(approval.payload['branch']) : undefined,
          {
            force: isForce,
            confirmForcePush: isForce ? approval.payload['confirmForcePush'] === true : false,
            accessToken: gh?.accessToken,
          },
        );
        try {
          syncProjectKnowledgeGraph(approval.projectId);
        } catch {
          // non-fatal
        }
      } else if (approval.actionType === 'git_branch_delete') {
        executionResult = deleteGitBranch(approval.projectId, String(approval.payload['name'] || ''), {
          confirmDelete: true,
          force: Boolean(approval.payload['force']),
        });
      } else if (approval.actionType === 'github_issue_write') {
        if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
          throw new Error('Forbidden origin for GitHub Issue action.');
        }
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const gh = getGitHubSession(sid);
        if (!gh) {
          throw new Error('GitHub account must be connected to modify GitHub issues.');
        }
        const op = String(approval.payload['operation'] || '');
        const ownerRepo = String(approval.payload['ownerRepo'] || '');
        const issueNumber = Number(approval.payload['issueNumber'] || 0);
        if (op === 'create') {
          executionResult = await createGitHubIssue(gh.accessToken, ownerRepo, {
            title: String(approval.payload['title'] || ''),
            body: String(approval.payload['body'] || ''),
            labels: Array.isArray(approval.payload['labels'])
              ? (approval.payload['labels'] as string[])
              : undefined,
            assignees: Array.isArray(approval.payload['assignees'])
              ? (approval.payload['assignees'] as string[])
              : undefined,
          });
        } else if (op === 'comment') {
          executionResult = await addGitHubIssueComment(
            gh.accessToken,
            ownerRepo,
            issueNumber,
            String(approval.payload['body'] || ''),
          );
        } else if (op === 'update') {
          executionResult = await updateGitHubIssue(gh.accessToken, ownerRepo, issueNumber, {
            title: approval.payload['title'] ? String(approval.payload['title']) : undefined,
            body: approval.payload['body'] !== undefined ? String(approval.payload['body']) : undefined,
            state:
              approval.payload['state'] === 'open' || approval.payload['state'] === 'closed'
                ? approval.payload['state']
                : undefined,
            labels: Array.isArray(approval.payload['labels'])
              ? (approval.payload['labels'] as string[])
              : undefined,
            assignees: Array.isArray(approval.payload['assignees'])
              ? (approval.payload['assignees'] as string[])
              : undefined,
          });
        } else {
          throw new Error(`Unsupported GitHub issue operation "${op}".`);
        }
      } else if (approval.actionType === 'github_pr') {
        if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
          throw new Error('Forbidden origin for GitHub Pull Request action.');
        }
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const gh = getGitHubSession(sid);
        if (!gh) {
          throw new Error('GitHub account must be connected to create a Pull Request.');
        }
        const ownerRepo = String(approval.payload['ownerRepo']);
        const headBranch = String(approval.payload['head']);
        const baseBranch = String(approval.payload['base'] || 'main');
        const createdPr = await createGitHubPullRequest(gh.accessToken, ownerRepo, {
          title: String(approval.payload['title']),
          body: String(approval.payload['body'] || ''),
          head: headBranch,
          base: baseBranch,
          draft: Boolean(approval.payload['draft']),
        });
        const draftId = approval.payload['draftId'] ? String(approval.payload['draftId']) : null;
        let linkedIssues: number[] = [];
        let changedFiles: string[] = [];
        if (draftId) {
          try {
            const draft = assertGitHubPrDraftBelongsToProject(draftId, approval.projectId);
            linkedIssues = draft.linkedIssues;
            changedFiles = draft.changedFiles;
            updateGitHubPrDraft(draftId, {
              status: 'published',
              prNumber: createdPr.number,
              prUrl: createdPr.htmlUrl,
            });
          } catch {
            // non-fatal
          }
        }
        if (linkedIssues.length > 0) {
          try {
            const runs = listGitHubIssueRuns(approval.projectId, 30);
            for (const run of runs) {
              if (run.ownerRepo.toLowerCase() === ownerRepo.toLowerCase() && linkedIssues.includes(run.issueNumber)) {
                updateGitHubIssueRun(run.id, { prNumber: createdPr.number, prUrl: createdPr.htmlUrl });
              }
            }
          } catch {
            // non-fatal
          }
        }
        try {
          createMemoryEntry({
            projectId: approval.projectId,
            category: 'implementation_decisions',
            title: `Published GitHub PR #${createdPr.number}: ${createdPr.title.slice(0, 80)}`,
            content: `Created Pull Request #${createdPr.number} (${headBranch} -> ${baseBranch}) on ${ownerRepo}. URL: ${createdPr.htmlUrl}`,
            sourceReference: `github:pr:${ownerRepo}#${createdPr.number}`,
            importanceScore: 80,
            verificationStatus: 'verified_fact',
            relatedFiles: changedFiles,
            changedBy: 'github_pr_published',
            changeReason: 'Approved Pull Request published to GitHub',
          });
          syncProjectKnowledgeGraph(approval.projectId);
        } catch {
          // non-fatal
        }
        executionResult = createdPr;
      } else if (approval.actionType === 'github_pr_merge') {
        if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
          throw new Error('Forbidden origin for GitHub Pull Request merge.');
        }
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const gh = getGitHubSession(sid);
        if (!gh) {
          throw new Error('GitHub account must be connected to merge a Pull Request.');
        }
        const ownerRepo = String(approval.payload['ownerRepo'] || '');
        const prNumber = Number(approval.payload['prNumber'] || 0);
        const [repoInfo, prDetail] = await Promise.all([
          getGitHubRepo(gh.accessToken, ownerRepo),
          getGitHubPullRequestDetail(gh.accessToken, ownerRepo, prNumber),
        ]);
        if (repoInfo.permissions && !repoInfo.permissions.push && !repoInfo.permissions.admin) {
          throw new Error(`Insufficient GitHub permissions to merge PR #${prNumber} on ${ownerRepo}.`);
        }
        if (prDetail.merged || prDetail.state !== 'open') {
          throw new Error(`Pull Request #${prNumber} is ${prDetail.merged ? 'already merged' : `not open (${prDetail.state})`}.`);
        }
        if (prDetail.mergeable === false || prDetail.mergeableState === 'dirty') {
          throw new Error(`Pull Request #${prNumber} has merge conflicts or is not mergeable.`);
        }
        const mergeResult = await mergeGitHubPullRequest(
          gh.accessToken,
          ownerRepo,
          prNumber,
          {
            mergeMethod:
              approval.payload['mergeMethod'] === 'squash' ||
              approval.payload['mergeMethod'] === 'rebase'
                ? approval.payload['mergeMethod']
                : 'merge',
            commitTitle: approval.payload['commitTitle']
              ? String(approval.payload['commitTitle'])
              : undefined,
            commitMessage: approval.payload['commitMessage']
              ? String(approval.payload['commitMessage'])
              : undefined,
          },
        );
        if (mergeResult.merged) {
          try {
            createMemoryEntry({
              projectId: approval.projectId,
              category: 'completed_features',
              title: `Merged PR #${prNumber}: ${prDetail.title.slice(0, 80)}`,
              content: `Merged Pull Request #${prNumber} (${prDetail.headRef} -> ${prDetail.baseRef}) into ${ownerRepo}. SHA: ${mergeResult.sha || 'unknown'}.`,
              sourceReference: `github:pr:${ownerRepo}#${prNumber}`,
              importanceScore: 86,
              verificationStatus: 'verified_fact',
              relatedFiles: prDetail.files.map((f) => f.filename).slice(0, 15),
              changedBy: 'github_pr_merged',
              changeReason: 'Approved Pull Request merged on GitHub',
            });
            syncProjectKnowledgeGraph(approval.projectId);
          } catch {
            // non-fatal
          }
        }
        executionResult = mergeResult;
      }

      logActivity(approval.projectId, 'security', `Approved & executed: ${approval.title}`, 'success');
      res.json({ approval: updated, executionResult });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Approval resolution failed' });
    }
  });

  // --- Local Git Management (Phase 8 Complete) ---
  app.get('/api/projects/:id/git', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ git: getLocalGitStatus(project.rootPath, project.id) });
  });

  app.post('/api/projects/:id/git/init', requireAuth, (req, res) => {
    try {
      res.json({ git: initLocalGitRepo(String(req.params['id'])) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git init failed' });
    }
  });

  app.get('/api/projects/:id/git/diff', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const filePath = typeof req.query['filePath'] === 'string' ? req.query['filePath'] : undefined;
      const staged = req.query['staged'] === 'true' || req.query['staged'] === '1';
      const baseRef = typeof req.query['baseRef'] === 'string' ? req.query['baseRef'] : undefined;
      const targetRef = typeof req.query['targetRef'] === 'string' ? req.query['targetRef'] : undefined;
      const diff = getGitFileDiff(projectId, { filePath, staged, baseRef, targetRef });
      res.json({ diff });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect Git diff' });
    }
  });

  app.get('/api/projects/:id/git/file', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const filePath = String(req.query['filePath'] || '');
      const ref = String(req.query['ref'] || 'HEAD');
      res.json(getGitFileAtRef(projectId, filePath, ref));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect file revision' });
    }
  });

  app.post('/api/projects/:id/git/stage', requireAuth, (req, res) => {
    try {
      const { paths } = (req.body || {}) as { paths?: string[] };
      res.json({ git: stageGitFiles(String(req.params['id']), paths) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git stage failed' });
    }
  });

  app.post('/api/projects/:id/git/stage-patch', requireAuth, (req, res) => {
    try {
      const { filePath, patch } = (req.body || {}) as { filePath?: string; patch?: string };
      res.json({ git: stageGitPatch(String(req.params['id']), String(filePath || ''), String(patch || '')) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git hunk stage failed' });
    }
  });

  app.post('/api/projects/:id/git/unstage', requireAuth, (req, res) => {
    try {
      const { paths } = (req.body || {}) as { paths?: string[] };
      res.json({ git: unstageGitFiles(String(req.params['id']), paths) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git unstage failed' });
    }
  });

  app.post('/api/projects/:id/git/discard', requireAuth, (req, res) => {
    try {
      const { paths, confirmDiscard } = (req.body || {}) as {
        paths?: string[];
        confirmDiscard?: boolean;
      };
      res.json({
        git: discardGitChanges(String(req.params['id']), {
          paths: Array.isArray(paths) ? paths : [],
          confirmDiscard,
        }),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git discard failed' });
    }
  });

  app.post('/api/projects/:id/git/commit/suggest', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { useAi, provider } = (req.body || {}) as {
        useAi?: boolean;
        provider?: AiProviderId;
      };
      const result = useAi
        ? await generateAiCommitMessage(projectId, provider ? normalizeProviderId(provider) : undefined)
        : suggestCommitMessage(projectId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to suggest commit message' });
    }
  });

  app.post('/api/projects/:id/git/commit', requireAuth, (req, res) => {
    try {
      const { message, stageAll, selectedPaths, amend, confirmAmend } = (req.body || {}) as {
        message?: string;
        stageAll?: boolean;
        selectedPaths?: string[];
        amend?: boolean;
        confirmAmend?: boolean;
      };
      const git = commitGitChanges(String(req.params['id']), String(message || ''), {
        stageAll,
        selectedPaths,
        amend,
        confirmAmend,
      });
      res.json({ git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Commit failed' });
    }
  });

  app.get('/api/projects/:id/git/commits/:hash', requireAuth, (req, res) => {
    try {
      const commit = getGitCommitDetail(String(req.params['id']), String(req.params['hash']));
      res.json({ commit });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load commit details' });
    }
  });

  app.get('/api/projects/:id/git/compare', requireAuth, (req, res) => {
    try {
      const base = String(req.query['base'] || '');
      const target = String(req.query['target'] || '');
      res.json(compareGitRefs(String(req.params['id']), base, target));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Branch comparison failed' });
    }
  });

  app.post('/api/projects/:id/git/revert', requireAuth, (req, res) => {
    try {
      const { hash, confirmRevert } = (req.body || {}) as { hash?: string; confirmRevert?: boolean };
      res.json({
        git: revertGitCommit(String(req.params['id']), String(hash || ''), { confirmRevert }),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git revert failed' });
    }
  });

  app.post('/api/projects/:id/git/branch', requireAuth, (req, res) => {
    try {
      const { name, mode = 'create', confirmWithUncommitted } = (req.body || {}) as {
        name?: string;
        mode?: 'create' | 'checkout';
        confirmWithUncommitted?: boolean;
      };
      const git =
        mode === 'checkout'
          ? checkoutGitBranch(String(req.params['id']), String(name || ''), {
              confirmWithUncommitted,
            })
          : createGitBranch(String(req.params['id']), String(name || ''));
      res.json({ git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Branch action failed' });
    }
  });

  app.post('/api/projects/:id/git/branch/rename', requireAuth, (req, res) => {
    try {
      const { oldName, newName } = (req.body || {}) as { oldName?: string; newName?: string };
      res.json({
        git: renameGitBranch(String(req.params['id']), String(oldName || ''), String(newName || '')),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Branch rename failed' });
    }
  });

  app.post('/api/projects/:id/git/branch/upstream', requireAuth, (req, res) => {
    try {
      const { branch, upstream } = (req.body || {}) as { branch?: string; upstream?: string };
      res.json({
        git: setGitBranchUpstream(
          String(req.params['id']),
          String(branch || ''),
          String(upstream || ''),
        ),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to set upstream branch' });
    }
  });

  app.post('/api/projects/:id/git/branch/delete', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { name, force, confirmDelete, queueApproval } = (req.body || {}) as {
        name?: string;
        force?: boolean;
        confirmDelete?: boolean;
        queueApproval?: boolean;
      };
      if (queueApproval) {
        const approval = createApproval({
          projectId: project.id,
          actionType: 'git_branch_delete',
          title: `Approve Delete Branch "${String(name || '')}"`,
          description: `Delete local Git branch "${String(name || '')}"${force ? ' (force)' : ''}.`,
          payload: { name: String(name || ''), force: Boolean(force) },
          riskLevel: force ? 'high' : 'medium',
        });
        res.status(202).json({ approval });
        return;
      }
      res.json({
        git: deleteGitBranch(project.id, String(name || ''), { confirmDelete, force }),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Branch delete failed' });
    }
  });

  app.post('/api/projects/:id/git/remotes', requireAuth, (req, res) => {
    try {
      const { name = 'origin', url } = (req.body || {}) as { name?: string; url?: string };
      res.json({ git: connectGitRemote(String(req.params['id']), { name, url: String(url || '') }) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to configure remote' });
    }
  });

  app.post('/api/projects/:id/git/fetch', requireAuth, (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      const { remote = 'origin' } = (req.body || {}) as { remote?: string };
      res.json(fetchGitRemote(String(req.params['id']), remote, gh?.accessToken));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git fetch failed' });
    }
  });

  app.post('/api/projects/:id/git/pull', requireAuth, (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      const { remote, branch, confirmWithUncommitted } = (req.body || {}) as {
        remote?: string;
        branch?: string;
        confirmWithUncommitted?: boolean;
      };
      const output = pullGitChanges(String(req.params['id']), {
        remote,
        branch,
        confirmWithUncommitted,
        accessToken: gh?.accessToken,
      });
      res.json({ output });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pull failed' });
    }
  });

  app.post('/api/projects/:id/git/push-request', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { remote = 'origin', branch, force, confirmForcePush } = (req.body || {}) as {
        remote?: string;
        branch?: string;
        force?: boolean;
        confirmForcePush?: boolean;
      };
      if (force && confirmForcePush !== true) {
        res.status(400).json({
          error: 'Requesting a force push requires explicit acknowledgment (confirmForcePush: true).',
        });
        return;
      }
      const approval = createApproval({
        projectId: project.id,
        actionType: force ? 'git_push_force' : 'git_push',
        title: `Approve Git ${force ? 'Force Push' : 'Push'} (${remote}${branch ? `/${branch}` : ''})`,
        description: force
          ? 'Force-pushing (--force-with-lease) can overwrite remote commit history and requires explicit high-risk approval.'
          : 'Pushing local commits to a remote Git repository requires explicit user approval.',
        payload: { remote, branch, force: Boolean(force), confirmForcePush: Boolean(confirmForcePush) },
        riskLevel: force ? 'high' : 'medium',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Push request failed' });
    }
  });

  app.get('/api/projects/:id/git/conflicts', requireAuth, (req, res) => {
    try {
      res.json({ conflicts: listGitConflicts(String(req.params['id'])) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect conflicts' });
    }
  });

  app.post('/api/projects/:id/git/conflicts/resolve', requireAuth, (req, res) => {
    try {
      const { filePath, strategy, content, stageAfter } = (req.body || {}) as {
        filePath?: string;
        strategy?: 'ours' | 'theirs' | 'custom';
        content?: string;
        stageAfter?: boolean;
      };
      const git = resolveGitConflictFile(String(req.params['id']), {
        filePath: String(filePath || ''),
        strategy: strategy || 'custom',
        content,
        stageAfter,
      });
      res.json({ git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Conflict resolution failed' });
    }
  });

  app.post('/api/projects/:id/git/conflicts/ai-propose', requireAuth, async (req, res) => {
    try {
      const { filePath, provider } = (req.body || {}) as { filePath?: string; provider?: AiProviderId };
      const proposal = await proposeAiConflictResolution(
        String(req.params['id']),
        String(filePath || ''),
        provider ? normalizeProviderId(provider) : undefined,
      );
      res.json({ proposal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI conflict preview failed' });
    }
  });

  app.post('/api/projects/:id/git/merge/abort', requireAuth, (req, res) => {
    try {
      res.json({ git: abortGitMerge(String(req.params['id'])) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to abort merge' });
    }
  });

  app.post('/api/projects/:id/git/merge/continue', requireAuth, (req, res) => {
    try {
      const { message } = (req.body || {}) as { message?: string };
      res.json({ git: continueGitMerge(String(req.params['id']), message) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to complete merge' });
    }
  });

  // --- GitHub Repositories, Issues, PRs, AI Solvers & Webhooks ---
  app.get('/api/github/repos', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const sort =
        req.query['sort'] === 'created' ||
        req.query['sort'] === 'pushed' ||
        req.query['sort'] === 'full_name'
          ? req.query['sort']
          : 'updated';
      const visibility =
        req.query['visibility'] === 'public' || req.query['visibility'] === 'private'
          ? req.query['visibility']
          : 'all';
      const query = typeof req.query['query'] === 'string' ? req.query['query'] : undefined;
      const repos = await listGitHubRepos(gh.accessToken, { sort, visibility, query });
      res.json({ repos });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to list repos');
    }
  });

  app.get('/api/github/repo', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repoName = String(req.query['repo'] || '');
      const [repo, branches] = await Promise.all([
        getGitHubRepo(gh.accessToken, repoName),
        listGitHubRepoBranches(gh.accessToken, repoName),
      ]);
      res.json({ repo, branches });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to load repository details');
    }
  });

  app.get('/api/github/compare', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repo = String(req.query['repo'] || '');
      const base = String(req.query['base'] || 'main');
      const head = String(req.query['head'] || '');
      const comparison = await compareGitHubBranches(gh.accessToken, repo, base, head);
      res.json({ comparison });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to compare GitHub branches');
    }
  });

  app.post('/api/github/repos', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { name, description, isPrivate } = req.body as {
        name?: string;
        description?: string;
        isPrivate?: boolean;
      };
      const repo = await createGitHubRepo(gh.accessToken, {
        name: String(name || ''),
        description,
        isPrivate,
      });
      res.status(201).json({ repo });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to create repo');
    }
  });

  app.post('/api/github/clone/preview', requireAuth, (req, res) => {
    try {
      const { repo, targetDirName } = (req.body || {}) as { repo?: string; targetDirName?: string };
      res.json({ preview: previewCloneDestination(String(repo || ''), { customDirName: targetDirName }) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid clone repository' });
    }
  });

  app.post('/api/github/clone', requireAuth, (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const { repo, projectName, targetDirName } = req.body as {
        repo?: string;
        projectName?: string;
        targetDirName?: string;
      };
      if (!repo || typeof repo !== 'string') {
        res.status(400).json({ error: 'GitHub repository (owner/repo or https://github.com/owner/repo) is required.' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      const project = cloneGitHubRepoToWorkspace({
        repoInput: repo,
        accessToken: gh?.accessToken,
        projectName,
        targetDirName,
      });
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Repository clone failed' });
    }
  });

  app.get('/api/github/issues', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repo = String(req.query['repo'] || '');
      const state =
        req.query['state'] === 'closed' || req.query['state'] === 'all' ? req.query['state'] : 'open';
      const labels = typeof req.query['labels'] === 'string' ? req.query['labels'] : undefined;
      const assignee = typeof req.query['assignee'] === 'string' ? req.query['assignee'] : undefined;
      const query = typeof req.query['query'] === 'string' ? req.query['query'] : undefined;
      const issues = await listGitHubIssues(gh.accessToken, repo, {
        state,
        labels,
        assignee,
        query,
      });
      res.json({ issues });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to load issues');
    }
  });

  app.get('/api/github/issues/:number', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repo = String(req.query['repo'] || '');
      const issueNumber = Number(req.params['number']);
      const issue = await getGitHubIssue(gh.accessToken, repo, issueNumber);
      res.json({ issue });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to load issue details');
    }
  });

  app.post('/api/github/issues/create', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, title, body, labels, assignees, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        title?: string;
        body?: string;
        labels?: string[];
        assignees?: string[];
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Creating a GitHub issue requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const issue = await createGitHubIssue(gh.accessToken, String(ownerRepo || ''), {
        title: String(title || ''),
        body,
        labels,
        assignees,
      });
      res.status(201).json({ issue });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to create issue');
    }
  });

  app.patch('/api/github/issues/:number', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, title, body, state, labels, assignees, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        title?: string;
        body?: string;
        state?: 'open' | 'closed';
        labels?: string[];
        assignees?: string[];
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Modifying a GitHub issue requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const issue = await updateGitHubIssue(
        gh.accessToken,
        String(ownerRepo || ''),
        Number(req.params['number']),
        { title, body, state, labels, assignees },
      );
      res.json({ issue });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to update issue');
    }
  });

  app.post('/api/github/issues/:number/comments', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, body, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        body?: string;
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Posting a comment on GitHub requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const comment = await addGitHubIssueComment(
        gh.accessToken,
        String(ownerRepo || ''),
        Number(req.params['number']),
        String(body || ''),
      );
      res.status(201).json({ comment });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to post issue comment');
    }
  });

  app.post('/api/projects/:id/github/issues/write-request', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const projectId = project.id;
      const { operation, ownerRepo, issueNumber, title, body, state, labels, assignees } =
        (req.body || {}) as {
          operation?: 'create' | 'comment' | 'update';
          ownerRepo?: string;
          issueNumber?: number;
          title?: string;
          body?: string;
          state?: 'open' | 'closed';
          labels?: string[];
          assignees?: string[];
        };
      if (!operation || !ownerRepo) {
        res.status(400).json({ error: 'operation and ownerRepo are required.' });
        return;
      }
      const approval = createApproval({
        projectId,
        actionType: 'github_issue_write',
        title: `GitHub Issue ${operation}${issueNumber ? ` #${issueNumber}` : ''}: ${ownerRepo}`,
        description: `Queued explicit approval for GitHub issue ${operation} on ${ownerRepo}.`,
        payload: { operation, ownerRepo, issueNumber, title, body, state, labels, assignees },
        riskLevel: state === 'closed' ? 'high' : 'medium',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to queue issue write' });
    }
  });

  app.get('/api/github/pulls', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repo = String(req.query['repo'] || '');
      const state =
        req.query['state'] === 'closed' || req.query['state'] === 'all' ? req.query['state'] : 'open';
      const query = typeof req.query['query'] === 'string' ? req.query['query'] : undefined;
      const pulls = await listGitHubPullRequests(gh.accessToken, repo, { state, query });
      res.json({ pulls });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to load Pull Requests');
    }
  });

  app.get('/api/github/pulls/:number', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repo = String(req.query['repo'] || '');
      const pull = await getGitHubPullRequestDetail(
        gh.accessToken,
        repo,
        Number(req.params['number']),
      );
      res.json({ pull });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to load Pull Request details');
    }
  });

  app.patch('/api/github/pulls/:number', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, title, body, state, base, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        title?: string;
        body?: string;
        state?: 'open' | 'closed';
        base?: string;
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Updating a GitHub PR requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const pull = await updateGitHubPullRequest(
        gh.accessToken,
        String(ownerRepo || ''),
        Number(req.params['number']),
        { title, body, state, base },
      );
      res.json({ pull });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to update Pull Request');
    }
  });

  app.post('/api/github/pulls/:number/comments', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, body, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        body?: string;
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Commenting on a PR requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const comment = await addGitHubIssueComment(
        gh.accessToken,
        String(ownerRepo || ''),
        Number(req.params['number']),
        String(body || ''),
      );
      res.status(201).json({ comment });
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to post PR comment');
    }
  });

  app.post('/api/github/pulls/:number/reviewers', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const { ownerRepo, reviewers, confirmed } = (req.body || {}) as {
        ownerRepo?: string;
        reviewers?: string[];
        confirmed?: boolean;
      };
      if (confirmed !== true) {
        res.status(400).json({ error: 'Requesting PR reviewers requires explicit user confirmation (confirmed: true).' });
        return;
      }
      const result = await requestGitHubPullRequestReviewers(
        gh.accessToken,
        String(ownerRepo || ''),
        Number(req.params['number']),
        Array.isArray(reviewers) ? reviewers : [],
      );
      res.json(result);
    } catch (err) {
      sendGitHubRouteError(res, err, 'Failed to request PR reviewers');
    }
  });

  app.post('/api/projects/:id/github/pr-merge-request', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const projectId = project.id;
      const { ownerRepo, prNumber, mergeMethod = 'merge', commitTitle, commitMessage } =
        (req.body || {}) as {
          ownerRepo?: string;
          prNumber?: number;
          mergeMethod?: 'merge' | 'squash' | 'rebase';
          commitTitle?: string;
          commitMessage?: string;
        };
      if (!ownerRepo || !prNumber) {
        res.status(400).json({ error: 'ownerRepo and prNumber are required.' });
        return;
      }
      const approval = createApproval({
        projectId,
        actionType: 'github_pr_merge',
        title: `Merge Pull Request #${prNumber} (${ownerRepo})`,
        description: `Merge GitHub PR #${prNumber} using "${mergeMethod}" strategy (requires explicit high-risk approval).`,
        payload: { ownerRepo, prNumber, mergeMethod, commitTitle, commitMessage },
        riskLevel: 'high',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'PR merge request failed' });
    }
  });

  app.get('/api/projects/:id/github/issue-runs', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ runs: listGitHubIssueRuns(project.id) });
  });

  app.post('/api/projects/:id/github/fix-issue', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const projectId = String(req.params['id']);
      const { ownerRepo, issueNumber, provider = 'gemini', sessionId } = req.body as {
        ownerRepo?: string;
        issueNumber?: number;
        provider?: AiProviderId;
        sessionId?: string;
      };
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'Connect GitHub via OAuth to fetch and solve real GitHub issues.' });
        return;
      }
      const result = await prepareAndSolveGitHubIssue({
        projectId,
        accessToken: gh.accessToken,
        ownerRepo: String(ownerRepo || ''),
        issueNumber: Number(issueNumber),
        provider: normalizeProviderId(provider),
        sessionId: sessionId || null,
      });
      res.json(result);
    } catch (err) {
      sendGitHubRouteError(res, err, 'Issue analysis workflow failed');
    }
  });

  app.post('/api/projects/:id/github/issue-runs/:runId/verify', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const runId = String(req.params['runId']);
      const { workflowId, command, approved } = (req.body || {}) as {
        workflowId?: string;
        command?: string;
        approved?: boolean;
      };
      assertGitHubIssueRunBelongsToProject(runId, projectId);
      const result = await verifyGitHubIssueSolution({
        projectId,
        issueRunId: runId,
        workflowId,
        command,
        approved,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Issue solution verification failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/github/pr-preflight', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const ownerRepo = String(req.query['ownerRepo'] || '');
      const head = typeof req.query['head'] === 'string' ? req.query['head'] : undefined;
      const base = typeof req.query['base'] === 'string' ? req.query['base'] : undefined;
      res.json({ preflight: getPullRequestPreflight(project.id, ownerRepo, head, base) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect PR preflight' });
    }
  });

  app.get('/api/projects/:id/github/pr-drafts', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ drafts: listGitHubPrDrafts(project.id) });
  });

  app.post('/api/projects/:id/github/pr-draft', requireAuth, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const projectId = project.id;
      const { ownerRepo, headBranch, baseBranch, linkedIssueNumbers, customNotes, provider } =
        (req.body || {}) as {
          ownerRepo?: string;
          headBranch?: string;
          baseBranch?: string;
          linkedIssueNumbers?: number[];
          customNotes?: string;
          provider?: AiProviderId;
        };
      const draft = await prepareAiPullRequestDraft({
        projectId,
        ownerRepo: String(ownerRepo || ''),
        headBranch,
        baseBranch,
        linkedIssueNumbers,
        customNotes,
        provider: provider ? normalizeProviderId(provider) : undefined,
      });
      res.status(201).json({ draft });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to prepare PR draft' });
    }
  });

  app.patch('/api/projects/:id/github/pr-drafts/:draftId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const draftId = String(req.params['draftId']);
      assertGitHubPrDraftBelongsToProject(draftId, projectId);
      const { title, description, baseBranch } = (req.body || {}) as {
        title?: string;
        description?: string;
        baseBranch?: string;
      };
      const draft = updateGitHubPrDraft(draftId, { title, description, baseBranch });
      res.json({ draft });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update PR draft';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/github/pr-drafts/:draftId/request-publish', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const draftId = String(req.params['draftId']);
      const draft = assertGitHubPrDraftBelongsToProject(draftId, projectId);
      const { isDraft } = (req.body || {}) as { isDraft?: boolean };
      updateGitHubPrDraft(draftId, { status: 'approval_pending' });
      const approval = createApproval({
        projectId,
        actionType: 'github_pr',
        title: `Publish GitHub PR: ${draft.title}`,
        description: `Publish Pull Request from "${draft.headBranch}" into "${draft.baseBranch}" on ${draft.ownerRepo}.`,
        payload: {
          draftId: draft.id,
          ownerRepo: draft.ownerRepo,
          title: draft.title,
          body: draft.description,
          head: draft.headBranch,
          base: draft.baseBranch,
          draft: Boolean(isDraft),
        },
        riskLevel: 'medium',
      });
      res.status(202).json({ approval, draft: assertGitHubPrDraftBelongsToProject(draftId, projectId) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to queue PR publish approval';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/github/pr-request', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const projectId = project.id;
      const { ownerRepo, title, body, head, base = 'main', draft } = req.body as {
        ownerRepo?: string;
        title?: string;
        body?: string;
        head?: string;
        base?: string;
        draft?: boolean;
      };
      if (!ownerRepo || !title || !head) {
        res.status(400).json({ error: 'ownerRepo, title, and head branch are required.' });
        return;
      }
      const approval = createApproval({
        projectId,
        actionType: 'github_pr',
        title: `Create GitHub PR: ${title}`,
        description: `Publish Pull Request from ${head} into ${base} on ${ownerRepo}.`,
        payload: { ownerRepo, title, body: body || '', head, base, draft: Boolean(draft) },
        riskLevel: 'medium',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'PR request failed' });
    }
  });

  app.get('/api/projects/:id/github/webhooks', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({
      events: listGitHubWebhookEvents(project.id),
      webhookSecretConfigured: Boolean(process.env['GITHUB_WEBHOOK_SECRET']?.trim()),
      webhookEndpoint: getRequestRedirectUri(req, '/api/github/webhooks'),
    });
  });

  // --- VS Code Bridge ---
  app.get('/api/vscode/status', requireAuth, (_req, res) => {
    res.json(getVSCodeBridgeStatus());
  });

  app.get('/api/vscode/token', requireAuth, (_req, res) => {
    res.json({
      bridgeToken: getOrCreateVSCodeBridgeToken(),
      bridgeEndpoint: 'ws://localhost:3000/ws/vscode',
    });
  });

  app.post('/api/vscode/token/rotate', requireAuth, (_req, res) => {
    res.json({
      bridgeToken: rotateVSCodeBridgeToken(),
      bridgeEndpoint: 'ws://localhost:3000/ws/vscode',
    });
  });

  app.post('/api/vscode/disconnect', requireAuth, (req, res) => {
    const clientId =
      typeof (req.body as { clientId?: unknown } | undefined)?.clientId === 'string'
        ? String((req.body as { clientId?: string }).clientId)
        : undefined;
    const disconnectedCount = disconnectVSCodeClient(clientId);
    res.json({ disconnectedCount, status: getVSCodeBridgeStatus() });
  });

  app.post('/api/vscode/command', requireAuth, (req, res) => {
    try {
      const { clientId, workspacePath, ...rest } = (req.body || {}) as Record<string, unknown>;
      const sent = sendCommandToVSCode(rest, {
        clientId: typeof clientId === 'string' ? clientId : undefined,
        workspacePath: typeof workspacePath === 'string' ? workspacePath : undefined,
      });
      if (!sent) {
        res.status(409).json({
          error: 'No active VS Code extension connection. Connect SmartCode VS Code Extension first.',
        });
        return;
      }
      res.json({ sent: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid VS Code command' });
    }
  });

  app.post('/api/vscode/action', requireAuth, async (req, res) => {
    try {
      const { type, clientId, workspacePath, ...rest } = (req.body || {}) as {
        type?: string;
        clientId?: string;
        workspacePath?: string;
        [key: string]: unknown;
      };
      if (!type || typeof type !== 'string') {
        res.status(400).json({ error: 'VS Code action type is required.' });
        return;
      }
      const result = await requestVSCodeAction(type, rest, 8000, {
        clientId: typeof clientId === 'string' ? clientId : undefined,
        workspacePath: typeof workspacePath === 'string' ? workspacePath : undefined,
      });
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'VS Code action failed' });
    }
  });

  // --- Phase 9: AI Orchestrator, Codebase Intelligence, Coding Agent, Debugger, Code Review, Planner & Test Generator ---
  app.get('/api/ai/orchestrator/models', requireAuth, (_req, res) => {
    res.json(getOrchestratorHealthSummary());
  });

  app.get('/api/ai/orchestrator/usage', requireAuth, (req, res) => {
    const projectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : null;
    const limit = Math.max(1, Math.min(100, Number(req.query['limit'] || 30)));
    res.json({ usage: getAiUsageSummary(projectId, limit) });
  });

  app.post('/api/ai/orchestrator/select', requireAuth, (req, res) => {
    try {
      const body = (req.body || {}) as {
        taskKind?: AiTaskKind;
        complexity?: AiTaskComplexity;
        preferredProvider?: AiProviderId;
        preferredModel?: string;
      };
      const decision = selectOptimalModel({
        taskKind: body.taskKind || 'coding',
        complexity: body.complexity,
        preferredProvider: body.preferredProvider
          ? normalizeProviderId(body.preferredProvider)
          : undefined,
        preferredModel: body.preferredModel,
      });
      res.json({ decision, catalog: listOrchestratorModelCapabilities() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Model selection failed' });
    }
  });

  app.get('/api/projects/:id/intelligence', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const report = analyzeCodebaseIntelligence(projectId, { syncKnowledgeGraph: false });
      res.json({ report });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Intelligence report failed' });
    }
  });

  app.post('/api/projects/:id/intelligence/analyze', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const forceRefresh = (req.body as { forceRefresh?: boolean } | undefined)?.forceRefresh !== false;
      const report = analyzeCodebaseIntelligence(projectId, {
        forceRefresh,
        syncKnowledgeGraph: true,
      });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Codebase analysis failed' });
    }
  });

  app.post('/api/projects/:id/ai/chat', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        sessionId?: string;
        message?: string;
        selectedFiles?: string[];
        includeGit?: boolean;
        includeErrors?: boolean;
        preferredProvider?: AiProviderId;
        preferredModel?: string;
      };
      const cleanProvider = body.preferredProvider
        ? normalizeProviderId(body.preferredProvider)
        : undefined;
      const activeSessionId =
        body.sessionId ||
        project.activeSessionId ||
        createAiSession(project.id, 'Contextual Assistant', cleanProvider || 'gemini').id;
      const result = await runContextualChatTurn({
        projectId: project.id,
        sessionId: activeSessionId,
        message: String(body.message || ''),
        selectedFiles: Array.isArray(body.selectedFiles) ? body.selectedFiles.slice(0, 10) : undefined,
        includeGit: body.includeGit,
        includeErrors: body.includeErrors,
        preferredProvider: cleanProvider,
        preferredModel: body.preferredModel,
      });
      res.json({ result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Contextual chat failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/ai/chat/stream', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        sessionId?: string;
        message?: string;
        selectedFiles?: string[];
        includeGit?: boolean;
        includeErrors?: boolean;
        preferredProvider?: AiProviderId;
        preferredModel?: string;
      };
      const cleanProvider = body.preferredProvider
        ? normalizeProviderId(body.preferredProvider)
        : undefined;
      const activeSessionId =
        body.sessionId ||
        project.activeSessionId ||
        createAiSession(project.id, 'Contextual Assistant', cleanProvider || 'gemini').id;
      const started = startStreamingContextualChat({
        projectId: project.id,
        sessionId: activeSessionId,
        message: String(body.message || ''),
        selectedFiles: Array.isArray(body.selectedFiles) ? body.selectedFiles.slice(0, 10) : undefined,
        includeGit: body.includeGit,
        includeErrors: body.includeErrors,
        preferredProvider: cleanProvider,
        preferredModel: body.preferredModel,
      });
      res.status(202).json({
        streamId: started.streamId,
        sessionId: activeSessionId,
        streamUrl: `/api/projects/${encodeURIComponent(project.id)}/ai/chat/stream/${encodeURIComponent(
          started.streamId,
        )}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start contextual chat stream';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ai/chat/stream/:streamId', requireAuth, (req, res) => {
    const streamId = String(req.params['streamId']);
    const headerLastId = Number(req.headers['last-event-id'] || 0);
    const queryLastId = Number(req.query['lastEventId'] || 0);
    const lastEventId = Math.max(
      Number.isFinite(headerLastId) ? headerLastId : 0,
      Number.isFinite(queryLastId) ? queryLastId : 0,
    );
    const attached = attachSseResponse(streamId, res, lastEventId);
    if (!attached) {
      res.status(404).json({ error: 'Contextual chat stream not found or expired.' });
    }
  });

  app.get('/api/projects/:id/ai/agent/plans', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ plans: listAiExecutionPlans(project.id, 30) });
  });

  app.post('/api/projects/:id/ai/agent/plans', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        sessionId?: string | null;
        userRequest?: string;
        selectedFiles?: string[];
        maxIterations?: number;
      };
      const created = createCodingExecutionPlan({
        projectId,
        sessionId: body.sessionId ?? null,
        userRequest: String(body.userRequest || ''),
        selectedFiles: Array.isArray(body.selectedFiles) ? body.selectedFiles.slice(0, 12) : undefined,
        maxIterations: body.maxIterations,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Plan creation failed' });
    }
  });

  app.post('/api/projects/:id/ai/agent/plans/:planId/execute', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const planId = String(req.params['planId']);
      const body = (req.body || {}) as {
        sessionId?: string | null;
        provider?: AiProviderId;
        model?: string;
        applyApprovedChanges?: boolean;
        verify?: boolean;
        verificationCommand?: string;
        maxIterationsOverride?: number;
      };
      const result = await executeCodingPlan({
        projectId,
        planId,
        sessionId: body.sessionId,
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
        model: body.model,
        applyApprovedChanges: Boolean(body.applyApprovedChanges),
        verify: Boolean(body.verify),
        verificationCommand: body.verificationCommand,
        maxIterationsOverride: body.maxIterationsOverride,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Coding agent execution failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ai/agent/checkpoints', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const planId =
      typeof req.query['planId'] === 'string' && req.query['planId'].trim()
        ? req.query['planId'].trim()
        : undefined;
    res.json({ checkpoints: listAiExecutionCheckpoints(project.id, planId, 60) });
  });

  app.post('/api/projects/:id/debugging/investigate', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        terminalLogId?: string | null;
        command?: string;
        stdout?: string;
        stderr?: string;
        exitCode?: number | null;
        stackTrace?: string;
        taskId?: string | null;
        provider?: AiProviderId;
      };
      const investigation = await investigateDebuggingIncident({
        projectId,
        terminalLogId: body.terminalLogId,
        command: body.command,
        stdout: body.stdout,
        stderr: body.stderr,
        exitCode: body.exitCode,
        stackTrace: body.stackTrace,
        taskId: body.taskId,
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
      });
      res.status(201).json({ investigation });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Debugging investigation failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ai/reviews', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ reviews: listAiCodeReviews(project.id, 30) });
  });

  app.post('/api/projects/:id/ai/reviews', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        scope?: CodeReviewScope;
        targetRef?: string | null;
        filePaths?: string[];
        prDraftId?: string | null;
        provider?: AiProviderId;
      };
      const allowedScopes = new Set<CodeReviewScope>(['unstaged', 'staged', 'commit', 'pr', 'files']);
      const scope: CodeReviewScope =
        body.scope && allowedScopes.has(body.scope) ? body.scope : 'unstaged';
      const review = await runAiCodeReview({
        projectId,
        scope,
        targetRef: body.targetRef ?? null,
        filePaths: Array.isArray(body.filePaths) ? body.filePaths.slice(0, 12) : undefined,
        prDraftId: body.prDraftId ?? null,
        provider: body.provider ? normalizeProviderId(body.provider) : undefined,
      });
      res.status(201).json({ review });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Code review failed' });
    }
  });

  app.post('/api/projects/:id/tasks/plan', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        requirement?: string;
        sessionId?: string | null;
        planId?: string | null;
        preferredProvider?: AiProviderId;
      };
      const planned = await decomposeRequirementIntoTasks({
        projectId,
        requirement: String(body.requirement || ''),
        sessionId: body.sessionId ?? null,
        planId: body.planId ?? null,
        preferredProvider: body.preferredProvider
          ? normalizeProviderId(body.preferredProvider)
          : undefined,
      });
      res.status(201).json(planned);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Task planning failed' });
    }
  });

  app.patch('/api/tasks/:taskId/dependencies', requireAuth, (req, res) => {
    try {
      const taskId = String(req.params['taskId']);
      const body = (req.body || {}) as {
        projectId?: string;
        dependsOnTaskIds?: string[];
      };
      if (!body.projectId) {
        res.status(400).json({ error: 'projectId is required.' });
        return;
      }
      const task = updateTaskDependencies(
        body.projectId,
        taskId,
        Array.isArray(body.dependsOnTaskIds) ? body.dependsOnTaskIds : [],
      );
      res.json({ task });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dependency update failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/tasks/:taskId/resume', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const taskId = String(req.params['taskId']);
      const result = resumeInterruptedTask(projectId, taskId);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Task resume failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ai/tests/coverage-gaps', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      res.json({ report: analyzeTestCoverageGaps(projectId) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Coverage analysis failed' });
    }
  });

  app.post('/api/projects/:id/ai/tests/generate', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        targetFiles?: string[];
        testType?: 'unit' | 'integration' | 'regression';
        failureOutput?: string;
        stageProposal?: boolean;
        preferredProvider?: AiProviderId;
      };
      const proposal = await generateTestProposal({
        projectId,
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 6) : [],
        testType: body.testType,
        failureOutput: body.failureOutput,
        stageProposal: body.stageProposal,
        preferredProvider: body.preferredProvider
          ? normalizeProviderId(body.preferredProvider)
          : undefined,
      });
      res.status(201).json({ proposal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Test generation failed' });
    }
  });

  // --- Phase 10: Local-First Multi-Agent Orchestrator, Specialist Agents, Security Auditor & ChatGPT Free Bridge ---

  app.get('/api/agents/registry', requireAuth, (_req, res) => {
    res.json({ agents: listRegisteredLocalAgents() });
  });

  app.get('/api/projects/:id/multi-agent/workflows', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const limit = Math.max(1, Math.min(50, Number(req.query['limit'] || 25)));
    res.json({ workflows: listMultiAgentWorkflows(project.id, limit) });
  });

  app.post('/api/projects/:id/multi-agent/workflows', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        title?: string;
        userRequest?: string;
        targetFiles?: string[];
        templateKind?: DeveloperTemplateKind;
        maxIterations?: number;
        requiresHumanReview?: boolean;
        useChatGptBridge?: boolean;
        executeApprovedTests?: boolean;
        approvedCommandExecution?: boolean;
        autoStart?: boolean;
      };
      let workflow = createMultiAgentWorkflow({
        projectId,
        title: body.title,
        userRequest: String(body.userRequest || ''),
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 12) : undefined,
        templateKind: body.templateKind,
        maxIterations: body.maxIterations,
        requiresHumanReview: body.requiresHumanReview,
        useChatGptBridge: Boolean(body.useChatGptBridge),
      });
      if (body.autoStart) {
        workflow = await runOrAdvanceMultiAgentWorkflow({
          projectId,
          workflowId: workflow.id,
          useChatGptBridge: Boolean(body.useChatGptBridge),
          templateKind: body.templateKind,
          executeApprovedTests: Boolean(body.executeApprovedTests),
          approvedCommandExecution: Boolean(body.approvedCommandExecution),
        });
      }
      res.status(201).json({ workflow });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Multi-agent workflow creation failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/multi-agent/workflows/:workflowId', requireAuth, (req, res) => {
    try {
      const workflow = assertMultiAgentWorkflowBelongsToProject(
        String(req.params['workflowId']),
        String(req.params['id']),
      );
      res.json({ workflow });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow not found';
      res.status(msg.includes('isolation violation') ? 403 : 404).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/multi-agent/workflows/:workflowId/advance', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const workflowId = String(req.params['workflowId']);
      const body = (req.body || {}) as {
        useChatGptBridge?: boolean;
        templateKind?: DeveloperTemplateKind;
        executeApprovedTests?: boolean;
        approvedCommandExecution?: boolean;
        bypassReviewGate?: boolean;
        verificationCommand?: string;
      };
      const workflow = await runOrAdvanceMultiAgentWorkflow({
        projectId,
        workflowId,
        useChatGptBridge: body.useChatGptBridge,
        templateKind: body.templateKind,
        executeApprovedTests: body.executeApprovedTests,
        approvedCommandExecution: body.approvedCommandExecution,
        bypassReviewGate: body.bypassReviewGate,
        verificationCommand: body.verificationCommand,
      });
      res.json({ workflow });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow execution failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/multi-agent/workflows/:workflowId/cancel', requireAuth, (req, res) => {
    try {
      const workflow = cancelMultiAgentWorkflow(
        String(req.params['id']),
        String(req.params['workflowId']),
      );
      res.json({ workflow });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel workflow failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/multi-agent/workflows/:workflowId/recover', requireAuth, (req, res) => {
    try {
      const workflow = recoverMultiAgentWorkflow(
        String(req.params['id']),
        String(req.params['workflowId']),
      );
      res.json({ workflow });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Recover workflow failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/multi-agent/agents/architect', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        userRequest?: string;
        targetFiles?: string[];
        createTasks?: boolean;
      };
      const result = await runArchitectAgent({
        projectId,
        userRequest: String(body.userRequest || 'Inspect architecture and inconsistencies'),
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 12) : undefined,
        createTasks: Boolean(body.createTasks),
      });
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Architect agent failed' });
    }
  });

  app.post('/api/projects/:id/multi-agent/agents/developer', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        goal?: string;
        targetFiles?: string[];
        templateKind?: DeveloperTemplateKind;
        operations?: Array<{
          action: 'write' | 'delete';
          path: string;
          content?: string;
          reason: string;
        }>;
        promptOnly?: boolean;
      };
      if (body.promptOnly) {
        const pkg = buildDeveloperChatGptPrompt({
          projectId,
          goal: String(body.goal || 'Prepare implementation'),
          targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 10) : undefined,
        });
        res.json({ promptPackage: pkg });
        return;
      }
      const result = runDeveloperAgent({
        projectId,
        goal: String(body.goal || 'Prepare code proposal'),
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 10) : undefined,
        templateKind: body.templateKind,
        operations: Array.isArray(body.operations) ? body.operations.slice(0, 12) : undefined,
      });
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Developer agent failed' });
    }
  });

  app.post('/api/projects/:id/multi-agent/agents/developer/apply', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        stagedChangeIds?: string[];
        forceOverwrite?: boolean;
      };
      const result = applyDeveloperStagedChanges(
        projectId,
        Array.isArray(body.stagedChangeIds) ? body.stagedChangeIds.slice(0, 20) : [],
        { forceOverwrite: Boolean(body.forceOverwrite) },
      );
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Applying developer edits failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/multi-agent/agents/tester', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        executeTests?: boolean;
        approved?: boolean;
        workflowId?: string;
        command?: string;
        generateTemplatesForUntested?: boolean;
        targetFiles?: string[];
      };
      const report = await runTesterAgent({
        projectId,
        executeTests: Boolean(body.executeTests),
        approved: Boolean(body.approved),
        workflowId: body.workflowId,
        command: body.command,
        generateTemplatesForUntested: Boolean(body.generateTemplatesForUntested),
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 6) : undefined,
      });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Tester agent failed' });
    }
  });

  app.get('/api/projects/:id/multi-agent/security-audits', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ reports: listSecurityAuditReports(project.id, 20) });
  });

  app.post('/api/projects/:id/multi-agent/agents/security-audit', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const report = runSecurityAuditorAgent({ projectId, forceRefresh: true });
      res.status(201).json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Security audit failed' });
    }
  });

  app.post('/api/projects/:id/multi-agent/agents/code-review', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        scope?: CodeReviewScope;
        targetRef?: string | null;
        filePaths?: string[];
        prDraftId?: string | null;
      };
      const review = await runCodeReviewerAgent({
        projectId,
        scope: body.scope,
        targetRef: body.targetRef,
        filePaths: Array.isArray(body.filePaths) ? body.filePaths.slice(0, 12) : undefined,
        prDraftId: body.prDraftId,
      });
      res.status(201).json({ review });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Code review agent failed' });
    }
  });

  app.get('/api/projects/:id/chatgpt-bridge/sessions', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ sessions: listChatGptBridgeSessions(project.id, 30) });
  });

  app.post('/api/projects/:id/chatgpt-bridge/sessions', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        title?: string;
        taskDescription?: string;
        targetFiles?: string[];
        workflowId?: string | null;
        debugIncidentId?: string | null;
      };
      const session = createChatGptBridgeSession({
        projectId,
        title: body.title,
        taskDescription: String(body.taskDescription || ''),
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 10) : undefined,
        workflowId: body.workflowId ?? null,
        debugIncidentId: body.debugIncidentId ?? null,
      });
      res.status(201).json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bridge session creation failed' });
    }
  });

  app.post('/api/projects/:id/chatgpt-bridge/sessions/:sessionId/import', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const body = (req.body || {}) as { rawResponse?: string };
      const result = importChatGptBridgeResponse({
        projectId,
        sessionId,
        rawResponse: String(body.rawResponse || ''),
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Response import failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/chatgpt-bridge/sessions/:sessionId/approve', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const body = (req.body || {}) as {
        stagedChangeIds?: string[];
        forceOverwrite?: boolean;
        runVerification?: boolean;
        verificationCommand?: string;
        approvedCommandExecution?: boolean;
      };
      const result = await approveChatGptBridgeSession({
        projectId,
        sessionId,
        stagedChangeIds: Array.isArray(body.stagedChangeIds) ? body.stagedChangeIds : undefined,
        forceOverwrite: Boolean(body.forceOverwrite),
        runVerification: Boolean(body.runVerification),
        verificationCommand: body.verificationCommand,
        approvedCommandExecution: Boolean(body.approvedCommandExecution),
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bridge approval failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/chatgpt-bridge/sessions/:sessionId/reject', requireAuth, (req, res) => {
    try {
      const session = rejectChatGptBridgeSession({
        projectId: String(req.params['id']),
        sessionId: String(req.params['sessionId']),
      });
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bridge rejection failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/debugging/export-prompt', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        incidentId?: string | null;
        command?: string;
        stderr?: string;
      };
      const pkg = buildDebuggingChatGptPrompt({
        projectId,
        incidentId: body.incidentId,
        command: body.command,
        stderr: body.stderr,
      });
      res.json(pkg);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Debug prompt export failed' });
    }
  });

  // --- Phase 11: Advanced Local Development Intelligence & Automation ---
  const phase11RateBuckets = new Map<string, number[]>();
  const phase11RateLimiter: express.RequestHandler = (req, res, next) => {
    const rawLimit = Number(process.env['SMARTCODE_PHASE11_RATE_LIMIT'] || 60);
    const maxPerWindow = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 60;
    const windowMs = 60_000;
    const now = Date.now();
    const authReq = req as AuthenticatedRequest;
    const clientKey = `${authReq.smartcodeUser?.id || req.ip || 'anon'}:${String(req.params['id'] || 'global')}`;
    const prev = (phase11RateBuckets.get(clientKey) || []).filter((ts) => now - ts < windowMs);
    if (prev.length >= maxPerWindow) {
      res.status(429).json({
        error: 'Rate limit exceeded for local development intelligence scans. Wait briefly and retry.',
      });
      return;
    }
    prev.push(now);
    phase11RateBuckets.set(clientKey, prev);
    next();
  };

  app.get('/api/projects/:id/dev-intelligence/overview', requireAuth, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const health =
        getLatestHealthSnapshot(project.id) ||
        (await computeProjectHealthSnapshot({ projectId: project.id, refreshAll: false, persist: false }));
      const mapReport = getLatestProjectAnalysisReport(project.id);
      const dependencyReport = getLatestDependencyReport(project.id);
      const regressionReport = getLatestRegressionReport(project.id);
      const performanceReport = getLatestPerformanceReport(project.id);
      const refactoringProposals = listRefactoringProposals(project.id, 20);
      const docs = listDocumentationArtifacts(project.id, 10);
      const workflowDefinitions = ensureBuiltInAutomationWorkflows(project.id);
      const workflowRuns = listAutomationWorkflowRuns(project.id, 20);
      res.json({
        health,
        mapReport,
        dependencyReport,
        regressionReport,
        performanceReport,
        refactoringProposals,
        docs,
        workflowDefinitions,
        workflowRuns,
        allowlistedSteps: ALLOWLISTED_AUTOMATION_STEPS,
        usesExternalAiApi: false,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to load Dev Intelligence overview' });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/health/refresh', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const refreshAll = Boolean((req.body as { refreshAll?: boolean } | undefined)?.refreshAll);
      const health = await computeProjectHealthSnapshot({
        projectId: project.id,
        refreshAll,
        persist: true,
      });
      res.json({ health });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Health snapshot failed' });
    }
  });

  app.get('/api/projects/:id/dev-intelligence/health/history', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ snapshots: listHealthSnapshots(project.id, 15) });
  });

  app.post('/api/projects/:id/dev-intelligence/map', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const forceRefresh = Boolean((req.body as { forceRefresh?: boolean } | undefined)?.forceRefresh);
      const report = await runProjectMappingEngine({
        projectId: project.id,
        forceRefresh,
        persist: true,
      });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Project mapping failed' });
    }
  });

  app.get('/api/projects/:id/dev-intelligence/map/history', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ history: listProjectAnalysisHistory(project.id, 15) });
  });

  app.post('/api/projects/:id/dev-intelligence/dependencies', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const report = await runDependencyAnalysis({ projectId: project.id, persist: true });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Dependency analysis failed' });
    }
  });

  app.get('/api/projects/:id/dev-intelligence/refactor/proposals', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ proposals: listRefactoringProposals(project.id, 30) });
  });

  app.post('/api/projects/:id/dev-intelligence/refactor/propose', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        kind?: RefactorKind;
        targetFile?: string;
        targetFiles?: string[];
        symbolName?: string;
        replacementName?: string;
        startLine?: number;
        endLine?: number;
        helperName?: string;
        description?: string;
      };
      if (!body.kind) {
        res.status(400).json({ error: 'Refactoring kind is required.' });
        return;
      }
      const proposal = await proposeRefactoring({
        projectId: project.id,
        kind: body.kind,
        targetFile: body.targetFile,
        targetFiles: Array.isArray(body.targetFiles) ? body.targetFiles.slice(0, 30) : undefined,
        symbolName: body.symbolName,
        replacementName: body.replacementName,
        startLine: body.startLine,
        endLine: body.endLine,
        helperName: body.helperName,
        description: body.description,
      });
      res.status(201).json({ proposal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Refactoring proposal failed' });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/refactor/proposals/:proposalId/apply', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        approved?: boolean;
        forceOverwrite?: boolean;
        runVerification?: boolean;
        approvedCommandExecution?: boolean;
        verificationCommand?: string;
      };
      const proposal = await applyRefactoringProposal({
        projectId: project.id,
        proposalId: String(req.params['proposalId']),
        approved: Boolean(body.approved),
        forceOverwrite: Boolean(body.forceOverwrite),
        runVerification: Boolean(body.runVerification),
        approvedCommandExecution: Boolean(body.approvedCommandExecution),
        verificationCommand: body.verificationCommand,
      });
      res.json({ proposal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply refactoring proposal';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/refactor/proposals/:proposalId/reject', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const proposal = rejectRefactoringProposal({
        projectId: project.id,
        proposalId: String(req.params['proposalId']),
      });
      res.json({ proposal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reject refactoring proposal';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/regression', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        comparisonMode?: 'working_tree' | 'staged' | 'commit_range';
        baseRef?: string;
        targetRef?: string;
      };
      const report = await runRegressionAnalysis({
        projectId: project.id,
        comparisonMode: body.comparisonMode,
        baseRef: body.baseRef,
        targetRef: body.targetRef,
        persist: true,
      });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Regression analysis failed' });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/performance', requireAuth, phase11RateLimiter, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const report = runPerformanceAnalysis({ projectId: project.id, persist: true });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Performance analysis failed' });
    }
  });

  app.get('/api/projects/:id/dev-intelligence/docs', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ docs: listDocumentationArtifacts(project.id, 20) });
  });

  app.post('/api/projects/:id/dev-intelligence/docs/generate', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        sections?: DocumentationSectionKey[];
        targetPath?: string;
        stageChange?: boolean;
        existingArtifactId?: string;
      };
      const doc = await generateProjectDocumentation({
        projectId: project.id,
        sections: Array.isArray(body.sections) ? body.sections : undefined,
        targetPath: body.targetPath,
        stageChange: Boolean(body.stageChange),
        existingArtifactId: body.existingArtifactId,
      });
      res.status(201).json({ doc });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Documentation generation failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/errors/correlate', requireAuth, phase11RateLimiter, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const report = runErrorCorrelation({ projectId: project.id, syncGraph: true });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Error correlation failed' });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/memory/sync', requireAuth, phase11RateLimiter, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const result = syncProjectMemoryIntelligence(project.id);
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Memory sync failed' });
    }
  });

  app.get('/api/projects/:id/dev-intelligence/workflows', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({
      definitions: ensureBuiltInAutomationWorkflows(project.id),
      runs: listAutomationWorkflowRuns(project.id, 30),
      allowlistedSteps: ALLOWLISTED_AUTOMATION_STEPS,
    });
  });

  app.post('/api/projects/:id/dev-intelligence/workflows/custom', requireAuth, phase11RateLimiter, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        name?: string;
        description?: string;
        steps?: Array<{ stepType: string; title?: string; requiresApproval?: boolean; params?: Record<string, unknown> }>;
      };
      const definition = createCustomAutomationWorkflow({
        projectId: project.id,
        name: String(body.name || ''),
        description: body.description,
        steps: Array.isArray(body.steps) ? body.steps : [],
      });
      res.status(201).json({ definition });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Custom workflow creation failed' });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/workflows/:definitionId/run', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        autoAdvance?: boolean;
        approvedCommandExecution?: boolean;
        verificationCommand?: string;
      };
      const run = await startAutomationWorkflowRun({
        projectId: project.id,
        definitionId: String(req.params['definitionId']),
        autoAdvance: body.autoAdvance !== false,
        approvedCommandExecution: Boolean(body.approvedCommandExecution),
        verificationCommand: body.verificationCommand,
      });
      res.status(201).json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow start failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/workflows/runs/:runId/advance', requireAuth, phase11RateLimiter, async (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const body = (req.body || {}) as {
        approveStep?: boolean;
        skipApprovalStep?: boolean;
        approvedCommandExecution?: boolean;
        verificationCommand?: string;
      };
      const run = await advanceAutomationWorkflowRun({
        projectId: project.id,
        runId: String(req.params['runId']),
        approveStep: Boolean(body.approveStep),
        skipApprovalStep: Boolean(body.skipApprovalStep),
        approvedCommandExecution: Boolean(body.approvedCommandExecution),
        verificationCommand: body.verificationCommand,
      });
      res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow advance failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/workflows/runs/:runId/cancel', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const run = cancelAutomationWorkflowRun(project.id, String(req.params['runId']));
      res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow cancel failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/dev-intelligence/workflows/runs/:runId/recover', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const run = recoverAutomationWorkflowRun(project.id, String(req.params['runId']));
      res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workflow recovery failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  // --- Phase 12: Professional IDE Experience, Search, Navigation, Diagnostics, Extensions, Templates & Shortcuts ---
  app.post('/api/projects/:id/files/copy', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { from, to } = (req.body || {}) as { from?: string; to?: string };
      if (!from || !to) {
        res.status(400).json({ error: 'Both source and destination paths are required.' });
        return;
      }
      const result = copyWorkspacePath(project.rootPath, from, to);
      invalidateWorkspaceIndex(project.rootPath);
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: result.to,
        eventType: 'created',
        source: 'smartcode',
      });
      logActivity(project.id, 'files', `Copied "${result.from}" to "${result.to}"`, 'info');
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Copy failed';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/files/move', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { from, to } = (req.body || {}) as { from?: string; to?: string };
      if (!from || !to) {
        res.status(400).json({ error: 'Both source and destination paths are required.' });
        return;
      }
      createBackupSnapshot(project.id, `Before move ${from} -> ${to}`, 'before_change');
      const result = moveWorkspacePath(project.rootPath, from, to);
      invalidateWorkspaceIndex(project.rootPath);
      broadcastWorkspaceFileChange({
        projectId: project.id,
        path: result.to,
        previousPath: result.from,
        eventType: 'renamed',
        source: 'smartcode',
      });
      logActivity(project.id, 'files', `Moved "${result.from}" to "${result.to}"`, 'info');
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Move failed';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ide/state', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ state: getIdeWorkspaceState(project.id) });
  });

  app.post('/api/projects/:id/ide/recent-open', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const filePath = String((req.body as { path?: string } | undefined)?.path || '');
      if (!filePath.trim()) {
        res.status(400).json({ error: 'path is required.' });
        return;
      }
      res.json({ state: recordIdeRecentOpen(project.id, filePath) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record recent open' });
    }
  });

  app.post('/api/projects/:id/ide/favorite', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const filePath = String((req.body as { path?: string } | undefined)?.path || '');
      if (!filePath.trim()) {
        res.status(400).json({ error: 'path is required.' });
        return;
      }
      res.json(toggleIdeFavorite(project.id, filePath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to toggle favorite' });
    }
  });

  app.put('/api/projects/:id/ide/tabs', requireAuth, (req, res) => {
    try {
      const project = getProjectById(String(req.params['id']));
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { tabs, activeTabPath } = (req.body || {}) as {
        tabs?: Array<{ path: string; pinned: boolean; readOnly?: boolean; scrollTop?: number; cursorLine?: number; cursorCol?: number }>;
        activeTabPath?: string | null;
      };
      res.json({
        state: updateIdeOpenTabs(
          project.id,
          Array.isArray(tabs) ? tabs : [],
          activeTabPath ?? null,
        ),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to persist editor tabs' });
    }
  });

  app.post('/api/projects/:id/ide/search', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        query?: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        isRegex?: boolean;
        extensions?: string[];
        excludePatterns?: string[];
        maxMatches?: number;
      };
      res.json({
        result: searchWorkspaceAdvanced(projectId, {
          query: String(body.query || ''),
          caseSensitive: body.caseSensitive,
          wholeWord: body.wholeWord,
          isRegex: body.isRegex,
          extensions: Array.isArray(body.extensions) ? body.extensions : undefined,
          excludePatterns: Array.isArray(body.excludePatterns) ? body.excludePatterns : undefined,
          maxMatches: body.maxMatches,
        }),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Workspace search failed' });
    }
  });

  app.post('/api/projects/:id/ide/replace-preview', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        query?: string;
        replacement?: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        isRegex?: boolean;
        extensions?: string[];
        excludePatterns?: string[];
        targetPath?: string;
        targetLine?: number;
        targetColumn?: number;
      };
      res.json({
        preview: previewWorkspaceReplace(projectId, {
          query: String(body.query || ''),
          replacement: String(body.replacement ?? ''),
          caseSensitive: body.caseSensitive,
          wholeWord: body.wholeWord,
          isRegex: body.isRegex,
          extensions: Array.isArray(body.extensions) ? body.extensions : undefined,
          excludePatterns: Array.isArray(body.excludePatterns) ? body.excludePatterns : undefined,
          targetPath: body.targetPath,
          targetLine: body.targetLine,
          targetColumn: body.targetColumn,
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Replace preview failed';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/projects/:id/ide/replace', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const body = (req.body || {}) as {
        query?: string;
        replacement?: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        isRegex?: boolean;
        extensions?: string[];
        excludePatterns?: string[];
        targetPath?: string;
        targetLine?: number;
        targetColumn?: number;
      };
      res.json({
        result: executeWorkspaceReplace(projectId, {
          query: String(body.query || ''),
          replacement: String(body.replacement ?? ''),
          caseSensitive: body.caseSensitive,
          wholeWord: body.wholeWord,
          isRegex: body.isRegex,
          extensions: Array.isArray(body.extensions) ? body.extensions : undefined,
          excludePatterns: Array.isArray(body.excludePatterns) ? body.excludePatterns : undefined,
          targetPath: body.targetPath,
          targetLine: body.targetLine,
          targetColumn: body.targetColumn,
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workspace replace failed';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ide/outline', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const relPath = String(req.query['path'] || '');
      res.json({ outline: getFileOutline(projectId, relPath) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Outline failed';
      res.status(msg.includes('Access denied') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/ide/symbols', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const query = String(req.query['q'] || '');
      const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 80)));
      res.json({ symbols: searchWorkspaceSymbols(projectId, query, limit) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Symbol search failed' });
    }
  });

  app.get('/api/projects/:id/ide/definition', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const relPath = String(req.query['path'] || '');
      const symbol = String(req.query['symbol'] || '');
      res.json({ result: findSymbolDefinition(projectId, relPath, symbol) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Definition lookup failed' });
    }
  });

  app.get('/api/projects/:id/ide/references', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const relPath = String(req.query['path'] || '');
      const symbol = String(req.query['symbol'] || '');
      res.json({ result: findSymbolReferences(projectId, relPath, symbol) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reference search failed' });
    }
  });

  app.get('/api/projects/:id/ide/diagnostics', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const includeTypeCheck =
        req.query['typeCheck'] === '1' || req.query['typeCheck'] === 'true';
      const report = await runWorkspaceDiagnostics(projectId, { includeTypeCheck });
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Diagnostics scan failed' });
    }
  });

  app.patch('/api/projects/:id/terminal/sessions/:sessionId', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const sessionId = String(req.params['sessionId']);
      const { title, cols, rows } = (req.body || {}) as {
        title?: string;
        cols?: number;
        rows?: number;
      };
      let session = assertTerminalSessionBelongsToProject(sessionId, projectId);
      if (typeof title === 'string' && title.trim()) {
        session = renameTerminalSession(projectId, sessionId, title);
      }
      if (typeof cols === 'number' && typeof rows === 'number') {
        session = resizeTerminalSession(projectId, sessionId, cols, rows);
      }
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Terminal session update failed';
      res.status(msg.includes('isolation violation') ? 403 : 400).json({ error: msg });
    }
  });

  app.get('/api/projects/:id/terminal/history', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const terminalSessionId =
      typeof req.query['terminalSessionId'] === 'string' && req.query['terminalSessionId'].trim()
        ? req.query['terminalSessionId'].trim()
        : undefined;
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const limit = Math.max(1, Math.min(200, Number(req.query['limit'] || 80)));
    res.json({ history: getTerminalCommandHistory(project.id, { terminalSessionId, search, limit }) });
  });

  app.get('/api/ide/preferences', requireAuth, (_req, res) => {
    res.json({ preferences: getIdeLayoutPreferences() });
  });

  app.put('/api/ide/preferences', requireAuth, (req, res) => {
    try {
      const patch = (req.body || {}) as Record<string, unknown>;
      res.json({ preferences: saveIdeLayoutPreferences(patch) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save layout preferences' });
    }
  });

  app.post('/api/ide/preferences/reset', requireAuth, (_req, res) => {
    res.json({ preferences: resetIdeLayoutPreferences() });
  });

  app.get('/api/ide/shortcuts', requireAuth, (_req, res) => {
    res.json({ shortcuts: getKeyboardShortcuts() });
  });

  app.put('/api/ide/shortcuts', requireAuth, (req, res) => {
    try {
      const bindings = (req.body as { bindings?: Array<{ commandId: string; keys: string }> } | undefined)?.bindings;
      if (!Array.isArray(bindings)) {
        res.status(400).json({ error: 'bindings array is required.' });
        return;
      }
      res.json({ shortcuts: saveKeyboardShortcuts(bindings) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save shortcuts' });
    }
  });

  app.post('/api/ide/shortcuts/reset', requireAuth, (_req, res) => {
    res.json({ shortcuts: resetKeyboardShortcuts() });
  });

  app.get('/api/extensions', requireAuth, (_req, res) => {
    res.json({ extensions: getRegisteredExtensions() });
  });

  app.post('/api/extensions/install', requireAuth, (req, res) => {
    try {
      const { manifest, sourcePath } = (req.body || {}) as {
        manifest?: unknown;
        sourcePath?: string;
      };
      const extension = installLocalExtensionManifest(manifest, sourcePath);
      res.status(201).json({ extension });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Extension installation failed';
      res.status(msg.includes('Security policy') ? 403 : 400).json({ error: msg });
    }
  });

  app.patch('/api/extensions/:id', requireAuth, (req, res) => {
    try {
      const id = String(req.params['id']);
      const { enabled, settingsValues } = (req.body || {}) as {
        enabled?: boolean;
        settingsValues?: Record<string, boolean | string | number>;
      };
      let extension;
      if (typeof enabled === 'boolean') {
        extension = toggleExtensionState(id, enabled);
      }
      if (settingsValues && typeof settingsValues === 'object') {
        extension = saveExtensionSettings(id, settingsValues);
      }
      if (!extension) {
        res.status(400).json({ error: 'Specify enabled or settingsValues to update.' });
        return;
      }
      res.json({ extension });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update extension' });
    }
  });

  app.delete('/api/extensions/:id', requireAuth, (req, res) => {
    try {
      const id = String(req.params['id']);
      res.json(uninstallLocalExtension(id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Uninstall failed' });
    }
  });

  app.get('/api/templates', requireAuth, (_req, res) => {
    res.json({ templates: listProjectTemplates() });
  });

  app.post('/api/templates/preview', requireAuth, (req, res) => {
    try {
      const { templateId, projectName, destinationDirName } = (req.body || {}) as {
        templateId?: string;
        projectName?: string;
        destinationDirName?: string;
      };
      res.json({
        preview: previewProjectFromTemplate({
          templateId: String(templateId || 'nodejs') as Parameters<typeof previewProjectFromTemplate>[0]['templateId'],
          projectName: String(projectName || ''),
          destinationDirName,
        }),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Template preview failed' });
    }
  });

  app.post('/api/templates/create', requireAuth, (req, res) => {
    try {
      const { templateId, projectName, destinationDirName, confirmed, description } = (req.body || {}) as {
        templateId?: string;
        projectName?: string;
        destinationDirName?: string;
        confirmed?: boolean;
        description?: string;
      };
      const result = createProjectFromTemplate({
        templateId: String(templateId || 'nodejs') as Parameters<typeof createProjectFromTemplate>[0]['templateId'],
        projectName: String(projectName || ''),
        destinationDirName,
        confirmed: Boolean(confirmed),
        description,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Template creation failed' });
    }
  });

  // --- Activity Log ---
  app.get('/api/activity', requireAuth, (req, res) => {
    const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'] : null;
    res.json({ activity: listActivity(projectId, 40) });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  attachVSCodeWebSocketBridge(server);

  const port = Number(process.env['PORT'] || 3000);
  const host = process.env['SMARTCODE_BIND_HOST'] || '0.0.0.0';

  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env['SMARTCODE_STATIC_DIR']
      ? path.resolve(process.env['SMARTCODE_STATIC_DIR'])
      : path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(port, host, () => {
    console.log(`SmartCode core server listening on http://${host}:${port}`);
  });

  const handleShutdown = () => {
    try {
      shutdownAllTerminalProcesses();
    } catch {
      // ignore
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref?.();
  };

  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

// Only bind port when run directly (not when imported in tests)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') ||
    process.argv[1].endsWith('server.js') ||
    process.argv[1].endsWith('server.cjs'));

if (isDirectRun) {
  startServer();
}
