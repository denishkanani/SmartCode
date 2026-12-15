import { useCallback, useEffect, useState } from 'react';
import {
  Cpu,
  RefreshCw,
  ShieldCheck,
  FileCode2,
  GitBranch,
  FolderTree,
  Package,
  TestTube2,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import type { ProjectContextOverview, ProjectRecord } from '../types/smartcode';

interface ProjectContextPanelProps {
  project: ProjectRecord;
  onSelectFile?: (filePath: string) => void;
}

export function ProjectContextPanel({ project, onSelectFile }: ProjectContextPanelProps) {
  const [overview, setOverview] = useState<ProjectContextOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadContext = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ overview: ProjectContextOverview }>(
        `/api/projects/${project.id}/context`,
      );
      setOverview(res.overview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load project context');
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await apiRequest<{ overview: ProjectContextOverview }>(
        `/api/projects/${project.id}/context/refresh`,
        { method: 'POST' },
      );
      setOverview(res.overview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Context analysis failed');
    } finally {
      setRefreshing(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
        Analyzing local workspace structure and manifests...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Cpu className="w-4 h-4 text-[#3B82F6] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Project Context Engine — {project.name}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Structured local analysis used to provide targeted AI context without uploading the
                full repository.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Analyzing...' : 'Analyze Project'}</span>
          </button>
        </div>

        {error && (
          <div className="mt-3 p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}

        {overview && (
          <>
            <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-[11px] text-slate-500">Indexed Files</div>
                <div className="mt-1 text-lg font-semibold font-mono text-white">
                  {overview.totalIndexedFiles}
                  {overview.truncatedIndex ? '+' : ''}
                </div>
              </div>
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-[11px] text-slate-500">Test Files</div>
                <div className="mt-1 text-lg font-semibold font-mono text-emerald-400">
                  {overview.testFiles.length}
                </div>
              </div>
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-[11px] text-slate-500">Git Branch</div>
                <div className="mt-1 text-sm font-semibold font-mono text-slate-200 truncate">
                  {overview.gitSummary.isGitRepo ? overview.gitSummary.branch || 'HEAD' : 'Not Git'}
                </div>
                {overview.gitSummary.isGitRepo && (
                  <div className="text-[11px] text-slate-500">
                    {overview.gitSummary.changedFilesCount} pending change(s)
                  </div>
                )}
              </div>
              <div className="p-3 bg-[#0B0F17] border border-emerald-900/50 rounded-lg">
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Secret Files Excluded</span>
                </div>
                <div className="mt-1 text-lg font-semibold font-mono text-emerald-300">
                  {overview.excludedSecretFilesCount}
                </div>
                <div className="text-[11px] text-slate-500">.env & private keys blocked</div>
              </div>
            </div>

            <div className="mt-4 p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1.5">
                <span>AI Context Summary</span>
                <span>Updated {formatRelativeTime(overview.generatedAt)}</span>
              </div>
              <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">
                {overview.summaryText}
              </pre>
            </div>
          </>
        )}
      </div>

      {overview && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Languages & Frameworks */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <FolderTree className="w-4 h-4 text-[#3B82F6]" />
              <h3>Languages & Frameworks</h3>
            </div>

            {overview.languages.length === 0 ? (
              <p className="text-xs text-slate-400">No recognized source languages indexed yet.</p>
            ) : (
              <div className="space-y-2">
                {overview.languages.map((lang) => (
                  <div key={lang.language} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-200">{lang.language}</span>
                      <span className="font-mono text-slate-400">
                        {lang.fileCount} files ({lang.percentage}%)
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#3B82F6] rounded-full"
                        style={{ width: `${Math.max(4, lang.percentage)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-3 border-t border-slate-800/80">
              <div className="text-xs text-slate-400 mb-2">Detected Frameworks & Tooling</div>
              <div className="flex flex-wrap gap-1.5">
                {overview.frameworks.length === 0 ? (
                  <span className="text-xs text-slate-500">Standard local project</span>
                ) : (
                  overview.frameworks.map((fw) => (
                    <span
                      key={fw}
                      className="px-2 py-0.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-700/80 text-slate-200 rounded"
                    >
                      {fw}
                    </span>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* Dependencies & Manifests */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Package className="w-4 h-4 text-[#3B82F6]" />
              <h3>Manifests & Dependencies</h3>
            </div>

            {overview.manifests.length > 0 && (
              <div className="space-y-2">
                {overview.manifests.map((m) => (
                  <div
                    key={m.path}
                    className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-white">{m.path}</span>
                      {m.version && <span className="font-mono text-slate-400">v{m.version}</span>}
                    </div>
                    {m.scripts.length > 0 && (
                      <div className="mt-1.5 text-[11px] text-slate-400">
                        Scripts: <span className="font-mono text-slate-300">{m.scripts.join(', ')}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-slate-400 mb-1">
                  Dependencies ({overview.dependencies.length})
                </div>
                <div className="font-mono text-[11px] text-slate-300 bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 max-h-32 overflow-y-auto">
                  {overview.dependencies.length > 0 ? overview.dependencies.join(', ') : 'None'}
                </div>
              </div>
              <div>
                <div className="text-slate-400 mb-1">
                  Dev Dependencies ({overview.devDependencies.length})
                </div>
                <div className="font-mono text-[11px] text-slate-300 bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 max-h-32 overflow-y-auto">
                  {overview.devDependencies.length > 0 ? overview.devDependencies.join(', ') : 'None'}
                </div>
              </div>
            </div>
          </section>

          {/* Important Source Files */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <FileCode2 className="w-4 h-4 text-[#3B82F6]" />
              <h3>Key Workspace Files</h3>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-64 overflow-y-auto">
              {overview.importantFiles.map((file) => (
                <div
                  key={file.path}
                  className="py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => onSelectFile?.(file.path)}
                    className="font-mono text-left text-slate-200 hover:text-[#60A5FA] truncate"
                  >
                    {file.path}
                  </button>
                  <span className="text-[11px] text-slate-500 shrink-0">{file.reason}</span>
                </div>
              ))}
            </div>
          </section>

          {/* Entry Points, Tests & Git */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <TestTube2 className="w-4 h-4 text-emerald-400" />
              <h3>Entry Points, Tests & Git</h3>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <div className="text-slate-400 mb-1">Entry Points</div>
                <div className="font-mono text-[11px] text-slate-200">
                  {overview.entryPoints.length > 0 ? overview.entryPoints.join(', ') : 'None detected'}
                </div>
              </div>
              <div>
                <div className="text-slate-400 mb-1">Detected Test Suites</div>
                <div className="font-mono text-[11px] text-emerald-300 space-y-1 max-h-28 overflow-y-auto">
                  {overview.testFiles.length > 0 ? (
                    overview.testFiles.map((t) => (
                      <div key={t}>
                        <button
                          type="button"
                          onClick={() => onSelectFile?.(t)}
                          className="hover:underline text-left"
                        >
                          {t}
                        </button>
                      </div>
                    ))
                  ) : (
                    <span className="text-slate-500">No test files detected yet.</span>
                  )}
                </div>
              </div>
              {overview.gitSummary.isGitRepo && (
                <div className="pt-2 border-t border-slate-800/80 flex items-center gap-2 text-slate-300">
                  <GitBranch className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate font-mono text-[11px]">
                    {overview.gitSummary.latestCommit || 'No commits yet'}
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
