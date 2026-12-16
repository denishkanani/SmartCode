import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FlaskConical, RefreshCw, ShieldAlert } from 'lucide-react';
import { phase9Api } from '../../lib/api';
import type {
  AiGeneratedTestProposal,
  TestCoverageGapReport,
} from '../../types/smartcode';

interface AiTestGeneratorPanelProps {
  projectId: string;
  onRefreshDashboard: () => void;
}

export function AiTestGeneratorPanel({
  projectId,
  onRefreshDashboard,
}: AiTestGeneratorPanelProps) {
  const [gaps, setGaps] = useState<TestCoverageGapReport | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [customFile, setCustomFile] = useState('');
  const [testType, setTestType] = useState<'unit' | 'integration' | 'regression'>('unit');
  const [failureOutput, setFailureOutput] = useState('');
  const provider = 'gemini' as const;
  const [stageProposal, setStageProposal] = useState(true);
  const [loadingGaps, setLoadingGaps] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [proposal, setProposal] = useState<AiGeneratedTestProposal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadGaps = useCallback(async () => {
    setLoadingGaps(true);
    setError(null);
    try {
      const res = await phase9Api.getTestCoverageGaps(projectId);
      setGaps(res.report);
      if (res.report.untestedFiles.length > 0) {
        setSelectedFiles((prev) =>
          prev.length > 0 ? prev : [res.report.untestedFiles[0].path],
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to analyze test coverage gaps');
    } finally {
      setLoadingGaps(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadGaps();
  }, [loadGaps]);

  const toggleFile = (path: string) => {
    setSelectedFiles((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path].slice(0, 6),
    );
  };

  const handleGenerate = async (e: FormEvent) => {
    e.preventDefault();
    const targetFiles = [
      ...selectedFiles,
      ...(customFile.trim() ? [customFile.trim()] : []),
    ].slice(0, 6);
    if (targetFiles.length === 0) return;

    setGenerating(true);
    setError(null);
    try {
      const res = await phase9Api.generateTestProposal(projectId, {
        targetFiles,
        testType,
        failureOutput: failureOutput.trim() || undefined,
        stageProposal,
        preferredProvider: provider,
      });
      setProposal(res.proposal);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test generation failed');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      <div className="xl:col-span-5 space-y-6">
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-base font-semibold text-white">AI Test Generator</h2>
            </div>
            <button
              type="button"
              disabled={loadingGaps}
              onClick={() => void loadGaps()}
              className="p-1.5 text-slate-400 hover:text-white bg-[#0B0F17] border border-slate-800 rounded"
              title="Refresh coverage gaps"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingGaps ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {gaps && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-slate-400">Source Files</div>
                <div className="text-base font-semibold text-white font-mono tabular-nums">
                  {gaps.totalSourceFiles}
                </div>
              </div>
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-slate-400">Existing Tests</div>
                <div className="text-base font-semibold text-emerald-400 font-mono tabular-nums">
                  {gaps.totalTestFiles}
                </div>
              </div>
            </div>
          )}

          {gaps && gaps.untestedFiles.length > 0 && (
            <div className="space-y-1.5 text-xs">
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                Uncovered Modules ({gaps.untestedFiles.length})
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1">
                {gaps.untestedFiles.map((item) => (
                  <label
                    key={item.path}
                    className="flex items-start gap-2 p-2 bg-[#0B0F17] border border-slate-800 rounded cursor-pointer hover:border-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={selectedFiles.includes(item.path)}
                      onChange={() => toggleFile(item.path)}
                      className="mt-0.5 rounded border-slate-600 bg-[#0B0F17]"
                    />
                    <div className="min-w-0">
                      <div className="font-mono text-slate-200 truncate">{item.path}</div>
                      <div className="text-[11px] text-slate-500 truncate">{item.reason}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleGenerate} className="space-y-3 text-xs">
            <input
              aria-label="Additional target file path"
              type="text"
              value={customFile}
              onChange={(e) => setCustomFile(e.target.value)}
              placeholder="Optional custom file path (e.g., src/calculator.ts)"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Test type"
                value={testType}
                onChange={(e) =>
                  setTestType(e.target.value as 'unit' | 'integration' | 'regression')
                }
                className="px-2.5 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
              >
                <option value="unit">Unit Test</option>
                <option value="integration">Integration Test</option>
                <option value="regression">Regression Test</option>
              </select>
              <div className="px-2.5 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg text-emerald-400 font-medium truncate">
                Local Test Template Engine
              </div>
            </div>
            <textarea
              aria-label="Failure trace for regression test"
              rows={2}
              value={failureOutput}
              onChange={(e) => setFailureOutput(e.target.value)}
              placeholder="Optional failure stack trace to generate a regression test..."
              className="w-full p-2.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 font-mono placeholder:text-slate-500"
            />
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={stageProposal}
                onChange={(e) => setStageProposal(e.target.checked)}
                className="rounded border-slate-600 bg-[#0B0F17]"
              />
              <span>Stage proposed test file in review queue (never auto-written)</span>
            </label>
            <button
              type="submit"
              disabled={generating || (selectedFiles.length === 0 && !customFile.trim())}
              className="w-full px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
            >
              {generating ? 'Synthesizing Test Proposal...' : 'Generate Test Proposal'}
            </button>
          </form>

          {error && (
            <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
              {error}
            </div>
          )}
        </section>
      </div>

      <div className="xl:col-span-7">
        {!proposal ? (
          <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
            Select uncovered modules or supply a target file to synthesize a framework-matched test proposal. Generated tests are staged for review and never falsely reported as executed.
          </div>
        ) : (
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white font-mono">
                  {proposal.testFilePath}
                </div>
                <div className="text-slate-400 mt-0.5">
                  Framework: <span className="font-mono text-slate-200">{proposal.framework}</span> · Type:{' '}
                  <span className="capitalize text-slate-200">{proposal.testType}</span>
                </div>
              </div>
              <span className="font-mono text-[11px] text-amber-400">
                {proposal.stagedChange ? `Staged (${proposal.stagedChange.status})` : 'Preview only'}
              </span>
            </div>

            <div className="p-3 bg-amber-950/25 border border-amber-800/50 rounded-lg flex items-start gap-2 text-amber-200">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{proposal.executionNote}</span>
            </div>

            <p className="text-slate-300">{proposal.rationale}</p>

            {proposal.edgeCasesCovered.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">
                  Edge Cases Covered
                </div>
                <ul className="list-disc list-inside text-slate-300 space-y-0.5">
                  {proposal.edgeCasesCovered.map((ec, idx) => (
                    <li key={idx}>{ec}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500 mb-1">
                Proposed Test Code
              </div>
              <pre className="p-3 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 overflow-x-auto max-h-[420px]">
                {proposal.proposedCode}
              </pre>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
