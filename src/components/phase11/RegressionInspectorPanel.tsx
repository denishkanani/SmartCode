import { useState } from 'react';
import { GitCompare, RefreshCw } from 'lucide-react';
import type { RegressionReportRecord } from '../../types/smartcode';

interface RegressionInspectorPanelProps {
  report: RegressionReportRecord | null;
  loading: boolean;
  onRunRegression: (payload: {
    comparisonMode: 'working_tree' | 'staged' | 'commit_range';
    baseRef?: string;
    targetRef?: string;
  }) => void;
}

export function RegressionInspectorPanel({
  report,
  loading,
  onRunRegression,
}: RegressionInspectorPanelProps) {
  const [mode, setMode] = useState<'working_tree' | 'staged' | 'commit_range'>('working_tree');
  const [baseRef, setBaseRef] = useState('HEAD~1');
  const [targetRef, setTargetRef] = useState('HEAD');

  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Regression Detection Engine</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Compares exports, signatures, API routes, DB schemas, and caller impact across local Git changes.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() =>
              onRunRegression({
                comparisonMode: mode,
                baseRef: mode === 'commit_range' ? baseRef.trim() : undefined,
                targetRef: mode === 'commit_range' ? targetRef.trim() : undefined,
              })
            }
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Detect Regressions</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'working_tree' | 'staged' | 'commit_range')}
            aria-label="Comparison scope"
            className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
          >
            <option value="working_tree">Working Tree vs HEAD</option>
            <option value="staged">Staged Changes vs HEAD</option>
            <option value="commit_range">Commit Range</option>
          </select>

          {mode === 'commit_range' && (
            <>
              <input
                type="text"
                value={baseRef}
                onChange={(e) => setBaseRef(e.target.value)}
                aria-label="Base Git ref"
                placeholder="HEAD~1"
                className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
              />
              <input
                type="text"
                value={targetRef}
                onChange={(e) => setTargetRef(e.target.value)}
                aria-label="Target Git ref"
                placeholder="HEAD"
                className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
              />
            </>
          )}
        </div>
      </div>

      {!report ? (
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
          Run Regression Detection to compare local diffs against dependent modules and tests.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Risk Score', value: `${report.riskScore}/100` },
              { label: 'Confirmed Failures', value: report.confirmedFailures.length },
              { label: 'Possible Risks', value: report.possibleRisks.length },
              { label: 'Impacted Tests', value: report.impactedTests.length },
            ].map((s) => (
              <div key={s.label} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">{s.label}</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                  {s.value}
                </div>
              </div>
            ))}
          </div>

          {/* Confirmed Failures */}
          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 flex items-center gap-2 text-xs font-semibold text-rose-300">
              <GitCompare className="w-4 h-4" />
              <span>Confirmed Failures ({report.confirmedFailures.length})</span>
            </div>
            {report.confirmedFailures.length === 0 ? (
              <div className="p-4 text-xs text-slate-400">No confirmed breaking failures detected.</div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {report.confirmedFailures.map((f) => (
                  <div key={f.id} className="p-4 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-white">{f.title}</span>
                      <span className="text-[11px] font-mono uppercase text-rose-300">{f.severity}</span>
                      <span className="text-[11px] font-mono text-slate-400">{f.filePath}</span>
                    </div>
                    <p className="text-xs text-slate-300">{f.description}</p>
                    <div className="text-[11px] font-mono text-slate-400">{f.evidence}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Possible Risks */}
          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-amber-300">
              Possible Regression Risks ({report.possibleRisks.length})
            </div>
            {report.possibleRisks.length === 0 ? (
              <div className="p-4 text-xs text-slate-400">No possible regression risks detected.</div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {report.possibleRisks.map((f) => (
                  <div key={f.id} className="p-4 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-white">{f.title}</span>
                      <span className="text-[11px] font-mono uppercase text-amber-300">{f.severity}</span>
                      <span className="text-[11px] font-mono text-slate-400">{f.filePath}</span>
                    </div>
                    <p className="text-xs text-slate-300">{f.description}</p>
                    <div className="text-[11px] text-slate-400">
                      Checks: {f.recommendedChecks.join(' | ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
