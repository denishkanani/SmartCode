import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertNotInsideWorkspace, generateSecureToken, sanitizeProjectSlug } from './security.ts';
import type {
  ActivityLogRecord,
  AgentRunRecord,
  AgentRunState,
  AiProviderId,
  AiSessionRecord,
  ApprovalRecord,
  BackupRecord,
  CommandClassification,
  DebuggingIncidentRecord,
  DebuggingResolutionStatus,
  DetectedErrorCategory,
  DetectedErrorItem,
  ErrorHistoryEntry,
  ExecutionMode,
  ExecutionPolicy,
  FileChangeHistoryRecord,
  GitHubIssueRunRecord,
  GitHubPrDraftRecord,
  GitHubWebhookEventRecord,
  MemoryDecision,
  MemoryIssue,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectSettingsRecord,
  ProviderErrorCode,
  ProviderUsageMetadata,
  SessionMessageRecord,
  SmartCodeUser,
  StagedChangeRecord,
  TaskRecord,
  TerminalApprovalPolicy,
  TerminalLogRecord,
  TerminalSessionRecord,
  TerminalSessionStatus,
  AiCodeReviewRecord,
  AiExecutionCheckpointRecord,
  AiExecutionPlanRecord,
  AiModelUsageRecord,
  AiUsageSummary,
  CodeReviewFinding,
  CodeReviewScope,
  AgentMessageRecord,
  ChatGptBridgeSessionRecord,
  ChatGptBridgeStatus,
  LocalAgentRole,
  MultiAgentStepRecord,
  MultiAgentStepStatus,
  MultiAgentWorkflowRecord,
  MultiAgentWorkflowStatus,
  SecurityAuditFinding,
  SecurityAuditReport,
  SecurityAuditSeverity,
  AutomationStepDefinition,
  AutomationStepRunRecord,
  AutomationWorkflowDefinitionRecord,
  AutomationWorkflowRunRecord,
  DependencyAnalysisReport,
  DocumentationArtifactRecord,
  DocumentationSection,
  DocumentationSectionKey,
  PerformanceReportRecord,
  ProjectHealthSnapshot,
  ProjectMapReport,
  RefactorDiffPreview,
  RefactorKind,
  RefactoringProposalRecord,
  RefactoringProposalStatus,
  RegressionReportRecord,
  ExtensionPermission,
  IdeEditorTab,
  IdeLayoutPreferences,
  IdeWorkspaceStateRecord,
  KeyboardShortcutBinding,
  LocalExtensionManifest,
  LocalExtensionRecord,
} from '../src/types/smartcode.ts';

export function getDataDir(): string {
  const configured = process.env['SMARTCODE_DATA_DIR']?.trim();
  const dir = configured ? path.resolve(configured) : path.resolve('.smartcode-appdata');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getWorkspacesDir(): string {
  const configured = process.env['SMARTCODE_WORKSPACES_DIR']?.trim();
  const dir = configured ? path.resolve(configured) : path.resolve('workspaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let dbInstance: DatabaseSync | null = null;
let currentDbPath: string | null = null;

export function getDb(customPath?: string): DatabaseSync {
  const targetPath = customPath || path.join(getDataDir(), 'smartcode.sqlite');
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }

  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function resetDbForTests(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
  }
  dbInstance = null;
  currentDbPath = null;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      root_path TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tech_stack_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      active_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_memory (
      project_id TEXT PRIMARY KEY,
      overview TEXT NOT NULL DEFAULT '',
      requirements_json TEXT NOT NULL DEFAULT '[]',
      tech_stack_json TEXT NOT NULL DEFAULT '[]',
      folder_structure_json TEXT NOT NULL DEFAULT '[]',
      architecture TEXT NOT NULL DEFAULT '',
      decisions_json TEXT NOT NULL DEFAULT '[]',
      known_issues_json TEXT NOT NULL DEFAULT '[]',
      error_history_json TEXT NOT NULL DEFAULT '[]',
      last_working_state TEXT NOT NULL DEFAULT '',
      current_task_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'gemini',
      status TEXT NOT NULL DEFAULT 'active',
      summary TEXT NOT NULL DEFAULT '',
      current_task_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS session_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES ai_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      priority TEXT NOT NULL DEFAULT 'medium',
      files_touched_json TEXT NOT NULL DEFAULT '[]',
      verification_output TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT,
      action_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      risk_level TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS terminal_logs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      command TEXT NOT NULL,
      shell TEXT NOT NULL,
      status TEXT NOT NULL,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      exit_code INTEGER,
      stdout TEXT NOT NULL DEFAULT '',
      stderr TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      label TEXT NOT NULL,
      trigger_type TEXT NOT NULL,
      snapshot_dir TEXT NOT NULL,
      file_count INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_settings (
      project_id TEXT PRIMARY KEY,
      excluded_patterns_json TEXT NOT NULL DEFAULT '[]',
      auto_sync_vscode INTEGER NOT NULL DEFAULT 1,
      review_changes_before_apply INTEGER NOT NULL DEFAULT 1,
      default_provider TEXT NOT NULL DEFAULT 'gemini',
      default_shell TEXT NOT NULL DEFAULT '',
      max_index_files INTEGER NOT NULL DEFAULT 12000,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS file_change_history (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      path TEXT NOT NULL,
      event_type TEXT NOT NULL,
      source TEXT NOT NULL,
      previous_path TEXT,
      content_hash TEXT,
      size_bytes INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_file_history_project_created
      ON file_change_history(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS staged_changes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT,
      run_id TEXT,
      action TEXT NOT NULL,
      path TEXT NOT NULL,
      proposed_content TEXT,
      base_hash TEXT,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      diff_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_staged_changes_project_status
      ON staged_changes(project_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued',
      plan_steps_json TEXT NOT NULL DEFAULT '[]',
      context_tokens INTEGER NOT NULL DEFAULT 0,
      context_limit INTEGER NOT NULL DEFAULT 32000,
      context_trimmed INTEGER NOT NULL DEFAULT 0,
      context_warning TEXT,
      usage_json TEXT,
      error_code TEXT,
      error_message TEXT,
      recovery_steps_json TEXT NOT NULL DEFAULT '[]',
      staged_count INTEGER NOT NULL DEFAULT 0,
      applied_count INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES ai_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_runs_project_started
      ON agent_runs(project_id, started_at DESC);

    -- Phase 6: Structured Project Memory, Versioning, Proposals, Summaries & Knowledge Graph
    CREATE TABLE IF NOT EXISTS memory_entries (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source_reference TEXT NOT NULL DEFAULT '',
      importance_score INTEGER NOT NULL DEFAULT 50,
      verification_status TEXT NOT NULL DEFAULT 'ai_assumption',
      related_files_json TEXT NOT NULL DEFAULT '[]',
      related_task_ids_json TEXT NOT NULL DEFAULT '[]',
      related_session_ids_json TEXT NOT NULL DEFAULT '[]',
      related_run_id TEXT,
      conflict_with_ids_json TEXT NOT NULL DEFAULT '[]',
      superseded_by_id TEXT,
      outdated_reason TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_memory_entries_project_cat_updated
      ON memory_entries(project_id, category, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memory_entries_project_status_imp
      ON memory_entries(project_id, verification_status, importance_score DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(
      memory_id UNINDEXED,
      project_id UNINDEXED,
      category UNINDEXED,
      title,
      content,
      related_files,
      source_reference
    );

    CREATE TABLE IF NOT EXISTS memory_versions (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      importance_score INTEGER NOT NULL DEFAULT 50,
      verification_status TEXT NOT NULL,
      related_files_json TEXT NOT NULL DEFAULT '[]',
      change_reason TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      FOREIGN KEY (memory_id) REFERENCES memory_entries(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_memory_versions_memory_ver
      ON memory_versions(memory_id, version DESC);

    CREATE TABLE IF NOT EXISTS memory_proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT,
      run_id TEXT,
      target_memory_id TEXT,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source_reference TEXT NOT NULL DEFAULT '',
      importance_score INTEGER NOT NULL DEFAULT 50,
      verification_status TEXT NOT NULL DEFAULT 'ai_assumption',
      related_files_json TEXT NOT NULL DEFAULT '[]',
      related_task_ids_json TEXT NOT NULL DEFAULT '[]',
      contradiction_reason TEXT,
      conflicting_memory_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_memory_proposals_project_status
      ON memory_proposals(project_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS conversation_summaries (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      objective TEXT NOT NULL DEFAULT '',
      key_requirements_json TEXT NOT NULL DEFAULT '[]',
      implementation_decisions_json TEXT NOT NULL DEFAULT '[]',
      unresolved_questions_json TEXT NOT NULL DEFAULT '[]',
      completed_tasks_json TEXT NOT NULL DEFAULT '[]',
      pending_tasks_json TEXT NOT NULL DEFAULT '[]',
      related_files_json TEXT NOT NULL DEFAULT '[]',
      summary_text TEXT NOT NULL,
      estimated_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (session_id) REFERENCES ai_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_conv_summaries_project_session
      ON conversation_summaries(project_id, session_id, created_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS session_messages_fts USING fts5(
      message_id UNINDEXED,
      session_id UNINDEXED,
      project_id UNINDEXED,
      role UNINDEXED,
      content
    );

    CREATE TABLE IF NOT EXISTS knowledge_nodes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      node_type TEXT NOT NULL,
      label TEXT NOT NULL,
      external_ref TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_nodes_unique
      ON knowledge_nodes(project_id, node_type, external_ref);
    CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_project_type
      ON knowledge_nodes(project_id, node_type);

    CREATE TABLE IF NOT EXISTS knowledge_edges (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      from_node_id TEXT NOT NULL,
      to_node_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1.0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (from_node_id) REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (to_node_id) REFERENCES knowledge_nodes(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_edges_unique
      ON knowledge_edges(project_id, from_node_id, to_node_id, relation);
    CREATE INDEX IF NOT EXISTS idx_knowledge_edges_from
      ON knowledge_edges(project_id, from_node_id);
    CREATE INDEX IF NOT EXISTS idx_knowledge_edges_to
      ON knowledge_edges(project_id, to_node_id);

    CREATE INDEX IF NOT EXISTS idx_session_messages_session_created
      ON session_messages(session_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_tasks_project_session
      ON tasks(project_id, session_id);

    -- Phase 7: Terminal Sessions & Autonomous Debugging History
    CREATE TABLE IF NOT EXISTS terminal_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      shell TEXT NOT NULL,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      pid INTEGER,
      active_log_id TEXT,
      last_exit_code INTEGER,
      last_command TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_terminal_sessions_project_updated
      ON terminal_sessions(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS debugging_incidents (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id TEXT,
      terminal_session_id TEXT,
      terminal_log_id TEXT,
      agent_run_id TEXT,
      command_executed TEXT NOT NULL,
      error_category TEXT NOT NULL,
      error_details_json TEXT NOT NULL DEFAULT '[]',
      root_cause_analysis TEXT NOT NULL DEFAULT '',
      repair_plan_json TEXT NOT NULL DEFAULT '[]',
      proposed_solution TEXT NOT NULL DEFAULT '',
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      applied_changes_json TEXT NOT NULL DEFAULT '[]',
      verification_command TEXT,
      verification_result TEXT,
      verification_exit_code INTEGER,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 2,
      resolution_status TEXT NOT NULL DEFAULT 'unresolved',
      memory_entry_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_debugging_incidents_project_updated
      ON debugging_incidents(project_id, resolution_status, updated_at DESC);

    -- Phase 8: GitHub Issue Solver Runs, PR Drafts, Webhooks, and Encrypted OAuth Sessions
    CREATE TABLE IF NOT EXISTS github_issue_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      owner_repo TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      issue_title TEXT NOT NULL,
      issue_url TEXT NOT NULL DEFAULT '',
      task_id TEXT,
      status TEXT NOT NULL DEFAULT 'analyzing',
      analysis TEXT NOT NULL DEFAULT '',
      plan_json TEXT NOT NULL DEFAULT '[]',
      affected_files_json TEXT NOT NULL DEFAULT '[]',
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      verification_command TEXT,
      verification_passed INTEGER NOT NULL DEFAULT 0,
      verification_output TEXT,
      pr_number INTEGER,
      pr_url TEXT,
      memory_entry_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_github_issue_runs_project
      ON github_issue_runs(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS github_pr_drafts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      owner_repo TEXT NOT NULL,
      head_branch TEXT NOT NULL,
      base_branch TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      changed_files_json TEXT NOT NULL DEFAULT '[]',
      verification_summary TEXT NOT NULL DEFAULT '',
      risks_json TEXT NOT NULL DEFAULT '[]',
      linked_issues_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      pr_number INTEGER,
      pr_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_github_pr_drafts_project
      ON github_pr_drafts(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS github_webhook_events (
      id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL UNIQUE,
      project_id TEXT,
      event_type TEXT NOT NULL,
      repo_full_name TEXT NOT NULL DEFAULT '',
      action TEXT,
      summary TEXT NOT NULL DEFAULT '',
      payload_summary_json TEXT NOT NULL DEFAULT '{}',
      verified_signature INTEGER NOT NULL DEFAULT 0,
      received_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_github_webhook_events_received
      ON github_webhook_events(received_at DESC);

    CREATE TABLE IF NOT EXISTS oauth_github_sessions (
      session_id TEXT PRIMARY KEY,
      encrypted_token TEXT NOT NULL,
      account_login TEXT,
      account_name TEXT,
      granted_scopes_json TEXT NOT NULL DEFAULT '[]',
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Phase 9: Model Usage Telemetry, Coding Agent Plans/Checkpoints, and Code Review History
    CREATE TABLE IF NOT EXISTS ai_model_usage (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      session_id TEXT,
      task_kind TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      execution_mode TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      succeeded INTEGER NOT NULL DEFAULT 1,
      fallback_used INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_model_usage_project_created
      ON ai_model_usage(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS ai_execution_plans (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT,
      title TEXT NOT NULL,
      user_request TEXT NOT NULL,
      requirements_json TEXT NOT NULL DEFAULT '[]',
      steps_json TEXT NOT NULL DEFAULT '[]',
      target_files_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'planned',
      iteration_count INTEGER NOT NULL DEFAULT 0,
      max_iterations INTEGER NOT NULL DEFAULT 3,
      run_id TEXT,
      final_report TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_execution_plans_project_updated
      ON ai_execution_plans(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS ai_execution_checkpoints (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      iteration INTEGER NOT NULL,
      phase TEXT NOT NULL,
      summary TEXT NOT NULL,
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      verification_passed INTEGER,
      state_snapshot_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (plan_id) REFERENCES ai_execution_plans(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_execution_checkpoints_plan
      ON ai_execution_checkpoints(plan_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS ai_code_reviews (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      target_ref TEXT,
      files_reviewed_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      overall_score INTEGER NOT NULL DEFAULT 100,
      findings_json TEXT NOT NULL DEFAULT '[]',
      ai_used INTEGER NOT NULL DEFAULT 0,
      provider TEXT,
      model TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_code_reviews_project_created
      ON ai_code_reviews(project_id, created_at DESC);

    -- Phase 10: Local-First Multi-Agent Workflows, Agent Bus Messages, ChatGPT Free Manual Bridge, and Security Audits
    CREATE TABLE IF NOT EXISTS multi_agent_workflows (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      user_request TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      iteration_count INTEGER NOT NULL DEFAULT 0,
      max_iterations INTEGER NOT NULL DEFAULT 5,
      current_step_id TEXT,
      selected_files_json TEXT NOT NULL DEFAULT '[]',
      requires_human_review INTEGER NOT NULL DEFAULT 1,
      bridge_session_id TEXT,
      verification_passed INTEGER,
      final_report TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_multi_agent_workflows_project
      ON multi_agent_workflows(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS multi_agent_steps (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      step_order INTEGER NOT NULL,
      agent_role TEXT NOT NULL,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL DEFAULT '',
      depends_on_step_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      output_summary TEXT NOT NULL DEFAULT '',
      artifacts_json TEXT NOT NULL DEFAULT '{}',
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT,
      finished_at TEXT,
      FOREIGN KEY (workflow_id) REFERENCES multi_agent_workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_multi_agent_steps_workflow
      ON multi_agent_steps(workflow_id, step_order ASC);

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      from_agent TEXT NOT NULL,
      to_agent TEXT NOT NULL,
      message_type TEXT NOT NULL,
      content TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (workflow_id) REFERENCES multi_agent_workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_messages_workflow
      ON agent_messages(workflow_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS chatgpt_bridge_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      workflow_id TEXT,
      title TEXT NOT NULL,
      task_description TEXT NOT NULL,
      selected_files_json TEXT NOT NULL DEFAULT '[]',
      exported_prompt TEXT NOT NULL,
      imported_response TEXT,
      parsed_operations_json TEXT NOT NULL DEFAULT '[]',
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      rejected_paths_json TEXT NOT NULL DEFAULT '[]',
      injection_detected INTEGER NOT NULL DEFAULT 0,
      injection_reasons_json TEXT NOT NULL DEFAULT '[]',
      secrets_redacted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'awaiting_response',
      verification_command TEXT,
      verification_passed INTEGER,
      verification_output TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chatgpt_bridge_project
      ON chatgpt_bridge_sessions(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS security_audit_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      files_scanned INTEGER NOT NULL DEFAULT 0,
      score INTEGER NOT NULL DEFAULT 100,
      summary TEXT NOT NULL DEFAULT '',
      findings_json TEXT NOT NULL DEFAULT '[]',
      counts_by_severity_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_security_audit_reports_project
      ON security_audit_reports(project_id, created_at DESC);

    -- Phase 11: Advanced Local Development Intelligence, Refactoring, Regression, Perf, Docs, Automation & Health
    CREATE TABLE IF NOT EXISTS project_analysis_history (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      report_json TEXT NOT NULL,
      files_analyzed INTEGER NOT NULL DEFAULT 0,
      orphaned_count INTEGER NOT NULL DEFAULT 0,
      circular_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_project_analysis_history_project
      ON project_analysis_history(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS dependency_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      report_json TEXT NOT NULL,
      high_risk_count INTEGER NOT NULL DEFAULT 0,
      unused_count INTEGER NOT NULL DEFAULT 0,
      missing_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_dependency_reports_project
      ON dependency_reports(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS refactoring_proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_files_json TEXT NOT NULL DEFAULT '[]',
      symbol_name TEXT,
      replacement_name TEXT,
      affected_file_count INTEGER NOT NULL DEFAULT 0,
      staged_change_ids_json TEXT NOT NULL DEFAULT '[]',
      previews_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending_approval',
      backup_id TEXT,
      verification_passed INTEGER,
      verification_output TEXT,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_refactoring_proposals_project
      ON refactoring_proposals(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS regression_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      comparison_mode TEXT NOT NULL,
      risk_score INTEGER NOT NULL DEFAULT 0,
      confirmed_count INTEGER NOT NULL DEFAULT 0,
      possible_count INTEGER NOT NULL DEFAULT 0,
      report_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_regression_reports_project
      ON regression_reports(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS performance_reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      files_analyzed INTEGER NOT NULL DEFAULT 0,
      total_bundle_bytes INTEGER NOT NULL DEFAULT 0,
      report_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_performance_reports_project
      ON performance_reports(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS documentation_artifacts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      target_path TEXT NOT NULL,
      title TEXT NOT NULL,
      sections_included_json TEXT NOT NULL DEFAULT '[]',
      markdown TEXT NOT NULL,
      sections_json TEXT NOT NULL DEFAULT '[]',
      staged_change_id TEXT,
      requires_approval INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_documentation_artifacts_project
      ON documentation_artifacts(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS automation_workflow_definitions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_built_in INTEGER NOT NULL DEFAULT 0,
      steps_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_defs_project_key
      ON automation_workflow_definitions(project_id, key);

    CREATE TABLE IF NOT EXISTS automation_workflow_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      definition_id TEXT NOT NULL,
      workflow_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      current_step_index INTEGER NOT NULL DEFAULT 0,
      steps_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_automation_runs_project
      ON automation_workflow_runs(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS health_snapshots (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      overall_score INTEGER,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_health_snapshots_project
      ON health_snapshots(project_id, created_at DESC);

    -- Phase 12: IDE Workspace State (favorites, recent opens, tabs) & Local Extensions Registry
    CREATE TABLE IF NOT EXISTS ide_workspace_state (
      project_id TEXT PRIMARY KEY,
      favorites_json TEXT NOT NULL DEFAULT '[]',
      recent_opens_json TEXT NOT NULL DEFAULT '[]',
      open_tabs_json TEXT NOT NULL DEFAULT '[]',
      active_tab_path TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS local_extensions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      version TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT 'Local',
      min_smartcode_version TEXT NOT NULL DEFAULT '1.0.0',
      source_type TEXT NOT NULL DEFAULT 'local_package',
      source_path TEXT NOT NULL DEFAULT '',
      manifest_json TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      settings_values_json TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      installed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_local_extensions_updated
      ON local_extensions(updated_at DESC);
  `);

  // Safe idempotent column migrations for existing Phase 1-5 SQLite databases
  const sessionCols = (
    db.prepare('PRAGMA table_info(ai_sessions)').all() as Array<Record<string, unknown>>
  ).map((c) => String(c['name']));
  if (!sessionCols.includes('provider_thread_id')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN provider_thread_id TEXT');
  }
  if (!sessionCols.includes('context_tokens')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN context_tokens INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionCols.includes('context_limit')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN context_limit INTEGER NOT NULL DEFAULT 32000');
  }
  if (!sessionCols.includes('context_warning')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN context_warning TEXT');
  }
  if (!sessionCols.includes('model')) {
    db.exec("ALTER TABLE ai_sessions ADD COLUMN model TEXT NOT NULL DEFAULT ''");
  }
  if (!sessionCols.includes('pinned')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionCols.includes('archived')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  }
  if (!sessionCols.includes('archived_at')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN archived_at TEXT');
  }
  if (!sessionCols.includes('parent_session_id')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN parent_session_id TEXT');
  }
  if (!sessionCols.includes('continuation_summary_id')) {
    db.exec('ALTER TABLE ai_sessions ADD COLUMN continuation_summary_id TEXT');
  }
  if (!sessionCols.includes('related_files_json')) {
    db.exec("ALTER TABLE ai_sessions ADD COLUMN related_files_json TEXT NOT NULL DEFAULT '[]'");
  }

  // Phase 7 idempotent column migrations on terminal_logs & project_settings
  const termLogCols = (
    db.prepare('PRAGMA table_info(terminal_logs)').all() as Array<Record<string, unknown>>
  ).map((c) => String(c['name']));
  if (!termLogCols.includes('terminal_session_id')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN terminal_session_id TEXT');
  }
  if (!termLogCols.includes('cwd')) {
    db.exec("ALTER TABLE terminal_logs ADD COLUMN cwd TEXT NOT NULL DEFAULT ''");
  }
  if (!termLogCols.includes('pid')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN pid INTEGER');
  }
  if (!termLogCols.includes('duration_ms')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN duration_ms INTEGER');
  }
  if (!termLogCols.includes('stdout_truncated')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN stdout_truncated INTEGER NOT NULL DEFAULT 0');
  }
  if (!termLogCols.includes('stderr_truncated')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN stderr_truncated INTEGER NOT NULL DEFAULT 0');
  }
  if (!termLogCols.includes('stdout_total_bytes')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN stdout_total_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!termLogCols.includes('stderr_total_bytes')) {
    db.exec('ALTER TABLE terminal_logs ADD COLUMN stderr_total_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!termLogCols.includes('classification')) {
    db.exec("ALTER TABLE terminal_logs ADD COLUMN classification TEXT NOT NULL DEFAULT 'safe'");
  }

  const projSettingCols = (
    db.prepare('PRAGMA table_info(project_settings)').all() as Array<Record<string, unknown>>
  ).map((c) => String(c['name']));
  if (!projSettingCols.includes('terminal_approval_policy')) {
    db.exec("ALTER TABLE project_settings ADD COLUMN terminal_approval_policy TEXT NOT NULL DEFAULT 'standard'");
  }

  // Phase 9 idempotent column migrations on tasks for hierarchical planning & dependencies
  const taskCols = (
    db.prepare('PRAGMA table_info(tasks)').all() as Array<Record<string, unknown>>
  ).map((c) => String(c['name']));
  if (!taskCols.includes('parent_task_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN parent_task_id TEXT');
  }
  if (!taskCols.includes('depends_on_json')) {
    db.exec("ALTER TABLE tasks ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!taskCols.includes('blocked_reason')) {
    db.exec('ALTER TABLE tasks ADD COLUMN blocked_reason TEXT');
  }
  if (!taskCols.includes('plan_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN plan_id TEXT');
  }

  // Phase 12 idempotent column migrations on terminal_sessions for terminal size metadata
  const termSessCols = (
    db.prepare('PRAGMA table_info(terminal_sessions)').all() as Array<Record<string, unknown>>
  ).map((c) => String(c['name']));
  if (!termSessCols.includes('cols')) {
    db.exec('ALTER TABLE terminal_sessions ADD COLUMN cols INTEGER NOT NULL DEFAULT 120');
  }
  if (!termSessCols.includes('rows')) {
    db.exec('ALTER TABLE terminal_sessions ADD COLUMN rows INTEGER NOT NULL DEFAULT 32');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ai_sessions_project_pinned_updated
      ON ai_sessions(project_id, archived, pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_terminal_logs_project_started
      ON terminal_logs(project_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_terminal_logs_session
      ON terminal_logs(terminal_session_id, started_at DESC);
  `);

  // Idempotent FTS backfill for existing session_messages on upgraded databases
  const msgCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM session_messages')
    .get() as Record<string, unknown>;
  const ftsCountRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM session_messages_fts')
    .get() as Record<string, unknown>;
  if (Number(msgCountRow?.['cnt'] ?? 0) > 0 && Number(ftsCountRow?.['cnt'] ?? 0) === 0) {
    db.exec(`
      INSERT INTO session_messages_fts (message_id, session_id, project_id, role, content)
      SELECT m.id, m.session_id, s.project_id, m.role, m.content
      FROM session_messages m
      JOIN ai_sessions s ON s.id = m.session_id
    `);
  }
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function logActivity(
  projectId: string | null,
  category: string,
  message: string,
  severity: 'info' | 'success' | 'warning' | 'error' = 'info',
): ActivityLogRecord {
  const db = getDb();
  const id = newId('act');
  const createdAt = nowIso();
  db.prepare(
    'INSERT INTO activity_logs (id, project_id, category, message, severity, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, projectId, category, message, severity, createdAt);
  return { id, projectId, category, message, severity, createdAt };
}

export function listActivity(projectId?: string | null, limit = 30): ActivityLogRecord[] {
  const db = getDb();
  const rows = projectId
    ? (db
        .prepare(
          'SELECT * FROM activity_logs WHERE project_id = ? OR project_id IS NULL ORDER BY created_at DESC LIMIT ?',
        )
        .all(projectId, limit) as Record<string, unknown>[])
    : (db
        .prepare('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT ?')
        .all(limit) as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: row['project_id'] ? String(row['project_id']) : null,
    category: String(row['category']),
    message: String(row['message']),
    severity: String(row['severity']) as ActivityLogRecord['severity'],
    createdAt: String(row['created_at']),
  }));
}

export function listRecentFileChanges(projectId: string | null, limit = 10): ActivityLogRecord[] {
  const db = getDb();
  const rows = projectId
    ? (db
        .prepare(
          `SELECT * FROM activity_logs
           WHERE project_id = ? AND (category = 'files' OR (category = 'ai_agent' AND message LIKE 'Updated %'))
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, limit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT * FROM activity_logs
           WHERE category = 'files' OR (category = 'ai_agent' AND message LIKE 'Updated %')
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(limit) as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: row['project_id'] ? String(row['project_id']) : null,
    category: String(row['category']),
    message: String(row['message']),
    severity: String(row['severity']) as ActivityLogRecord['severity'],
    createdAt: String(row['created_at']),
  }));
}

export function getAppSetting(key: string): string | null {
  const db = getDb();
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(key) as Record<string, unknown> | undefined;
  return row ? String(row['value']) : null;
}

export function setAppSetting(key: string, value: string): void {
  const db = getDb();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, ts);
}

/**
 * Strict local-first execution policy. Defaults to LOCAL MODE with cloud transmission disabled.
 */
export function getExecutionPolicy(): ExecutionPolicy {
  const rawMode = getAppSetting('execution_mode');
  const executionMode: ExecutionMode = rawMode === 'cloud_ai' ? 'cloud_ai' : 'local';
  const cloudAiAuthorized = getAppSetting('cloud_ai_authorized') === 'true';
  const authorizedAt = getAppSetting('cloud_ai_authorized_at');
  const rawProvider = getAppSetting('cloud_ai_authorized_provider');
  const authorizedProvider: AiProviderId | 'any' | null =
    rawProvider === 'openai_codex' ||
    rawProvider === 'openai_api' ||
    rawProvider === 'gemini' ||
    rawProvider === 'any'
      ? rawProvider
      : null;

  return {
    executionMode,
    cloudAiAuthorized: executionMode === 'cloud_ai' && cloudAiAuthorized,
    authorizedAt,
    authorizedProvider,
  };
}

export function updateExecutionPolicy(input: {
  executionMode: ExecutionMode;
  cloudAiAuthorized?: boolean;
  authorizedProvider?: AiProviderId | 'any' | null;
}): ExecutionPolicy {
  const mode: ExecutionMode = input.executionMode === 'cloud_ai' ? 'cloud_ai' : 'local';
  const authorized = mode === 'cloud_ai' ? Boolean(input.cloudAiAuthorized) : false;

  setAppSetting('execution_mode', mode);
  setAppSetting('cloud_ai_authorized', authorized ? 'true' : 'false');
  if (authorized) {
    setAppSetting('cloud_ai_authorized_at', nowIso());
    setAppSetting('cloud_ai_authorized_provider', input.authorizedProvider || 'any');
  } else {
    setAppSetting('cloud_ai_authorized_at', '');
    setAppSetting('cloud_ai_authorized_provider', '');
  }

  logActivity(
    null,
    'security',
    mode === 'local'
      ? 'Switched to LOCAL MODE (external cloud AI source code transmission blocked)'
      : `Enabled CLOUD AI MODE with explicit user authorization (${input.authorizedProvider || 'any'})`,
    'info',
  );

  return getExecutionPolicy();
}

export function getOrCreateVSCodeBridgeToken(): string {
  const existing = getAppSetting('vscode_bridge_token');
  if (existing && existing.length >= 32) {
    return existing;
  }
  const token = generateSecureToken(24);
  setAppSetting('vscode_bridge_token', token);
  return token;
}

export function rotateVSCodeBridgeToken(): string {
  const token = generateSecureToken(24);
  setAppSetting('vscode_bridge_token', token);
  logActivity(null, 'security', 'Rotated VS Code local IPC bridge pairing token', 'info');
  return token;
}

export function mapProjectRow(row: Record<string, unknown>): ProjectRecord {
  return {
    id: String(row['id']),
    name: String(row['name']),
    slug: String(row['slug']),
    rootPath: String(row['root_path']),
    description: String(row['description'] ?? ''),
    techStack: safeJsonParse<string[]>(row['tech_stack_json'], []),
    status: String(row['status']) as ProjectRecord['status'],
    activeSessionId: row['active_session_id'] ? String(row['active_session_id']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function listProjects(): ProjectRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM projects ORDER BY updated_at DESC')
    .all() as Record<string, unknown>[];
  return rows.map(mapProjectRow);
}

export function getProjectById(projectId: string): ProjectRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM projects WHERE id = ?')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? mapProjectRow(row) : null;
}

export function createProjectRecord(input: {
  name: string;
  description?: string;
  techStack?: string[];
  customPath?: string;
  overview?: string;
  requirements?: string[];
  architecture?: string;
}): ProjectRecord {
  const db = getDb();
  const id = newId('proj');
  const baseSlug = sanitizeProjectSlug(input.name);
  let slug = baseSlug;
  let suffix = 1;
  while (db.prepare('SELECT id FROM projects WHERE slug = ?').get(slug)) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const rootPath = input.customPath?.trim()
    ? path.resolve(input.customPath.trim())
    : path.join(getWorkspacesDir(), slug);

  // Enforce strict invariant: internal app data dir must never live inside workspace
  assertNotInsideWorkspace(getDataDir(), rootPath);
  fs.mkdirSync(rootPath, { recursive: true });

  const ts = nowIso();
  const techStack = input.techStack?.length ? input.techStack : ['TypeScript', 'Node.js'];
  const description = input.description?.trim() || 'Local software workspace managed by SmartCode.';

  db.prepare(
    `INSERT INTO projects (id, name, slug, root_path, description, tech_stack_json, status, active_session_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
  ).run(id, input.name.trim(), slug, rootPath, description, JSON.stringify(techStack), ts, ts);

  // Initialize starter README if directory is empty
  if (fs.readdirSync(rootPath).length === 0) {
    fs.writeFileSync(
      path.join(rootPath, 'README.md'),
      `# ${input.name.trim()}\n\n${description}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(rootPath, 'package.json'),
      JSON.stringify(
        {
          name: slug,
          version: '0.1.0',
          private: true,
          type: 'module',
          scripts: {
            test: 'node --test',
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }

  // Initialize project memory
  db.prepare(
    `INSERT INTO project_memory
      (project_id, overview, requirements_json, tech_stack_json, folder_structure_json, architecture, decisions_json, known_issues_json, error_history_json, last_working_state, current_task_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', '[]', ?, NULL, ?)`,
  ).run(
    id,
    input.overview || description,
    JSON.stringify(input.requirements || []),
    JSON.stringify(techStack),
    JSON.stringify([]),
    input.architecture || 'Modular TypeScript source layout with local unit tests.',
    'Initial workspace scaffold created.',
    ts,
  );

  // Create initial AI session
  const session = createAiSession(id, 'Initial Architecture & Planning', 'gemini');
  db.prepare('UPDATE projects SET active_session_id = ? WHERE id = ?').run(session.id, id);

  logActivity(id, 'project', `Created local workspace "${input.name.trim()}"`, 'success');
  return getProjectById(id)!;
}

export function getProjectMemory(projectId: string): ProjectMemoryRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM project_memory WHERE project_id = ?')
    .get(projectId) as Record<string, unknown> | undefined;
  if (!row) return null;

  return {
    projectId: String(row['project_id']),
    overview: String(row['overview'] ?? ''),
    requirements: safeJsonParse<string[]>(row['requirements_json'], []),
    techStack: safeJsonParse<string[]>(row['tech_stack_json'], []),
    folderStructure: safeJsonParse<string[]>(row['folder_structure_json'], []),
    architecture: String(row['architecture'] ?? ''),
    decisions: safeJsonParse<MemoryDecision[]>(row['decisions_json'], []),
    knownIssues: safeJsonParse<MemoryIssue[]>(row['known_issues_json'], []),
    errorHistory: safeJsonParse<ErrorHistoryEntry[]>(row['error_history_json'], []),
    lastWorkingState: String(row['last_working_state'] ?? ''),
    currentTaskId: row['current_task_id'] ? String(row['current_task_id']) : null,
    updatedAt: String(row['updated_at']),
  };
}

export function updateProjectMemory(
  projectId: string,
  patch: Partial<Omit<ProjectMemoryRecord, 'projectId' | 'updatedAt'>>,
): ProjectMemoryRecord {
  const current = getProjectMemory(projectId);
  if (!current) {
    throw new Error('Project memory record not found');
  }

  const next: ProjectMemoryRecord = {
    ...current,
    ...patch,
    projectId,
    updatedAt: nowIso(),
  };

  const db = getDb();
  db.prepare(
    `UPDATE project_memory
     SET overview = ?, requirements_json = ?, tech_stack_json = ?, folder_structure_json = ?,
         architecture = ?, decisions_json = ?, known_issues_json = ?, error_history_json = ?,
         last_working_state = ?, current_task_id = ?, updated_at = ?
     WHERE project_id = ?`,
  ).run(
    next.overview,
    JSON.stringify(next.requirements),
    JSON.stringify(next.techStack),
    JSON.stringify(next.folderStructure),
    next.architecture,
    JSON.stringify(next.decisions),
    JSON.stringify(next.knownIssues),
    JSON.stringify(next.errorHistory),
    next.lastWorkingState,
    next.currentTaskId,
    next.updatedAt,
    projectId,
  );

  return next;
}

export function listTasks(projectId: string): TaskRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    title: String(row['title']),
    description: String(row['description'] ?? ''),
    status: String(row['status']) as TaskRecord['status'],
    priority: String(row['priority']) as TaskRecord['priority'],
    filesTouched: safeJsonParse<string[]>(row['files_touched_json'], []),
    verificationOutput: row['verification_output'] ? String(row['verification_output']) : null,
    parentTaskId: row['parent_task_id'] ? String(row['parent_task_id']) : null,
    dependsOnTaskIds: safeJsonParse<string[]>(row['depends_on_json'], []),
    blockedReason: row['blocked_reason'] ? String(row['blocked_reason']) : null,
    planId: row['plan_id'] ? String(row['plan_id']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  }));
}

export function createTask(input: {
  projectId: string;
  sessionId?: string | null;
  title: string;
  description?: string;
  status?: TaskRecord['status'];
  priority?: TaskRecord['priority'];
  filesTouched?: string[];
  parentTaskId?: string | null;
  dependsOnTaskIds?: string[];
  blockedReason?: string | null;
  planId?: string | null;
}): TaskRecord {
  const db = getDb();
  const id = newId('task');
  const ts = nowIso();
  const status = input.status || 'pending';
  const priority = input.priority || 'medium';
  const dependsOnTaskIds = Array.from(new Set(input.dependsOnTaskIds || [])).slice(0, 20);
  db.prepare(
    `INSERT INTO tasks (id, project_id, session_id, title, description, status, priority, files_touched_json, verification_output, parent_task_id, depends_on_json, blocked_reason, plan_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.sessionId ?? null,
    input.title.trim(),
    input.description?.trim() || '',
    status,
    priority,
    JSON.stringify(input.filesTouched || []),
    input.parentTaskId ?? null,
    JSON.stringify(dependsOnTaskIds),
    input.blockedReason ?? null,
    input.planId ?? null,
    ts,
    ts,
  );

  return {
    id,
    projectId: input.projectId,
    sessionId: input.sessionId ?? null,
    title: input.title.trim(),
    description: input.description?.trim() || '',
    status,
    priority,
    filesTouched: input.filesTouched || [],
    verificationOutput: null,
    parentTaskId: input.parentTaskId ?? null,
    dependsOnTaskIds,
    blockedReason: input.blockedReason ?? null,
    planId: input.planId ?? null,
    createdAt: ts,
    updatedAt: ts,
  };
}

export function updateTask(
  taskId: string,
  patch: Partial<
    Pick<
      TaskRecord,
      | 'title'
      | 'description'
      | 'status'
      | 'priority'
      | 'filesTouched'
      | 'verificationOutput'
      | 'parentTaskId'
      | 'dependsOnTaskIds'
      | 'blockedReason'
      | 'planId'
    >
  >,
): TaskRecord {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM tasks WHERE id = ?')
    .get(taskId) as Record<string, unknown> | undefined;
  if (!existing) throw new Error('Task not found');

  const ts = nowIso();
  const nextTitle = patch.title ?? String(existing['title']);
  const nextDesc = patch.description ?? String(existing['description'] ?? '');
  const nextStatus = patch.status ?? (String(existing['status']) as TaskRecord['status']);
  const nextPriority = patch.priority ?? (String(existing['priority']) as TaskRecord['priority']);
  const nextFiles =
    patch.filesTouched ?? safeJsonParse<string[]>(existing['files_touched_json'], []);
  const nextVerif =
    patch.verificationOutput !== undefined
      ? patch.verificationOutput
      : existing['verification_output']
        ? String(existing['verification_output'])
        : null;
  const nextParentId =
    patch.parentTaskId !== undefined
      ? patch.parentTaskId
      : existing['parent_task_id']
        ? String(existing['parent_task_id'])
        : null;
  const nextDeps =
    patch.dependsOnTaskIds !== undefined
      ? Array.from(new Set(patch.dependsOnTaskIds)).slice(0, 20)
      : safeJsonParse<string[]>(existing['depends_on_json'], []);
  const nextBlocked =
    patch.blockedReason !== undefined
      ? patch.blockedReason
      : existing['blocked_reason']
        ? String(existing['blocked_reason'])
        : null;
  const nextPlanId =
    patch.planId !== undefined
      ? patch.planId
      : existing['plan_id']
        ? String(existing['plan_id'])
        : null;

  db.prepare(
    `UPDATE tasks
     SET title = ?, description = ?, status = ?, priority = ?, files_touched_json = ?, verification_output = ?,
         parent_task_id = ?, depends_on_json = ?, blocked_reason = ?, plan_id = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextTitle,
    nextDesc,
    nextStatus,
    nextPriority,
    JSON.stringify(nextFiles),
    nextVerif,
    nextParentId,
    JSON.stringify(nextDeps),
    nextBlocked,
    nextPlanId,
    ts,
    taskId,
  );

  return {
    id: taskId,
    projectId: String(existing['project_id']),
    sessionId: existing['session_id'] ? String(existing['session_id']) : null,
    title: nextTitle,
    description: nextDesc,
    status: nextStatus,
    priority: nextPriority,
    filesTouched: nextFiles,
    verificationOutput: nextVerif,
    parentTaskId: nextParentId,
    dependsOnTaskIds: nextDeps,
    blockedReason: nextBlocked,
    planId: nextPlanId,
    createdAt: String(existing['created_at']),
    updatedAt: ts,
  };
}

function mapAiSessionRow(row: Record<string, unknown>): AiSessionRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    title: String(row['title']),
    provider: String(row['provider']),
    model: String(row['model'] ?? ''),
    status: String(row['status']) as AiSessionRecord['status'],
    summary: String(row['summary'] ?? ''),
    currentTaskId: row['current_task_id'] ? String(row['current_task_id']) : null,
    providerThreadId: row['provider_thread_id'] ? String(row['provider_thread_id']) : null,
    contextTokens: Number(row['context_tokens'] ?? 0),
    contextLimit: Number(row['context_limit'] ?? 32000),
    contextWarning: row['context_warning'] ? String(row['context_warning']) : null,
    pinned: Boolean(row['pinned']),
    archived: Boolean(row['archived']),
    archivedAt: row['archived_at'] ? String(row['archived_at']) : null,
    parentSessionId: row['parent_session_id'] ? String(row['parent_session_id']) : null,
    continuationSummaryId: row['continuation_summary_id']
      ? String(row['continuation_summary_id'])
      : null,
    relatedFiles: safeJsonParse<string[]>(row['related_files_json'], []),
    lastTaskStatus: row['last_task_status']
      ? (String(row['last_task_status']) as TaskRecord['status'])
      : null,
    messageCount: Number(row['message_count'] ?? 0),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function listAiSessions(
  projectId: string,
  opts?: { includeArchived?: boolean; archivedOnly?: boolean; limit?: number; offset?: number },
): AiSessionRecord[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 100));
  const offset = Math.max(0, opts?.offset ?? 0);

  let archiveClause = 'AND s.archived = 0';
  if (opts?.archivedOnly) {
    archiveClause = 'AND s.archived = 1';
  } else if (opts?.includeArchived) {
    archiveClause = '';
  }

  const rows = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM session_messages m WHERE m.session_id = s.id) AS message_count,
              (SELECT t.status FROM tasks t WHERE t.session_id = s.id ORDER BY t.updated_at DESC LIMIT 1) AS last_task_status
       FROM ai_sessions s
       WHERE s.project_id = ? ${archiveClause}
       ORDER BY s.pinned DESC, s.updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(projectId, limit, offset) as Record<string, unknown>[];

  return rows.map(mapAiSessionRow);
}

export function getAiSessionById(sessionId: string): AiSessionRecord | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM session_messages m WHERE m.session_id = s.id) AS message_count,
              (SELECT t.status FROM tasks t WHERE t.session_id = s.id ORDER BY t.updated_at DESC LIMIT 1) AS last_task_status
       FROM ai_sessions s WHERE s.id = ?`,
    )
    .get(sessionId) as Record<string, unknown> | undefined;
  return row ? mapAiSessionRow(row) : null;
}

export function createAiSession(
  projectId: string,
  title: string,
  provider = 'gemini',
  extra?: {
    model?: string;
    pinned?: boolean;
    parentSessionId?: string | null;
    continuationSummaryId?: string | null;
    relatedFiles?: string[];
    summary?: string;
  },
): AiSessionRecord {
  const db = getDb();
  const id = newId('sess');
  const ts = nowIso();
  const cleanTitle = title.trim() || 'New Development Session';
  const model = extra?.model?.trim() || '';
  const pinned = extra?.pinned ? 1 : 0;
  const parentSessionId = extra?.parentSessionId ?? null;
  const continuationSummaryId = extra?.continuationSummaryId ?? null;
  const relatedFiles = Array.from(new Set(extra?.relatedFiles || [])).slice(0, 50);
  const summary = extra?.summary?.trim() || '';

  db.prepare(
    `INSERT INTO ai_sessions
      (id, project_id, title, provider, model, status, summary, current_task_id, provider_thread_id,
       context_tokens, context_limit, context_warning, pinned, archived, archived_at,
       parent_session_id, continuation_summary_id, related_files_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, NULL, NULL, 0, 32000, NULL, ?, 0, NULL, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    projectId,
    cleanTitle,
    provider,
    model,
    summary,
    pinned,
    parentSessionId,
    continuationSummaryId,
    JSON.stringify(relatedFiles),
    ts,
    ts,
  );

  db.prepare('UPDATE projects SET active_session_id = ?, updated_at = ? WHERE id = ?').run(
    id,
    ts,
    projectId,
  );

  return getAiSessionById(id)!;
}

export function updateAiSession(
  sessionId: string,
  patch: Partial<
    Pick<
      AiSessionRecord,
      | 'title'
      | 'status'
      | 'summary'
      | 'provider'
      | 'model'
      | 'currentTaskId'
      | 'providerThreadId'
      | 'contextTokens'
      | 'contextLimit'
      | 'contextWarning'
      | 'pinned'
      | 'archived'
      | 'archivedAt'
      | 'parentSessionId'
      | 'continuationSummaryId'
      | 'relatedFiles'
    >
  >,
): AiSessionRecord {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM ai_sessions WHERE id = ?')
    .get(sessionId) as Record<string, unknown> | undefined;
  if (!existing) throw new Error('Session not found');

  const ts = nowIso();
  const nextTitle = patch.title ?? String(existing['title']);
  const nextStatus = patch.status ?? (String(existing['status']) as AiSessionRecord['status']);
  const nextSummary = patch.summary ?? String(existing['summary'] ?? '');
  const nextProvider = patch.provider ?? String(existing['provider']);
  const nextModel = patch.model ?? String(existing['model'] ?? '');
  const nextTaskId =
    patch.currentTaskId !== undefined
      ? patch.currentTaskId
      : existing['current_task_id']
        ? String(existing['current_task_id'])
        : null;
  const nextThreadId =
    patch.providerThreadId !== undefined
      ? patch.providerThreadId
      : existing['provider_thread_id']
        ? String(existing['provider_thread_id'])
        : null;
  const nextContextTokens =
    patch.contextTokens !== undefined ? patch.contextTokens : Number(existing['context_tokens'] ?? 0);
  const nextContextLimit =
    patch.contextLimit !== undefined ? patch.contextLimit : Number(existing['context_limit'] ?? 32000);
  const nextContextWarning =
    patch.contextWarning !== undefined
      ? patch.contextWarning
      : existing['context_warning']
        ? String(existing['context_warning'])
        : null;
  const nextPinned =
    patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : Number(existing['pinned'] ?? 0);
  const nextArchived =
    patch.archived !== undefined ? (patch.archived ? 1 : 0) : Number(existing['archived'] ?? 0);
  const nextArchivedAt =
    patch.archived !== undefined
      ? patch.archived
        ? patch.archivedAt ?? ts
        : null
      : existing['archived_at']
        ? String(existing['archived_at'])
        : null;
  const nextParentId =
    patch.parentSessionId !== undefined
      ? patch.parentSessionId
      : existing['parent_session_id']
        ? String(existing['parent_session_id'])
        : null;
  const nextSummaryId =
    patch.continuationSummaryId !== undefined
      ? patch.continuationSummaryId
      : existing['continuation_summary_id']
        ? String(existing['continuation_summary_id'])
        : null;
  const nextRelatedFiles =
    patch.relatedFiles !== undefined
      ? Array.from(new Set(patch.relatedFiles)).slice(0, 60)
      : safeJsonParse<string[]>(existing['related_files_json'], []);

  db.prepare(
    `UPDATE ai_sessions
     SET title = ?, status = ?, summary = ?, provider = ?, model = ?, current_task_id = ?,
         provider_thread_id = ?, context_tokens = ?, context_limit = ?, context_warning = ?,
         pinned = ?, archived = ?, archived_at = ?, parent_session_id = ?,
         continuation_summary_id = ?, related_files_json = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextTitle,
    nextStatus,
    nextSummary,
    nextProvider,
    nextModel,
    nextTaskId,
    nextThreadId,
    nextContextTokens,
    nextContextLimit,
    nextContextWarning,
    nextPinned,
    nextArchived,
    nextArchivedAt,
    nextParentId,
    nextSummaryId,
    JSON.stringify(nextRelatedFiles),
    ts,
    sessionId,
  );

  return getAiSessionById(sessionId)!;
}

export function deleteAiSessionRecord(sessionId: string, projectId: string): { deleted: boolean } {
  const db = getDb();
  const existing = getAiSessionById(sessionId);
  if (!existing || existing.projectId !== projectId) {
    throw new Error('Workspace isolation violation: session does not belong to the requested project.');
  }

  // Explicitly preserve tasks, project memory, backups, and accepted code changes.
  // Detach task.session_id and staged_changes.session_id references rather than deleting them.
  db.prepare('UPDATE tasks SET session_id = NULL WHERE session_id = ? AND project_id = ?').run(
    sessionId,
    projectId,
  );
  db.prepare(
    'UPDATE staged_changes SET session_id = NULL WHERE session_id = ? AND project_id = ?',
  ).run(sessionId, projectId);
  db.prepare(
    'UPDATE memory_proposals SET session_id = NULL WHERE session_id = ? AND project_id = ?',
  ).run(sessionId, projectId);
  db.prepare(
    'UPDATE ai_sessions SET parent_session_id = NULL WHERE parent_session_id = ? AND project_id = ?',
  ).run(sessionId, projectId);

  // Clean up FTS rows for this session's messages
  db.prepare('DELETE FROM session_messages_fts WHERE session_id = ? AND project_id = ?').run(
    sessionId,
    projectId,
  );

  // Delete the chat itself (cascades only session_messages & conversation_summaries of this chat)
  db.prepare('DELETE FROM ai_sessions WHERE id = ? AND project_id = ?').run(sessionId, projectId);

  // If this was the project's active_session_id, point to another active session (or null)
  const proj = getProjectById(projectId);
  if (proj && proj.activeSessionId === sessionId) {
    const remaining = listAiSessions(projectId, { includeArchived: false, limit: 1 });
    db.prepare('UPDATE projects SET active_session_id = ?, updated_at = ? WHERE id = ?').run(
      remaining[0]?.id ?? null,
      nowIso(),
      projectId,
    );
  }

  return { deleted: true };
}

export function addSessionMessage(
  sessionId: string,
  role: SessionMessageRecord['role'],
  content: string,
  metadata?: Record<string, unknown> | null,
): SessionMessageRecord {
  const db = getDb();
  const id = newId('msg');
  const ts = nowIso();
  const sessRow = db
    .prepare('SELECT project_id FROM ai_sessions WHERE id = ?')
    .get(sessionId) as Record<string, unknown> | undefined;

  db.prepare(
    `INSERT INTO session_messages (id, session_id, role, content, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, sessionId, role, content, metadata ? JSON.stringify(metadata) : null, ts);

  if (sessRow?.['project_id']) {
    db.prepare(
      `INSERT INTO session_messages_fts (message_id, session_id, project_id, role, content)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(id, sessionId, String(sessRow['project_id']), role, content);
  }

  db.prepare('UPDATE ai_sessions SET updated_at = ? WHERE id = ?').run(ts, sessionId);

  return {
    id,
    sessionId,
    role,
    content,
    metadata: metadata ?? null,
    createdAt: ts,
  };
}

export function listSessionMessages(
  sessionId: string,
  opts?: { limit?: number; offset?: number },
): SessionMessageRecord[] {
  const db = getDb();
  const rows =
    opts?.limit !== undefined
      ? (db
          .prepare(
            'SELECT * FROM session_messages WHERE session_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?',
          )
          .all(
            sessionId,
            Math.max(1, Math.min(500, opts.limit)),
            Math.max(0, opts.offset ?? 0),
          ) as Record<string, unknown>[])
      : (db
          .prepare('SELECT * FROM session_messages WHERE session_id = ? ORDER BY created_at ASC')
          .all(sessionId) as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row['id']),
    sessionId: String(row['session_id']),
    role: String(row['role']) as SessionMessageRecord['role'],
    content: String(row['content']),
    metadata: safeJsonParse<Record<string, unknown> | null>(row['metadata_json'], null),
    createdAt: String(row['created_at']),
  }));
}

export function createApproval(input: {
  projectId: string;
  sessionId?: string | null;
  actionType: ApprovalRecord['actionType'];
  title: string;
  description: string;
  payload: Record<string, unknown>;
  riskLevel: ApprovalRecord['riskLevel'];
}): ApprovalRecord {
  const db = getDb();
  const id = newId('apr');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO approvals (id, project_id, session_id, action_type, title, description, payload_json, risk_level, status, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
  ).run(
    id,
    input.projectId,
    input.sessionId ?? null,
    input.actionType,
    input.title,
    input.description,
    JSON.stringify(input.payload),
    input.riskLevel,
    ts,
  );

  return {
    id,
    projectId: input.projectId,
    sessionId: input.sessionId ?? null,
    actionType: input.actionType,
    title: input.title,
    description: input.description,
    payload: input.payload,
    riskLevel: input.riskLevel,
    status: 'pending',
    createdAt: ts,
    resolvedAt: null,
  };
}

export function listApprovals(projectId?: string): ApprovalRecord[] {
  const db = getDb();
  const rows = projectId
    ? (db
        .prepare('SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC')
        .all(projectId) as Record<string, unknown>[])
    : (db
        .prepare('SELECT * FROM approvals ORDER BY created_at DESC')
        .all() as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    actionType: String(row['action_type']) as ApprovalRecord['actionType'],
    title: String(row['title']),
    description: String(row['description']),
    payload: safeJsonParse<Record<string, unknown>>(row['payload_json'], {}),
    riskLevel: String(row['risk_level']) as ApprovalRecord['riskLevel'],
    status: String(row['status']) as ApprovalRecord['status'],
    createdAt: String(row['created_at']),
    resolvedAt: row['resolved_at'] ? String(row['resolved_at']) : null,
  }));
}

export function getApprovalById(id: string): ApprovalRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM approvals WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    actionType: String(row['action_type']) as ApprovalRecord['actionType'],
    title: String(row['title']),
    description: String(row['description']),
    payload: safeJsonParse<Record<string, unknown>>(row['payload_json'], {}),
    riskLevel: String(row['risk_level']) as ApprovalRecord['riskLevel'],
    status: String(row['status']) as ApprovalRecord['status'],
    createdAt: String(row['created_at']),
    resolvedAt: row['resolved_at'] ? String(row['resolved_at']) : null,
  };
}

export function resolveApprovalStatus(
  id: string,
  status: 'approved' | 'rejected',
): ApprovalRecord {
  const db = getDb();
  const ts = nowIso();
  db.prepare('UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ?').run(status, ts, id);
  return getApprovalById(id)!;
}

function mapTerminalLogRow(row: Record<string, unknown>): TerminalLogRecord {
  const startedAt = String(row['started_at']);
  const finishedAt = row['finished_at'] ? String(row['finished_at']) : null;
  const startMs = Date.parse(startedAt);
  const endMs = finishedAt ? Date.parse(finishedAt) : NaN;
  const dbDuration =
    row['duration_ms'] !== null && row['duration_ms'] !== undefined
      ? Number(row['duration_ms'])
      : null;
  const durationMs =
    dbDuration !== null && Number.isFinite(dbDuration)
      ? dbDuration
      : Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.max(0, endMs - startMs)
        : null;

  const rawClass = String(row['classification'] || 'safe');
  const classification: CommandClassification =
    rawClass === 'high_risk' || rawClass === 'review_required' ? rawClass : 'safe';

  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    terminalSessionId: row['terminal_session_id'] ? String(row['terminal_session_id']) : null,
    cwd: row['cwd'] ? String(row['cwd']) : '',
    pid: row['pid'] !== null && row['pid'] !== undefined ? Number(row['pid']) : null,
    command: String(row['command']),
    shell: String(row['shell']),
    classification,
    status: String(row['status']) as TerminalLogRecord['status'],
    requiresApproval: Boolean(row['requires_approval']),
    exitCode: row['exit_code'] !== null && row['exit_code'] !== undefined ? Number(row['exit_code']) : null,
    stdout: String(row['stdout'] ?? ''),
    stderr: String(row['stderr'] ?? ''),
    stdoutTruncated: Boolean(row['stdout_truncated']),
    stderrTruncated: Boolean(row['stderr_truncated']),
    stdoutTotalBytes: Number(row['stdout_total_bytes'] ?? 0),
    stderrTotalBytes: Number(row['stderr_total_bytes'] ?? 0),
    startedAt,
    finishedAt,
    durationMs,
  };
}

export function listTerminalLogs(
  projectId: string,
  limit = 50,
  terminalSessionId?: string,
): TerminalLogRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, limit));
  const rows = terminalSessionId
    ? (db
        .prepare(
          'SELECT * FROM terminal_logs WHERE project_id = ? AND terminal_session_id = ? ORDER BY started_at DESC LIMIT ?',
        )
        .all(projectId, terminalSessionId, safeLimit) as Record<string, unknown>[])
    : (db
        .prepare('SELECT * FROM terminal_logs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?')
        .all(projectId, safeLimit) as Record<string, unknown>[]);

  return rows.map(mapTerminalLogRow);
}

export function getTerminalLogById(logId: string): TerminalLogRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM terminal_logs WHERE id = ?')
    .get(logId) as Record<string, unknown> | undefined;
  return row ? mapTerminalLogRow(row) : null;
}

export function assertTerminalLogBelongsToProject(
  logId: string,
  projectId: string,
): TerminalLogRecord {
  const log = getTerminalLogById(logId);
  if (!log || log.projectId !== projectId) {
    throw new Error('Workspace isolation violation: terminal log does not belong to the requested project.');
  }
  return log;
}

function mapTerminalSessionRow(row: Record<string, unknown>): TerminalSessionRecord {
  const rawStatus = String(row['status'] || 'ready');
  const status: TerminalSessionStatus =
    rawStatus === 'running' || rawStatus === 'closed' || rawStatus === 'crashed'
      ? rawStatus
      : 'ready';
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    title: String(row['title']),
    shell: String(row['shell']),
    cwd: String(row['cwd']),
    status,
    pid: row['pid'] !== null && row['pid'] !== undefined ? Number(row['pid']) : null,
    activeLogId: row['active_log_id'] ? String(row['active_log_id']) : null,
    lastExitCode:
      row['last_exit_code'] !== null && row['last_exit_code'] !== undefined
        ? Number(row['last_exit_code'])
        : null,
    lastCommand: row['last_command'] ? String(row['last_command']) : null,
    cols: row['cols'] !== null && row['cols'] !== undefined ? Number(row['cols']) : 120,
    rows: row['rows'] !== null && row['rows'] !== undefined ? Number(row['rows']) : 32,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    closedAt: row['closed_at'] ? String(row['closed_at']) : null,
  };
}

export function createTerminalSessionRecord(input: {
  projectId: string;
  title: string;
  shell: string;
  cwd: string;
}): TerminalSessionRecord {
  const db = getDb();
  const id = newId('tsess');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO terminal_sessions
      (id, project_id, title, shell, cwd, status, pid, active_log_id, last_exit_code, last_command, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, ?, 'ready', NULL, NULL, NULL, NULL, ?, ?, NULL)`,
  ).run(id, input.projectId, input.title.trim() || 'Terminal', input.shell, input.cwd, ts, ts);
  return getTerminalSessionById(id)!;
}

export function getTerminalSessionById(sessionId: string): TerminalSessionRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM terminal_sessions WHERE id = ?')
    .get(sessionId) as Record<string, unknown> | undefined;
  return row ? mapTerminalSessionRow(row) : null;
}

export function assertTerminalSessionBelongsToProject(
  sessionId: string,
  projectId: string,
): TerminalSessionRecord {
  const session = getTerminalSessionById(sessionId);
  if (!session || session.projectId !== projectId) {
    throw new Error('Workspace isolation violation: terminal session does not belong to the requested project.');
  }
  return session;
}

export function listTerminalSessions(
  projectId: string,
  opts?: { includeClosed?: boolean; limit?: number },
): TerminalSessionRecord[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
  const rows = opts?.includeClosed
    ? (db
        .prepare('SELECT * FROM terminal_sessions WHERE project_id = ? ORDER BY created_at ASC LIMIT ?')
        .all(projectId, limit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT * FROM terminal_sessions WHERE project_id = ? AND status != 'closed' ORDER BY created_at ASC LIMIT ?`,
        )
        .all(projectId, limit) as Record<string, unknown>[]);
  return rows.map(mapTerminalSessionRow);
}

export function updateTerminalSessionRecord(
  sessionId: string,
  patch: Partial<
    Pick<
      TerminalSessionRecord,
      'title' | 'shell' | 'cwd' | 'status' | 'pid' | 'activeLogId' | 'lastExitCode' | 'lastCommand' | 'cols' | 'rows' | 'closedAt'
    >
  >,
): TerminalSessionRecord {
  const existing = getTerminalSessionById(sessionId);
  if (!existing) throw new Error('Terminal session not found');
  const next: TerminalSessionRecord = {
    ...existing,
    ...patch,
    updatedAt: nowIso(),
  };
  const db = getDb();
  db.prepare(
    `UPDATE terminal_sessions
     SET title = ?, shell = ?, cwd = ?, status = ?, pid = ?, active_log_id = ?,
         last_exit_code = ?, last_command = ?, cols = ?, rows = ?, updated_at = ?, closed_at = ?
     WHERE id = ?`,
  ).run(
    next.title,
    next.shell,
    next.cwd,
    next.status,
    next.pid,
    next.activeLogId,
    next.lastExitCode,
    next.lastCommand,
    next.cols ?? 120,
    next.rows ?? 32,
    next.updatedAt,
    next.closedAt,
    sessionId,
  );
  return next;
}

function mapDebuggingIncidentRow(row: Record<string, unknown>): DebuggingIncidentRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    taskId: row['task_id'] ? String(row['task_id']) : null,
    terminalSessionId: row['terminal_session_id'] ? String(row['terminal_session_id']) : null,
    terminalLogId: row['terminal_log_id'] ? String(row['terminal_log_id']) : null,
    agentRunId: row['agent_run_id'] ? String(row['agent_run_id']) : null,
    commandExecuted: String(row['command_executed']),
    errorCategory: String(row['error_category']) as DetectedErrorCategory,
    errorDetails: safeJsonParse<DetectedErrorItem[]>(row['error_details_json'], []),
    rootCauseAnalysis: String(row['root_cause_analysis'] ?? ''),
    repairPlan: safeJsonParse<string[]>(row['repair_plan_json'], []),
    proposedSolution: String(row['proposed_solution'] ?? ''),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    appliedChanges: safeJsonParse<string[]>(row['applied_changes_json'], []),
    verificationCommand: row['verification_command'] ? String(row['verification_command']) : null,
    verificationResult: row['verification_result'] ? String(row['verification_result']) : null,
    verificationExitCode:
      row['verification_exit_code'] !== null && row['verification_exit_code'] !== undefined
        ? Number(row['verification_exit_code'])
        : null,
    attemptCount: Number(row['attempt_count'] ?? 0),
    maxRetries: Number(row['max_retries'] ?? 2),
    resolutionStatus: String(row['resolution_status']) as DebuggingResolutionStatus,
    memoryEntryId: row['memory_entry_id'] ? String(row['memory_entry_id']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    resolvedAt: row['resolved_at'] ? String(row['resolved_at']) : null,
  };
}

export function createDebuggingIncident(input: {
  projectId: string;
  taskId?: string | null;
  terminalSessionId?: string | null;
  terminalLogId?: string | null;
  agentRunId?: string | null;
  commandExecuted: string;
  errorCategory: DetectedErrorCategory;
  errorDetails: DetectedErrorItem[];
  rootCauseAnalysis?: string;
  repairPlan?: string[];
  proposedSolution?: string;
  verificationCommand?: string | null;
  maxRetries?: number;
  resolutionStatus?: DebuggingResolutionStatus;
}): DebuggingIncidentRecord {
  const db = getDb();
  const id = newId('dbg');
  const ts = nowIso();
  const maxRetries = Math.max(1, Math.min(5, Math.round(input.maxRetries ?? 2)));
  const status: DebuggingResolutionStatus = input.resolutionStatus || 'unresolved';

  db.prepare(
    `INSERT INTO debugging_incidents
      (id, project_id, task_id, terminal_session_id, terminal_log_id, agent_run_id,
       command_executed, error_category, error_details_json, root_cause_analysis,
       repair_plan_json, proposed_solution, staged_change_ids_json, applied_changes_json,
       verification_command, verification_result, verification_exit_code,
       attempt_count, max_retries, resolution_status, memory_entry_id, created_at, updated_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, NULL, NULL, 0, ?, ?, NULL, ?, ?, NULL)`,
  ).run(
    id,
    input.projectId,
    input.taskId ?? null,
    input.terminalSessionId ?? null,
    input.terminalLogId ?? null,
    input.agentRunId ?? null,
    input.commandExecuted.slice(0, 1000),
    input.errorCategory,
    JSON.stringify(input.errorDetails || []),
    (input.rootCauseAnalysis || '').slice(0, 8000),
    JSON.stringify(input.repairPlan || []),
    (input.proposedSolution || '').slice(0, 8000),
    input.verificationCommand ?? null,
    maxRetries,
    status,
    ts,
    ts,
  );
  return getDebuggingIncidentById(id)!;
}

export function getDebuggingIncidentById(incidentId: string): DebuggingIncidentRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM debugging_incidents WHERE id = ?')
    .get(incidentId) as Record<string, unknown> | undefined;
  return row ? mapDebuggingIncidentRow(row) : null;
}

export function assertDebuggingIncidentBelongsToProject(
  incidentId: string,
  projectId: string,
): DebuggingIncidentRecord {
  const incident = getDebuggingIncidentById(incidentId);
  if (!incident || incident.projectId !== projectId) {
    throw new Error('Workspace isolation violation: debugging incident does not belong to the requested project.');
  }
  return incident;
}

export function updateDebuggingIncident(
  incidentId: string,
  patch: Partial<
    Pick<
      DebuggingIncidentRecord,
      | 'taskId'
      | 'agentRunId'
      | 'errorCategory'
      | 'errorDetails'
      | 'rootCauseAnalysis'
      | 'repairPlan'
      | 'proposedSolution'
      | 'stagedChangeIds'
      | 'appliedChanges'
      | 'verificationCommand'
      | 'verificationResult'
      | 'verificationExitCode'
      | 'attemptCount'
      | 'maxRetries'
      | 'resolutionStatus'
      | 'memoryEntryId'
      | 'resolvedAt'
    >
  >,
): DebuggingIncidentRecord {
  const existing = getDebuggingIncidentById(incidentId);
  if (!existing) throw new Error('Debugging incident not found');
  const next: DebuggingIncidentRecord = {
    ...existing,
    ...patch,
    updatedAt: nowIso(),
  };
  const db = getDb();
  db.prepare(
    `UPDATE debugging_incidents
     SET task_id = ?, agent_run_id = ?, error_category = ?, error_details_json = ?,
         root_cause_analysis = ?, repair_plan_json = ?, proposed_solution = ?,
         staged_change_ids_json = ?, applied_changes_json = ?, verification_command = ?,
         verification_result = ?, verification_exit_code = ?, attempt_count = ?,
         max_retries = ?, resolution_status = ?, memory_entry_id = ?, updated_at = ?, resolved_at = ?
     WHERE id = ?`,
  ).run(
    next.taskId,
    next.agentRunId,
    next.errorCategory,
    JSON.stringify(next.errorDetails),
    next.rootCauseAnalysis,
    JSON.stringify(next.repairPlan),
    next.proposedSolution,
    JSON.stringify(next.stagedChangeIds),
    JSON.stringify(next.appliedChanges),
    next.verificationCommand,
    next.verificationResult,
    next.verificationExitCode,
    next.attemptCount,
    next.maxRetries,
    next.resolutionStatus,
    next.memoryEntryId,
    next.updatedAt,
    next.resolvedAt,
    incidentId,
  );
  return next;
}

export function listDebuggingIncidents(
  projectId: string,
  opts?: {
    search?: string;
    status?: DebuggingResolutionStatus | 'all';
    category?: DetectedErrorCategory | 'all';
    taskId?: string;
    limit?: number;
  },
): DebuggingIncidentRecord[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
  const clauses: string[] = ['project_id = ?'];
  const params: Array<string | number> = [projectId];

  if (opts?.status && opts.status !== 'all') {
    clauses.push('resolution_status = ?');
    params.push(opts.status);
  }
  if (opts?.category && opts.category !== 'all') {
    clauses.push('error_category = ?');
    params.push(opts.category);
  }
  if (opts?.taskId) {
    clauses.push('task_id = ?');
    params.push(opts.taskId);
  }
  if (opts?.search && opts.search.trim()) {
    const q = `%${opts.search.trim().toLowerCase()}%`;
    clauses.push(
      '(LOWER(command_executed) LIKE ? OR LOWER(error_category) LIKE ? OR LOWER(error_details_json) LIKE ? OR LOWER(root_cause_analysis) LIKE ? OR LOWER(proposed_solution) LIKE ?)',
    );
    params.push(q, q, q, q, q);
  }

  params.push(limit);
  const rows = db
    .prepare(
      `SELECT * FROM debugging_incidents WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(...params) as Record<string, unknown>[];
  return rows.map(mapDebuggingIncidentRow);
}

/**
 * Recovers interrupted state after an unexpected application crash or forced termination:
 * - Marks any orphaned 'running' terminal commands as 'failed' with a clear recovery note.
 * - Marks any orphaned 'running' terminal sessions as 'crashed' (clear PID/activeLogId).
 * - Marks any orphaned 'in_progress' or 'verifying' tasks as 'interrupted' so the user can safely resume.
 */
export function recoverInterruptedStateOnStartup(): {
  recoveredCommands: number;
  recoveredSessions: number;
  recoveredTasks: number;
  recoveredRuns: number;
  recoveredWorkflows: number;
  recoveredAutomationRuns: number;
} {
  const db = getDb();
  const ts = nowIso();

  const runningCmds = db
    .prepare(`SELECT id, project_id, stderr FROM terminal_logs WHERE status = 'running'`)
    .all() as Array<Record<string, unknown>>;

  for (const row of runningCmds) {
    const prevStderr = String(row['stderr'] ?? '');
    const note = prevStderr
      ? `${prevStderr}\n[Recovered on startup: process interrupted by previous app shutdown/crash]`
      : '[Recovered on startup: process interrupted by previous app shutdown/crash]';
    db.prepare(
      `UPDATE terminal_logs SET status = 'failed', exit_code = -1, pid = NULL, stderr = ?, finished_at = ? WHERE id = ?`,
    ).run(note, ts, String(row['id']));
  }

  const runningSessions = db
    .prepare(`SELECT id FROM terminal_sessions WHERE status = 'running'`)
    .all() as Array<Record<string, unknown>>;

  for (const row of runningSessions) {
    db.prepare(
      `UPDATE terminal_sessions SET status = 'crashed', pid = NULL, active_log_id = NULL, last_exit_code = -1, updated_at = ? WHERE id = ?`,
    ).run(ts, String(row['id']));
  }

  db.prepare(
    `UPDATE debugging_incidents SET resolution_status = 'unresolved', updated_at = ? WHERE resolution_status = 'analyzing'`,
  ).run(ts);

  const runningTasks = db
    .prepare(
      `SELECT id, project_id, title FROM tasks
       WHERE status IN ('queued', 'analyzing', 'running', 'in_progress', 'applying_changes', 'verifying')`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const row of runningTasks) {
    db.prepare(`UPDATE tasks SET status = 'interrupted', updated_at = ? WHERE id = ?`).run(
      ts,
      String(row['id']),
    );
  }

  const orphanedRuns = db
    .prepare(
      `SELECT id, project_id FROM agent_runs
       WHERE state IN ('queued', 'analyzing', 'running', 'applying_changes', 'verifying')`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const row of orphanedRuns) {
    db.prepare(
      `UPDATE agent_runs
       SET state = 'failed',
           error_code = COALESCE(error_code, 'CONNECTION_INTERRUPTED'),
           error_message = COALESCE(error_message, 'Application restarted while this multi-step AI run was in progress. Review workspace state and retry.'),
           updated_at = ?,
           finished_at = COALESCE(finished_at, ?)
       WHERE id = ?`,
    ).run(ts, ts, String(row['id']));
  }

  const orphanedWorkflows = db
    .prepare(`SELECT id FROM multi_agent_workflows WHERE status = 'running'`)
    .all() as Array<Record<string, unknown>>;
  for (const row of orphanedWorkflows) {
    db.prepare(
      `UPDATE multi_agent_workflows SET status = 'interrupted', updated_at = ? WHERE id = ?`,
    ).run(ts, String(row['id']));
    db.prepare(
      `UPDATE multi_agent_steps SET status = 'interrupted', finished_at = COALESCE(finished_at, ?) WHERE workflow_id = ? AND status = 'in_progress'`,
    ).run(ts, String(row['id']));
  }

  const orphanedAutomationRuns = db
    .prepare(`SELECT id, steps_json FROM automation_workflow_runs WHERE status = 'running'`)
    .all() as Array<Record<string, unknown>>;
  for (const row of orphanedAutomationRuns) {
    const parsedSteps = safeJsonParse<AutomationStepRunRecord[]>(row['steps_json'], []).map((step) =>
      step.status === 'in_progress'
        ? { ...step, status: 'interrupted' as const, finishedAt: step.finishedAt || ts }
        : step,
    );
    db.prepare(
      `UPDATE automation_workflow_runs SET status = 'interrupted', steps_json = ?, updated_at = ? WHERE id = ?`,
    ).run(JSON.stringify(parsedSteps), ts, String(row['id']));
  }

  if (
    runningCmds.length > 0 ||
    runningSessions.length > 0 ||
    runningTasks.length > 0 ||
    orphanedRuns.length > 0 ||
    orphanedWorkflows.length > 0 ||
    orphanedAutomationRuns.length > 0
  ) {
    logActivity(
      null,
      'recovery',
      `Startup crash recovery marked ${runningTasks.length} interrupted task(s), ${orphanedRuns.length} interrupted AI run(s), ${orphanedWorkflows.length} interrupted multi-agent workflow(s), ${orphanedAutomationRuns.length} interrupted automation run(s), ${runningSessions.length} crashed terminal session(s), and ${runningCmds.length} orphaned command(s) for safe resumption.`,
      'warning',
    );
  }

  return {
    recoveredCommands: runningCmds.length,
    recoveredSessions: runningSessions.length,
    recoveredTasks: runningTasks.length,
    recoveredRuns: orphanedRuns.length,
    recoveredWorkflows: orphanedWorkflows.length,
    recoveredAutomationRuns: orphanedAutomationRuns.length,
  };
}

export function listBackups(projectId: string): BackupRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM backups WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    label: String(row['label']),
    triggerType: String(row['trigger_type']) as BackupRecord['triggerType'],
    fileCount: Number(row['file_count'] ?? 0),
    summary: String(row['summary'] ?? ''),
    createdAt: String(row['created_at']),
  }));
}

export function getProjectSettings(projectId: string): ProjectSettingsRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM project_settings WHERE project_id = ?')
    .get(projectId) as Record<string, unknown> | undefined;

  if (!row) {
    const ts = nowIso();
    return {
      projectId,
      excludedPatterns: [],
      autoSyncVSCode: true,
      reviewChangesBeforeApply: false,
      defaultProvider: 'gemini',
      defaultShell: process.platform === 'win32' ? 'powershell.exe' : 'bash',
      maxIndexFiles: 12000,
      terminalApprovalPolicy: 'standard',
      updatedAt: ts,
    };
  }

  const rawPolicy = String(row['terminal_approval_policy'] || 'standard');
  const terminalApprovalPolicy: TerminalApprovalPolicy =
    rawPolicy === 'auto_safe' || rawPolicy === 'strict_review_all' ? rawPolicy : 'standard';

  return {
    projectId: String(row['project_id']),
    excludedPatterns: safeJsonParse<string[]>(row['excluded_patterns_json'], []),
    autoSyncVSCode: Boolean(row['auto_sync_vscode']),
    reviewChangesBeforeApply: Boolean(row['review_changes_before_apply']),
    defaultProvider:
      row['default_provider'] === 'openai_codex' || row['default_provider'] === 'openai_api'
        ? (row['default_provider'] as AiProviderId)
        : 'gemini',
    defaultShell:
      String(row['default_shell'] || (process.platform === 'win32' ? 'powershell.exe' : 'bash')),
    maxIndexFiles: Number(row['max_index_files'] || 12000),
    terminalApprovalPolicy,
    updatedAt: String(row['updated_at']),
  };
}

export function updateProjectSettings(
  projectId: string,
  patch: Partial<Omit<ProjectSettingsRecord, 'projectId' | 'updatedAt'>>,
): ProjectSettingsRecord {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const current = getProjectSettings(projectId);
  const nextPolicy: TerminalApprovalPolicy =
    patch.terminalApprovalPolicy === 'auto_safe' ||
    patch.terminalApprovalPolicy === 'standard' ||
    patch.terminalApprovalPolicy === 'strict_review_all'
      ? patch.terminalApprovalPolicy
      : current.terminalApprovalPolicy || 'standard';

  const next: ProjectSettingsRecord = {
    projectId,
    excludedPatterns: Array.isArray(patch.excludedPatterns)
      ? patch.excludedPatterns.map((p) => String(p).trim()).filter(Boolean).slice(0, 100)
      : current.excludedPatterns,
    autoSyncVSCode:
      patch.autoSyncVSCode !== undefined ? Boolean(patch.autoSyncVSCode) : current.autoSyncVSCode,
    reviewChangesBeforeApply:
      patch.reviewChangesBeforeApply !== undefined
        ? Boolean(patch.reviewChangesBeforeApply)
        : current.reviewChangesBeforeApply,
    defaultProvider:
      patch.defaultProvider === 'openai_codex' ||
      patch.defaultProvider === 'openai_api' ||
      patch.defaultProvider === 'gemini'
        ? patch.defaultProvider
        : current.defaultProvider,
    defaultShell:
      typeof patch.defaultShell === 'string' && patch.defaultShell.trim()
        ? patch.defaultShell.trim()
        : current.defaultShell,
    maxIndexFiles:
      typeof patch.maxIndexFiles === 'number' && Number.isFinite(patch.maxIndexFiles)
        ? Math.max(500, Math.min(50000, Math.round(patch.maxIndexFiles)))
        : current.maxIndexFiles,
    terminalApprovalPolicy: nextPolicy,
    updatedAt: nowIso(),
  };

  const db = getDb();
  db.prepare(
    `INSERT INTO project_settings
      (project_id, excluded_patterns_json, auto_sync_vscode, review_changes_before_apply, default_provider, default_shell, max_index_files, terminal_approval_policy, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
      excluded_patterns_json = excluded.excluded_patterns_json,
      auto_sync_vscode = excluded.auto_sync_vscode,
      review_changes_before_apply = excluded.review_changes_before_apply,
      default_provider = excluded.default_provider,
      default_shell = excluded.default_shell,
      max_index_files = excluded.max_index_files,
      terminal_approval_policy = excluded.terminal_approval_policy,
      updated_at = excluded.updated_at`,
  ).run(
    next.projectId,
    JSON.stringify(next.excludedPatterns),
    next.autoSyncVSCode ? 1 : 0,
    next.reviewChangesBeforeApply ? 1 : 0,
    next.defaultProvider,
    next.defaultShell,
    next.maxIndexFiles,
    nextPolicy,
    next.updatedAt,
  );

  return next;
}

export function recordFileChangeHistory(input: {
  projectId: string;
  path: string;
  eventType: FileChangeHistoryRecord['eventType'];
  source: FileChangeHistoryRecord['source'];
  previousPath?: string | null;
  contentHash?: string | null;
  sizeBytes?: number | null;
}): FileChangeHistoryRecord {
  const db = getDb();
  const id = newId('fchg');
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO file_change_history
      (id, project_id, path, event_type, source, previous_path, content_hash, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.path,
    input.eventType,
    input.source,
    input.previousPath ?? null,
    input.contentHash ?? null,
    input.sizeBytes ?? null,
    createdAt,
  );

  return {
    id,
    projectId: input.projectId,
    path: input.path,
    eventType: input.eventType,
    source: input.source,
    previousPath: input.previousPath ?? null,
    contentHash: input.contentHash ?? null,
    sizeBytes: input.sizeBytes ?? null,
    createdAt,
  };
}

export function listFileChangeHistory(
  projectId: string,
  opts?: { path?: string; limit?: number },
): FileChangeHistoryRecord[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(opts?.limit ?? 50, 200));
  const rows = opts?.path
    ? (db
        .prepare(
          `SELECT * FROM file_change_history WHERE project_id = ? AND path = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, opts.path, limit) as Record<string, unknown>[])
    : (db
        .prepare(
          `SELECT * FROM file_change_history WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, limit) as Record<string, unknown>[]);

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    path: String(row['path']),
    eventType: String(row['event_type']) as FileChangeHistoryRecord['eventType'],
    source: String(row['source']) as FileChangeHistoryRecord['source'],
    previousPath: row['previous_path'] ? String(row['previous_path']) : null,
    contentHash: row['content_hash'] ? String(row['content_hash']) : null,
    sizeBytes:
      row['size_bytes'] !== null && row['size_bytes'] !== undefined
        ? Number(row['size_bytes'])
        : null,
    createdAt: String(row['created_at']),
  }));
}

export function createStagedChange(input: {
  projectId: string;
  sessionId?: string | null;
  runId?: string | null;
  action: 'write' | 'delete';
  path: string;
  proposedContent?: string | null;
  baseHash?: string | null;
  reason: string;
  diff: StagedChangeRecord['diff'];
}): StagedChangeRecord {
  const db = getDb();
  const id = newId('stg');
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO staged_changes
      (id, project_id, session_id, run_id, action, path, proposed_content, base_hash, reason, status, diff_json, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)`,
  ).run(
    id,
    input.projectId,
    input.sessionId ?? null,
    input.runId ?? null,
    input.action,
    input.path,
    input.proposedContent ?? null,
    input.baseHash ?? null,
    input.reason,
    JSON.stringify(input.diff || []),
    createdAt,
  );

  return {
    id,
    projectId: input.projectId,
    sessionId: input.sessionId ?? null,
    runId: input.runId ?? null,
    action: input.action,
    path: input.path,
    proposedContent: input.proposedContent ?? null,
    baseHash: input.baseHash ?? null,
    reason: input.reason,
    status: 'pending',
    diff: input.diff || [],
    createdAt,
    resolvedAt: null,
  };
}

function mapStagedChangeRow(row: Record<string, unknown>): StagedChangeRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    runId: row['run_id'] ? String(row['run_id']) : null,
    action: row['action'] === 'delete' ? 'delete' : 'write',
    path: String(row['path']),
    proposedContent:
      row['proposed_content'] !== null && row['proposed_content'] !== undefined
        ? String(row['proposed_content'])
        : null,
    baseHash: row['base_hash'] ? String(row['base_hash']) : null,
    reason: String(row['reason'] ?? ''),
    status: String(row['status']) as StagedChangeRecord['status'],
    diff: safeJsonParse<StagedChangeRecord['diff']>(row['diff_json'], []),
    createdAt: String(row['created_at']),
    resolvedAt: row['resolved_at'] ? String(row['resolved_at']) : null,
  };
}

export function listStagedChanges(
  projectId: string,
  status?: 'pending' | 'accepted' | 'rejected',
): StagedChangeRecord[] {
  const db = getDb();
  const rows = status
    ? (db
        .prepare(
          `SELECT * FROM staged_changes WHERE project_id = ? AND status = ? ORDER BY created_at DESC`,
        )
        .all(projectId, status) as Record<string, unknown>[])
    : (db
        .prepare(`SELECT * FROM staged_changes WHERE project_id = ? ORDER BY created_at DESC LIMIT 60`)
        .all(projectId) as Record<string, unknown>[]);
  return rows.map(mapStagedChangeRow);
}

export function getStagedChangeById(changeId: string): StagedChangeRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM staged_changes WHERE id = ?')
    .get(changeId) as Record<string, unknown> | undefined;
  return row ? mapStagedChangeRow(row) : null;
}

export function resolveStagedChangeStatus(
  changeId: string,
  status: 'accepted' | 'rejected',
): StagedChangeRecord {
  const db = getDb();
  const resolvedAt = nowIso();
  db.prepare('UPDATE staged_changes SET status = ?, resolved_at = ? WHERE id = ?').run(
    status,
    resolvedAt,
    changeId,
  );
  return getStagedChangeById(changeId)!;
}

export function findProjectByRootPath(targetPath: string): ProjectRecord | null {
  const normalizedTarget = path.resolve(targetPath);
  const targetComparable =
    process.platform === 'win32' ? normalizedTarget.toLowerCase() : normalizedTarget;
  for (const project of listProjects()) {
    const pResolved = path.resolve(project.rootPath);
    const pComparable = process.platform === 'win32' ? pResolved.toLowerCase() : pResolved;
    if (pComparable === targetComparable) {
      return project;
    }
  }
  return null;
}

export function assertSessionBelongsToProject(sessionId: string, projectId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT project_id FROM ai_sessions WHERE id = ?')
    .get(sessionId) as Record<string, unknown> | undefined;
  if (!row || String(row['project_id']) !== projectId) {
    throw new Error('Workspace isolation violation: session does not belong to the requested project.');
  }
}

export function assertTaskBelongsToProject(taskId: string, projectId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT project_id FROM tasks WHERE id = ?')
    .get(taskId) as Record<string, unknown> | undefined;
  if (!row || String(row['project_id']) !== projectId) {
    throw new Error('Workspace isolation violation: task does not belong to the requested project.');
  }
}

export function assertBackupBelongsToProject(backupId: string, projectId: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT project_id FROM backups WHERE id = ?')
    .get(backupId) as Record<string, unknown> | undefined;
  if (!row || String(row['project_id']) !== projectId) {
    throw new Error('Workspace isolation violation: backup does not belong to the requested project.');
  }
}

export function assertStagedChangeBelongsToProject(changeId: string, projectId: string): StagedChangeRecord {
  const change = getStagedChangeById(changeId);
  if (!change || change.projectId !== projectId) {
    throw new Error('Workspace isolation violation: staged change does not belong to the requested project.');
  }
  return change;
}

function mapAgentRunRow(row: Record<string, unknown>): AgentRunRecord {
  const rawProvider = String(row['provider']);
  const provider: AiProviderId =
    rawProvider === 'openai_codex' || rawProvider === 'openai_api' ? rawProvider : 'gemini';
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: String(row['session_id']),
    provider,
    model: String(row['model'] ?? ''),
    prompt: String(row['prompt'] ?? ''),
    state: String(row['state']) as AgentRunState,
    planSteps: safeJsonParse<string[]>(row['plan_steps_json'], []),
    contextTokens: Number(row['context_tokens'] ?? 0),
    contextLimit: Number(row['context_limit'] ?? 32000),
    contextTrimmed: Boolean(row['context_trimmed']),
    contextWarning: row['context_warning'] ? String(row['context_warning']) : null,
    usage: safeJsonParse<ProviderUsageMetadata | null>(row['usage_json'], null),
    errorCode: row['error_code'] ? (String(row['error_code']) as ProviderErrorCode) : null,
    errorMessage: row['error_message'] ? String(row['error_message']) : null,
    recoverySteps: safeJsonParse<string[]>(row['recovery_steps_json'], []),
    stagedCount: Number(row['staged_count'] ?? 0),
    appliedCount: Number(row['applied_count'] ?? 0),
    verified: Boolean(row['verified']),
    startedAt: String(row['started_at']),
    updatedAt: String(row['updated_at']),
    finishedAt: row['finished_at'] ? String(row['finished_at']) : null,
  };
}

export function createAgentRun(input: {
  id?: string;
  projectId: string;
  sessionId: string;
  provider: AiProviderId;
  model: string;
  prompt: string;
  state?: AgentRunState;
  contextTokens?: number;
  contextLimit?: number;
}): AgentRunRecord {
  const db = getDb();
  const id = input.id || newId('run');
  const ts = nowIso();
  const state: AgentRunState = input.state || 'queued';
  db.prepare(
    `INSERT INTO agent_runs
      (id, project_id, session_id, provider, model, prompt, state, plan_steps_json, context_tokens, context_limit,
       context_trimmed, context_warning, usage_json, error_code, error_message, recovery_steps_json,
       staged_count, applied_count, verified, started_at, updated_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 0, NULL, NULL, NULL, NULL, '[]', 0, 0, 0, ?, ?, NULL)`,
  ).run(
    id,
    input.projectId,
    input.sessionId,
    input.provider,
    input.model,
    input.prompt.slice(0, 12000),
    state,
    input.contextTokens ?? 0,
    input.contextLimit ?? 32000,
    ts,
    ts,
  );
  return getAgentRunById(id)!;
}

export function getAgentRunById(runId: string): AgentRunRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM agent_runs WHERE id = ?')
    .get(runId) as Record<string, unknown> | undefined;
  return row ? mapAgentRunRow(row) : null;
}

export function assertAgentRunBelongsToProject(runId: string, projectId: string): AgentRunRecord {
  const run = getAgentRunById(runId);
  if (!run || run.projectId !== projectId) {
    throw new Error('Workspace isolation violation: AI run does not belong to the requested project.');
  }
  return run;
}

export function updateAgentRun(
  runId: string,
  patch: Partial<
    Pick<
      AgentRunRecord,
      | 'state'
      | 'model'
      | 'planSteps'
      | 'contextTokens'
      | 'contextLimit'
      | 'contextTrimmed'
      | 'contextWarning'
      | 'usage'
      | 'errorCode'
      | 'errorMessage'
      | 'recoverySteps'
      | 'stagedCount'
      | 'appliedCount'
      | 'verified'
      | 'finishedAt'
    >
  >,
): AgentRunRecord {
  const existing = getAgentRunById(runId);
  if (!existing) throw new Error('Agent run not found');
  const next: AgentRunRecord = {
    ...existing,
    ...patch,
    updatedAt: nowIso(),
  };
  const db = getDb();
  db.prepare(
    `UPDATE agent_runs
     SET state = ?, model = ?, plan_steps_json = ?, context_tokens = ?, context_limit = ?,
         context_trimmed = ?, context_warning = ?, usage_json = ?, error_code = ?, error_message = ?,
         recovery_steps_json = ?, staged_count = ?, applied_count = ?, verified = ?,
         updated_at = ?, finished_at = ?
     WHERE id = ?`,
  ).run(
    next.state,
    next.model,
    JSON.stringify(next.planSteps),
    next.contextTokens,
    next.contextLimit,
    next.contextTrimmed ? 1 : 0,
    next.contextWarning,
    next.usage ? JSON.stringify(next.usage) : null,
    next.errorCode,
    next.errorMessage,
    JSON.stringify(next.recoverySteps),
    next.stagedCount,
    next.appliedCount,
    next.verified ? 1 : 0,
    next.updatedAt,
    next.finishedAt,
    runId,
  );
  return next;
}

export function listAgentRuns(projectId: string, limit = 25): AgentRunRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = db
    .prepare('SELECT * FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Record<string, unknown>[];
  return rows.map(mapAgentRunRow);
}

// --- Phase 8: GitHub Issue Solver Runs, PR Drafts & Webhooks ---

function mapGitHubIssueRunRow(row: Record<string, unknown>): GitHubIssueRunRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    ownerRepo: String(row['owner_repo']),
    issueNumber: Number(row['issue_number']),
    issueTitle: String(row['issue_title']),
    issueUrl: String(row['issue_url'] ?? ''),
    taskId: row['task_id'] ? String(row['task_id']) : null,
    status: String(row['status']) as GitHubIssueRunRecord['status'],
    analysis: String(row['analysis'] ?? ''),
    plan: safeJsonParse<string[]>(row['plan_json'], []),
    affectedFiles: safeJsonParse<string[]>(row['affected_files_json'], []),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    verificationCommand: row['verification_command'] ? String(row['verification_command']) : null,
    verificationPassed: Number(row['verification_passed'] ?? 0) === 1,
    verificationOutput: row['verification_output'] ? String(row['verification_output']) : null,
    prNumber: row['pr_number'] !== null && row['pr_number'] !== undefined ? Number(row['pr_number']) : null,
    prUrl: row['pr_url'] ? String(row['pr_url']) : null,
    memoryEntryId: row['memory_entry_id'] ? String(row['memory_entry_id']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function createGitHubIssueRun(input: {
  projectId: string;
  ownerRepo: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl?: string;
  taskId?: string | null;
  status?: GitHubIssueRunRecord['status'];
  analysis?: string;
  plan?: string[];
  affectedFiles?: string[];
  stagedChangeIds?: string[];
  verificationCommand?: string | null;
}): GitHubIssueRunRecord {
  const db = getDb();
  const id = newId('ghiss');
  const ts = nowIso();
  db.prepare(
    `INSERT INTO github_issue_runs
      (id, project_id, owner_repo, issue_number, issue_title, issue_url, task_id, status, analysis, plan_json, affected_files_json, staged_change_ids_json, verification_command, verification_passed, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.ownerRepo,
    input.issueNumber,
    input.issueTitle,
    input.issueUrl || '',
    input.taskId ?? null,
    input.status ?? 'analyzing',
    input.analysis || '',
    JSON.stringify(input.plan || []),
    JSON.stringify(input.affectedFiles || []),
    JSON.stringify(input.stagedChangeIds || []),
    input.verificationCommand ?? null,
    ts,
    ts,
  );
  return getGitHubIssueRunById(id)!;
}

export function getGitHubIssueRunById(runId: string): GitHubIssueRunRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM github_issue_runs WHERE id = ?')
    .get(runId) as Record<string, unknown> | undefined;
  return row ? mapGitHubIssueRunRow(row) : null;
}

export function assertGitHubIssueRunBelongsToProject(
  runId: string,
  projectId: string,
): GitHubIssueRunRecord {
  const run = getGitHubIssueRunById(runId);
  if (!run) throw new Error('GitHub issue workflow run not found.');
  if (run.projectId !== projectId) {
    throw new Error('Workspace isolation violation: GitHub issue workflow belongs to another project.');
  }
  return run;
}

export function updateGitHubIssueRun(
  runId: string,
  patch: Partial<
    Pick<
      GitHubIssueRunRecord,
      | 'status'
      | 'analysis'
      | 'plan'
      | 'affectedFiles'
      | 'stagedChangeIds'
      | 'verificationCommand'
      | 'verificationPassed'
      | 'verificationOutput'
      | 'prNumber'
      | 'prUrl'
      | 'memoryEntryId'
      | 'taskId'
    >
  >,
): GitHubIssueRunRecord {
  const existing = getGitHubIssueRunById(runId);
  if (!existing) throw new Error('GitHub issue workflow run not found.');
  const ts = nowIso();
  const next: GitHubIssueRunRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE github_issue_runs
       SET task_id = ?, status = ?, analysis = ?, plan_json = ?, affected_files_json = ?,
           staged_change_ids_json = ?, verification_command = ?, verification_passed = ?,
           verification_output = ?, pr_number = ?, pr_url = ?, memory_entry_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      next.taskId,
      next.status,
      next.analysis,
      JSON.stringify(next.plan),
      JSON.stringify(next.affectedFiles),
      JSON.stringify(next.stagedChangeIds),
      next.verificationCommand,
      next.verificationPassed ? 1 : 0,
      next.verificationOutput,
      next.prNumber,
      next.prUrl,
      next.memoryEntryId,
      ts,
      runId,
    );
  return next;
}

export function listGitHubIssueRuns(projectId: string, limit = 30): GitHubIssueRunRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM github_issue_runs WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Record<string, unknown>[];
  return rows.map(mapGitHubIssueRunRow);
}

function mapGitHubPrDraftRow(row: Record<string, unknown>): GitHubPrDraftRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    ownerRepo: String(row['owner_repo']),
    headBranch: String(row['head_branch']),
    baseBranch: String(row['base_branch']),
    title: String(row['title']),
    description: String(row['description'] ?? ''),
    changedFiles: safeJsonParse<string[]>(row['changed_files_json'], []),
    verificationSummary: String(row['verification_summary'] ?? ''),
    risks: safeJsonParse<string[]>(row['risks_json'], []),
    linkedIssues: safeJsonParse<number[]>(row['linked_issues_json'], []),
    status: String(row['status']) as GitHubPrDraftRecord['status'],
    prNumber: row['pr_number'] !== null && row['pr_number'] !== undefined ? Number(row['pr_number']) : null,
    prUrl: row['pr_url'] ? String(row['pr_url']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function createGitHubPrDraft(input: {
  projectId: string;
  ownerRepo: string;
  headBranch: string;
  baseBranch: string;
  title: string;
  description: string;
  changedFiles?: string[];
  verificationSummary?: string;
  risks?: string[];
  linkedIssues?: number[];
}): GitHubPrDraftRecord {
  const id = newId('ghprd');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO github_pr_drafts
        (id, project_id, owner_repo, head_branch, base_branch, title, description, changed_files_json, verification_summary, risks_json, linked_issues_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.ownerRepo,
      input.headBranch,
      input.baseBranch,
      input.title,
      input.description,
      JSON.stringify(input.changedFiles || []),
      input.verificationSummary || '',
      JSON.stringify(input.risks || []),
      JSON.stringify(input.linkedIssues || []),
      ts,
      ts,
    );
  return getGitHubPrDraftById(id)!;
}

export function getGitHubPrDraftById(draftId: string): GitHubPrDraftRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM github_pr_drafts WHERE id = ?')
    .get(draftId) as Record<string, unknown> | undefined;
  return row ? mapGitHubPrDraftRow(row) : null;
}

export function assertGitHubPrDraftBelongsToProject(
  draftId: string,
  projectId: string,
): GitHubPrDraftRecord {
  const draft = getGitHubPrDraftById(draftId);
  if (!draft) throw new Error('PR draft not found.');
  if (draft.projectId !== projectId) {
    throw new Error('Workspace isolation violation: PR draft belongs to another project.');
  }
  return draft;
}

export function updateGitHubPrDraft(
  draftId: string,
  patch: Partial<
    Pick<
      GitHubPrDraftRecord,
      'title' | 'description' | 'baseBranch' | 'status' | 'prNumber' | 'prUrl'
    >
  >,
): GitHubPrDraftRecord {
  const existing = getGitHubPrDraftById(draftId);
  if (!existing) throw new Error('PR draft not found.');
  const ts = nowIso();
  const next: GitHubPrDraftRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE github_pr_drafts
       SET title = ?, description = ?, base_branch = ?, status = ?, pr_number = ?, pr_url = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      next.title,
      next.description,
      next.baseBranch,
      next.status,
      next.prNumber,
      next.prUrl,
      ts,
      draftId,
    );
  return next;
}

export function listGitHubPrDrafts(projectId: string, limit = 25): GitHubPrDraftRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM github_pr_drafts WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Record<string, unknown>[];
  return rows.map(mapGitHubPrDraftRow);
}

export function recordGitHubWebhookEvent(input: {
  deliveryId: string;
  projectId: string | null;
  eventType: string;
  repoFullName: string;
  action: string | null;
  summary: string;
  payloadSummary: Record<string, unknown>;
  verifiedSignature: boolean;
}): { duplicate: boolean; event: GitHubWebhookEventRecord } {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM github_webhook_events WHERE delivery_id = ?')
    .get(input.deliveryId) as Record<string, unknown> | undefined;
  if (existing) {
    return {
      duplicate: true,
      event: {
        id: String(existing['id']),
        deliveryId: String(existing['delivery_id']),
        projectId: existing['project_id'] ? String(existing['project_id']) : null,
        eventType: String(existing['event_type']),
        repoFullName: String(existing['repo_full_name']),
        action: existing['action'] ? String(existing['action']) : null,
        summary: String(existing['summary']),
        verifiedSignature: Number(existing['verified_signature']) === 1,
        receivedAt: String(existing['received_at']),
      },
    };
  }
  const id = newId('ghwh');
  const receivedAt = nowIso();
  db.prepare(
    `INSERT INTO github_webhook_events
      (id, delivery_id, project_id, event_type, repo_full_name, action, summary, payload_summary_json, verified_signature, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.deliveryId,
    input.projectId,
    input.eventType,
    input.repoFullName,
    input.action,
    input.summary,
    JSON.stringify(input.payloadSummary),
    input.verifiedSignature ? 1 : 0,
    receivedAt,
  );
  return {
    duplicate: false,
    event: {
      id,
      deliveryId: input.deliveryId,
      projectId: input.projectId,
      eventType: input.eventType,
      repoFullName: input.repoFullName,
      action: input.action,
      summary: input.summary,
      verifiedSignature: input.verifiedSignature,
      receivedAt,
    },
  };
}

export function listGitHubWebhookEvents(
  projectId?: string | null,
  limit = 30,
): GitHubWebhookEventRecord[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = projectId
    ? (db
        .prepare(
          'SELECT * FROM github_webhook_events WHERE project_id = ? ORDER BY received_at DESC LIMIT ?',
        )
        .all(projectId, safeLimit) as Record<string, unknown>[])
    : (db
        .prepare('SELECT * FROM github_webhook_events ORDER BY received_at DESC LIMIT ?')
        .all(safeLimit) as Record<string, unknown>[]);
  return rows.map((row) => ({
    id: String(row['id']),
    deliveryId: String(row['delivery_id']),
    projectId: row['project_id'] ? String(row['project_id']) : null,
    eventType: String(row['event_type']),
    repoFullName: String(row['repo_full_name']),
    action: row['action'] ? String(row['action']) : null,
    summary: String(row['summary']),
    verifiedSignature: Number(row['verified_signature']) === 1,
    receivedAt: String(row['received_at']),
  }));
}

export function getUserCount(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as Record<string, unknown>;
  return Number(row?.['cnt'] ?? 0);
}

export function mapUserRow(row: Record<string, unknown>): SmartCodeUser {
  return {
    id: String(row['id']),
    email: String(row['email']),
    name: String(row['name']),
    role: String(row['role']),
    createdAt: String(row['created_at']),
  };
}

/**
 * Seeds one clean, real local workspace with real runnable unit tests and a real Git repo
 * when no projects exist yet, so every feature works end-to-end on real files on disk.
 */
export function ensureStarterWorkspace(): ProjectRecord {
  const existing = listProjects();
  if (existing.length > 0) {
    return existing[0];
  }

  const rootPath = path.join(getWorkspacesDir(), 'invoice-api-starter');
  assertNotInsideWorkspace(getDataDir(), rootPath);
  fs.mkdirSync(path.join(rootPath, 'src'), { recursive: true });
  fs.mkdirSync(path.join(rootPath, 'tests'), { recursive: true });

  fs.writeFileSync(
    path.join(rootPath, 'package.json'),
    JSON.stringify(
      {
        name: 'invoice-api-starter',
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          test: 'node --test tests/*.test.mjs',
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(rootPath, 'README.md'),
    `# Invoice API Starter\n\nA local Node.js billing and invoice calculation library managed inside SmartCode.\n\n## Run Tests\n\n\`\`\`bash\nnode --test tests/*.test.mjs\n\`\`\`\n`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(rootPath, 'src', 'invoice.mjs'),
    `/**
 * Pure invoice calculation utilities.
 */

export function calculateSubtotal(items) {
  if (!Array.isArray(items)) {
    throw new TypeError('items must be an array');
  }
  return items.reduce((sum, item) => {
    const qty = Number(item.quantity ?? 0);
    const price = Number(item.unitPriceCents ?? 0);
    if (qty < 0 || price < 0) {
      throw new RangeError('quantity and unitPriceCents must be non-negative');
    }
    return sum + qty * price;
  }, 0);
}

export function calculateInvoiceTotal(items, taxRate = 0.08, discountCents = 0) {
  const subtotal = calculateSubtotal(items);
  const clampedDiscount = Math.min(Math.max(0, Math.round(discountCents)), subtotal);
  const taxable = subtotal - clampedDiscount;
  const taxCents = Math.round(taxable * taxRate);
  return {
    subtotalCents: subtotal,
    discountCents: clampedDiscount,
    taxCents,
    totalCents: taxable + taxCents,
  };
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(rootPath, 'src', 'formatter.mjs'),
    `export function formatCurrencyCents(cents, currency = 'USD') {
  const amount = (Number(cents) / 100).toFixed(2);
  return currency === 'USD' ? \`$\${amount}\` : \`\${amount} \${currency}\`;
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(rootPath, 'tests', 'invoice.test.mjs'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateInvoiceTotal, calculateSubtotal } from '../src/invoice.mjs';
import { formatCurrencyCents } from '../src/formatter.mjs';

test('calculates subtotal accurately for line items', () => {
  const subtotal = calculateSubtotal([
    { description: 'Design Sprint', quantity: 2, unitPriceCents: 15000 },
    { description: 'Cloud Hosting', quantity: 1, unitPriceCents: 4900 },
  ]);
  assert.equal(subtotal, 34900);
});

test('applies discount before tax and rounds cleanly', () => {
  const totals = calculateInvoiceTotal(
    [{ description: 'Annual License', quantity: 1, unitPriceCents: 10000 }],
    0.1,
    1000,
  );
  assert.deepEqual(totals, {
    subtotalCents: 10000,
    discountCents: 1000,
    taxCents: 900,
    totalCents: 9900,
  });
});

test('formats currency values in cents', () => {
  assert.equal(formatCurrencyCents(9900), '$99.00');
});
`,
    'utf8',
  );

  // Initialize a local git repo if git is available and not yet initialized
  if (!fs.existsSync(path.join(rootPath, '.git'))) {
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: rootPath, stdio: 'ignore', windowsHide: true });
      execFileSync('git', ['config', 'user.name', 'SmartCode Local'], {
        cwd: rootPath,
        stdio: 'ignore',
        windowsHide: true,
      });
      execFileSync('git', ['config', 'user.email', 'local@smartcode.dev'], {
        cwd: rootPath,
        stdio: 'ignore',
        windowsHide: true,
      });
      execFileSync('git', ['add', '.'], { cwd: rootPath, stdio: 'ignore', windowsHide: true });
      execFileSync('git', ['commit', '-m', 'Initial invoice calculation starter'], {
        cwd: rootPath,
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      // Git init optional if git binary is unavailable
    }
  }

  const project = createProjectRecord({
    name: 'Invoice API Starter',
    description: 'Local Node.js billing and invoice calculation library with runnable unit tests.',
    techStack: ['Node.js', 'ES Modules', 'node:test', 'Git'],
    customPath: rootPath,
    overview:
      'Pure JavaScript/Node.js billing library responsible for subtotal, discount clamping, tax calculation, and currency formatting.',
    requirements: [
      'Maintain exact integer cent arithmetic to avoid floating-point drift.',
      'Validate negative line-item quantities and prices with RangeError.',
      'Keep 100% unit test coverage using Node built-in test runner.',
    ],
    architecture:
      'Modular src/ directory separating domain math (src/invoice.mjs) from presentation formatters (src/formatter.mjs), verified by tests/invoice.test.mjs.',
  });

  updateProjectMemory(project.id, {
    folderStructure: ['README.md', 'package.json', 'src/invoice.mjs', 'src/formatter.mjs', 'tests/invoice.test.mjs'],
    decisions: [
      {
        id: newId('dec'),
        title: 'Store all monetary amounts in integer cents',
        rationale: 'Eliminates IEEE-754 floating-point rounding drift during tax and discount calculations.',
        createdAt: nowIso(),
      },
    ],
    knownIssues: [
      {
        id: newId('iss'),
        title: 'Multi-currency formatting only formats USD symbol prefix',
        severity: 'low',
        status: 'open',
        notes: 'Extend formatter.mjs to use Intl.NumberFormat for EUR, GBP, and JPY.',
      },
    ],
    lastWorkingState: 'All 3 unit tests in tests/invoice.test.mjs pass on main branch.',
  });

  const t1 = createTask({
    projectId: project.id,
    sessionId: project.activeSessionId,
    title: 'Implement core cent-based subtotal & tax calculator',
    description: 'Create calculateSubtotal and calculateInvoiceTotal in src/invoice.mjs with unit tests.',
    status: 'completed',
    priority: 'high',
    filesTouched: ['src/invoice.mjs', 'tests/invoice.test.mjs'],
  });
  updateTask(t1.id, {
    verificationOutput: '3/3 unit tests passing via `node --test tests/*.test.mjs`.',
  });

  const t2 = createTask({
    projectId: project.id,
    sessionId: project.activeSessionId,
    title: 'Add Intl.NumberFormat multi-currency support',
    description: 'Support EUR, GBP, and JPY formatting in src/formatter.mjs and add regression tests.',
    status: 'pending',
    priority: 'medium',
    filesTouched: ['src/formatter.mjs'],
  });

  createTask({
    projectId: project.id,
    sessionId: project.activeSessionId,
    title: 'Add late-fee calculation helper with grace period',
    description: 'Support configurable overdue days and percentage late fees without mutating base subtotal.',
    status: 'pending',
    priority: 'low',
    filesTouched: ['src/invoice.mjs'],
  });

  updateProjectMemory(project.id, { currentTaskId: t2.id });

  if (project.activeSessionId) {
    updateAiSession(project.activeSessionId, {
      summary:
        'Workspace initialized with cent-based invoice engine and verified unit test suite. Next priority is Intl.NumberFormat multi-currency formatting.',
      currentTaskId: t2.id,
    });
  }

  return getProjectById(project.id)!;
}

// --- Phase 9: AI Usage Telemetry, Execution Plans, Checkpoints, and Code Reviews ---

export function recordAiModelUsage(input: {
  projectId?: string | null;
  sessionId?: string | null;
  taskKind: string;
  provider: AiProviderId;
  model: string;
  executionMode: ExecutionMode;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  durationMs?: number;
  succeeded: boolean;
  fallbackUsed?: boolean;
  errorCode?: string | null;
}): AiModelUsageRecord {
  const db = getDb();
  const id = newId('use');
  const createdAt = nowIso();
  const inputTokens = Math.max(0, Math.round(input.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.round(input.outputTokens ?? 0));
  const totalTokens = Math.max(0, Math.round(input.totalTokens ?? inputTokens + outputTokens));
  const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));

  db.prepare(
    `INSERT INTO ai_model_usage
      (id, project_id, session_id, task_kind, provider, model, execution_mode, input_tokens, output_tokens, total_tokens, duration_ms, succeeded, fallback_used, error_code, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId ?? null,
    input.sessionId ?? null,
    input.taskKind.slice(0, 60),
    input.provider,
    input.model.slice(0, 120),
    input.executionMode,
    inputTokens,
    outputTokens,
    totalTokens,
    durationMs,
    input.succeeded ? 1 : 0,
    input.fallbackUsed ? 1 : 0,
    input.errorCode ?? null,
    createdAt,
  );

  return {
    id,
    projectId: input.projectId ?? null,
    sessionId: input.sessionId ?? null,
    taskKind: input.taskKind,
    provider: input.provider,
    model: input.model,
    executionMode: input.executionMode,
    inputTokens,
    outputTokens,
    totalTokens,
    durationMs,
    succeeded: input.succeeded,
    fallbackUsed: Boolean(input.fallbackUsed),
    errorCode: input.errorCode ?? null,
    createdAt,
  };
}

export function getAiUsageSummary(projectId?: string | null, limit = 30): AiUsageSummary {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = (
    projectId
      ? db
          .prepare('SELECT * FROM ai_model_usage WHERE project_id = ? ORDER BY created_at DESC LIMIT 200')
          .all(projectId)
      : db.prepare('SELECT * FROM ai_model_usage ORDER BY created_at DESC LIMIT 200').all()
  ) as Array<Record<string, unknown>>;

  const records: AiModelUsageRecord[] = rows.map((row) => ({
    id: String(row['id']),
    projectId: row['project_id'] ? String(row['project_id']) : null,
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    taskKind: String(row['task_kind']),
    provider: String(row['provider']) as AiProviderId,
    model: String(row['model']),
    executionMode: (row['execution_mode'] === 'cloud_ai' ? 'cloud_ai' : 'local') as ExecutionMode,
    inputTokens: Number(row['input_tokens'] ?? 0),
    outputTokens: Number(row['output_tokens'] ?? 0),
    totalTokens: Number(row['total_tokens'] ?? 0),
    durationMs: Number(row['duration_ms'] ?? 0),
    succeeded: Number(row['succeeded'] ?? 0) === 1,
    fallbackUsed: Number(row['fallback_used'] ?? 0) === 1,
    errorCode: row['error_code'] ? String(row['error_code']) : null,
    createdAt: String(row['created_at']),
  }));

  const byProvMap = new Map<
    AiProviderId,
    { provider: AiProviderId; calls: number; totalTokens: number; totalDur: number }
  >();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let successfulCalls = 0;
  let failedCalls = 0;
  let fallbackCalls = 0;

  for (const r of records) {
    totalInputTokens += r.inputTokens;
    totalOutputTokens += r.outputTokens;
    totalTokens += r.totalTokens;
    if (r.succeeded) successfulCalls += 1;
    else failedCalls += 1;
    if (r.fallbackUsed) fallbackCalls += 1;

    const bucket = byProvMap.get(r.provider) || {
      provider: r.provider,
      calls: 0,
      totalTokens: 0,
      totalDur: 0,
    };
    bucket.calls += 1;
    bucket.totalTokens += r.totalTokens;
    bucket.totalDur += r.durationMs;
    byProvMap.set(r.provider, bucket);
  }

  return {
    totalCalls: records.length,
    successfulCalls,
    failedCalls,
    fallbackCalls,
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    byProvider: Array.from(byProvMap.values()).map((b) => ({
      provider: b.provider,
      calls: b.calls,
      totalTokens: b.totalTokens,
      avgDurationMs: b.calls > 0 ? Math.round(b.totalDur / b.calls) : 0,
    })),
    recentRecords: records.slice(0, safeLimit),
  };
}

function mapAiExecutionPlanRow(row: Record<string, unknown>): AiExecutionPlanRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    sessionId: row['session_id'] ? String(row['session_id']) : null,
    title: String(row['title']),
    userRequest: String(row['user_request']),
    requirements: safeJsonParse<string[]>(row['requirements_json'], []),
    steps: safeJsonParse<AiExecutionPlanRecord['steps']>(row['steps_json'], []),
    targetFiles: safeJsonParse<string[]>(row['target_files_json'], []),
    status: String(row['status']) as AiExecutionPlanRecord['status'],
    iterationCount: Number(row['iteration_count'] ?? 0),
    maxIterations: Number(row['max_iterations'] ?? 3),
    runId: row['run_id'] ? String(row['run_id']) : null,
    finalReport: row['final_report'] ? String(row['final_report']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function createAiExecutionPlan(input: {
  projectId: string;
  sessionId?: string | null;
  title: string;
  userRequest: string;
  requirements?: string[];
  steps?: AiExecutionPlanRecord['steps'];
  targetFiles?: string[];
  status?: AiExecutionPlanRecord['status'];
  maxIterations?: number;
  runId?: string | null;
}): AiExecutionPlanRecord {
  const id = newId('plan');
  const ts = nowIso();
  const maxIter = Math.max(1, Math.min(5, Math.round(input.maxIterations ?? 3)));
  getDb()
    .prepare(
      `INSERT INTO ai_execution_plans
        (id, project_id, session_id, title, user_request, requirements_json, steps_json, target_files_json, status, iteration_count, max_iterations, run_id, final_report, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.sessionId ?? null,
      input.title.slice(0, 200),
      input.userRequest.slice(0, 8000),
      JSON.stringify(input.requirements || []),
      JSON.stringify(input.steps || []),
      JSON.stringify(input.targetFiles || []),
      input.status || 'planned',
      maxIter,
      input.runId ?? null,
      ts,
      ts,
    );
  return getAiExecutionPlanById(id)!;
}

export function getAiExecutionPlanById(planId: string): AiExecutionPlanRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM ai_execution_plans WHERE id = ?')
    .get(planId) as Record<string, unknown> | undefined;
  return row ? mapAiExecutionPlanRow(row) : null;
}

export function assertAiExecutionPlanBelongsToProject(
  planId: string,
  projectId: string,
): AiExecutionPlanRecord {
  const plan = getAiExecutionPlanById(planId);
  if (!plan || plan.projectId !== projectId) {
    throw new Error('Workspace isolation violation: execution plan does not belong to the requested project.');
  }
  return plan;
}

export function updateAiExecutionPlan(
  planId: string,
  patch: Partial<
    Pick<
      AiExecutionPlanRecord,
      'steps' | 'targetFiles' | 'status' | 'iterationCount' | 'runId' | 'finalReport'
    >
  >,
): AiExecutionPlanRecord {
  const existing = getAiExecutionPlanById(planId);
  if (!existing) throw new Error('Execution plan not found.');
  const ts = nowIso();
  const next: AiExecutionPlanRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE ai_execution_plans
       SET steps_json = ?, target_files_json = ?, status = ?, iteration_count = ?, run_id = ?, final_report = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      JSON.stringify(next.steps),
      JSON.stringify(next.targetFiles),
      next.status,
      next.iterationCount,
      next.runId,
      next.finalReport,
      ts,
      planId,
    );
  return next;
}

export function listAiExecutionPlans(projectId: string, limit = 25): AiExecutionPlanRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM ai_execution_plans WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Record<string, unknown>[];
  return rows.map(mapAiExecutionPlanRow);
}

export function createAiExecutionCheckpoint(input: {
  planId: string;
  projectId: string;
  iteration: number;
  phase: string;
  summary: string;
  stagedChangeIds?: string[];
  verificationPassed?: boolean | null;
  stateSnapshot?: Record<string, unknown>;
}): AiExecutionCheckpointRecord {
  const id = newId('chk');
  const createdAt = nowIso();
  getDb()
    .prepare(
      `INSERT INTO ai_execution_checkpoints
        (id, plan_id, project_id, iteration, phase, summary, staged_change_ids_json, verification_passed, state_snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.planId,
      input.projectId,
      input.iteration,
      input.phase.slice(0, 80),
      input.summary.slice(0, 1200),
      JSON.stringify(input.stagedChangeIds || []),
      input.verificationPassed === true ? 1 : input.verificationPassed === false ? 0 : null,
      JSON.stringify(input.stateSnapshot || {}),
      createdAt,
    );

  return {
    id,
    planId: input.planId,
    projectId: input.projectId,
    iteration: input.iteration,
    phase: input.phase,
    summary: input.summary,
    stagedChangeIds: input.stagedChangeIds || [],
    verificationPassed: input.verificationPassed ?? null,
    stateSnapshot: input.stateSnapshot || {},
    createdAt,
  };
}

export function listAiExecutionCheckpoints(
  projectId: string,
  planId?: string,
  limit = 50,
): AiExecutionCheckpointRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = (
    planId
      ? getDb()
          .prepare(
            'SELECT * FROM ai_execution_checkpoints WHERE project_id = ? AND plan_id = ? ORDER BY created_at DESC LIMIT ?',
          )
          .all(projectId, planId, safeLimit)
      : getDb()
          .prepare(
            'SELECT * FROM ai_execution_checkpoints WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
          )
          .all(projectId, safeLimit)
  ) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: String(row['id']),
    planId: String(row['plan_id']),
    projectId: String(row['project_id']),
    iteration: Number(row['iteration'] ?? 0),
    phase: String(row['phase']),
    summary: String(row['summary']),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    verificationPassed:
      row['verification_passed'] === null || row['verification_passed'] === undefined
        ? null
        : Number(row['verification_passed']) === 1,
    stateSnapshot: safeJsonParse<Record<string, unknown>>(row['state_snapshot_json'], {}),
    createdAt: String(row['created_at']),
  }));
}

export function createAiCodeReviewRecord(input: {
  projectId: string;
  scope: CodeReviewScope;
  targetRef?: string | null;
  filesReviewed: string[];
  summary: string;
  overallScore: number;
  findings: CodeReviewFinding[];
  aiUsed: boolean;
  provider?: string | null;
  model?: string | null;
}): AiCodeReviewRecord {
  const id = newId('rev');
  const createdAt = nowIso();
  const score = Math.max(0, Math.min(100, Math.round(input.overallScore)));
  getDb()
    .prepare(
      `INSERT INTO ai_code_reviews
        (id, project_id, scope, target_ref, files_reviewed_json, summary, overall_score, findings_json, ai_used, provider, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.scope,
      input.targetRef ?? null,
      JSON.stringify(input.filesReviewed),
      input.summary.slice(0, 4000),
      score,
      JSON.stringify(input.findings),
      input.aiUsed ? 1 : 0,
      input.provider ?? null,
      input.model ?? null,
      createdAt,
    );

  return {
    id,
    projectId: input.projectId,
    scope: input.scope,
    targetRef: input.targetRef ?? null,
    filesReviewed: input.filesReviewed,
    summary: input.summary,
    overallScore: score,
    findings: input.findings,
    aiUsed: input.aiUsed,
    provider: input.provider ?? null,
    model: input.model ?? null,
    createdAt,
  };
}

export function listAiCodeReviews(projectId: string, limit = 25): AiCodeReviewRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM ai_code_reviews WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    scope: String(row['scope']) as CodeReviewScope,
    targetRef: row['target_ref'] ? String(row['target_ref']) : null,
    filesReviewed: safeJsonParse<string[]>(row['files_reviewed_json'], []),
    summary: String(row['summary'] ?? ''),
    overallScore: Number(row['overall_score'] ?? 100),
    findings: safeJsonParse<CodeReviewFinding[]>(row['findings_json'], []),
    aiUsed: Number(row['ai_used'] ?? 0) === 1,
    provider: row['provider'] ? String(row['provider']) : null,
    model: row['model'] ? String(row['model']) : null,
    createdAt: String(row['created_at']),
  }));
}

// --- Phase 10: Multi-Agent Workflows, Inter-Agent Bus, ChatGPT Bridge & Security Audit CRUD ---

function mapMultiAgentStepRow(row: Record<string, unknown>): MultiAgentStepRecord {
  return {
    id: String(row['id']),
    workflowId: String(row['workflow_id']),
    projectId: String(row['project_id']),
    stepOrder: Number(row['step_order'] ?? 0),
    agentRole: String(row['agent_role']) as LocalAgentRole,
    title: String(row['title']),
    instruction: String(row['instruction'] ?? ''),
    dependsOnStepIds: safeJsonParse<string[]>(row['depends_on_step_ids_json'], []),
    status: String(row['status']) as MultiAgentStepStatus,
    outputSummary: String(row['output_summary'] ?? ''),
    artifacts: safeJsonParse<Record<string, unknown>>(row['artifacts_json'], {}),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    startedAt: row['started_at'] ? String(row['started_at']) : null,
    finishedAt: row['finished_at'] ? String(row['finished_at']) : null,
  };
}

function mapAgentMessageRow(row: Record<string, unknown>): AgentMessageRecord {
  return {
    id: String(row['id']),
    workflowId: String(row['workflow_id']),
    projectId: String(row['project_id']),
    fromAgent: String(row['from_agent']) as AgentMessageRecord['fromAgent'],
    toAgent: String(row['to_agent']) as AgentMessageRecord['toAgent'],
    messageType: String(row['message_type']) as AgentMessageRecord['messageType'],
    content: String(row['content'] ?? ''),
    payload: safeJsonParse<Record<string, unknown>>(row['payload_json'], {}),
    createdAt: String(row['created_at']),
  };
}

function hydrateWorkflow(row: Record<string, unknown>): MultiAgentWorkflowRecord {
  const workflowId = String(row['id']);
  const db = getDb();
  const stepRows = db
    .prepare('SELECT * FROM multi_agent_steps WHERE workflow_id = ? ORDER BY step_order ASC')
    .all(workflowId) as Array<Record<string, unknown>>;
  const msgRows = db
    .prepare('SELECT * FROM agent_messages WHERE workflow_id = ? ORDER BY created_at ASC')
    .all(workflowId) as Array<Record<string, unknown>>;

  return {
    id: workflowId,
    projectId: String(row['project_id']),
    title: String(row['title']),
    userRequest: String(row['user_request']),
    status: String(row['status']) as MultiAgentWorkflowStatus,
    iterationCount: Number(row['iteration_count'] ?? 0),
    maxIterations: Number(row['max_iterations'] ?? 5),
    currentStepId: row['current_step_id'] ? String(row['current_step_id']) : null,
    selectedFiles: safeJsonParse<string[]>(row['selected_files_json'], []),
    requiresHumanReview: Number(row['requires_human_review'] ?? 1) === 1,
    bridgeSessionId: row['bridge_session_id'] ? String(row['bridge_session_id']) : null,
    verificationPassed:
      row['verification_passed'] === null || row['verification_passed'] === undefined
        ? null
        : Number(row['verification_passed']) === 1,
    finalReport: row['final_report'] ? String(row['final_report']) : null,
    steps: stepRows.map(mapMultiAgentStepRow),
    messages: msgRows.map(mapAgentMessageRow),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    finishedAt: row['finished_at'] ? String(row['finished_at']) : null,
  };
}

export function createMultiAgentWorkflowRecord(input: {
  id?: string;
  projectId: string;
  title: string;
  userRequest: string;
  maxIterations?: number;
  selectedFiles?: string[];
  requiresHumanReview?: boolean;
  steps: Array<{
    id?: string;
    stepOrder: number;
    agentRole: LocalAgentRole;
    title: string;
    instruction: string;
    dependsOnStepIds?: string[];
  }>;
}): MultiAgentWorkflowRecord {
  const db = getDb();
  const workflowId = input.id || newId('mawf');
  const ts = nowIso();
  const maxIter = Math.max(1, Math.min(5, Math.round(input.maxIterations ?? 5)));

  db.prepare(
    `INSERT INTO multi_agent_workflows
      (id, project_id, title, user_request, status, iteration_count, max_iterations, current_step_id, selected_files_json, requires_human_review, bridge_session_id, verification_passed, final_report, created_at, updated_at, finished_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?, NULL, ?, ?, NULL, NULL, NULL, ?, ?, NULL)`,
  ).run(
    workflowId,
    input.projectId,
    input.title.slice(0, 200),
    input.userRequest.slice(0, 8000),
    maxIter,
    JSON.stringify(input.selectedFiles || []),
    input.requiresHumanReview !== false ? 1 : 0,
    ts,
    ts,
  );

  for (const s of input.steps) {
    const stepId = s.id || newId('mastep');
    db.prepare(
      `INSERT INTO multi_agent_steps
        (id, workflow_id, project_id, step_order, agent_role, title, instruction, depends_on_step_ids_json, status, output_summary, artifacts_json, staged_change_ids_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', '{}', '[]', NULL, NULL)`,
    ).run(
      stepId,
      workflowId,
      input.projectId,
      s.stepOrder,
      s.agentRole,
      s.title.slice(0, 200),
      s.instruction.slice(0, 4000),
      JSON.stringify(s.dependsOnStepIds || []),
    );
  }

  return getMultiAgentWorkflowById(workflowId)!;
}

export function getMultiAgentWorkflowById(workflowId: string): MultiAgentWorkflowRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM multi_agent_workflows WHERE id = ?')
    .get(workflowId) as Record<string, unknown> | undefined;
  return row ? hydrateWorkflow(row) : null;
}

export function assertMultiAgentWorkflowBelongsToProject(
  workflowId: string,
  projectId: string,
): MultiAgentWorkflowRecord {
  const wf = getMultiAgentWorkflowById(workflowId);
  if (!wf || wf.projectId !== projectId) {
    throw new Error('Workspace isolation violation: multi-agent workflow does not belong to the requested project.');
  }
  return wf;
}

export function listMultiAgentWorkflows(projectId: string, limit = 25): MultiAgentWorkflowRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM multi_agent_workflows WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(hydrateWorkflow);
}

export function updateMultiAgentWorkflowRecord(
  workflowId: string,
  patch: Partial<{
    status: MultiAgentWorkflowStatus;
    iterationCount: number;
    currentStepId: string | null;
    bridgeSessionId: string | null;
    verificationPassed: boolean | null;
    finalReport: string | null;
    finishedAt: string | null;
  }>,
): MultiAgentWorkflowRecord {
  const existing = getMultiAgentWorkflowById(workflowId);
  if (!existing) throw new Error('Multi-agent workflow not found.');
  const ts = nowIso();
  const status = patch.status ?? existing.status;
  const iterationCount = patch.iterationCount ?? existing.iterationCount;
  const currentStepId =
    patch.currentStepId !== undefined ? patch.currentStepId : existing.currentStepId;
  const bridgeSessionId =
    patch.bridgeSessionId !== undefined ? patch.bridgeSessionId : existing.bridgeSessionId;
  const verificationPassed =
    patch.verificationPassed !== undefined
      ? patch.verificationPassed
      : existing.verificationPassed;
  const finalReport =
    patch.finalReport !== undefined ? patch.finalReport : existing.finalReport;
  const finishedAt =
    patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt;

  getDb()
    .prepare(
      `UPDATE multi_agent_workflows
       SET status = ?, iteration_count = ?, current_step_id = ?, bridge_session_id = ?, verification_passed = ?, final_report = ?, updated_at = ?, finished_at = ?
       WHERE id = ?`,
    )
    .run(
      status,
      iterationCount,
      currentStepId,
      bridgeSessionId,
      verificationPassed === true ? 1 : verificationPassed === false ? 0 : null,
      finalReport,
      ts,
      finishedAt,
      workflowId,
    );

  return getMultiAgentWorkflowById(workflowId)!;
}

export function updateMultiAgentStepRecord(
  stepId: string,
  patch: Partial<{
    status: MultiAgentStepStatus;
    outputSummary: string;
    artifacts: Record<string, unknown>;
    stagedChangeIds: string[];
    startedAt: string | null;
    finishedAt: string | null;
  }>,
): void {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM multi_agent_steps WHERE id = ?')
    .get(stepId) as Record<string, unknown> | undefined;
  if (!row) throw new Error('Multi-agent step not found.');
  const current = mapMultiAgentStepRow(row);
  db.prepare(
    `UPDATE multi_agent_steps
     SET status = ?, output_summary = ?, artifacts_json = ?, staged_change_ids_json = ?, started_at = ?, finished_at = ?
     WHERE id = ?`,
  ).run(
    patch.status ?? current.status,
    (patch.outputSummary ?? current.outputSummary).slice(0, 6000),
    JSON.stringify(patch.artifacts ?? current.artifacts),
    JSON.stringify(patch.stagedChangeIds ?? current.stagedChangeIds),
    patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
    patch.finishedAt !== undefined ? patch.finishedAt : current.finishedAt,
    stepId,
  );
}

export function appendAgentMessageRecord(input: {
  workflowId: string;
  projectId: string;
  fromAgent: AgentMessageRecord['fromAgent'];
  toAgent: AgentMessageRecord['toAgent'];
  messageType: AgentMessageRecord['messageType'];
  content: string;
  payload?: Record<string, unknown>;
}): AgentMessageRecord {
  const id = newId('amsg');
  const createdAt = nowIso();
  getDb()
    .prepare(
      `INSERT INTO agent_messages
        (id, workflow_id, project_id, from_agent, to_agent, message_type, content, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.workflowId,
      input.projectId,
      input.fromAgent,
      input.toAgent,
      input.messageType,
      input.content.slice(0, 4000),
      JSON.stringify(input.payload || {}),
      createdAt,
    );
  return {
    id,
    workflowId: input.workflowId,
    projectId: input.projectId,
    fromAgent: input.fromAgent,
    toAgent: input.toAgent,
    messageType: input.messageType,
    content: input.content,
    payload: input.payload || {},
    createdAt,
  };
}

function mapChatGptBridgeRow(row: Record<string, unknown>): ChatGptBridgeSessionRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    workflowId: row['workflow_id'] ? String(row['workflow_id']) : null,
    title: String(row['title']),
    taskDescription: String(row['task_description']),
    selectedFiles: safeJsonParse<string[]>(row['selected_files_json'], []),
    exportedPrompt: String(row['exported_prompt']),
    importedResponse: row['imported_response'] ? String(row['imported_response']) : null,
    parsedOperations: safeJsonParse<ChatGptBridgeSessionRecord['parsedOperations']>(
      row['parsed_operations_json'],
      [],
    ),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    rejectedPaths: safeJsonParse<Array<{ path: string; reason: string }>>(
      row['rejected_paths_json'],
      [],
    ),
    injectionDetected: Number(row['injection_detected'] ?? 0) === 1,
    injectionReasons: safeJsonParse<string[]>(row['injection_reasons_json'], []),
    secretsRedacted: Number(row['secrets_redacted'] ?? 0) === 1,
    status: String(row['status']) as ChatGptBridgeStatus,
    verificationCommand: row['verification_command'] ? String(row['verification_command']) : null,
    verificationPassed:
      row['verification_passed'] === null || row['verification_passed'] === undefined
        ? null
        : Number(row['verification_passed']) === 1,
    verificationOutput: row['verification_output'] ? String(row['verification_output']) : null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function createChatGptBridgeSessionRecord(input: {
  projectId: string;
  workflowId?: string | null;
  title: string;
  taskDescription: string;
  selectedFiles: string[];
  exportedPrompt: string;
}): ChatGptBridgeSessionRecord {
  const id = newId('cgpt');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO chatgpt_bridge_sessions
        (id, project_id, workflow_id, title, task_description, selected_files_json, exported_prompt, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'awaiting_response', ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.workflowId ?? null,
      input.title.slice(0, 200),
      input.taskDescription.slice(0, 8000),
      JSON.stringify(input.selectedFiles),
      input.exportedPrompt,
      ts,
      ts,
    );
  return getChatGptBridgeSessionById(id)!;
}

export function getChatGptBridgeSessionById(sessionId: string): ChatGptBridgeSessionRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM chatgpt_bridge_sessions WHERE id = ?')
    .get(sessionId) as Record<string, unknown> | undefined;
  return row ? mapChatGptBridgeRow(row) : null;
}

export function assertChatGptBridgeBelongsToProject(
  sessionId: string,
  projectId: string,
): ChatGptBridgeSessionRecord {
  const sess = getChatGptBridgeSessionById(sessionId);
  if (!sess || sess.projectId !== projectId) {
    throw new Error('Workspace isolation violation: ChatGPT bridge session does not belong to the requested project.');
  }
  return sess;
}

export function listChatGptBridgeSessions(
  projectId: string,
  limit = 25,
): ChatGptBridgeSessionRecord[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM chatgpt_bridge_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Array<Record<string, unknown>>;
  return rows.map(mapChatGptBridgeRow);
}

export function updateChatGptBridgeSessionRecord(
  sessionId: string,
  patch: Partial<{
    importedResponse: string | null;
    parsedOperations: ChatGptBridgeSessionRecord['parsedOperations'];
    stagedChangeIds: string[];
    rejectedPaths: Array<{ path: string; reason: string }>;
    injectionDetected: boolean;
    injectionReasons: string[];
    secretsRedacted: boolean;
    status: ChatGptBridgeStatus;
    verificationCommand: string | null;
    verificationPassed: boolean | null;
    verificationOutput: string | null;
  }>,
): ChatGptBridgeSessionRecord {
  const existing = getChatGptBridgeSessionById(sessionId);
  if (!existing) throw new Error('ChatGPT bridge session not found.');
  const ts = nowIso();
  const next: ChatGptBridgeSessionRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE chatgpt_bridge_sessions
       SET imported_response = ?, parsed_operations_json = ?, staged_change_ids_json = ?, rejected_paths_json = ?,
           injection_detected = ?, injection_reasons_json = ?, secrets_redacted = ?, status = ?,
           verification_command = ?, verification_passed = ?, verification_output = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      next.importedResponse,
      JSON.stringify(next.parsedOperations),
      JSON.stringify(next.stagedChangeIds),
      JSON.stringify(next.rejectedPaths),
      next.injectionDetected ? 1 : 0,
      JSON.stringify(next.injectionReasons),
      next.secretsRedacted ? 1 : 0,
      next.status,
      next.verificationCommand,
      next.verificationPassed === true ? 1 : next.verificationPassed === false ? 0 : null,
      next.verificationOutput,
      ts,
      sessionId,
    );
  return next;
}

export function createSecurityAuditReportRecord(input: {
  projectId: string;
  filesScanned: number;
  score: number;
  summary: string;
  findings: SecurityAuditFinding[];
  countsBySeverity: Record<SecurityAuditSeverity, number>;
}): SecurityAuditReport {
  const id = newId('secaudit');
  const createdAt = nowIso();
  const score = Math.max(0, Math.min(100, Math.round(input.score)));
  getDb()
    .prepare(
      `INSERT INTO security_audit_reports
        (id, project_id, files_scanned, score, summary, findings_json, counts_by_severity_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.filesScanned,
      score,
      input.summary.slice(0, 4000),
      JSON.stringify(input.findings),
      JSON.stringify(input.countsBySeverity),
      createdAt,
    );
  return {
    id,
    projectId: input.projectId,
    filesScanned: input.filesScanned,
    score,
    summary: input.summary,
    findings: input.findings,
    countsBySeverity: input.countsBySeverity,
    createdAt,
  };
}

export function listSecurityAuditReports(projectId: string, limit = 20): SecurityAuditReport[] {
  const safeLimit = Math.max(1, Math.min(100, limit));
  const rows = getDb()
    .prepare('SELECT * FROM security_audit_reports WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(projectId, safeLimit) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row['id']),
    projectId: String(row['project_id']),
    filesScanned: Number(row['files_scanned'] ?? 0),
    score: Number(row['score'] ?? 100),
    summary: String(row['summary'] ?? ''),
    findings: safeJsonParse<SecurityAuditFinding[]>(row['findings_json'], []),
    countsBySeverity: safeJsonParse<Record<SecurityAuditSeverity, number>>(
      row['counts_by_severity_json'],
      { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    ),
    createdAt: String(row['created_at']),
  }));
}

// --- Phase 11 Persistence Helpers ---

export function saveProjectAnalysisReport(report: ProjectMapReport): void {
  getDb()
    .prepare(
      `INSERT INTO project_analysis_history
        (id, project_id, report_json, files_analyzed, orphaned_count, circular_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      report.id,
      report.projectId,
      JSON.stringify(report),
      report.incrementalMeta.analyzedCodeFiles,
      report.orphanedFiles.length,
      report.circularDependencies.length,
      report.generatedAt,
    );
}

export function getLatestProjectAnalysisReport(projectId: string): ProjectMapReport | null {
  const row = getDb()
    .prepare('SELECT report_json FROM project_analysis_history WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? safeJsonParse<ProjectMapReport | null>(row['report_json'], null) : null;
}

export function listProjectAnalysisHistory(
  projectId: string,
  limit = 10,
): Array<{ id: string; filesAnalyzed: number; orphanedCount: number; circularCount: number; createdAt: string }> {
  const rows = getDb()
    .prepare(
      `SELECT id, files_analyzed, orphaned_count, circular_count, created_at
       FROM project_analysis_history WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`,
    )
    .all(projectId, Math.max(1, Math.min(50, limit))) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row['id']),
    filesAnalyzed: Number(row['files_analyzed'] ?? 0),
    orphanedCount: Number(row['orphaned_count'] ?? 0),
    circularCount: Number(row['circular_count'] ?? 0),
    createdAt: String(row['created_at']),
  }));
}

export function saveDependencyReport(report: DependencyAnalysisReport): void {
  getDb()
    .prepare(
      `INSERT INTO dependency_reports
        (id, project_id, report_json, high_risk_count, unused_count, missing_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      report.id,
      report.projectId,
      JSON.stringify(report),
      report.highRiskCount,
      report.unusedCount,
      report.missingCount,
      report.generatedAt,
    );
}

export function getLatestDependencyReport(projectId: string): DependencyAnalysisReport | null {
  const row = getDb()
    .prepare('SELECT report_json FROM dependency_reports WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? safeJsonParse<DependencyAnalysisReport | null>(row['report_json'], null) : null;
}

function mapRefactoringProposalRow(row: Record<string, unknown>): RefactoringProposalRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    kind: String(row['kind']) as RefactorKind,
    title: String(row['title']),
    description: String(row['description'] ?? ''),
    targetFiles: safeJsonParse<string[]>(row['target_files_json'], []),
    symbolName: row['symbol_name'] ? String(row['symbol_name']) : null,
    replacementName: row['replacement_name'] ? String(row['replacement_name']) : null,
    affectedFileCount: Number(row['affected_file_count'] ?? 0),
    stagedChangeIds: safeJsonParse<string[]>(row['staged_change_ids_json'], []),
    previews: safeJsonParse<RefactorDiffPreview[]>(row['previews_json'], []),
    status: String(row['status']) as RefactoringProposalStatus,
    backupId: row['backup_id'] ? String(row['backup_id']) : null,
    verificationPassed:
      row['verification_passed'] === null || row['verification_passed'] === undefined
        ? null
        : Number(row['verification_passed']) === 1,
    verificationOutput: row['verification_output'] ? String(row['verification_output']) : null,
    warnings: safeJsonParse<string[]>(row['warnings_json'], []),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function createRefactoringProposalRecord(input: {
  projectId: string;
  kind: RefactorKind;
  title: string;
  description: string;
  targetFiles: string[];
  symbolName?: string | null;
  replacementName?: string | null;
  stagedChangeIds: string[];
  previews: RefactorDiffPreview[];
  warnings?: string[];
}): RefactoringProposalRecord {
  const id = newId('refact');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO refactoring_proposals
        (id, project_id, kind, title, description, target_files_json, symbol_name, replacement_name,
         affected_file_count, staged_change_ids_json, previews_json, status, warnings_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.kind,
      input.title.slice(0, 200),
      input.description.slice(0, 4000),
      JSON.stringify(input.targetFiles),
      input.symbolName ?? null,
      input.replacementName ?? null,
      input.previews.length,
      JSON.stringify(input.stagedChangeIds),
      JSON.stringify(input.previews),
      JSON.stringify(input.warnings ?? []),
      ts,
      ts,
    );
  return getRefactoringProposalById(id)!;
}

export function getRefactoringProposalById(proposalId: string): RefactoringProposalRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM refactoring_proposals WHERE id = ?')
    .get(proposalId) as Record<string, unknown> | undefined;
  return row ? mapRefactoringProposalRow(row) : null;
}

export function assertRefactoringProposalBelongsToProject(
  proposalId: string,
  projectId: string,
): RefactoringProposalRecord {
  const record = getRefactoringProposalById(proposalId);
  if (!record || record.projectId !== projectId) {
    throw new Error('Workspace isolation violation: refactoring proposal does not belong to the requested project.');
  }
  return record;
}

export function listRefactoringProposals(projectId: string, limit = 30): RefactoringProposalRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM refactoring_proposals WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>;
  return rows.map(mapRefactoringProposalRow);
}

export function updateRefactoringProposalRecord(
  proposalId: string,
  patch: Partial<{
    status: RefactoringProposalStatus;
    backupId: string | null;
    verificationPassed: boolean | null;
    verificationOutput: string | null;
  }>,
): RefactoringProposalRecord {
  const existing = getRefactoringProposalById(proposalId);
  if (!existing) throw new Error('Refactoring proposal not found.');
  const ts = nowIso();
  const next: RefactoringProposalRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE refactoring_proposals
       SET status = ?, backup_id = ?, verification_passed = ?, verification_output = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      next.status,
      next.backupId,
      next.verificationPassed === true ? 1 : next.verificationPassed === false ? 0 : null,
      next.verificationOutput ? next.verificationOutput.slice(0, 6000) : null,
      ts,
      proposalId,
    );
  return next;
}

export function saveRegressionReport(report: RegressionReportRecord): void {
  getDb()
    .prepare(
      `INSERT INTO regression_reports
        (id, project_id, comparison_mode, risk_score, confirmed_count, possible_count, report_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      report.id,
      report.projectId,
      report.comparisonMode,
      report.riskScore,
      report.confirmedFailures.length,
      report.possibleRisks.length,
      JSON.stringify(report),
      report.generatedAt,
    );
}

export function getLatestRegressionReport(projectId: string): RegressionReportRecord | null {
  const row = getDb()
    .prepare('SELECT report_json FROM regression_reports WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? safeJsonParse<RegressionReportRecord | null>(row['report_json'], null) : null;
}

export function savePerformanceReport(report: PerformanceReportRecord): void {
  getDb()
    .prepare(
      `INSERT INTO performance_reports
        (id, project_id, files_analyzed, total_bundle_bytes, report_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      report.id,
      report.projectId,
      report.filesAnalyzed,
      report.totalBundleBytes,
      JSON.stringify(report),
      report.generatedAt,
    );
}

export function getLatestPerformanceReport(projectId: string): PerformanceReportRecord | null {
  const row = getDb()
    .prepare('SELECT report_json FROM performance_reports WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? safeJsonParse<PerformanceReportRecord | null>(row['report_json'], null) : null;
}

function mapDocumentationArtifactRow(row: Record<string, unknown>): DocumentationArtifactRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    targetPath: String(row['target_path']),
    title: String(row['title']),
    sectionsIncluded: safeJsonParse<DocumentationSectionKey[]>(row['sections_included_json'], []),
    markdown: String(row['markdown']),
    sections: safeJsonParse<DocumentationSection[]>(row['sections_json'], []),
    stagedChangeId: row['staged_change_id'] ? String(row['staged_change_id']) : null,
    requiresApproval: Number(row['requires_approval'] ?? 1) === 1,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function saveDocumentationArtifact(input: {
  projectId: string;
  targetPath: string;
  title: string;
  sectionsIncluded: DocumentationSectionKey[];
  markdown: string;
  sections: DocumentationSection[];
  stagedChangeId?: string | null;
  requiresApproval?: boolean;
}): DocumentationArtifactRecord {
  const id = newId('doc');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO documentation_artifacts
        (id, project_id, target_path, title, sections_included_json, markdown, sections_json, staged_change_id, requires_approval, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.projectId,
      input.targetPath,
      input.title.slice(0, 200),
      JSON.stringify(input.sectionsIncluded),
      input.markdown,
      JSON.stringify(input.sections),
      input.stagedChangeId ?? null,
      input.requiresApproval === false ? 0 : 1,
      ts,
      ts,
    );
  return getDocumentationArtifactById(id)!;
}

export function getDocumentationArtifactById(docId: string): DocumentationArtifactRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM documentation_artifacts WHERE id = ?')
    .get(docId) as Record<string, unknown> | undefined;
  return row ? mapDocumentationArtifactRow(row) : null;
}

export function assertDocumentationArtifactBelongsToProject(
  docId: string,
  projectId: string,
): DocumentationArtifactRecord {
  const doc = getDocumentationArtifactById(docId);
  if (!doc || doc.projectId !== projectId) {
    throw new Error('Workspace isolation violation: documentation artifact does not belong to the requested project.');
  }
  return doc;
}

export function listDocumentationArtifacts(projectId: string, limit = 20): DocumentationArtifactRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM documentation_artifacts WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(50, limit))) as Array<Record<string, unknown>>;
  return rows.map(mapDocumentationArtifactRow);
}

export function updateDocumentationArtifactStagedId(
  docId: string,
  stagedChangeId: string | null,
): DocumentationArtifactRecord {
  const ts = nowIso();
  getDb()
    .prepare('UPDATE documentation_artifacts SET staged_change_id = ?, updated_at = ? WHERE id = ?')
    .run(stagedChangeId, ts, docId);
  return getDocumentationArtifactById(docId)!;
}

function mapAutomationDefinitionRow(row: Record<string, unknown>): AutomationWorkflowDefinitionRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    key: String(row['key']),
    name: String(row['name']),
    description: String(row['description'] ?? ''),
    isBuiltIn: Number(row['is_built_in'] ?? 0) === 1,
    steps: safeJsonParse<AutomationStepDefinition[]>(row['steps_json'], []),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function upsertAutomationWorkflowDefinition(input: {
  id?: string;
  projectId: string;
  key: string;
  name: string;
  description: string;
  isBuiltIn: boolean;
  steps: AutomationStepDefinition[];
}): AutomationWorkflowDefinitionRecord {
  const db = getDb();
  const ts = nowIso();
  const existing = db
    .prepare('SELECT * FROM automation_workflow_definitions WHERE project_id = ? AND key = ?')
    .get(input.projectId, input.key) as Record<string, unknown> | undefined;

  if (existing) {
    db.prepare(
      `UPDATE automation_workflow_definitions
       SET name = ?, description = ?, is_built_in = ?, steps_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.name.slice(0, 160),
      input.description.slice(0, 1000),
      input.isBuiltIn ? 1 : 0,
      JSON.stringify(input.steps),
      ts,
      String(existing['id']),
    );
    return getAutomationWorkflowDefinitionById(String(existing['id']))!;
  }

  const id = input.id || newId('awdef');
  db.prepare(
    `INSERT INTO automation_workflow_definitions
      (id, project_id, key, name, description, is_built_in, steps_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.projectId,
    input.key.slice(0, 80),
    input.name.slice(0, 160),
    input.description.slice(0, 1000),
    input.isBuiltIn ? 1 : 0,
    JSON.stringify(input.steps),
    ts,
    ts,
  );
  return getAutomationWorkflowDefinitionById(id)!;
}

export function getAutomationWorkflowDefinitionById(
  definitionId: string,
): AutomationWorkflowDefinitionRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM automation_workflow_definitions WHERE id = ?')
    .get(definitionId) as Record<string, unknown> | undefined;
  return row ? mapAutomationDefinitionRow(row) : null;
}

export function assertAutomationDefinitionBelongsToProject(
  definitionId: string,
  projectId: string,
): AutomationWorkflowDefinitionRecord {
  const def = getAutomationWorkflowDefinitionById(definitionId);
  if (!def || def.projectId !== projectId) {
    throw new Error('Workspace isolation violation: automation definition does not belong to the requested project.');
  }
  return def;
}

export function listAutomationWorkflowDefinitions(projectId: string): AutomationWorkflowDefinitionRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM automation_workflow_definitions WHERE project_id = ? ORDER BY is_built_in DESC, updated_at DESC')
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map(mapAutomationDefinitionRow);
}

function mapAutomationRunRow(row: Record<string, unknown>): AutomationWorkflowRunRecord {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    definitionId: String(row['definition_id']),
    workflowName: String(row['workflow_name']),
    status: String(row['status']) as AutomationWorkflowRunRecord['status'],
    currentStepIndex: Number(row['current_step_index'] ?? 0),
    steps: safeJsonParse<AutomationStepRunRecord[]>(row['steps_json'], []),
    summary: String(row['summary'] ?? ''),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    finishedAt: row['finished_at'] ? String(row['finished_at']) : null,
  };
}

export function createAutomationWorkflowRunRecord(input: {
  projectId: string;
  definitionId: string;
  workflowName: string;
  steps: AutomationStepRunRecord[];
}): AutomationWorkflowRunRecord {
  const id = newId('awrun');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO automation_workflow_runs
        (id, project_id, definition_id, workflow_name, status, current_step_index, steps_json, summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, '', ?, ?)`,
    )
    .run(id, input.projectId, input.definitionId, input.workflowName, JSON.stringify(input.steps), ts, ts);
  return getAutomationWorkflowRunById(id)!;
}

export function getAutomationWorkflowRunById(runId: string): AutomationWorkflowRunRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM automation_workflow_runs WHERE id = ?')
    .get(runId) as Record<string, unknown> | undefined;
  return row ? mapAutomationRunRow(row) : null;
}

export function assertAutomationRunBelongsToProject(
  runId: string,
  projectId: string,
): AutomationWorkflowRunRecord {
  const run = getAutomationWorkflowRunById(runId);
  if (!run || run.projectId !== projectId) {
    throw new Error('Workspace isolation violation: automation workflow run does not belong to the requested project.');
  }
  return run;
}

export function listAutomationWorkflowRuns(projectId: string, limit = 30): AutomationWorkflowRunRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM automation_workflow_runs WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>;
  return rows.map(mapAutomationRunRow);
}

export function updateAutomationWorkflowRunRecord(
  runId: string,
  patch: Partial<{
    status: AutomationWorkflowRunRecord['status'];
    currentStepIndex: number;
    steps: AutomationStepRunRecord[];
    summary: string;
    finishedAt: string | null;
  }>,
): AutomationWorkflowRunRecord {
  const existing = getAutomationWorkflowRunById(runId);
  if (!existing) throw new Error('Automation workflow run not found.');
  const ts = nowIso();
  const next: AutomationWorkflowRunRecord = {
    ...existing,
    ...patch,
    updatedAt: ts,
  };
  getDb()
    .prepare(
      `UPDATE automation_workflow_runs
       SET status = ?, current_step_index = ?, steps_json = ?, summary = ?, updated_at = ?, finished_at = ?
       WHERE id = ?`,
    )
    .run(
      next.status,
      next.currentStepIndex,
      JSON.stringify(next.steps),
      next.summary.slice(0, 4000),
      ts,
      next.finishedAt,
      runId,
    );
  return next;
}

export function saveHealthSnapshot(snapshot: ProjectHealthSnapshot): void {
  getDb()
    .prepare(
      `INSERT INTO health_snapshots (id, project_id, overall_score, snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(snapshot.id, snapshot.projectId, snapshot.overallScore, JSON.stringify(snapshot), snapshot.generatedAt);
}

export function getLatestHealthSnapshot(projectId: string): ProjectHealthSnapshot | null {
  const row = getDb()
    .prepare('SELECT snapshot_json FROM health_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  return row ? safeJsonParse<ProjectHealthSnapshot | null>(row['snapshot_json'], null) : null;
}

export function listHealthSnapshots(projectId: string, limit = 15): ProjectHealthSnapshot[] {
  const rows = getDb()
    .prepare('SELECT snapshot_json FROM health_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(projectId, Math.max(1, Math.min(60, limit))) as Array<Record<string, unknown>>;
  return rows
    .map((r) => safeJsonParse<ProjectHealthSnapshot | null>(r['snapshot_json'], null))
    .filter((item): item is ProjectHealthSnapshot => Boolean(item));
}

// --- Phase 12: IDE Workspace State, Layout, Shortcuts & Local Extensions ---

export const DEFAULT_IDE_LAYOUT_PREFERENCES: IdeLayoutPreferences = {
  sidebarWidth: 256,
  explorerWidth: 280,
  bottomPanelHeight: 240,
  rightPanelWidth: 320,
  showSidebar: true,
  showExplorer: true,
  showBottomPanel: false,
  bottomPanelTab: 'terminal',
  showRightPanel: false,
  rightPanelTab: 'outline',
  editorFocusMode: false,
  fullscreenWorkspace: false,
};

export const DEFAULT_KEYBOARD_SHORTCUTS: KeyboardShortcutBinding[] = [
  { commandId: 'command_palette', label: 'Open Command Palette', category: 'General', keys: 'Ctrl+Shift+P', defaultKeys: 'Ctrl+Shift+P' },
  { commandId: 'quick_open', label: 'Quick Open File', category: 'Navigation', keys: 'Ctrl+P', defaultKeys: 'Ctrl+P' },
  { commandId: 'workspace_search', label: 'Search Across Project', category: 'Search', keys: 'Ctrl+Shift+F', defaultKeys: 'Ctrl+Shift+F' },
  { commandId: 'file_find', label: 'Find in Current File', category: 'Editor', keys: 'Ctrl+F', defaultKeys: 'Ctrl+F' },
  { commandId: 'file_replace', label: 'Find & Replace in File', category: 'Editor', keys: 'Ctrl+H', defaultKeys: 'Ctrl+H' },
  { commandId: 'save_file', label: 'Save Active File', category: 'Editor', keys: 'Ctrl+S', defaultKeys: 'Ctrl+S' },
  { commandId: 'save_all', label: 'Save All Dirty Files', category: 'Editor', keys: 'Ctrl+Shift+S', defaultKeys: 'Ctrl+Shift+S' },
  { commandId: 'toggle_terminal', label: 'Toggle Integrated Terminal', category: 'Layout', keys: 'Ctrl+`', defaultKeys: 'Ctrl+`' },
  { commandId: 'toggle_sidebar', label: 'Toggle Primary Sidebar', category: 'Layout', keys: 'Ctrl+B', defaultKeys: 'Ctrl+B' },
  { commandId: 'go_to_line', label: 'Go to Line', category: 'Navigation', keys: 'Ctrl+G', defaultKeys: 'Ctrl+G' },
  { commandId: 'toggle_focus_mode', label: 'Toggle Editor Focus Mode', category: 'Layout', keys: 'Ctrl+Shift+M', defaultKeys: 'Ctrl+Shift+M' },
];

export function getIdeWorkspaceState(projectId: string): IdeWorkspaceStateRecord {
  const row = getDb()
    .prepare('SELECT * FROM ide_workspace_state WHERE project_id = ?')
    .get(projectId) as Record<string, unknown> | undefined;
  if (!row) {
    return {
      projectId,
      favorites: [],
      recentOpens: [],
      openTabs: [],
      activeTabPath: null,
      updatedAt: nowIso(),
    };
  }
  return {
    projectId: String(row['project_id']),
    favorites: safeJsonParse<string[]>(row['favorites_json'], []),
    recentOpens: safeJsonParse<Array<{ path: string; openedAt: string }>>(row['recent_opens_json'], []),
    openTabs: safeJsonParse<IdeEditorTab[]>(row['open_tabs_json'], []),
    activeTabPath: row['active_tab_path'] ? String(row['active_tab_path']) : null,
    updatedAt: String(row['updated_at']),
  };
}

function saveIdeWorkspaceState(state: IdeWorkspaceStateRecord): IdeWorkspaceStateRecord {
  const ts = nowIso();
  const next: IdeWorkspaceStateRecord = { ...state, updatedAt: ts };
  getDb()
    .prepare(
      `INSERT INTO ide_workspace_state
        (project_id, favorites_json, recent_opens_json, open_tabs_json, active_tab_path, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         favorites_json = excluded.favorites_json,
         recent_opens_json = excluded.recent_opens_json,
         open_tabs_json = excluded.open_tabs_json,
         active_tab_path = excluded.active_tab_path,
         updated_at = excluded.updated_at`,
    )
    .run(
      next.projectId,
      JSON.stringify(next.favorites),
      JSON.stringify(next.recentOpens),
      JSON.stringify(next.openTabs),
      next.activeTabPath,
      next.updatedAt,
    );
  return next;
}

export function recordIdeRecentOpen(projectId: string, relPath: string): IdeWorkspaceStateRecord {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const state = getIdeWorkspaceState(projectId);
  const filtered = state.recentOpens.filter((item) => item.path !== clean);
  filtered.unshift({ path: clean, openedAt: nowIso() });
  state.recentOpens = filtered.slice(0, 25);
  return saveIdeWorkspaceState(state);
}

export function toggleIdeFavorite(projectId: string, relPath: string): {
  state: IdeWorkspaceStateRecord;
  favorited: boolean;
} {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const state = getIdeWorkspaceState(projectId);
  const exists = state.favorites.includes(clean);
  state.favorites = exists
    ? state.favorites.filter((p) => p !== clean)
    : [clean, ...state.favorites].slice(0, 100);
  return {
    state: saveIdeWorkspaceState(state),
    favorited: !exists,
  };
}

export function updateIdeOpenTabs(
  projectId: string,
  tabs: IdeEditorTab[],
  activeTabPath: string | null,
): IdeWorkspaceStateRecord {
  const state = getIdeWorkspaceState(projectId);
  state.openTabs = tabs.slice(0, 40).map((t) => ({
    path: t.path.replace(/\\/g, '/').replace(/^\/+/, ''),
    pinned: Boolean(t.pinned),
    readOnly: Boolean(t.readOnly),
    scrollTop: typeof t.scrollTop === 'number' ? t.scrollTop : undefined,
    cursorLine: typeof t.cursorLine === 'number' ? t.cursorLine : undefined,
    cursorCol: typeof t.cursorCol === 'number' ? t.cursorCol : undefined,
  }));
  state.activeTabPath = activeTabPath ? activeTabPath.replace(/\\/g, '/').replace(/^\/+/, '') : null;
  return saveIdeWorkspaceState(state);
}

export function getIdeLayoutPreferences(): IdeLayoutPreferences {
  const raw = getAppSetting('ide_layout_prefs');
  const parsed = safeJsonParse<Partial<IdeLayoutPreferences>>(raw, {});
  return {
    ...DEFAULT_IDE_LAYOUT_PREFERENCES,
    ...parsed,
    sidebarWidth: Math.max(180, Math.min(420, Number(parsed.sidebarWidth ?? DEFAULT_IDE_LAYOUT_PREFERENCES.sidebarWidth))),
    explorerWidth: Math.max(200, Math.min(520, Number(parsed.explorerWidth ?? DEFAULT_IDE_LAYOUT_PREFERENCES.explorerWidth))),
    bottomPanelHeight: Math.max(140, Math.min(520, Number(parsed.bottomPanelHeight ?? DEFAULT_IDE_LAYOUT_PREFERENCES.bottomPanelHeight))),
    rightPanelWidth: Math.max(240, Math.min(560, Number(parsed.rightPanelWidth ?? DEFAULT_IDE_LAYOUT_PREFERENCES.rightPanelWidth))),
  };
}

export function saveIdeLayoutPreferences(patch: Partial<IdeLayoutPreferences>): IdeLayoutPreferences {
  const current = getIdeLayoutPreferences();
  const next: IdeLayoutPreferences = {
    ...current,
    ...patch,
    sidebarWidth: Math.max(180, Math.min(420, Number(patch.sidebarWidth ?? current.sidebarWidth))),
    explorerWidth: Math.max(200, Math.min(520, Number(patch.explorerWidth ?? current.explorerWidth))),
    bottomPanelHeight: Math.max(140, Math.min(520, Number(patch.bottomPanelHeight ?? current.bottomPanelHeight))),
    rightPanelWidth: Math.max(240, Math.min(560, Number(patch.rightPanelWidth ?? current.rightPanelWidth))),
  };
  setAppSetting('ide_layout_prefs', JSON.stringify(next));
  return next;
}

export function resetIdeLayoutPreferences(): IdeLayoutPreferences {
  setAppSetting('ide_layout_prefs', JSON.stringify(DEFAULT_IDE_LAYOUT_PREFERENCES));
  return { ...DEFAULT_IDE_LAYOUT_PREFERENCES };
}

export function getKeyboardShortcuts(): KeyboardShortcutBinding[] {
  const raw = getAppSetting('ide_keyboard_shortcuts');
  const saved = safeJsonParse<Record<string, string>>(raw, {});
  return DEFAULT_KEYBOARD_SHORTCUTS.map((def) => ({
    ...def,
    keys: typeof saved[def.commandId] === 'string' && saved[def.commandId].trim() ? saved[def.commandId].trim() : def.defaultKeys,
  }));
}

export function saveKeyboardShortcuts(bindings: Array<{ commandId: string; keys: string }>): KeyboardShortcutBinding[] {
  const allowedIds = new Set(DEFAULT_KEYBOARD_SHORTCUTS.map((s) => s.commandId));
  const currentMap: Record<string, string> = {};
  for (const b of getKeyboardShortcuts()) {
    currentMap[b.commandId] = b.keys;
  }
  for (const item of bindings) {
    if (!allowedIds.has(item.commandId)) continue;
    const normalized = item.keys.trim();
    if (!normalized) {
      throw new Error(`Shortcut for "${item.commandId}" cannot be empty.`);
    }
    currentMap[item.commandId] = normalized;
  }
  // Enforce zero duplicate active shortcuts
  const seen = new Map<string, string>();
  for (const [cmdId, combo] of Object.entries(currentMap)) {
    const key = combo.toLowerCase();
    const conflictCmd = seen.get(key);
    if (conflictCmd) {
      throw new Error(`Duplicate keyboard shortcut "${combo}" assigned to both "${conflictCmd}" and "${cmdId}".`);
    }
    seen.set(key, cmdId);
  }
  setAppSetting('ide_keyboard_shortcuts', JSON.stringify(currentMap));
  return getKeyboardShortcuts();
}

export function resetKeyboardShortcuts(): KeyboardShortcutBinding[] {
  setAppSetting('ide_keyboard_shortcuts', '{}');
  return DEFAULT_KEYBOARD_SHORTCUTS.map((s) => ({ ...s }));
}

function mapLocalExtensionRow(row: Record<string, unknown>): LocalExtensionRecord {
  const manifest = safeJsonParse<LocalExtensionManifest>(row['manifest_json'], {
    id: String(row['id']),
    name: String(row['name']),
    version: String(row['version']),
    description: String(row['description'] ?? ''),
    author: String(row['author'] ?? 'Local'),
    minSmartCodeVersion: String(row['min_smartcode_version'] ?? '1.0.0'),
    permissions: safeJsonParse<ExtensionPermission[]>(row['permissions_json'], []),
  });
  return {
    id: String(row['id']),
    name: String(row['name']),
    version: String(row['version']),
    description: String(row['description'] ?? ''),
    author: String(row['author'] ?? 'Local'),
    minSmartCodeVersion: String(row['min_smartcode_version'] ?? '1.0.0'),
    sourceType: row['source_type'] === 'builtin' ? 'builtin' : 'local_package',
    sourcePath: String(row['source_path'] ?? ''),
    permissions: safeJsonParse<ExtensionPermission[]>(row['permissions_json'], []),
    manifest,
    settingsValues: safeJsonParse<Record<string, boolean | string | number>>(row['settings_values_json'], {}),
    enabled: Number(row['enabled'] ?? 1) === 1,
    executionNotice:
      'Metadata & declarative contribution registry only. Arbitrary third-party code execution is disabled by SmartCode security policy.',
    installedAt: String(row['installed_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function listLocalExtensions(): LocalExtensionRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM local_extensions ORDER BY source_type ASC, name ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapLocalExtensionRow);
}

export function getLocalExtensionById(id: string): LocalExtensionRecord | null {
  const row = getDb()
    .prepare('SELECT * FROM local_extensions WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapLocalExtensionRow(row) : null;
}

export function upsertLocalExtension(input: {
  manifest: LocalExtensionManifest;
  sourceType: 'builtin' | 'local_package';
  sourcePath: string;
  enabled?: boolean;
  settingsValues?: Record<string, boolean | string | number>;
}): LocalExtensionRecord {
  const existing = getLocalExtensionById(input.manifest.id);
  const ts = nowIso();
  const defaults: Record<string, boolean | string | number> = {};
  for (const field of input.manifest.contributes?.settings ?? []) {
    defaults[field.key] = field.defaultValue;
  }
  const mergedSettings = {
    ...defaults,
    ...(existing?.settingsValues ?? {}),
    ...(input.settingsValues ?? {}),
  };
  const enabled = input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true);

  getDb()
    .prepare(
      `INSERT INTO local_extensions
        (id, name, version, description, author, min_smartcode_version, source_type, source_path, manifest_json, permissions_json, settings_values_json, enabled, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         version = excluded.version,
         description = excluded.description,
         author = excluded.author,
         min_smartcode_version = excluded.min_smartcode_version,
         source_type = excluded.source_type,
         source_path = excluded.source_path,
         manifest_json = excluded.manifest_json,
         permissions_json = excluded.permissions_json,
         settings_values_json = excluded.settings_values_json,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    )
    .run(
      input.manifest.id,
      input.manifest.name,
      input.manifest.version,
      input.manifest.description,
      input.manifest.author,
      input.manifest.minSmartCodeVersion,
      input.sourceType,
      input.sourcePath,
      JSON.stringify(input.manifest),
      JSON.stringify(input.manifest.permissions),
      JSON.stringify(mergedSettings),
      enabled ? 1 : 0,
      existing?.installedAt ?? ts,
      ts,
    );
  return getLocalExtensionById(input.manifest.id)!;
}

export function setLocalExtensionEnabled(id: string, enabled: boolean): LocalExtensionRecord {
  const existing = getLocalExtensionById(id);
  if (!existing) throw new Error(`Extension "${id}" not found.`);
  getDb()
    .prepare('UPDATE local_extensions SET enabled = ?, updated_at = ? WHERE id = ?')
    .run(enabled ? 1 : 0, nowIso(), id);
  return getLocalExtensionById(id)!;
}

export function updateLocalExtensionSettings(
  id: string,
  settingsValues: Record<string, boolean | string | number>,
): LocalExtensionRecord {
  const existing = getLocalExtensionById(id);
  if (!existing) throw new Error(`Extension "${id}" not found.`);
  const next = { ...existing.settingsValues, ...settingsValues };
  getDb()
    .prepare('UPDATE local_extensions SET settings_values_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(next), nowIso(), id);
  return getLocalExtensionById(id)!;
}

export function deleteLocalExtension(id: string): boolean {
  const res = getDb().prepare('DELETE FROM local_extensions WHERE id = ?').run(id);
  return Number(res.changes ?? 0) > 0;
}


