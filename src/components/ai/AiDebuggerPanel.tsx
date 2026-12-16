import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Bug, Check, Copy, FileSearch, MessageSquareText, ShieldAlert } from 'lucide-react';
import { apiRequest, phase10Api, phase9Api } from '../../lib/api';
import type {
  AdvancedDebugInvestigation,
  DebuggingHypothesisCertainty,
  TerminalLogRecord,
} from '../../types/smartcode';

interface AiDebuggerPanelProps {
  projectId: string;
}

function certaintyLabel(c: DebuggingHypothesisCertainty): { text: string; cls: string } {
  if (c === 'confirmed_root_cause') {
    return { text: 'Confirmed Root Cause', cls: 'text-emerald-400' };
  }
  if (c === 'probable_cause') {
    return { text: 'Probable Cause', cls: 'text-amber-400' };
  }
  return { text: 'Unverified Hypothesis', cls: 'text-slate-400' };
}

export function AiDebuggerPanel({ projectId }: AiDebuggerPanelProps) {
  const [failedLogs, setFailedLogs] = useState<TerminalLogRecord[]>([]);
  const [command, setCommand] = useState('');
  const [stderr, setStderr] = useState('');
  const [stackTrace, setStackTrace] = useState('');
  const provider = 'gemini' as const;
  const [investigating, setInvestigating] = useState(false);
  const [investigation, setInvestigation] = useState<AdvancedDebugInvestigation | null>(null);
  const [exportedPrompt, setExportedPrompt] = useState<{
    prompt: string;
    excludedSecretFilesCount: number;
  } | null>(null);
  const [exportingPrompt, setExportingPrompt] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFailedLogs = useCallback(async () => {
    try {
      const res = await apiRequest<{ logs: TerminalLogRecord[] }>(
        `/api/projects/${projectId}/terminal/logs?limit=25`,
      );
      setFailedLogs(res.logs.filter((l) => l.status === 'failed'));
    } catch {
      // non-fatal
    }
  }, [projectId]);

  useEffect(() => {
    void loadFailedLogs();
  }, [loadFailedLogs]);

  const handleInvestigate = async (e?: FormEvent, logOverride?: TerminalLogRecord) => {
    if (e) e.preventDefault();
    const targetCmd = logOverride ? logOverride.command : command.trim();
    const targetStderr = logOverride ? logOverride.stderr || logOverride.stdout : stderr.trim();
    const targetTrace = stackTrace.trim();

    if (!logOverride && !targetCmd && !targetStderr && !targetTrace) return;

    setInvestigating(true);
    setError(null);
    try {
      const res = await phase9Api.investigateDebugError(projectId, {
        terminalLogId: logOverride?.id ?? null,
        command: targetCmd || undefined,
        stderr: targetStderr || undefined,
        stdout: logOverride?.stdout,
        exitCode: logOverride?.exitCode ?? 1,
        stackTrace: targetTrace || undefined,
        provider,
      });
      setInvestigation(res.investigation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deep debugging investigation failed');
    } finally {
      setInvestigating(false);
    }
  };

  const handleExportChatGptPrompt = async () => {
    setExportingPrompt(true);
    setError(null);
    try {
      const pkg = await phase10Api.exportDebugPrompt(projectId, {
        incidentId: investigation?.incident.id ?? null,
        command: command.trim() || investigation?.incident.commandExecuted || undefined,
        stderr: stderr.trim() || stackTrace.trim() || undefined,
      });
      setExportedPrompt(pkg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export debugging prompt');
    } finally {
      setExportingPrompt(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left: Investigation Input & Failed Terminal Runs */}
      <div className="xl:col-span-5 space-y-6">
        <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
          <div className="flex items-center gap-2">
            <Bug className="w-4 h-4 text-[#3B82F6]" />
            <h2 className="text-base font-semibold text-white">Advanced AI Debugger</h2>
          </div>
          <p className="text-xs text-slate-400">
            Analyzes TypeScript, runtime JS, Python exceptions, dependency conflicts, and test failures. Clearly separates confirmed root causes from probable causes and unverified hypotheses.
          </p>

          <form onSubmit={(e) => void handleInvestigate(e)} className="space-y-3 text-xs">
            <input
              aria-label="Failed command"
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="Command (e.g., npm test or npx tsc --noEmit)"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <textarea
              aria-label="Error output or stack trace"
              rows={5}
              value={stderr}
              onChange={(e) => setStderr(e.target.value)}
              placeholder="Paste error output, TypeScript TS2xxx message, or Python Traceback..."
              className="w-full p-3 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <textarea
              aria-label="Additional stack trace context"
              rows={2}
              value={stackTrace}
              onChange={(e) => setStackTrace(e.target.value)}
              placeholder="Optional additional stack trace or context..."
              className="w-full p-2.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-emerald-400 font-medium">
                Local Root-Cause Analyzer (Zero-API)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={
                    exportingPrompt ||
                    (!command.trim() && !stderr.trim() && !stackTrace.trim() && !investigation)
                  }
                  onClick={() => void handleExportChatGptPrompt()}
                  className="px-3 py-2 font-medium text-sky-200 bg-[#0B0F17] hover:bg-slate-900 border border-slate-700/80 disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <MessageSquareText className="w-3.5 h-3.5" />
                  <span>{exportingPrompt ? 'Exporting...' : 'Export ChatGPT Prompt'}</span>
                </button>
                <button
                  type="submit"
                  disabled={investigating || (!command.trim() && !stderr.trim() && !stackTrace.trim())}
                  className="px-3.5 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileSearch className="w-3.5 h-3.5" />
                  <span>{investigating ? 'Investigating...' : 'Investigate Root Cause'}</span>
                </button>
              </div>
            </div>
          </form>

          {exportedPrompt && (
            <div className="p-3 bg-[#0B0F17] border border-sky-900/60 rounded-lg space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sky-300">
                  Sanitized ChatGPT Free Debug Prompt ({exportedPrompt.excludedSecretFilesCount} secret
                  file(s) excluded)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(exportedPrompt.prompt);
                    setCopiedPrompt(true);
                    setTimeout(() => setCopiedPrompt(false), 1800);
                  }}
                  className="px-2 py-1 text-[11px] bg-[#111827] border border-slate-700 text-slate-200 rounded flex items-center gap-1"
                >
                  {copiedPrompt ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedPrompt ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2 bg-[#111827] border border-slate-800 rounded text-[11px] font-mono text-slate-300 overflow-x-auto max-h-44 whitespace-pre-wrap">
                {exportedPrompt.prompt}
              </pre>
            </div>
          )}

          {error && (
            <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
              {error}
            </div>
          )}
        </section>

        {failedLogs.length > 0 && (
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-white">
              Recent Failed Terminal Logs ({failedLogs.length})
            </div>
            <div className="divide-y divide-slate-800/70 max-h-64 overflow-y-auto">
              {failedLogs.map((log) => (
                <div key={log.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-200 truncate">{log.command}</div>
                    <div className="font-mono text-[11px] text-rose-300 truncate">
                      {log.stderr || log.stdout || `exit ${log.exitCode}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={investigating}
                    onClick={() => void handleInvestigate(undefined, log)}
                    className="px-2.5 py-1 text-[11px] font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded shrink-0"
                  >
                    Investigate
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Right: Ranked Hypotheses & Source Evidence */}
      <div className="xl:col-span-7 space-y-6">
        {!investigation ? (
          <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
            Submit an error output or choose a failed terminal log to generate ranked root-cause hypotheses, dependency clues, and source file excerpts.
          </div>
        ) : (
          <div className="space-y-5">
            <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-white">
                    Incident {investigation.incident.id} · {investigation.incident.errorCategory}
                  </div>
                  <div className="text-slate-400 mt-0.5">{investigation.errorReport.summary}</div>
                </div>
                <div className="font-mono text-[11px] space-x-2">
                  <span className="text-amber-400">
                    Verification: {investigation.verificationStatus}
                  </span>
                  <span>·</span>
                  <span className="text-slate-400">
                    {investigation.aiUsed ? 'AI + Static' : 'Static Local'}
                  </span>
                </div>
              </div>

              {investigation.providerNotice && (
                <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] text-slate-400 flex items-center gap-2">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{investigation.providerNotice}</span>
                </div>
              )}

              {investigation.dependencyClues.length > 0 && (
                <div className="p-3 bg-amber-950/20 border border-amber-800/50 rounded-lg space-y-1">
                  <div className="font-semibold text-amber-300">Dependency Clues</div>
                  {investigation.dependencyClues.map((clue, idx) => (
                    <div key={idx} className="text-amber-100/90">
                      · {clue}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Hypotheses */}
            <section className="space-y-3">
              {investigation.hypotheses.map((hyp) => {
                const badge = certaintyLabel(hyp.certainty);
                return (
                  <div
                    key={hyp.id}
                    className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-white text-sm">{hyp.title}</div>
                      <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span className={badge.cls}>{badge.text}</span>
                        <span className="text-slate-500">·</span>
                        <span className="text-slate-300">
                          {hyp.confidence <= 1 ? Math.round(hyp.confidence * 100) : Math.round(hyp.confidence)}% confidence
                        </span>
                      </div>
                    </div>

                    <p className="text-slate-300 leading-relaxed">{hyp.explanation}</p>

                    {hyp.evidence.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] uppercase tracking-wide text-slate-500">
                          Evidence
                        </div>
                        {hyp.evidence.map((ev, i) => (
                          <div key={i} className="font-mono text-[11px] text-slate-400">
                            · {ev}
                          </div>
                        ))}
                      </div>
                    )}

                    {hyp.suggestedSolutions.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-slate-800/70">
                        <div className="text-[11px] uppercase tracking-wide text-slate-500">
                          Candidate Fixes
                        </div>
                        {hyp.suggestedSolutions.map((sol, idx) => (
                          <div
                            key={idx}
                            className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-100">{sol.title}</span>
                              <span
                                className={`font-mono text-[11px] ${
                                  sol.verified ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                              >
                                {sol.verified ? 'verified' : 'unverified until tested'} · {sol.riskLevel} risk
                              </span>
                            </div>
                            <div className="text-slate-400">{sol.description}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>

            {/* Related Source File Excerpts */}
            {investigation.relatedSourceFiles.length > 0 && (
              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
                <div className="font-semibold text-white">Related Source Files</div>
                {investigation.relatedSourceFiles.map((sf, idx) => (
                  <div key={`${sf.path}-${idx}`} className="space-y-1">
                    <div className="font-mono text-[11px] text-[#60A5FA]">
                      {sf.path}
                      {sf.line ? `:${sf.line}` : ''}
                    </div>
                    <pre className="p-2.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-300 overflow-x-auto max-h-40">
                      {sf.excerpt}
                    </pre>
                  </div>
                ))}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
