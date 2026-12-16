import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Bug, Plus, RotateCcw, Sparkles, TerminalSquare } from 'lucide-react';
import { apiRequest, formatRelativeTime, phase9Api } from '../lib/api';
import type {
  DebuggingIncidentRecord,
  ProjectRecord,
  TaskRecord,
  TerminalLogRecord,
} from '../types/smartcode';

interface TasksViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  onOpenWorkbench?: () => void;
}

const FILTERS: Array<{ id: 'all' | 'active' | TaskRecord['status']; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'active', label: 'Active / Running' },
  { id: 'waiting_for_review', label: 'Review' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
];

export function TasksView({ project, onRefreshDashboard, onOpenWorkbench }: TasksViewProps) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [incidents, setIncidents] = useState<DebuggingIncidentRecord[]>([]);
  const [recentTerminalLogs, setRecentTerminalLogs] = useState<TerminalLogRecord[]>([]);
  const [filter, setFilter] = useState<'all' | 'active' | TaskRecord['status']>('all');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [error, setError] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    if (!project) return;
    try {
      const [taskRes, dbgRes, termRes] = await Promise.all([
        apiRequest<{ tasks: TaskRecord[] }>(`/api/projects/${project.id}/tasks`),
        apiRequest<{ incidents: DebuggingIncidentRecord[] }>(
          `/api/projects/${project.id}/debugging/incidents?limit=25`,
        ).catch(() => ({ incidents: [] })),
        apiRequest<{ logs: TerminalLogRecord[] }>(
          `/api/projects/${project.id}/terminal/logs?limit=12`,
        ).catch(() => ({ logs: [] })),
      ]);
      setTasks(taskRes.tasks);
      setIncidents(dbgRes.incidents);
      setRecentTerminalLogs(termRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tasks');
    }
  }, [project]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const handleAddTask = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !title.trim()) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/tasks`, {
        method: 'POST',
        body: { title: title.trim(), description: description.trim(), priority },
      });
      setTitle('');
      setDescription('');
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create task');
    }
  };

  const handleStatusChange = async (taskId: string, status: TaskRecord['status']) => {
    try {
      await apiRequest(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: { status },
      });
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update task');
    }
  };

  const handleResumeTask = async (taskId: string) => {
    if (!project) return;
    setError(null);
    try {
      const res = await phase9Api.resumeTask(project.id, taskId);
      if (!res.resumed) {
        setError(res.reason);
      }
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume task');
    }
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a project to manage development tasks.
      </div>
    );
  }

  const activeStatuses = new Set<TaskRecord['status']>([
    'queued',
    'analyzing',
    'waiting_for_authorization',
    'running',
    'in_progress',
    'applying_changes',
    'verifying',
  ]);
  const filtered =
    filter === 'all'
      ? tasks
      : filter === 'active'
        ? tasks.filter((t) => activeStatuses.has(t.status))
        : tasks.filter((t) => t.status === filter);

  return (
    <div className="space-y-6">
      {/* Add Task Bar */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold text-white">Task Manager</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Tasks created manually or decomposed by the AI Coding Engine persist in local SQLite with
              linked debugging incidents, dependency blockers, and terminal verification state.
            </p>
          </div>
          {onOpenWorkbench && (
            <button
              type="button"
              onClick={onOpenWorkbench}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#3B82F6]" />
              <span>AI Task Planner</span>
            </button>
          )}
        </div>

        <form onSubmit={handleAddTask} className="mt-4 grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <input
            aria-label="Task title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Task title"
            className="md:col-span-4 px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
          />
          <input
            aria-label="Task description"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Verification criteria or details"
            className="md:col-span-5 px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
          />
          <select
            aria-label="Task priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value as 'low' | 'medium' | 'high')}
            className="md:col-span-1 px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
          >
            <option value="high">High</option>
            <option value="medium">Med</option>
            <option value="low">Low</option>
          </select>
          <button
            type="submit"
            className="md:col-span-2 px-3 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Task</span>
          </button>
        </form>

        {error && (
          <div role="alert" className="mt-3 p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
      </section>

      {/* Task List with Segmented Filters */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  filter === f.id ? 'bg-[#1E293B] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {filtered.length} task{filtered.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="divide-y divide-slate-800/70">
          {filtered.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No tasks match the selected filter.</div>
          ) : (
            filtered.map((task) => {
              const linkedIncidents = incidents.filter((inc) => inc.taskId === task.id);
              return (
                <div key={task.id} className="p-5 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-white">{task.title}</div>
                    {task.description && (
                      <p className="text-xs text-slate-400 mt-1">{task.description}</p>
                    )}
                    <div className="mt-2 text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                      <span
                        className={
                          task.status === 'completed'
                            ? 'text-emerald-400 font-medium'
                            : task.status === 'failed' ||
                                task.status === 'interrupted' ||
                                task.status === 'cancelled'
                              ? 'text-rose-400 font-medium'
                              : task.status === 'waiting_for_review' ||
                                  task.status === 'waiting_for_authorization'
                                ? 'text-amber-400 font-medium'
                                : 'text-slate-300'
                        }
                      >
                        {task.status.replace(/_/g, ' ')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{task.priority} priority</span>
                      {task.filesTouched.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-400">
                            {task.filesTouched.join(', ')}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatRelativeTime(task.updatedAt)}</span>
                    </div>

                    {task.blockedReason && (
                      <div className="mt-2 p-2 text-[11px] text-amber-300 bg-amber-950/30 border border-amber-800/50 rounded">
                        Blocked: {task.blockedReason}
                      </div>
                    )}

                    {task.dependsOnTaskIds && task.dependsOnTaskIds.length > 0 && (
                      <div className="mt-1.5 text-[11px] font-mono text-slate-500">
                        Depends on: {task.dependsOnTaskIds.join(', ')}
                      </div>
                    )}

                    {task.verificationOutput && (
                      <pre className="mt-2.5 p-2.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-300 whitespace-pre-wrap">
                        {task.verificationOutput}
                      </pre>
                    )}

                    {linkedIncidents.length > 0 && (
                      <div className="mt-3 space-y-1.5">
                        {linkedIncidents.map((inc) => (
                          <div
                            key={inc.id}
                            className="p-2.5 text-[11px] bg-[#0B0F17] border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Bug
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  inc.resolutionStatus === 'resolved'
                                    ? 'text-emerald-400'
                                    : inc.resolutionStatus === 'retry_limit_reached' ||
                                        inc.resolutionStatus === 'failed'
                                      ? 'text-rose-400'
                                      : 'text-amber-400'
                                }`}
                              />
                              <span className="font-mono text-slate-200 truncate">
                                {inc.errorCategory}: {inc.commandExecuted}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 font-mono text-slate-400 shrink-0">
                              <span>
                                {inc.resolutionStatus.replace(/_/g, ' ')} ({inc.attemptCount}/
                                {inc.maxRetries})
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label htmlFor={`task-status-${task.id}`} className="sr-only">
                      Status for {task.title}
                    </label>
                    <select
                      id={`task-status-${task.id}`}
                      value={task.status}
                      onChange={(e) =>
                        void handleStatusChange(task.id, e.target.value as TaskRecord['status'])
                      }
                      className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
                    >
                      <option value="pending">Pending</option>
                      <option value="queued">Queued</option>
                      <option value="analyzing">Analyzing</option>
                      <option value="waiting_for_authorization">Waiting for Authorization</option>
                      <option value="running">Running</option>
                      <option value="in_progress">In Progress</option>
                      <option value="waiting_for_review">Waiting for Review</option>
                      <option value="applying_changes">Applying Changes</option>
                      <option value="verifying">Verifying</option>
                      <option value="completed">Completed</option>
                      <option value="failed">Failed</option>
                      <option value="cancelled">Cancelled</option>
                      <option value="interrupted">Interrupted</option>
                    </select>
                    {(task.status === 'failed' ||
                      task.status === 'interrupted' ||
                      task.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={() => void handleResumeTask(task.id)}
                        className="px-2.5 py-1.5 text-xs font-medium text-amber-200 bg-amber-950/50 hover:bg-amber-900/60 border border-amber-800/60 rounded-lg flex items-center gap-1 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Resume</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Recent Terminal & Debugging Timeline */}
      {(incidents.length > 0 || recentTerminalLogs.length > 0) && (
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <TerminalSquare className="w-4 h-4 text-[#3B82F6]" />
            <span>Recent Terminal Verification & Debugging Activity</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {recentTerminalLogs.slice(0, 4).map((log) => (
              <div
                key={log.id}
                className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg flex items-center justify-between gap-2"
              >
                <span className="font-mono text-slate-200 truncate">{log.command}</span>
                <span
                  className={`font-mono text-[11px] shrink-0 ${
                    log.status === 'completed'
                      ? 'text-emerald-400'
                      : log.status === 'failed'
                        ? 'text-rose-400'
                        : 'text-amber-400'
                  }`}
                >
                  {log.status} {log.exitCode !== null ? `(${log.exitCode})` : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
