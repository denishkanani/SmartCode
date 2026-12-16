import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Database,
  FileCode2,
  GitBranch,
  Network,
  RefreshCw,
  Route,
  Search,
} from 'lucide-react';
import { formatRelativeTime, phase9Api } from '../../lib/api';
import type { CodebaseIntelligenceReport } from '../../types/smartcode';

interface CodebaseIntelligencePanelProps {
  projectId: string;
  projectName: string;
}

export function CodebaseIntelligencePanel({
  projectId,
  projectName,
}: CodebaseIntelligencePanelProps) {
  const [report, setReport] = useState<CodebaseIntelligenceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await phase9Api.getCodebaseIntelligence(projectId);
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load codebase intelligence');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      const res = await phase9Api.analyzeCodebaseIntelligence(projectId, true);
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Codebase analysis failed');
    } finally {
      setAnalyzing(false);
    }
  };

  if (loading && !report) {
    return (
      <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
        Analyzing workspace structure, symbols, routes, and dependency graph...
      </div>
    );
  }

  const filteredSymbols = (report?.symbols || []).filter((s) => {
    const q = symbolQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.filePath.toLowerCase().includes(q) ||
      s.kind.toLowerCase().includes(q)
    );
  });

  const internalEdges = (report?.dependencies || []).filter((d) => d.kind === 'internal');

  return (
    <div className="space-y-6">
      {/* Header & Metrics */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white">
              Codebase Intelligence — {projectName}
            </h2>
            <p className="text-xs text-slate-400 max-w-3xl">
              {report?.architectureSummary ||
                'Deterministic AST-assisted structural analysis synced with Phase 6 Knowledge Graph and Project Memory.'}
            </p>
          </div>
          <button
            type="button"
            disabled={analyzing}
            onClick={() => void handleAnalyze()}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
            <span>{analyzing ? 'Analyzing & Syncing KG...' : 'Analyze & Sync Graph'}</span>
          </button>
        </div>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}

        {report && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-800/80">
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Files Analyzed</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">
                {report.filesAnalyzed}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {report.incrementalCacheHits} cache hits
              </div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Lines of Code</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">
                {report.totalLinesOfCode.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {report.languages.slice(0, 2).map((l) => `${l.language} ${l.percentage}%`).join(' · ') || 'No source files'}
              </div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Symbols</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">
                {report.symbols.length}
              </div>
              <div className="text-[11px] text-slate-500">Functions, classes, types</div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">API Routes</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">
                {report.apiRoutes.length}
              </div>
              <div className="text-[11px] text-slate-500">HTTP endpoints detected</div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">DB Models</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">
                {report.databaseModels.length}
              </div>
              <div className="text-[11px] text-slate-500">Tables & schemas</div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Architecture Alerts</div>
              <div
                className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${
                  report.architecturalProblems.length > 0 ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {report.architecturalProblems.length}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {report.circularDependencies.length} cycle{report.circularDependencies.length === 1 ? '' : 's'}
              </div>
            </div>
          </div>
        )}

        {report && (
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
            <span>
              Frameworks:{' '}
              <span className="text-slate-200 font-medium">
                {report.frameworks.length > 0 ? report.frameworks.join(', ') : 'Standard runtime'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Entry points:{' '}
              <span className="font-mono text-slate-300">
                {report.entryPoints.length > 0 ? report.entryPoints.join(', ') : 'None detected'}
              </span>
            </span>
            {report.knowledgeGraphSynced && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400 font-mono tabular-nums">
                  KG synced ({report.knowledgeGraphSynced.nodeCount} nodes /{' '}
                  {report.knowledgeGraphSynced.edgeCount} edges)
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Updated {formatRelativeTime(report.generatedAt)}
            </span>
          </div>
        )}
      </section>

      {/* Architectural Problems & Circular Dependencies */}
      {report && (report.architecturalProblems.length > 0 || report.circularDependencies.length > 0) && (
        <section className="p-5 bg-[#111827] border border-amber-800/50 rounded-xl space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            <span>Detected Architectural Problems ({report.architecturalProblems.length})</span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {report.architecturalProblems.map((prob) => (
              <div
                key={prob.id}
                className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">{prob.title}</span>
                  <span
                    className={`font-mono text-[11px] uppercase ${
                      prob.severity === 'high'
                        ? 'text-rose-400'
                        : prob.severity === 'medium'
                          ? 'text-amber-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {prob.severity}
                  </span>
                </div>
                <p className="text-slate-400">{prob.description}</p>
                {prob.affectedFiles.length > 0 && (
                  <div className="font-mono text-[11px] text-slate-300 truncate">
                    Files: {prob.affectedFiles.join(', ')}
                  </div>
                )}
                <div className="text-[11px] text-[#60A5FA]">{prob.recommendation}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Routes, DB Models & Internal Dependencies */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* API Routes */}
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Route className="w-4 h-4 text-[#3B82F6]" />
                <span>API Routes</span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {report.apiRoutes.length}
              </span>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
              {report.apiRoutes.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">No HTTP route definitions indexed.</div>
              ) : (
                report.apiRoutes.slice(0, 60).map((rt, idx) => (
                  <div
                    key={`${rt.method}-${rt.path}-${idx}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2 font-mono">
                      <span className="text-emerald-400 font-semibold w-12 shrink-0">
                        {rt.method}
                      </span>
                      <span className="text-slate-200 truncate">{rt.path}</span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                      {rt.filePath}:{rt.line}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Database Models */}
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Database className="w-4 h-4 text-[#3B82F6]" />
                <span>Database Models & Tables</span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {report.databaseModels.length}
              </span>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
              {report.databaseModels.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">No SQL tables or ORM schemas detected.</div>
              ) : (
                report.databaseModels.map((model, idx) => (
                  <div key={`${model.name}-${idx}`} className="px-4 py-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-white">{model.name}</span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {model.filePath}:{model.line}
                      </span>
                    </div>
                    {model.fields.length > 0 && (
                      <div className="font-mono text-[11px] text-slate-400 truncate">
                        Columns: {model.fields.join(', ')}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* Symbols & File Dependency Edges */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <FileCode2 className="w-4 h-4 text-[#3B82F6]" />
                <span>Code Symbols ({filteredSymbols.length})</span>
              </div>
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  placeholder="Filter symbol or file..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-md text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
              {filteredSymbols.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">No symbols match the current filter.</div>
              ) : (
                filteredSymbols.slice(0, 80).map((sym, idx) => (
                  <div
                    key={`${sym.filePath}-${sym.name}-${sym.line}-${idx}`}
                    className="px-4 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[#60A5FA] w-16 shrink-0">
                        {sym.kind}
                      </span>
                      <span className="font-mono text-slate-100 truncate">{sym.name}</span>
                      {sym.exported && (
                        <span className="text-[10px] font-mono text-emerald-400 shrink-0">
                          export
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                      {sym.filePath}:{sym.line}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="lg:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Network className="w-4 h-4 text-[#3B82F6]" />
                <span>Internal Dependency Edges</span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {internalEdges.length}
              </span>
            </div>
            <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
              {internalEdges.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">
                  No internal file-to-file imports detected yet.
                </div>
              ) : (
                internalEdges.slice(0, 70).map((edge, idx) => (
                  <div
                    key={`${edge.fromFile}-${edge.toTarget}-${idx}`}
                    className="px-4 py-2.5 text-[11px] font-mono flex items-center gap-2"
                  >
                    <GitBranch className="w-3 h-3 text-slate-500 shrink-0" />
                    <span className="text-slate-300 truncate">{edge.fromFile}</span>
                    <span className="text-slate-500 shrink-0">→</span>
                    <span className="text-emerald-300 truncate">
                      {edge.resolvedFile || edge.toTarget}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
