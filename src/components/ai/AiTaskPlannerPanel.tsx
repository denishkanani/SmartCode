import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { GitMerge, ListChecks, Play, RotateCcw } from 'lucide-react';
import { apiRequest, formatRelativeTime, phase9Api } from '../../lib/api';
import type { TaskRecord } from '../../types/smartcode';

interface AiTaskPlannerPanelProps {
  projectId: string;
  activeSessionId: string | null;
  onRefreshDashboard: () => void;
}

export function AiTaskPlannerPanel({
  projectId,
  activeSessionId,
  onRefreshDashboard,
}: AiTaskPlannerPanelProps) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [requirement, setRequirement] = useState('');
  const provider = 'gemini' as const;
  const [planning, setPlanning] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [depDrafts, setDepDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      const res = await apiRequest<{ tasks: TaskRecord[] }>(`/api/projects/${projectId}/tasks`);
      setTasks(res.tasks);
      const drafts: Record<string, string> = {};
      for (const t of res.tasks) {
        drafts[t.id] = (t.dependsOnTaskIds || []).join(', ');
      }
      setDepDrafts(drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load planned tasks');
    }
  }, [projectId]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const handleDecompose = async (e: FormEvent) => {
    e.preventDefault();
    if (!requirement.trim()) return;
    setPlanning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase9Api.decomposeTasks(projectId, {
        requirement: requirement.trim(),
        sessionId: activeSessionId,
        preferredProvider: provider,
      });
      setRequirement('');
      setNotice(
        `Created parent task "${res.parentTask.title}" with ${res.subtasks.length} dependent subtask(s) (${res.blockedCount} blocked awaiting prerequisites).`,
      );
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Task decomposition failed');
    } finally {
      setPlanning(false);
    }
  };

  const handleSaveDependencies = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    setNotice(null);
    try {
      const ids = (depDrafts[taskId] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase9Api.updateTaskDependencies(taskId, projectId, ids);
      setNotice(
        res.task.blockedReason
          ? `Updated dependencies — task blocked: ${res.task.blockedReason}`
          : `Updated dependencies for "${res.task.title}".`,
      );
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dependency update rejected');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleResume = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    setNotice(null);
    try {
      const res = await phase9Api.resumeTask(projectId, taskId);
      setNotice(res.reason);
      await loadTasks();
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume task');
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <div className="space-y-6">
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-[#3B82F6]" />
          <h2 className="text-base font-semibold text-white">
            AI Requirement Decomposition & Dependency Planner
          </h2>
        </div>
        <p className="text-xs text-slate-400">
          Converts natural-language requirements into ordered parent/subtask hierarchies in SQLite, detects dependency blockers, prevents circular dependencies, and supports safe task resumption.
        </p>

        <form onSubmit={handleDecompose} className="space-y-3 text-xs">
          <textarea
            aria-label="Natural-language requirement"
            rows={3}
            value={requirement}
            onChange={(e) => setRequirement(e.target.value)}
            placeholder="Describe a multi-part feature (e.g., Implement OAuth token refresh, add SQLite persistence migration, and cover edge cases with integration tests.)"
            className="w-full p-3 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-emerald-400 font-medium">
              Local Requirement Decomposer
            </span>
            <button
              type="submit"
              disabled={planning || !requirement.trim()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <GitMerge className="w-3.5 h-3.5" />
              <span>{planning ? 'Decomposing...' : 'Decompose Requirement'}</span>
            </button>
          </div>
        </form>

        {notice && (
          <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-lg">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
      </section>

      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Task Dependency Graph ({tasks.length})</h3>
          <span className="text-xs font-mono tabular-nums text-amber-400">
            {tasks.filter((t) => Boolean(t.blockedReason)).length} blocked
          </span>
        </div>

        <div className="divide-y divide-slate-800/70">
          {tasks.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No tasks recorded for this workspace yet.</div>
          ) : (
            tasks.map((task) => (
              <div key={task.id} className="p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-white flex flex-wrap items-center gap-2">
                      <span>{task.title}</span>
                      <span className="font-mono text-[11px] text-slate-500">{task.id}</span>
                    </div>
                    {task.description && (
                      <p className="text-slate-400 mt-0.5">{task.description}</p>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span
                        className={
                          task.status === 'completed'
                            ? 'text-emerald-400 font-medium'
                            : task.status === 'failed' || task.status === 'interrupted'
                              ? 'text-rose-400 font-medium'
                              : 'text-slate-300'
                        }
                      >
                        {task.status.replace(/_/g, ' ')}
                      </span>
                      {task.parentTaskId && (
                        <>
                          <span>·</span>
                          <span className="font-mono">parent: {task.parentTaskId}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="font-mono tabular-nums">{formatRelativeTime(task.updatedAt)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {(task.status === 'interrupted' ||
                      task.status === 'failed' ||
                      task.status === 'pending') && (
                      <button
                        type="button"
                        disabled={busyTaskId === task.id}
                        onClick={() => void handleResume(task.id)}
                        className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded flex items-center gap-1 whitespace-nowrap"
                      >
                        {task.status === 'interrupted' ? (
                          <RotateCcw className="w-3 h-3" />
                        ) : (
                          <Play className="w-3 h-3" />
                        )}
                        <span>Resume / Check Blockers</span>
                      </button>
                    )}
                  </div>
                </div>

                {task.blockedReason && (
                  <div className="p-2 text-[11px] text-amber-300 bg-amber-950/25 border border-amber-800/50 rounded">
                    Blocked: {task.blockedReason}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <span className="text-[11px] text-slate-500 shrink-0">Depends on task IDs:</span>
                  <input
                    aria-label={`Dependencies for ${task.title}`}
                    type="text"
                    value={depDrafts[task.id] ?? ''}
                    onChange={(e) =>
                      setDepDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))
                    }
                    placeholder="Comma-separated task IDs (e.g., task_abc, task_def)"
                    className="flex-1 px-2.5 py-1 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded text-slate-300"
                  />
                  <button
                    type="button"
                    disabled={busyTaskId === task.id}
                    onClick={() => void handleSaveDependencies(task.id)}
                    className="px-2.5 py-1 text-[11px] text-slate-200 bg-slate-800 hover:bg-slate-700 rounded shrink-0"
                  >
                    Save Deps
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
