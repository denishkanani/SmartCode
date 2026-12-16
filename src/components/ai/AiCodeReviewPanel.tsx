import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, FileWarning, ShieldCheck } from 'lucide-react';
import { formatRelativeTime, phase9Api } from '../../lib/api';
import type { AiCodeReviewRecord, CodeReviewScope } from '../../types/smartcode';

interface AiCodeReviewPanelProps {
  projectId: string;
}

const SCOPES: Array<{ id: CodeReviewScope; label: string }> = [
  { id: 'unstaged', label: 'Unstaged Diff' },
  { id: 'staged', label: 'Staged Diff' },
  { id: 'commit', label: 'Commit Ref' },
  { id: 'pr', label: 'PR / Draft' },
  { id: 'files', label: 'Target Files' },
];

export function AiCodeReviewPanel({ projectId }: AiCodeReviewPanelProps) {
  const [reviews, setReviews] = useState<AiCodeReviewRecord[]>([]);
  const [activeReview, setActiveReview] = useState<AiCodeReviewRecord | null>(null);
  const [scope, setScope] = useState<CodeReviewScope>('unstaged');
  const [targetRef, setTargetRef] = useState('');
  const [filePathsInput, setFilePathsInput] = useState('');
  const provider = 'gemini' as const;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReviews = useCallback(async () => {
    try {
      const res = await phase9Api.listAiReviews(projectId);
      setReviews(res.reviews);
      if (res.reviews.length > 0 && !activeReview) {
        setActiveReview(res.reviews[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load code reviews');
    }
  }, [projectId, activeReview]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);

  const handleRunReview = async (e: FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const filePaths = filePathsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase9Api.runAiCodeReview(projectId, {
        scope,
        targetRef: targetRef.trim() || null,
        filePaths: filePaths.length > 0 ? filePaths : undefined,
        provider,
      });
      setActiveReview(res.review);
      setReviews((prev) => [res.review, ...prev.filter((r) => r.id !== res.review.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code review failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 text-[#3B82F6]" />
            <h2 className="text-base font-semibold text-white">Read-Only AI Code Review</h2>
          </div>
          <span className="text-xs text-emerald-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Advisory only — never auto-modifies workspace files</span>
          </span>
        </div>

        <form onSubmit={handleRunReview} className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg w-fit">
            {SCOPES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setScope(s.id)}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
                  scope === s.id ? 'bg-[#1E293B] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            {(scope === 'commit' || scope === 'pr') && (
              <input
                aria-label="Target commit or PR reference"
                type="text"
                value={targetRef}
                onChange={(e) => setTargetRef(e.target.value)}
                placeholder={scope === 'commit' ? 'Commit SHA or HEAD~1 (optional)' : 'PR draft ID or branch'}
                className="md:col-span-5 px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500"
              />
            )}
            {scope === 'files' && (
              <input
                aria-label="Comma-separated file paths"
                type="text"
                value={filePathsInput}
                onChange={(e) => setFilePathsInput(e.target.value)}
                placeholder="Comma-separated paths (e.g., src/auth.ts, server/db.ts)"
                className="md:col-span-6 px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500"
              />
            )}
            <div className="md:col-span-3 px-2.5 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg text-emerald-400 font-medium truncate">
              Local Static Reviewer
            </div>
            <button
              type="submit"
              disabled={running}
              className="md:col-span-3 px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {running ? 'Reviewing...' : 'Run Code Review'}
            </button>
          </div>
        </form>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Review History */}
        <section className="lg:col-span-4 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-white">
            Review History ({reviews.length})
          </div>
          <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
            {reviews.length === 0 ? (
              <div className="p-5 text-xs text-slate-400">
                No code reviews recorded yet. Run a review above to inspect quality, security, and test findings.
              </div>
            ) : (
              reviews.map((rev) => (
                <button
                  key={rev.id}
                  type="button"
                  onClick={() => setActiveReview(rev)}
                  className={`w-full text-left p-4 space-y-1 text-xs transition-colors ${
                    activeReview?.id === rev.id ? 'bg-[#1E293B]/70' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono uppercase text-slate-200">{rev.scope}</span>
                    <span className="font-mono tabular-nums text-emerald-400">
                      Score {rev.overallScore}/100
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">{rev.summary}</div>
                  <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                    {rev.findings.length} finding(s) · {formatRelativeTime(rev.createdAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Active Review Findings */}
        <section className="lg:col-span-8 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <FileWarning className="w-4 h-4 text-[#3B82F6]" />
              <span>Review Findings</span>
            </div>
            {activeReview && (
              <div className="text-xs font-mono tabular-nums text-slate-400">
                Score {activeReview.overallScore}/100 · {activeReview.findings.length} finding(s)
              </div>
            )}
          </div>

          {!activeReview ? (
            <div className="p-6 text-xs text-slate-400">Select or run a code review to view findings.</div>
          ) : (
            <div className="p-5 space-y-4 text-xs">
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1">
                <div className="text-slate-200">{activeReview.summary}</div>
                <div className="text-[11px] font-mono text-slate-500">
                  Files reviewed ({activeReview.filesReviewed.length}):{' '}
                  {activeReview.filesReviewed.join(', ') || 'none'}
                </div>
              </div>

              {activeReview.findings.length === 0 ? (
                <div className="p-4 text-emerald-300 bg-emerald-950/25 border border-emerald-800/50 rounded-lg">
                  No static or AI review issues flagged in this scope.
                </div>
              ) : (
                <div className="space-y-3">
                  {activeReview.findings.map((f, idx) => (
                    <div
                      key={`${f.id}-${idx}`}
                      className="p-4 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">{f.title}</span>
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                          <span
                            className={
                              f.severity === 'critical' || f.severity === 'high'
                                ? 'text-rose-400 uppercase'
                                : f.severity === 'medium'
                                  ? 'text-amber-400 uppercase'
                                  : 'text-slate-400 uppercase'
                            }
                          >
                            {f.severity}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span className="text-[#60A5FA]">{f.category.replace(/_/g, ' ')}</span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-300">
                            {f.confidence <= 1 ? Math.round(f.confidence * 100) : Math.round(f.confidence)}%
                          </span>
                        </div>
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {f.filePath}
                        {f.lineStart ? `:${f.lineStart}` : ''}
                      </div>
                      <p className="text-slate-300">{f.explanation}</p>
                      <div className="p-2.5 bg-[#111827] border border-slate-800/80 rounded text-emerald-200">
                        <span className="font-semibold text-emerald-400">Suggested fix: </span>
                        {f.suggestedFix}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
