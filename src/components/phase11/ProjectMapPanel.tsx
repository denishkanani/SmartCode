import { MapPin, RefreshCw, AlertCircle, FileCode2, Settings2 } from 'lucide-react';
import type { ProjectMapReport } from '../../types/smartcode';

interface ProjectMapPanelProps {
  report: ProjectMapReport | null;
  loading: boolean;
  onRunMap: (forceRefresh: boolean) => void;
}

export function ProjectMapPanel({ report, loading, onRunMap }: ProjectMapPanelProps) {
  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Intelligent Project Mapping Engine</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Discovers entry points, frameworks, configs, test workflows, import cycles, duplicates, and orphaned files locally.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => onRunMap(false)}
            className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 rounded-lg whitespace-nowrap disabled:opacity-50"
          >
            Incremental Scan
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => onRunMap(true)}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Full Remap</span>
          </button>
        </div>
      </div>

      {!report ? (
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
          Run Incremental Scan or Full Remap to inspect workspace architecture and orphaned modules.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Indexed Files', value: report.incrementalMeta.totalIndexedFiles },
              { label: 'Cache Hits', value: report.incrementalMeta.cacheHits },
              { label: 'Orphaned Files', value: report.orphanedFiles.length },
              { label: 'Circular Cycles', value: report.circularDependencies.length },
              { label: 'API Routes', value: report.apiRoutes.length },
              { label: 'DB Models', value: report.databaseModels.length },
            ].map((item) => (
              <div key={item.label} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">{item.label}</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <MapPin className="w-4 h-4 text-[#3B82F6]" />
                <span>Entry Points, Frameworks &amp; Workflows</span>
              </div>
              <div className="text-xs text-slate-300">{report.architectureSummary}</div>
              <div>
                <div className="text-[11px] text-slate-400 mb-1">Frameworks</div>
                <div className="flex flex-wrap gap-1.5">
                  {report.frameworks.length > 0 ? (
                    report.frameworks.map((fw) => (
                      <span
                        key={fw}
                        className="px-2 py-0.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-700/80 rounded text-slate-200"
                      >
                        {fw}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500">None detected</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400 mb-1">Entry Points</div>
                <ul className="space-y-1 text-xs font-mono text-slate-300">
                  {report.entryPoints.slice(0, 10).map((ep) => (
                    <li key={ep} className="truncate">{ep}</li>
                  ))}
                  {report.entryPoints.length === 0 && (
                    <li className="text-slate-500 font-sans">No standard entry point detected.</li>
                  )}
                </ul>
              </div>
            </div>

            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Settings2 className="w-4 h-4 text-[#3B82F6]" />
                <span>Config Files &amp; Detected Test Commands</span>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {report.configFiles.map((c) => (
                  <div key={c.path} className="flex items-center justify-between text-xs gap-2">
                    <span className="font-mono text-slate-300 truncate">{c.path}</span>
                    <span className="text-[11px] font-mono text-slate-400 shrink-0">{c.kind}</span>
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t border-slate-800/80">
                <div className="text-[11px] text-slate-400 mb-1">Detected Verification Workflows</div>
                <div className="space-y-1">
                  {report.testWorkflows.map((wf) => (
                    <div key={wf.id} className="flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-200 truncate">{wf.label}</span>
                      <code className="text-[11px] font-mono text-slate-400 shrink-0">{wf.command}</code>
                    </div>
                  ))}
                  {report.testWorkflows.length === 0 && (
                    <div className="text-xs text-slate-500">No verification scripts detected.</div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <FileCode2 className="w-4 h-4 text-amber-400" />
                <span>Potentially Orphaned Files ({report.orphanedFiles.length})</span>
              </div>
              <span className="text-[11px] text-slate-400">
                Files with zero incoming workspace imports or manifest/HTML references
              </span>
            </div>
            {report.orphanedFiles.length === 0 ? (
              <div className="p-4 text-xs text-slate-400">
                No potentially orphaned code files detected.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B0F17] text-slate-400">
                    <tr>
                      <th className="px-4 py-2 font-medium">Path</th>
                      <th className="px-4 py-2 font-medium">Size</th>
                      <th className="px-4 py-2 font-medium">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {report.orphanedFiles.slice(0, 25).map((o) => (
                      <tr key={o.path}>
                        <td className="px-4 py-2 font-mono text-slate-200">{o.path}</td>
                        <td className="px-4 py-2 font-mono tabular-nums text-slate-400">{o.sizeBytes} B</td>
                        <td className="px-4 py-2 text-slate-400">{o.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {report.circularDependencies.length > 0 && (
            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                <AlertCircle className="w-4 h-4" />
                <span>Circular Module Dependencies ({report.circularDependencies.length})</span>
              </div>
              <ul className="space-y-1 text-xs font-mono text-slate-300">
                {report.circularDependencies.slice(0, 12).map((cycle, idx) => (
                  <li key={idx}>{cycle.join(' -> ')}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
