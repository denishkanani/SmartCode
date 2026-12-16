import {
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldAlert,
  FolderOpen,
  FileCode2,
  Activity,
  Workflow,
} from 'lucide-react';
import { formatRelativeTime } from '../lib/api';
import type { DashboardSummary, IntegrationStatus, NavSection } from '../types/smartcode';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  onNavigate: (section: NavSection) => void;
  onSelectProject?: (projectId: string) => void;
  onOpenWorkspaceFile?: (path: string) => void;
}

function statusTextTone(status: IntegrationStatus['status']): string {
  if (status === 'connected' || status === 'ready') return 'text-emerald-400';
  if (status === 'disconnected') return 'text-amber-400';
  if (status === 'error') return 'text-rose-400';
  return 'text-slate-400';
}

function statusLabel(status: IntegrationStatus['status']): string {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'ready':
      return 'Ready';
    case 'disconnected':
      return 'Not Connected';
    case 'error':
      return 'Error';
    default:
      return 'Requires Setup';
  }
}

export function DashboardView({
  summary,
  loading,
  onNavigate,
  onSelectProject,
  onOpenWorkspaceFile,
}: DashboardViewProps) {
  if (loading && !summary) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-24 bg-[#111827] border border-slate-800/80 rounded-xl" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-[#111827] border border-slate-800/80 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Unable to load dashboard summary.
      </div>
    );
  }

  const { activeProject, taskStats, currentTask, activeSession, integrations, gitStatus } = summary;
  const recentProjects = summary.recentProjects || [];
  const recentlyOpenedFiles = summary.recentlyOpenedFiles || [];
  const recentWorkflowRuns = summary.recentWorkflowRuns || [];
  const healthSnapshot = summary.projectHealthSnapshot || null;
  const diagSummary = summary.diagnosticsSummary || null;

  return (
    <div className="space-y-6">
      {/* Pending Approval Banner (only shown when real approvals exist) */}
      {summary.pendingApprovalsCount > 0 && (
        <div className="p-4 bg-amber-950/30 border border-amber-800/50 rounded-xl flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0" />
            <div>
              <div className="text-sm font-medium text-amber-200">
                {summary.pendingApprovalsCount} pending approval request
                {summary.pendingApprovalsCount === 1 ? '' : 's'}
              </div>
              <p className="text-xs text-amber-300/80">
                High-risk terminal commands, file deletions, or GitHub actions are paused until you
                review them.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('assistant')}
            className="px-3.5 py-2 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Review Approvals
          </button>
        </div>
      )}

      {/* Active Project & Progress Anchor */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>
                Active Local Workspace · {summary.projectsCount} total project
                {summary.projectsCount === 1 ? '' : 's'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400 font-medium">
                LOCAL MODE (Zero-API Policy Active)
              </span>
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
              {activeProject ? activeProject.name : 'No Workspace Selected'}
            </h1>
            {activeProject && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="font-mono text-slate-300 truncate max-w-xl">
                  {activeProject.rootPath}
                </span>
                <span aria-hidden="true">·</span>
                <span>{activeProject.techStack.join(', ')}</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('workspace')}
              className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg transition-colors whitespace-nowrap"
            >
              Open Files
            </button>
            <button
              type="button"
              onClick={() => onNavigate('assistant')}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5"
            >
              <span>Start AI Development</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-6 pt-5 border-t border-slate-800/80">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="text-slate-300 font-medium">Verified Task Completion</span>
            <span className="font-mono tabular-nums text-slate-200">
              {taskStats.completed} / {taskStats.total} ({taskStats.progressPercent}%)
            </span>
          </div>
          <div className="h-2 bg-[#0B0F17] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#3B82F6] transition-all duration-300"
              style={{ width: `${taskStats.progressPercent}%` }}
            />
          </div>
        </div>

        {/* KPI Row */}
        <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-4 pt-5 border-t border-slate-800/80">
          <div>
            <div className="text-xs text-slate-400">Completed Tasks</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-emerald-400">
              {taskStats.completed}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Pending &amp; Active</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
              {taskStats.pending + taskStats.inProgress}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Failed Tests</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-rose-400">
              {summary.failedTestsCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Diagnostics</div>
            <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-200">
              {diagSummary ? `${diagSummary.errors}E / ${diagSummary.warnings}W` : '0E / 0W'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Health Score</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-sky-400">
              {healthSnapshot && healthSnapshot.overallScore !== null
                ? `${healthSnapshot.overallScore}%`
                : 'N/A'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Terminal Sessions</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-200">
              {summary.openTerminalSessionsCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-400">Local Backups</div>
            <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-200">
              {summary.backupsCount}
            </div>
          </div>
        </div>
      </section>

      {/* Productivity Overview: Recent Projects, Recently Opened Files & Workflow Runs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <FolderOpen className="w-4 h-4 text-[#3B82F6]" />
              <h2>Recent Projects</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="text-xs text-[#60A5FA] hover:text-white"
            >
              All Projects
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {recentProjects.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">No projects created yet.</div>
            ) : (
              recentProjects.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    onSelectProject?.(p.id);
                    onNavigate('workspace');
                  }}
                  className="w-full px-5 py-3 text-left hover:bg-slate-800/40 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-100 truncate">{p.name}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{p.rootPath}</div>
                  </div>
                  <span className="text-[10px] font-mono text-slate-500 shrink-0">
                    {formatRelativeTime(p.updatedAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <FileCode2 className="w-4 h-4 text-[#3B82F6]" />
              <h2>Recently Opened Files</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('workspace')}
              className="text-xs text-[#60A5FA] hover:text-white"
            >
              IDE Workbench
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {recentlyOpenedFiles.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                Open files in the IDE Workbench to pin your quick-resume list here.
              </div>
            ) : (
              recentlyOpenedFiles.slice(0, 6).map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    if (onOpenWorkspaceFile) onOpenWorkspaceFile(f.path);
                    else onNavigate('workspace');
                  }}
                  className="w-full px-5 py-2.5 text-left hover:bg-slate-800/40 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="font-mono text-slate-200 truncate">{f.path}</span>
                  <span className="text-[10px] font-mono text-slate-500 shrink-0">
                    {formatRelativeTime(f.openedAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Workflow className="w-4 h-4 text-[#3B82F6]" />
              <h2>Recent Workflow Runs</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('dev_intelligence')}
              className="text-xs text-[#60A5FA] hover:text-white"
            >
              Dev Intelligence
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {recentWorkflowRuns.length === 0 ? (
              <div className="p-4 text-xs text-slate-500 flex items-center gap-2">
                <Activity className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>No local automation workflows executed yet.</span>
              </div>
            ) : (
              recentWorkflowRuns.slice(0, 5).map((run) => (
                <div key={run.id} className="px-5 py-2.5 text-xs flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-200 truncate">{run.workflowName}</div>
                    <div className="text-[11px] text-slate-500 truncate">{run.summary}</div>
                  </div>
                  <span
                    className={`text-[10px] font-mono shrink-0 ${
                      run.status === 'completed'
                        ? 'text-emerald-400'
                        : run.status === 'failed'
                          ? 'text-rose-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {run.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Two-column operational grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: Connected Services + Git/Session Status */}
        <div className="xl:col-span-7 space-y-6">
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Connected Services & Integrations</h2>
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="text-xs text-[#60A5FA] hover:text-white transition-colors whitespace-nowrap"
              >
                Manage Connections
              </button>
            </div>
            <div className="divide-y divide-slate-800/70">
              {integrations.map((item) => (
                <div
                  key={item.provider}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
                      <span>{item.name}</span>
                      {item.accountLabel && (
                        <>
                          <span className="text-slate-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs font-mono text-slate-400 truncate">
                            {item.accountLabel}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">{item.details}</p>
                  </div>
                  <div
                    className={`text-xs font-medium whitespace-nowrap shrink-0 ${statusTextTone(item.status)}`}
                  >
                    {statusLabel(item.status)}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Current Task & AI Session Status */}
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Active Task & Session Continuity</h2>
              <button
                type="button"
                onClick={() => onNavigate('sessions')}
                className="text-xs text-[#60A5FA] hover:text-white transition-colors whitespace-nowrap"
              >
                View All Sessions
              </button>
            </div>
            <div className="divide-y divide-slate-800/70">
              <div className="p-5">
                <div className="text-xs text-slate-400">Current Focus Task</div>
                {currentTask ? (
                  <div className="mt-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-medium text-white">{currentTask.title}</span>
                      <span className="text-xs text-slate-400 capitalize whitespace-nowrap">
                        {currentTask.status.replace('_', ' ')} · {currentTask.priority}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{currentTask.description}</p>
                  </div>
                ) : (
                  <p className="mt-1.5 text-xs text-slate-400">
                    All planned tasks are complete. Describe your next feature in the AI Coding
                    Assistant.
                  </p>
                )}
              </div>

              <div className="p-5">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span>Active AI Session</span>
                  {activeSession && (
                    <span className="font-mono tabular-nums">
                      {activeSession.messageCount} messages · {activeSession.status}
                    </span>
                  )}
                </div>
                {activeSession ? (
                  <div className="mt-1.5">
                    <div className="text-sm font-medium text-slate-100">{activeSession.title}</div>
                    <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                      {activeSession.summary ||
                        'Session memory is active. Context is retrieved from SQLite project memory.'}
                    </p>
                  </div>
                ) : (
                  <p className="mt-1.5 text-xs text-slate-400">No session started yet.</p>
                )}
              </div>

              <div className="p-5 flex items-center justify-between gap-4">
                <div>
                  <div className="text-xs text-slate-400">Local Git & GitHub Status</div>
                  <div className="mt-1 text-sm text-slate-200">
                    {gitStatus?.isGitRepo
                      ? `Branch ${gitStatus.branch || 'main'}${
                          gitStatus.upstream
                            ? ` (${gitStatus.upstream} ↑${gitStatus.ahead ?? 0} ↓${gitStatus.behind ?? 0})`
                            : ''
                        } · ${gitStatus.changedFiles.length} uncommitted change${
                          gitStatus.changedFiles.length === 1 ? '' : 's'
                        } · ${gitStatus.commits.length} local commit${
                          gitStatus.commits.length === 1 ? '' : 's'
                        }${gitStatus.inMergeConflict ? ' · MERGE CONFLICT' : ''}`
                      : 'Local Git repository not initialized yet'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('github')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg transition-colors whitespace-nowrap"
                >
                  Open GitHub
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Right: Running Commands, Recent File Changes, and Recent Activity */}
        <div className="xl:col-span-5 space-y-6">
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Running Commands & File Changes</h2>
              <button
                type="button"
                onClick={() => onNavigate('terminal')}
                className="text-xs text-[#60A5FA] hover:text-white transition-colors whitespace-nowrap"
              >
                Open Terminal
              </button>
            </div>
            <div className="divide-y divide-slate-800/70">
              <div className="px-5 py-3.5">
                <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                  <span>Active Terminal Processes</span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {summary.runningCommands.length} running
                  </span>
                </div>
                {summary.runningCommands.length === 0 ? (
                  <div className="text-xs text-slate-500">No terminal commands currently executing.</div>
                ) : (
                  <div className="space-y-1.5">
                    {summary.runningCommands.map((cmd) => (
                      <div key={cmd.logId} className="flex items-center justify-between gap-2 text-xs">
                        <code className="font-mono text-amber-300 truncate">{cmd.command}</code>
                        <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                          {formatRelativeTime(cmd.startedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="px-5 py-3.5">
                <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                  <span>Recent File Changes</span>
                  <button
                    type="button"
                    onClick={() => onNavigate('workspace')}
                    className="text-[11px] text-[#60A5FA] hover:text-white"
                  >
                    Inspect Files
                  </button>
                </div>
                {summary.recentFileChanges.length === 0 ? (
                  <div className="text-xs text-slate-500">No file modifications recorded yet.</div>
                ) : (
                  <div className="space-y-1.5 max-h-32 overflow-y-auto">
                    {summary.recentFileChanges.slice(0, 5).map((chg) => (
                      <div key={chg.id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-300 truncate">{chg.message}</span>
                        <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                          {formatRelativeTime(chg.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Recent Activity</h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {summary.recentActivity.length} events
              </span>
            </div>
            <div className="divide-y divide-slate-800/70 flex-1 overflow-y-auto max-h-[380px]">
              {summary.recentActivity.length === 0 ? (
                <div className="p-6 text-xs text-slate-400">No recorded activity yet.</div>
              ) : (
                summary.recentActivity.map((act) => (
                  <div key={act.id} className="px-5 py-3 flex items-start gap-3">
                    {act.severity === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                    ) : act.severity === 'error' || act.severity === 'warning' ? (
                      <AlertTriangle
                        className={`w-4 h-4 mt-0.5 shrink-0 ${
                          act.severity === 'error' ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      />
                    ) : (
                      <Clock className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs text-slate-200 leading-relaxed">{act.message}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        <span className="capitalize">{act.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono tabular-nums">
                          {formatRelativeTime(act.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
