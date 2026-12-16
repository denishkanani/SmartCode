import { useState } from 'react';
import { PackageSearch, RefreshCw } from 'lucide-react';
import type { DependencyAnalysisReport } from '../../types/smartcode';

interface DependencyAnalyzerPanelProps {
  report: DependencyAnalysisReport | null;
  loading: boolean;
  onRunAnalysis: () => void;
}

export function DependencyAnalyzerPanel({
  report,
  loading,
  onRunAnalysis,
}: DependencyAnalyzerPanelProps) {
  const [filterText, setFilterText] = useState('');
  const [kindFilter, setKindFilter] = useState<string>('all');

  const filteredItems = (report?.items || []).filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (filterText.trim()) {
      const q = filterText.trim().toLowerCase();
      return (
        item.name.toLowerCase().includes(q) ||
        item.evidence.toLowerCase().includes(q) ||
        item.riskReasons.some((r) => r.toLowerCase().includes(q))
      );
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Local Dependency Analyzer</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Inspects package.json, package-lock.json, local node_modules, and source imports with zero network requests.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={onRunAnalysis}
          className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Analyzing...' : 'Analyze Dependencies'}</span>
        </button>
      </div>

      {!report ? (
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
          Run Dependency Analyzer to detect unused, missing, duplicate, or risky local packages.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Direct', value: report.totalDirect },
              { label: 'Dev', value: report.totalDev },
              { label: 'Transitive (Lock)', value: report.totalTransitive },
              { label: 'Unused', value: report.unusedCount },
              { label: 'Missing / Unresolved', value: report.missingCount },
              { label: 'Duplicate / Conflict', value: report.duplicateCount },
            ].map((s) => (
              <div key={s.label} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">{s.label}</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                  {s.value}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <PackageSearch className="w-4 h-4 text-[#3B82F6]" />
                <span>Dependency Inventory ({filteredItems.length})</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter package or reason..."
                  aria-label="Filter dependencies"
                  className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                />
                <select
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                  aria-label="Filter dependency kind"
                  className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                >
                  <option value="all">All Kinds</option>
                  <option value="direct">Direct</option>
                  <option value="dev">Dev</option>
                  <option value="unused">Unused</option>
                  <option value="missing">Missing</option>
                  <option value="duplicate">Duplicate</option>
                  <option value="conflict">Conflict</option>
                  <option value="transitive">Transitive</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0F17] text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Package</th>
                    <th className="px-3 py-2 font-medium">Version</th>
                    <th className="px-3 py-2 font-medium">Kind</th>
                    <th className="px-3 py-2 font-medium">Risk</th>
                    <th className="px-3 py-2 font-medium">Files</th>
                    <th className="px-3 py-2 font-medium">Evidence &amp; Suggested Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredItems.slice(0, 80).map((item, idx) => (
                    <tr key={`${item.name}-${item.kind}-${idx}`}>
                      <td className="px-3 py-2 font-mono text-slate-100">{item.name}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-300">
                        {item.version}
                        {item.resolvedVersion && item.resolvedVersion !== item.version ? ` -> ${item.resolvedVersion}` : ''}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-300">{item.kind}</td>
                      <td className="px-3 py-2 font-mono uppercase">
                        <span
                          className={
                            item.riskClassification === 'critical' || item.riskClassification === 'high'
                              ? 'text-rose-300'
                              : item.riskClassification === 'medium' || item.riskClassification === 'low'
                                ? 'text-amber-300'
                                : 'text-slate-400'
                          }
                        >
                          {item.riskClassification}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-300">{item.usageCount}</td>
                      <td className="px-3 py-2 text-slate-400">
                        <div>{item.riskReasons[0] || item.evidence}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{item.suggestedAction}</div>
                      </td>
                    </tr>
                  ))}
                  {filteredItems.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                        No dependency entries match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {(report.missingImports.length > 0 || report.riskyScripts.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {report.missingImports.length > 0 && (
                <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2">
                  <div className="text-xs font-semibold text-rose-300">
                    Broken Relative Imports ({report.missingImports.length})
                  </div>
                  <div className="space-y-1 text-xs font-mono text-slate-300">
                    {report.missingImports.slice(0, 15).map((m, idx) => (
                      <div key={idx}>
                        {m.importedBy}:{m.line} -&gt; &quot;{m.specifier}&quot;
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {report.riskyScripts.length > 0 && (
                <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2">
                  <div className="text-xs font-semibold text-amber-300">
                    Lifecycle / Risky Manifest Scripts ({report.riskyScripts.length})
                  </div>
                  <div className="space-y-2 text-xs">
                    {report.riskyScripts.map((s, idx) => (
                      <div key={idx} className="bg-[#0B0F17] border border-slate-800 rounded p-2">
                        <div className="font-mono text-slate-200">
                          {s.manifestPath} :: {s.scriptName} ({s.severity})
                        </div>
                        <div className="text-slate-400 mt-0.5">{s.reason}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
