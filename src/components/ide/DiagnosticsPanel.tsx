import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, Info, RefreshCw } from 'lucide-react';
import { phase12Api } from '../../lib/api';
import type { DiagnosticSeverity, WorkspaceDiagnosticsReport } from '../../types/smartcode';

interface DiagnosticsPanelProps {
  projectId: string;
  onJumpToLocation: (path: string, line: number, column?: number) => void;
}

export function DiagnosticsPanel({ projectId, onJumpToLocation }: DiagnosticsPanelProps) {
  const [report, setReport] = useState<WorkspaceDiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [includeTypeCheck, setIncludeTypeCheck] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<'all' | DiagnosticSeverity>('all');
  const [error, setError] = useState<string | null>(null);

  const runScan = useCallback(
    async (withTypeCheck = includeTypeCheck) => {
      setLoading(true);
      setError(null);
      try {
        const res = await phase12Api.runDiagnostics(projectId, withTypeCheck);
        setReport(res.report);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Diagnostics scan failed');
      } finally {
        setLoading(false);
      }
    },
    [projectId, includeTypeCheck],
  );

  useEffect(() => {
    void runScan(false);
  }, [runScan]);

  const filteredItems = (report?.items || []).filter((item) =>
    severityFilter === 'all' ? true : item.severity === severityFilter,
  );

  return (
    <div className="flex flex-col h-full text-xs">
      <div className="px-3 py-2 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 bg-[#0E1420]">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All (${report?.counts.total ?? 0})` },
              { id: 'error', label: `Errors (${report?.counts.error ?? 0})` },
              { id: 'warning', label: `Warnings (${report?.counts.warning ?? 0})` },
              { id: 'info', label: `Info (${report?.counts.info ?? 0})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSeverityFilter(f.id)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                severityFilter === f.id
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-[#0B0F17] text-slate-400 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeTypeCheck}
              onChange={(e) => {
                const next = e.target.checked;
                setIncludeTypeCheck(next);
                void runScan(next);
              }}
            />
            <span>Run tsc --noEmit</span>
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runScan(includeTypeCheck)}
            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded flex items-center gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Scanning...' : 'Scan'}</span>
          </button>
        </div>
      </div>

      {report?.typeCheckNote && (
        <div className="px-3 py-1 bg-slate-900/80 border-b border-slate-800 text-[11px] text-slate-400">
          Type check: {report.typeCheckNote}
        </div>
      )}

      {error && (
        <div className="m-2 p-2 bg-rose-950/40 border border-rose-800/60 rounded text-rose-300">
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
        {filteredItems.length === 0 ? (
          <div className="p-4 text-slate-500 text-center">
            {loading
              ? 'Running local AST, import, and dependency diagnostics...'
              : 'No workspace problems detected for the selected filter.'}
          </div>
        ) : (
          filteredItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onJumpToLocation(item.filePath, item.line, item.column)}
              className="w-full px-3 py-2 flex items-start gap-2 text-left hover:bg-slate-800/50 transition-colors"
            >
              {item.severity === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              ) : item.severity === 'warning' ? (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-slate-200 truncate">{item.message}</div>
                <div className="text-[11px] font-mono text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                  <span className="text-[#60A5FA]">
                    {item.filePath}:{item.line}:{item.column}
                  </span>
                  <span>[{item.code}]</span>
                  <span>{item.source}</span>
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
