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
  assertSessionBelongsToProject,
  assertTaskBelongsToProject,
  createAiSession,
  createApproval,
  createProjectRecord,
  createTask,
  ensureStarterWorkspace,
  getAgentRunById,
  getApprovalById,
  getDataDir,
  getDb,
  getExecutionPolicy,
  getOrCreateVSCodeBridgeToken,
  getProjectById,
  getProjectMemory,
  getProjectSettings,
  getUserCount,
  getWorkspacesDir,
  listActivity,
  listAgentRuns,
  listAiSessions,
  listApprovals,
  listBackups,
  listFileChangeHistory,
  listProjects,
  listRecentFileChanges,
  listSessionMessages,
  listStagedChanges,
  listTasks,
  listTerminalLogs,
  logActivity,
  recoverInterruptedStateOnStartup,
  resolveApprovalStatus,
  rotateVSCodeBridgeToken,
  updateAiSession,
  updateExecutionPolicy,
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
  createWorkspaceFolder,
  deleteWorkspacePath,
  FileConflictError,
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
  detectShellCapabilities,
  executeWorkspaceCommand,
  getTerminalStreamId,
  listRunningProcesses,
  markTerminalLogRejected,
  runApprovedTerminalLog,
  startStreamingWorkspaceCommand,
} from './server/terminal.ts';
import {
  checkoutGitBranch,
  cloneGitHubRepoToWorkspace,
  commitGitChanges,
  createGitBranch,
  createGitHubPullRequest,
  createGitHubRepo,
  executeApprovedGitPush,
  fetchGitHubProfile,
  getGitHubIssue,
  getLocalGitStatus,
  initLocalGitRepo,
  listGitHubIssues,
  listGitHubRepos,
  pullGitChanges,
} from './server/git.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteGitHubSession,
  getGitHubSession,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveGitHubSession,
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
import type {
  AiProviderId,
  AiSessionRecord,
  DashboardSummary,
  ExecutionMode,
  ProjectMemoryRecord,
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
  app.use(express.json({ limit: '4mb' }));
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

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokenResp = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: process.env['GITHUB_CLIENT_ID'] || '',
          client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
      });

      const tokenData = (await tokenResp.json()) as { access_token?: string; error?: string };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'GitHub token exchange failed');
      }

      let login: string | undefined;
      try {
        const profile = await fetchGitHubProfile(tokenData.access_token);
        login = profile.login;
      } catch {
        login = undefined;
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveGitHubSession(sessionId, tokenData.access_token, login);
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      logActivity(null, 'github', `Connected GitHub account${login ? ` (@${login})` : ''}`, 'success');
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('GitHub OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'GitHub token exchange failed'));
    }
  });

  // --- Protected API Routes ---
  app.get('/api/github/auth/url', requireAuth, (_req, res) => {
    const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
    const clientSecret = process.env['GITHUB_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          'GitHub OAuth is not configured on this server. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings > Secrets.',
        callbackUrl: getRedirectUri('/auth/callback'),
      });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: GITHUB_SCOPE,
      state,
    });
    res.json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
  });

  app.get('/api/github/status', requireAuth, (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getGitHubSession(sid);
    res.json({
      connected: Boolean(session),
      accountLogin: session?.accountLogin || null,
      oauthConfigured: Boolean(
        process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
      ),
      callbackUrl: getRedirectUri('/auth/callback'),
    });
  });

  app.post('/api/github/disconnect', requireAuth, (req, res) => {
    if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteGitHubSession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    logActivity(null, 'github', 'Disconnected GitHub OAuth session', 'info');
    res.json({ ok: true });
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
      callbackUrl: getRedirectUri('/auth/callback'),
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
      recentFileChanges: listRecentFileChanges(activeProject?.id ?? null, 10),
      recentActivity: listActivity(activeProject?.id ?? null, 18),
      gitStatus: activeProject ? getLocalGitStatus(activeProject.rootPath) : null,
      backupsCount: activeProject ? listBackups(activeProject.id).length : 0,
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
      const tree = lazy
        ? listDirectoryLazy(project.rootPath, relDir, { extraPatterns: settings.excludedPatterns })
        : buildFileTree(project.rootPath, relDir, { extraPatterns: settings.excludedPatterns });
      res.json({ rootPath: project.rootPath, dir: relDir, lazy, tree });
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read file' });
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

  // --- Terminal Agent ---
  app.get('/api/projects/:id/terminal/logs', requireAuth, (req, res) => {
    const projectId = String(req.params['id']);
    res.json({
      logs: listTerminalLogs(projectId),
      running: listRunningProcesses(projectId),
      capabilities: detectShellCapabilities(),
    });
  });

  app.post('/api/projects/:id/terminal/exec', requireAuth, async (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { command, shell, sessionId } = req.body as {
        command?: string;
        shell?: string;
        sessionId?: string | null;
      };
      const result = await executeWorkspaceCommand({
        projectId,
        command: String(command || ''),
        shell,
        sessionId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Command failed' });
    }
  });

  // Real-time SSE terminal start & stream endpoints
  app.post('/api/projects/:id/terminal/start', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { command, shell, sessionId, timeoutMs } = req.body as {
        command?: string;
        shell?: string;
        sessionId?: string | null;
        timeoutMs?: number;
      };
      const started = startStreamingWorkspaceCommand({
        projectId,
        command: String(command || ''),
        shell,
        sessionId,
        timeoutMs: typeof timeoutMs === 'number' && timeoutMs >= 1000 && timeoutMs <= 600000 ? timeoutMs : undefined,
      });
      res.status(202).json({
        log: started.log,
        approval: started.approval,
        streamUrl: started.streamUrl,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Command failed to start' });
    }
  });

  app.get('/api/terminal/:logId/stream', requireAuth, (req, res) => {
    const logId = String(req.params['logId']);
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
    const ok = cancelRunningProcess(String(req.params['logId']));
    res.json({ cancelled: ok });
  });

  // --- Approvals Queue ---
  app.get('/api/projects/:id/approvals', requireAuth, (req, res) => {
    res.json({ approvals: listApprovals(String(req.params['id'])) });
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
      } else if (approval.actionType === 'git_push') {
        executionResult = executeApprovedGitPush(
          approval.projectId,
          String(approval.payload['remote'] || 'origin'),
          approval.payload['branch'] ? String(approval.payload['branch']) : undefined,
        );
      } else if (approval.actionType === 'github_pr') {
        if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
          throw new Error('Forbidden origin for GitHub Pull Request action.');
        }
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const gh = getGitHubSession(sid);
        if (!gh) {
          throw new Error('GitHub account must be connected to create a Pull Request.');
        }
        executionResult = await createGitHubPullRequest(
          gh.accessToken,
          String(approval.payload['ownerRepo']),
          {
            title: String(approval.payload['title']),
            body: String(approval.payload['body'] || ''),
            head: String(approval.payload['head']),
            base: String(approval.payload['base'] || 'main'),
          },
        );
      }

      logActivity(approval.projectId, 'security', `Approved & executed: ${approval.title}`, 'success');
      res.json({ approval: updated, executionResult });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Approval resolution failed' });
    }
  });

  // --- Git & GitHub Workflow ---
  app.get('/api/projects/:id/git', requireAuth, (req, res) => {
    const project = getProjectById(String(req.params['id']));
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ git: getLocalGitStatus(project.rootPath) });
  });

  app.post('/api/projects/:id/git/init', requireAuth, (req, res) => {
    try {
      res.json({ git: initLocalGitRepo(String(req.params['id'])) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git init failed' });
    }
  });

  app.post('/api/projects/:id/git/branch', requireAuth, (req, res) => {
    try {
      const { name, mode = 'create' } = req.body as { name?: string; mode?: 'create' | 'checkout' };
      const git =
        mode === 'checkout'
          ? checkoutGitBranch(String(req.params['id']), String(name || ''))
          : createGitBranch(String(req.params['id']), String(name || ''));
      res.json({ git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Branch action failed' });
    }
  });

  app.post('/api/projects/:id/git/commit', requireAuth, (req, res) => {
    try {
      const { message } = req.body as { message?: string };
      const git = commitGitChanges(String(req.params['id']), String(message || ''));
      res.json({ git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Commit failed' });
    }
  });

  app.post('/api/projects/:id/git/pull', requireAuth, (req, res) => {
    try {
      const output = pullGitChanges(String(req.params['id']));
      res.json({ output });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Pull failed' });
    }
  });

  app.post('/api/projects/:id/git/push-request', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { remote = 'origin', branch } = req.body as { remote?: string; branch?: string };
      const approval = createApproval({
        projectId,
        actionType: 'git_push',
        title: `Approve Git Push (${remote}${branch ? `/${branch}` : ''})`,
        description: 'Pushing local commits to a remote Git repository requires explicit user approval.',
        payload: { remote, branch },
        riskLevel: 'medium',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Push request failed' });
    }
  });

  app.get('/api/github/repos', requireAuth, async (req, res) => {
    try {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const gh = getGitHubSession(sid);
      if (!gh) {
        res.status(401).json({ error: 'GitHub account is not connected.' });
        return;
      }
      const repos = await listGitHubRepos(gh.accessToken);
      res.json({ repos });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list repos' });
    }
  });

  app.post('/api/github/repos', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create repo' });
    }
  });

  app.post('/api/github/clone', requireAuth, (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
      }
      const { repo, projectName } = req.body as { repo?: string; projectName?: string };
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
      const issues = await listGitHubIssues(gh.accessToken, repo);
      res.json({ issues });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load issues' });
    }
  });

  app.post('/api/projects/:id/github/fix-issue', requireAuth, async (req, res) => {
    try {
      if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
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
        res.status(401).json({ error: 'Connect GitHub via OAuth to fetch and fix real GitHub issues.' });
        return;
      }
      const issue = await getGitHubIssue(gh.accessToken, String(ownerRepo || ''), Number(issueNumber));
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const cleanProvider = normalizeProviderId(provider);
      const activeSessionId =
        sessionId ||
        project.activeSessionId ||
        createAiSession(project.id, `Fix GitHub Issue #${issue.number}`, cleanProvider).id;

      const prompt = `Fix GitHub Issue #${issue.number}: ${issue.title}\n\nRepository: ${ownerRepo}\nLabels: ${issue.labels.join(', ') || 'none'}\n\nIssue Details:\n${issue.body || '(No description)'}\n\nAnalyze the issue, inspect workspace files, implement a fix, and run tests to verify.`;
      const outcome = await runAutonomousCodingTurn({
        projectId: project.id,
        sessionId: activeSessionId,
        prompt,
        provider: cleanProvider,
        applyChanges: true,
        stageChanges: true,
        runVerification: true,
      });

      const git = getLocalGitStatus(project.rootPath);
      const prApproval = createApproval({
        projectId: project.id,
        sessionId: activeSessionId,
        actionType: 'github_pr',
        title: `Create Pull Request for Issue #${issue.number}`,
        description: `Prepare PR "${issue.title}" on ${ownerRepo} (requires explicit approval before publishing).`,
        payload: {
          ownerRepo,
          title: `Fix #${issue.number}: ${issue.title}`,
          body: `Closes #${issue.number}\n\n${outcome.analysis}\n\nVerified: ${outcome.verified}`,
          head: git.branch || 'main',
          base: 'main',
        },
        riskLevel: 'medium',
      });

      res.json({ issue, outcome, prApproval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Issue fix workflow failed' });
    }
  });

  app.post('/api/projects/:id/github/pr-request', requireAuth, (req, res) => {
    try {
      const projectId = String(req.params['id']);
      const { ownerRepo, title, body, head, base = 'main' } = req.body as {
        ownerRepo?: string;
        title?: string;
        body?: string;
        head?: string;
        base?: string;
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
        payload: { ownerRepo, title, body: body || '', head, base },
        riskLevel: 'medium',
      });
      res.status(202).json({ approval });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'PR request failed' });
    }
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
