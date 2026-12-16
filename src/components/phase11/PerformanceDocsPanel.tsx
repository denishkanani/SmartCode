import { useState } from 'react';
import { BookOpen, Copy, Gauge, RefreshCw, Check } from 'lucide-react';
import type {
  DocumentationArtifactRecord,
  DocumentationSectionKey,
  PerformanceReportRecord,
} from '../../types/smartcode';

interface PerformancePanelProps {
  report: PerformanceReportRecord | null;
  loading: boolean;
  onRunPerformance: () => void;
}

export function PerformanceInspectorPanel({
  report,
  loading,
  onRunPerformance,
}: PerformancePanelProps) {
  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Performance &amp; Complexity Inspector</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Separates verified on-disk measurements (file LOC, cyclomatic complexity, built bundle assets) from static warnings and unverified suggestions.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={onRunPerformance}
          className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Run Performance Scan</span>
        </button>
      </div>

      {!report ? (
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
          Run Performance Scan to measure code complexity hotspots, blocking sync I/O, and built bundle sizes.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Files Analyzed', value: report.filesAnalyzed },
              { label: 'Measured Issues', value: report.measuredIssues.length },
              { label: 'Static Warnings', value: report.staticWarnings.length },
              {
                label: 'Built Bundle Size',
                value: report.bundleInspected ? `${Math.round(report.totalBundleBytes / 1024)} KB` : 'No dist/',
              },
            ].map((m) => (
              <div key={m.label} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-3">
                <div className="text-[11px] text-slate-400">{m.label}</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                  {m.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Gauge className="w-4 h-4 text-[#3B82F6]" />
                <span>Measured Issues ({report.measuredIssues.length})</span>
              </div>
              {report.measuredIssues.length === 0 ? (
                <p className="text-xs text-slate-400">No oversized files/bundles or extreme complexity hotspots.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {report.measuredIssues.map((f) => (
                    <div key={f.id} className="bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold text-slate-100">{f.title}</span>
                        <span className="font-mono text-emerald-300 shrink-0">{f.metricValue}</span>
                      </div>
                      <p className="text-slate-400 mt-1">{f.description}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2.5">
              <div className="text-xs font-semibold text-amber-300">
                Static Anti-Pattern Warnings ({report.staticWarnings.length})
              </div>
              {report.staticWarnings.length === 0 ? (
                <p className="text-xs text-slate-400">No blocking sync I/O, nested-loop, or uncleaned-timer warnings detected.</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {report.staticWarnings.map((f) => (
                    <div key={f.id} className="bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold text-slate-100">{f.title}</span>
                        <span className="font-mono uppercase text-amber-300 shrink-0">{f.severity}</span>
                      </div>
                      <p className="text-slate-400 mt-1">{f.description}</p>
                      <div className="text-[11px] font-mono text-slate-500 mt-1">{f.evidence}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {report.optimizationSuggestions.length > 0 && (
            <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-200">
                Optimization Ideas (Unverified / Benchmark Before Applying)
              </div>
              {report.optimizationSuggestions.map((s) => (
                <div key={s.id} className="text-xs text-slate-400">
                  <span className="font-mono text-slate-200">{s.filePath}</span> — {s.title}: {s.description}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface DocumentationStudioPanelProps {
  docs: DocumentationArtifactRecord[];
  loading: boolean;
  onGenerateDocs: (payload: {
    sections: DocumentationSectionKey[];
    targetPath: string;
    stageChange: boolean;
  }) => void;
}

const DOC_SECTION_OPTIONS: Array<{ key: DocumentationSectionKey; label: string }> = [
  { key: 'architecture_overview', label: 'Architecture Overview' },
  { key: 'module_index', label: 'Modules & Configs' },
  { key: 'api_reference', label: 'API Endpoints' },
  { key: 'database_schema', label: 'DB Schema & Relations' },
  { key: 'exports_reference', label: 'Exported Symbols' },
  { key: 'dependencies_guide', label: 'Dependencies' },
  { key: 'setup_testing_security', label: 'Setup, Testing & Security' },
  { key: 'recent_changes', label: 'Recent Git Changes' },
];

export function DocumentationStudioPanel({
  docs,
  loading,
  onGenerateDocs,
}: DocumentationStudioPanelProps) {
  const [selectedSections, setSelectedSections] = useState<DocumentationSectionKey[]>(
    DOC_SECTION_OPTIONS.map((o) => o.key),
  );
  const [targetPath, setTargetPath] = useState('docs/SMARTCODE_DOCS.md');
  const [copied, setCopied] = useState(false);

  const latestDoc = docs[0] || null;

  const toggleSection = (key: DocumentationSectionKey) => {
    setSelectedSections((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleCopy = async () => {
    if (!latestDoc) return;
    try {
      await navigator.clipboard.writeText(latestDoc.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in headless tests
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-[#3B82F6]" />
            <div>
              <h3 className="text-sm font-semibold text-white">Smart Documentation Generator</h3>
              <p className="text-xs text-slate-400">
                Builds Markdown from live code, routes, schemas, and Git history. Staging to workspace always requires explicit approval before overwriting files.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loading || selectedSections.length === 0}
              onClick={() =>
                onGenerateDocs({ sections: selectedSections, targetPath, stageChange: false })
              }
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg whitespace-nowrap disabled:opacity-50"
            >
              Generate Preview
            </button>
            <button
              type="button"
              disabled={loading || selectedSections.length === 0}
              onClick={() =>
                onGenerateDocs({ sections: selectedSections, targetPath, stageChange: true })
              }
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg whitespace-nowrap disabled:opacity-50"
            >
              Stage Markdown File (Approval Required)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="lg:col-span-2 flex flex-wrap gap-2">
            {DOC_SECTION_OPTIONS.map((sec) => {
              const checked = selectedSections.includes(sec.key);
              return (
                <label
                  key={sec.key}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSection(sec.key)}
                  />
                  <span>{sec.label}</span>
                </label>
              );
            })}
          </div>
          <div>
            <label htmlFor="doc-target-path" className="block text-[11px] text-slate-400 mb-1">
              Target Workspace Path (for staging)
            </label>
            <input
              id="doc-target-path"
              type="text"
              value={targetPath}
              onChange={(e) => setTargetPath(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
            />
          </div>
        </div>
      </div>

      {latestDoc && (
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2">
            <div className="text-xs text-slate-200 font-mono">
              {latestDoc.targetPath}
              {latestDoc.stagedChangeId ? ` (staged: ${latestDoc.stagedChangeId})` : ' (preview only)'}
            </div>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2.5 py-1 text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1.5"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
          </div>
          <pre className="p-4 text-xs font-mono text-slate-300 overflow-x-auto max-h-96 whitespace-pre-wrap">
            {latestDoc.markdown}
          </pre>
        </div>
      )}
    </div>
  );
}
