import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileDiff,
  MessageSquareText,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { formatRelativeTime, phase10Api } from '../../lib/api';
import type { ChatGptBridgeSessionRecord, StagedChangeRecord } from '../../types/smartcode';

interface ChatGptBridgePanelProps {
  projectId: string;
  sessions: ChatGptBridgeSessionRecord[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onSessionChanged: (session: ChatGptBridgeSessionRecord) => void;
  onRefreshDashboard: () => void;
}

function bridgeStatusStyle(status: ChatGptBridgeSessionRecord['status']): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'verified':
      return { label: 'Verified', cls: 'bg-emerald-950/50 border-emerald-800/70 text-emerald-300' };
    case 'applied':
    case 'approved':
      return { label: 'Applied', cls: 'bg-blue-950/50 border-blue-800/70 text-blue-300' };
    case 'staged_for_review':
      return { label: 'Staged for Review', cls: 'bg-amber-950/50 border-amber-800/70 text-amber-300' };
    case 'verification_failed':
      return { label: 'Verification Failed', cls: 'bg-rose-950/50 border-rose-800/70 text-rose-300' };
    case 'rejected':
      return { label: 'Rejected', cls: 'bg-slate-900 border-slate-700 text-slate-400' };
    default:
      return { label: 'Awaiting Paste', cls: 'bg-sky-950/50 border-sky-800/70 text-sky-300' };
  }
}

export function ChatGptBridgePanel({
  projectId,
  sessions,
  activeSessionId,
  onSelectSession,
  onSessionChanged,
  onRefreshDashboard,
}: ChatGptBridgePanelProps) {
  const [title, setTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [targetFilesInput, setTargetFilesInput] = useState('');
  const [rawResponse, setRawResponse] = useState('');
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);
  const [runVerification, setRunVerification] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedSession =
    sessions.find((s) => s.id === activeSessionId) || sessions[0] || null;

  const handleCreateSession = async (e: FormEvent) => {
    e.preventDefault();
    if (!taskDescription.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const files = targetFilesInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.createBridgeSession(projectId, {
        title: title.trim() || undefined,
        taskDescription: taskDescription.trim(),
        targetFiles: files.length > 0 ? files : undefined,
      });
      onSessionChanged(res.session);
      onSelectSession(res.session.id);
      setStagedChanges([]);
      setRawResponse('');
      setTitle('');
      setTaskDescription('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export ChatGPT Free prompt');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!selectedSession || !rawResponse.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase10Api.importBridgeResponse(
        projectId,
        selectedSession.id,
        rawResponse,
      );
      onSessionChanged(res.session);
      setStagedChanges(res.stagedChanges);
      setNotice(
        `Parsed ${res.session.parsedOperations.length} operation(s) and staged ${res.stagedChanges.length} diff(s) for review.`,
      );
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse imported ChatGPT response');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase10Api.approveBridgeSession(projectId, selectedSession.id, {
        runVerification,
        approvedCommandExecution: runVerification,
      });
      onSessionChanged(res.session);
      setNotice(
        `Applied ${res.applied.length} approved change(s) with automatic pre-change backup.`,
      );
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve & apply bridge session');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!selectedSession) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase10Api.rejectBridgeSession(projectId, selectedSession.id);
      onSessionChanged(res.session);
      setStagedChanges([]);
      setNotice('Bridge proposal rejected; workspace files remain untouched.');
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject bridge session');
    } finally {
      setBusy(false);
    }
  };

  const copyPrompt = async () => {
    if (!selectedSession) return;
    try {
      await navigator.clipboard?.writeText(selectedSession.exportedPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setNotice('Clipboard unavailable; select and copy the exported prompt manually.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Manual Zero-API Disclosure */}
      <div className="p-4 bg-[#0E1420] border border-sky-900/60 rounded-xl flex items-start gap-3 text-xs">
        <MessageSquareText className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-semibold text-white">
            Manual ChatGPT Free Bridge (Zero External API · Zero Browser Automation)
          </div>
          <p className="text-slate-300 leading-relaxed">
            SmartCode never calls OpenAI/Gemini APIs or automates ChatGPT accounts. Export a
            secret-free task prompt below, paste it into ChatGPT Free in your own browser, and paste
            the response back for sanitization, workspace boundary checks, diff preview, and explicit
            approval before writing any file.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: Export Prompt Generator + Sessions */}
        <div className="xl:col-span-5 space-y-5">
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">1. Export Secret-Free Prompt</h3>
            <form onSubmit={(e) => void handleCreateSession(e)} className="space-y-3">
              <input
                aria-label="Bridge session title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Optional session label"
                className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <textarea
                aria-label="Task description for ChatGPT Free"
                rows={4}
                required
                value={taskDescription}
                onChange={(e) => setTaskDescription(e.target.value)}
                placeholder="Describe the feature, refactor, or bugfix you want ChatGPT Free to propose..."
                className="w-full p-2.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <input
                aria-label="Context file paths"
                type="text"
                value={targetFilesInput}
                onChange={(e) => setTargetFilesInput(e.target.value)}
                placeholder="Relevant files (comma-separated, .env always excluded)"
                className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
              <button
                type="submit"
                disabled={busy || !taskDescription.trim()}
                className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
              >
                {busy ? 'Building Prompt...' : 'Generate Copyable Prompt'}
              </button>
            </form>
          </section>

          <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800/80 text-xs font-semibold text-white">
              Bridge Sessions ({sessions.length})
            </div>
            {sessions.length === 0 ? (
              <div className="p-5 text-xs text-slate-400">
                No manual ChatGPT Free sessions exported yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
                {sessions.map((s) => {
                  const st = bridgeStatusStyle(s.status);
                  const active = selectedSession?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        onSelectSession(s.id);
                        setStagedChanges([]);
                        setError(null);
                      }}
                      className={`w-full text-left p-3.5 transition-colors flex items-start justify-between gap-3 ${
                        active ? 'bg-[#0E1420]' : 'hover:bg-[#0E1420]/60'
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-medium text-white truncate">{s.title}</div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {s.taskDescription}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {formatRelativeTime(s.updatedAt)}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-medium rounded border shrink-0 ${st.cls}`}
                      >
                        {st.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right: Copy Exported Prompt -> Import Untrusted Response -> Diff Preview & Approve */}
        <div className="xl:col-span-7 space-y-5">
          {error && (
            <div
              role="alert"
              className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
            >
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-lg">
              {notice}
            </div>
          )}

          {!selectedSession ? (
            <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
              Generate or select a ChatGPT Bridge session to copy the prompt and import your manual
              response.
            </div>
          ) : (
            <>
              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white">{selectedSession.title}</h3>
                    <div className="text-[11px] text-slate-400">
                      Copy this sanitized prompt into ChatGPT Free manually.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyPrompt()}
                    className="px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-900 border border-slate-700 text-slate-200 rounded-lg flex items-center gap-1.5"
                  >
                    {copiedPrompt ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedPrompt ? 'Copied Prompt' : 'Copy Prompt'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] font-mono text-slate-300 overflow-x-auto max-h-56 whitespace-pre-wrap">
                  {selectedSession.exportedPrompt}
                </pre>
              </section>

              <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
                <h3 className="text-sm font-semibold text-white">
                  2. Paste Untrusted ChatGPT Response & Validate
                </h3>
                <textarea
                  aria-label="Paste ChatGPT response"
                  rows={6}
                  value={rawResponse}
                  onChange={(e) => setRawResponse(e.target.value)}
                  placeholder='Paste JSON operations or labeled markdown code blocks (e.g. ```ts path="src/foo.ts" ... ```) returned by ChatGPT Free...'
                  className="w-full p-3 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                />
                <button
                  type="button"
                  disabled={busy || !rawResponse.trim()}
                  onClick={() => void handleImport()}
                  className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{busy ? 'Validating & Staging...' : 'Import & Stage Diffs'}</span>
                </button>
              </section>

              {/* Validation Warnings & Staged Operations */}
              {(selectedSession.injectionDetected ||
                selectedSession.secretsRedacted ||
                selectedSession.rejectedPaths.length > 0 ||
                selectedSession.parsedOperations.length > 0) && (
                <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-white">
                      <FileDiff className="w-4 h-4 text-[#3B82F6]" />
                      <span>
                        3. Inspect Staged Proposal ({selectedSession.parsedOperations.length}{' '}
                        operation(s))
                      </span>
                    </div>
                    <span
                      className={`px-2 py-0.5 text-[10px] font-medium rounded border ${
                        bridgeStatusStyle(selectedSession.status).cls
                      }`}
                    >
                      {bridgeStatusStyle(selectedSession.status).label}
                    </span>
                  </div>

                  {selectedSession.injectionDetected && (
                    <div className="p-3 bg-amber-950/30 border border-amber-800/60 rounded-lg flex items-start gap-2 text-amber-200">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">Prompt-Injection / Unsafe Pattern Alert</div>
                        <div className="text-[11px] mt-0.5">
                          {selectedSession.injectionReasons.join(' | ')}
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedSession.secretsRedacted && (
                    <div className="p-2.5 bg-amber-950/20 border border-amber-800/50 rounded-lg text-amber-200">
                      Sensitive secret-like tokens were automatically redacted during import.
                    </div>
                  )}

                  {selectedSession.rejectedPaths.length > 0 && (
                    <div className="p-3 bg-rose-950/30 border border-rose-800/60 rounded-lg space-y-1 text-rose-200">
                      <div className="font-semibold">Rejected Unsafe Paths</div>
                      {selectedSession.rejectedPaths.map((rp, i) => (
                        <div key={i} className="font-mono text-[11px]">
                          · {rp.path}: {rp.reason}
                        </div>
                      ))}
                    </div>
                  )}

                  {stagedChanges.length > 0 && (
                    <div className="space-y-2.5">
                      {stagedChanges.map((sc) => (
                        <div
                          key={sc.id}
                          className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                            <span className="text-[#60A5FA]">
                              [{sc.action}] {sc.path}
                            </span>
                            <span className="text-slate-400">{sc.status}</span>
                          </div>
                          <div className="max-h-40 overflow-y-auto font-mono text-[11px] bg-[#111827] border border-slate-800 rounded p-2">
                            {sc.diff.slice(0, 60).map((line, idx) => (
                              <div
                                key={idx}
                                className={
                                  line.type === 'added'
                                    ? 'text-emerald-300'
                                    : line.type === 'removed'
                                      ? 'text-rose-300'
                                      : 'text-slate-400'
                                }
                              >
                                {line.type === 'added'
                                  ? '+ '
                                  : line.type === 'removed'
                                    ? '- '
                                    : '  '}
                                {line.content}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedSession.status === 'staged_for_review' && (
                    <div className="pt-2 border-t border-slate-800 space-y-3">
                      <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={runVerification}
                          onChange={(e) => setRunVerification(e.target.checked)}
                          className="accent-[#2563EB]"
                        />
                        <span>Execute approved verification test suite after applying files</span>
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApprove()}
                          className="px-4 py-2 font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg flex items-center gap-1.5"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>Approve & Apply with Backup</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReject()}
                          className="px-4 py-2 font-medium text-rose-300 bg-rose-950/30 hover:bg-rose-950/60 border border-rose-800/60 disabled:opacity-50 rounded-lg flex items-center gap-1.5"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject Proposal</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSession.verificationPassed !== null && (
                    <div
                      className={`p-3 rounded-lg border flex items-center gap-2 ${
                        selectedSession.verificationPassed
                          ? 'bg-emerald-950/20 border-emerald-800/60 text-emerald-300'
                          : 'bg-rose-950/30 border-rose-800/60 text-rose-300'
                      }`}
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        Verification ({selectedSession.verificationCommand || 'default'}):{' '}
                        {selectedSession.verificationPassed ? 'PASSED' : 'FAILED'}
                      </span>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
