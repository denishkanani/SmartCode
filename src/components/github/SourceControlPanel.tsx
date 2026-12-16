import { useState, type FormEvent } from 'react';
import {
  Check,
  FileCode2,
  GitCommitHorizontal,
  History,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type {
  GitCommitDetail,
  GitFileDiffResult,
  GitLocalStatus,
} from '../../types/smartcode';

interface SourceControlPanelProps {
  projectId: string;
  gitStatus: GitLocalStatus;
  onGitUpdated: (git: GitLocalStatus) => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

interface ParsedHunk {
  index: number;
  header: string;
  patchForFile: string;
  lines: Array<{ type: 'hunk' | 'add' | 'del' | 'context'; text: string }>;
}

function parseDiffHunks(diffText: string): ParsedHunk[] {
  if (!diffText.trim()) return [];
  const rawLines = diffText.split('\n');
  const headerLines: string[] = [];
  const hunks: ParsedHunk[] = [];
  let current: { header: string; body: string[] } | null = null;

  for (const line of rawLines) {
    if (line.startsWith('@@ ')) {
      if (current) {
        hunks.push(buildHunk(hunks.length, headerLines, current.header, current.body));
      }
      current = { header: line, body: [] };
    } else if (!current) {
      if (
        line.startsWith('diff --git ') ||
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ')
      ) {
        headerLines.push(line);
      }
    } else {
      current.body.push(line);
    }
  }
  if (current) {
    hunks.push(buildHunk(hunks.length, headerLines, current.header, current.body));
  }
  return hunks;
}

function buildHunk(
  index: number,
  fileHeaders: string[],
  hunkHeader: string,
  bodyLines: string[],
): ParsedHunk {
  const cleanedBody = bodyLines.filter(
    (l, i) => !(i === bodyLines.length - 1 && l === ''),
  );
  const patchLines = [...fileHeaders, hunkHeader, ...cleanedBody];
  return {
    index,
    header: hunkHeader,
    patchForFile: `${patchLines.join('\n')}\n`,
    lines: [
      { type: 'hunk', text: hunkHeader },
      ...cleanedBody.map((l) => {
        if (l.startsWith('+') && !l.startsWith('+++')) return { type: 'add' as const, text: l };
        if (l.startsWith('-') && !l.startsWith('---')) return { type: 'del' as const, text: l };
        return { type: 'context' as const, text: l };
      }),
    ],
  };
}

export function SourceControlPanel({
  projectId,
  gitStatus,
  onGitUpdated,
  onNotice,
  onError,
}: SourceControlPanelProps) {
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [diffStagedMode, setDiffStagedMode] = useState(false);
  const [diffRenderMode, setDiffRenderMode] = useState<'inline' | 'side_by_side'>('inline');
  const [compareBaseRef, setCompareBaseRef] = useState('');
  const [compareTargetRef, setCompareTargetRef] = useState('');
  const [diffResult, setDiffResult] = useState<GitFileDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [historyRef, setHistoryRef] = useState('HEAD');
  const [historyFileContent, setHistoryFileContent] = useState<string | null>(null);
  const [showFileHistory, setShowFileHistory] = useState(false);

  const [commitMessage, setCommitMessage] = useState('');
  const [commitStageAll, setCommitStageAll] = useState(false);
  const [commitAmend, setCommitAmend] = useState(false);
  const [confirmAmend, setConfirmAmend] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const suggestProvider = 'gemini';
  const [suggesting, setSuggesting] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [selectedCommit, setSelectedCommit] = useState<GitCommitDetail | null>(null);
  const [confirmRevertHash, setConfirmRevertHash] = useState<string | null>(null);

  const staged = gitStatus.stagedFiles || [];
  const unstaged = gitStatus.unstagedFiles || [];
  const untracked = gitStatus.untrackedFiles || [];

  const loadFileDiff = async (
    filePath?: string,
    stagedFlag = diffStagedMode,
    baseRef = '',
    targetRef = '',
  ) => {
    setLoadingDiff(true);
    setShowFileHistory(false);
    try {
      const params = new URLSearchParams();
      if (filePath) params.set('filePath', filePath);
      if (stagedFlag && !baseRef && !targetRef) params.set('staged', 'true');
      if (baseRef.trim()) params.set('baseRef', baseRef.trim());
      if (targetRef.trim()) params.set('targetRef', targetRef.trim());
      const res = await apiRequest<{ diff: GitFileDiffResult }>(
        `/api/projects/${projectId}/git/diff?${params.toString()}`,
      );
      if (filePath) setSelectedFile(filePath);
      setDiffStagedMode(stagedFlag);
      setDiffResult(res.diff);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load diff');
    } finally {
      setLoadingDiff(false);
    }
  };

  const handleLoadHistoricalRevision = async () => {
    if (!selectedFile) {
      onError('Select a file first to inspect its historical version.');
      return;
    }
    try {
      const params = new URLSearchParams({
        filePath: selectedFile,
        ref: historyRef.trim() || 'HEAD',
      });
      const res = await apiRequest<{ filePath: string; ref: string; content: string }>(
        `/api/projects/${projectId}/git/file?${params.toString()}`,
      );
      setHistoryFileContent(res.content);
      setShowFileHistory(true);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load historical file revision');
    }
  };

  const handleStage = async (paths?: string[]) => {
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(`/api/projects/${projectId}/git/stage`, {
        method: 'POST',
        body: paths ? { paths } : {},
      });
      onGitUpdated(res.git);
      onNotice(paths ? `Staged ${paths.join(', ')}.` : 'Staged all workspace changes.');
      if (selectedFile) {
        await loadFileDiff(selectedFile, true);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Stage failed');
    }
  };

  const handleUnstage = async (paths?: string[]) => {
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/unstage`,
        {
          method: 'POST',
          body: paths ? { paths } : {},
        },
      );
      onGitUpdated(res.git);
      onNotice(paths ? `Unstaged ${paths.join(', ')}.` : 'Unstaged all changes.');
      if (selectedFile) {
        await loadFileDiff(selectedFile, false);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unstage failed');
    }
  };

  const handleStageHunk = async (hunk: ParsedHunk) => {
    if (!selectedFile) return;
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/stage-patch`,
        {
          method: 'POST',
          body: { filePath: selectedFile, patch: hunk.patchForFile },
        },
      );
      onGitUpdated(res.git);
      onNotice(`Staged hunk #${hunk.index + 1} in ${selectedFile}.`);
      await loadFileDiff(selectedFile, false);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to stage hunk');
    }
  };

  const handleConfirmedDiscard = async (filePath: string) => {
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/discard`,
        {
          method: 'POST',
          body: { paths: [filePath], confirmDiscard: true },
        },
      );
      setConfirmDiscardPath(null);
      onGitUpdated(res.git);
      if (selectedFile === filePath) {
        setDiffResult(null);
      }
      onNotice(`Discarded uncommitted changes in "${filePath}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Discard changes failed');
    }
  };

  const handleSuggestCommit = async (useAi: boolean) => {
    setSuggesting(true);
    try {
      const res = await apiRequest<{
        suggestedMessage: string;
        usedCloudAi: boolean;
        filesAnalyzed: string[];
      }>(
        `/api/projects/${projectId}/git/commit/suggest`,
        {
          method: 'POST',
          body: { useAi, provider: suggestProvider },
        },
      );
      setCommitMessage(res.suggestedMessage);
      setSuggestions((prev) => Array.from(new Set([res.suggestedMessage, ...prev])));
      onNotice(
        `Loaded ${res.usedCloudAi ? 'AI' : 'local diff-based'} commit message suggestion (${res.filesAnalyzed.length} file(s) analyzed).`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to suggest commit message');
    } finally {
      setSuggesting(false);
    }
  };

  const handleCommitSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!commitMessage.trim()) return;
    if (commitAmend && !confirmAmend) {
      onError('Confirm amend checkbox before amending the previous commit.');
      return;
    }
    setCommitting(true);
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/commit`,
        {
          method: 'POST',
          body: {
            message: commitMessage.trim(),
            stageAll: commitStageAll,
            amend: commitAmend,
            confirmAmend,
          },
        },
      );
      onGitUpdated(res.git);
      setCommitMessage('');
      setCommitAmend(false);
      setConfirmAmend(false);
      setDiffResult(null);
      onNotice('Created local Git commit.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setCommitting(false);
    }
  };

  const handleInspectCommit = async (hash: string) => {
    try {
      const res = await apiRequest<{ commit: GitCommitDetail }>(
        `/api/projects/${projectId}/git/commits/${encodeURIComponent(hash)}`,
      );
      setSelectedCommit(res.commit);
      setConfirmRevertHash(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to inspect commit');
    }
  };

  const handleConfirmRevert = async (hash: string) => {
    try {
      const res = await apiRequest<{ git: GitLocalStatus }>(
        `/api/projects/${projectId}/git/revert`,
        {
          method: 'POST',
          body: { hash, confirmRevert: true },
        },
      );
      onGitUpdated(res.git);
      setConfirmRevertHash(null);
      setSelectedCommit(null);
      onNotice(`Created revert commit for ${hash}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Commit revert failed');
    }
  };

  const hunks = diffResult && !diffStagedMode && !compareBaseRef ? parseDiffHunks(diffResult.diffText) : [];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Left: Working Tree + Staging + Commit Editor */}
      <div className="xl:col-span-5 space-y-5">
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">Working Tree & Staging</h2>
              <p className="text-[11px] text-slate-400">
                +{gitStatus.diffStats?.additions ?? 0} / -{gitStatus.diffStats?.deletions ?? 0} across{' '}
                {gitStatus.changedFiles.length} changed file(s)
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleStage()}
                disabled={unstaged.length === 0 && untracked.length === 0}
                className="px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 rounded-md"
              >
                Stage All
              </button>
              <button
                type="button"
                onClick={() => void handleUnstage()}
                disabled={staged.length === 0}
                className="px-2.5 py-1 text-[11px] font-medium text-slate-300 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 disabled:opacity-40 rounded-md"
              >
                Unstage All
              </button>
            </div>
          </div>

          {/* Staged Changes */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-emerald-400">
              <span>Staged Changes ({staged.length})</span>
              {staged.length > 0 && (
                <button
                  type="button"
                  onClick={() => void loadFileDiff(undefined, true)}
                  className="text-[11px] text-[#60A5FA] hover:underline"
                >
                  View All Staged Diff
                </button>
              )}
            </div>
            {staged.length === 0 ? (
              <p className="text-xs text-slate-500 bg-[#0B0F17] border border-slate-800/80 rounded-lg px-3 py-2">
                No files staged for commit.
              </p>
            ) : (
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-40 overflow-y-auto">
                {staged.map((f) => (
                  <div key={`staged-${f.path}`} className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => void loadFileDiff(f.path, true)}
                      className="min-w-0 text-left flex items-center gap-2 hover:text-white truncate"
                    >
                      <span className="font-mono text-emerald-400 w-5 shrink-0">{f.indexStatus}</span>
                      <span className="font-mono text-slate-200 truncate">{f.path}</span>
                    </button>
                    <button
                      type="button"
                      title="Unstage file"
                      onClick={() => void handleUnstage([f.path])}
                      className="p-1 text-slate-400 hover:text-amber-300 shrink-0"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Unstaged & Untracked Changes */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-amber-300">
              <span>Unstaged & Untracked ({unstaged.length + untracked.length})</span>
              {(unstaged.length > 0 || untracked.length > 0) && (
                <button
                  type="button"
                  onClick={() => void loadFileDiff(undefined, false)}
                  className="text-[11px] text-[#60A5FA] hover:underline"
                >
                  View All Unstaged Diff
                </button>
              )}
            </div>
            {unstaged.length + untracked.length === 0 ? (
              <p className="text-xs text-slate-500 bg-[#0B0F17] border border-slate-800/80 rounded-lg px-3 py-2">
                No unstaged modifications or untracked files.
              </p>
            ) : (
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
                {[...unstaged, ...untracked].map((f) => (
                  <div key={`unstaged-${f.path}`} className="px-3 py-1.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => void loadFileDiff(f.path, false)}
                        className="min-w-0 text-left flex items-center gap-2 hover:text-white truncate"
                      >
                        <span className="font-mono text-amber-400 w-5 shrink-0">
                          {f.untracked ? '??' : f.workTreeStatus}
                        </span>
                        <span className="font-mono text-slate-200 truncate">{f.path}</span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title="Stage file"
                          onClick={() => void handleStage([f.path])}
                          className="p-1 text-slate-400 hover:text-emerald-400"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Discard changes (requires confirmation)"
                          onClick={() =>
                            setConfirmDiscardPath(confirmDiscardPath === f.path ? null : f.path)
                          }
                          className="p-1 text-slate-400 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    {confirmDiscardPath === f.path && (
                      <div className="p-2 bg-rose-950/40 border border-rose-800/60 rounded text-[11px] text-rose-200 flex items-center justify-between gap-2">
                        <span>Permanently discard local changes to {f.path}?</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDiscardPath(null)}
                            className="px-2 py-0.5 bg-slate-800 text-slate-200 rounded"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleConfirmedDiscard(f.path)}
                            className="px-2 py-0.5 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
                          >
                            Confirm Discard
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Commit Editor */}
          <form onSubmit={handleCommitSubmit} className="border-t border-slate-800/80 pt-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">Commit Changes</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={suggesting}
                  onClick={() => void handleSuggestCommit(false)}
                  className="px-2 py-1 text-[11px] text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Suggest Local Commit</span>
                </button>
              </div>
            </div>

            {suggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setCommitMessage(s)}
                    className="px-2 py-0.5 text-[11px] font-mono bg-[#0B0F17] border border-slate-700 hover:border-[#3B82F6] rounded text-slate-300 truncate max-w-full"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}

            <textarea
              aria-label="Commit message"
              rows={3}
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder="Write a clear, descriptive commit message..."
              className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="flex items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={commitStageAll}
                  onChange={(e) => setCommitStageAll(e.target.checked)}
                />
                <span>Stage all tracked changes</span>
              </label>
              <label className="flex items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={commitAmend}
                  onChange={(e) => {
                    setCommitAmend(e.target.checked);
                    if (!e.target.checked) setConfirmAmend(false);
                  }}
                />
                <span>Amend previous commit</span>
              </label>
            </div>

            {commitAmend && (
              <label className="flex items-center gap-2 p-2.5 bg-amber-950/30 border border-amber-800/50 rounded-lg text-[11px] text-amber-200">
                <input
                  type="checkbox"
                  checked={confirmAmend}
                  onChange={(e) => setConfirmAmend(e.target.checked)}
                />
                <span>I confirm rewriting the latest local commit via --amend.</span>
              </label>
            )}

            <button
              type="submit"
              disabled={committing || !commitMessage.trim() || (commitAmend && !confirmAmend)}
              className="w-full px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center justify-center gap-1.5"
            >
              <GitCommitHorizontal className="w-4 h-4" />
              <span>{committing ? 'Committing...' : commitAmend ? 'Amend Commit' : 'Commit Staged Changes'}</span>
            </button>
          </form>
        </section>

        {/* Commit History */}
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Commit History</h3>
            <span className="text-[11px] text-slate-500 font-mono">{gitStatus.commits.length} recent</span>
          </div>
          {gitStatus.commits.length === 0 ? (
            <p className="text-xs text-slate-500">No commits recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-800/70 max-h-64 overflow-y-auto">
              {gitStatus.commits.map((c) => (
                <button
                  key={c.hash}
                  type="button"
                  onClick={() => void handleInspectCommit(c.hash)}
                  className="w-full py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-800/30 px-1.5 rounded"
                >
                  <div className="min-w-0">
                    <div className="text-xs text-slate-200 truncate">
                      <span className="font-mono text-[#60A5FA] mr-2">{c.hash}</span>
                      {c.message}
                    </div>
                    <div className="text-[11px] text-slate-500">{c.author}</div>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {formatRelativeTime(c.date)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Right: Diff Review, Hunk Staging, Ref Compare, Historical File & Commit Inspector */}
      <div className="xl:col-span-7 space-y-5">
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">
                Diff & Change Review {selectedFile ? `· ${selectedFile}` : ''}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDiffRenderMode('inline')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md ${
                  diffRenderMode === 'inline'
                    ? 'bg-slate-700 text-white'
                    : 'bg-[#0B0F17] text-slate-400 border border-slate-800'
                }`}
              >
                Inline
              </button>
              <button
                type="button"
                onClick={() => setDiffRenderMode('side_by_side')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md ${
                  diffRenderMode === 'side_by_side'
                    ? 'bg-slate-700 text-white'
                    : 'bg-[#0B0F17] text-slate-400 border border-slate-800'
                }`}
              >
                Side-by-Side
              </button>
              <button
                type="button"
                onClick={() => void loadFileDiff(selectedFile || undefined, false)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md ${
                  !diffStagedMode && !showFileHistory
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#0B0F17] text-slate-300 border border-slate-800'
                }`}
              >
                Unstaged vs HEAD
              </button>
              <button
                type="button"
                onClick={() => void loadFileDiff(selectedFile || undefined, true)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md ${
                  diffStagedMode && !showFileHistory
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#0B0F17] text-slate-300 border border-slate-800'
                }`}
              >
                Staged vs HEAD
              </button>
            </div>
          </div>

          {/* Compare Refs & Historical Version Toolbar */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                aria-label="Compare base ref"
                value={compareBaseRef}
                onChange={(e) => setCompareBaseRef(e.target.value)}
                placeholder="Base ref (e.g. main)"
                className="w-full px-2.5 py-1 text-xs font-mono bg-[#111827] border border-slate-700/80 rounded text-white"
              />
              <span className="text-slate-500 text-xs">..</span>
              <input
                type="text"
                aria-label="Compare target ref"
                value={compareTargetRef}
                onChange={(e) => setCompareTargetRef(e.target.value)}
                placeholder="Target ref (e.g. HEAD)"
                className="w-full px-2.5 py-1 text-xs font-mono bg-[#111827] border border-slate-700/80 rounded text-white"
              />
              <button
                type="button"
                disabled={!compareBaseRef.trim()}
                onClick={() =>
                  void loadFileDiff(
                    selectedFile || undefined,
                    false,
                    compareBaseRef,
                    compareTargetRef || 'HEAD',
                  )
                }
                className="px-2.5 py-1 text-xs bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 text-white rounded whitespace-nowrap"
              >
                Compare
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                aria-label="Historical Git ref"
                value={historyRef}
                onChange={(e) => setHistoryRef(e.target.value)}
                placeholder="Ref (HEAD, HEAD~1, hash)"
                className="flex-1 px-2.5 py-1 text-xs font-mono bg-[#111827] border border-slate-700/80 rounded text-white"
              />
              <button
                type="button"
                disabled={!selectedFile}
                onClick={() => void handleLoadHistoricalRevision()}
                className="px-2.5 py-1 text-xs bg-[#1B2538] hover:bg-[#24324B] disabled:opacity-40 text-slate-200 rounded flex items-center gap-1 whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>View Historical File</span>
              </button>
            </div>
          </div>

          {/* Diff or Historical File Body */}
          {showFileHistory && historyFileContent !== null ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="font-mono">
                  {selectedFile} @ {historyRef}
                </span>
                <button
                  type="button"
                  onClick={() => setShowFileHistory(false)}
                  className="text-[#60A5FA] hover:underline"
                >
                  Back to Diff
                </button>
              </div>
              <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono text-slate-200 max-h-[420px] overflow-auto whitespace-pre">
                {historyFileContent}
              </pre>
            </div>
          ) : loadingDiff ? (
            <div className="p-6 text-xs text-slate-400">Loading Git diff...</div>
          ) : !diffResult ? (
            <div className="p-6 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400">
              Select a changed file on the left, click &ldquo;View All Unstaged Diff&rdquo;, or compare branches above to inspect line-by-line changes.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-slate-300">{diffResult.filePath}</span>
                <div className="flex items-center gap-3 font-mono">
                  <span className="text-emerald-400">+{diffResult.additions}</span>
                  <span className="text-rose-400">-{diffResult.deletions}</span>
                </div>
              </div>

              {/* Side-by-Side OR Inline / Hunk-by-Hunk Diff */}
              {diffRenderMode === 'side_by_side' ? (
                <div className="bg-[#0B0F17] border border-slate-800 rounded-lg overflow-auto max-h-[460px]">
                  <div className="grid grid-cols-2 border-b border-slate-800 bg-[#0E1420] text-[11px] font-mono text-slate-400">
                    <div className="px-3 py-1.5 border-r border-slate-800">Base / Before</div>
                    <div className="px-3 py-1.5">Modified / After</div>
                  </div>
                  <div className="font-mono text-xs divide-y divide-slate-800/40">
                    {(() => {
                      const rows: Array<{ left: string; leftType: string; right: string; rightType: string }> = [];
                      const lines = (diffResult.diffText || '').split('\n');
                      let i = 0;
                      while (i < lines.length) {
                        const ln = lines[i]!;
                        if (ln.startsWith('diff --git') || ln.startsWith('index ') || ln.startsWith('---') || ln.startsWith('+++')) {
                          i++;
                          continue;
                        }
                        if (ln.startsWith('@@ ')) {
                          rows.push({ left: ln, leftType: 'hunk', right: ln, rightType: 'hunk' });
                          i++;
                          continue;
                        }
                        if (ln.startsWith('-')) {
                          const removed: string[] = [];
                          while (i < lines.length && lines[i]!.startsWith('-') && !lines[i]!.startsWith('---')) {
                            removed.push(lines[i]!.slice(1));
                            i++;
                          }
                          const added: string[] = [];
                          while (i < lines.length && lines[i]!.startsWith('+') && !lines[i]!.startsWith('+++')) {
                            added.push(lines[i]!.slice(1));
                            i++;
                          }
                          const max = Math.max(removed.length, added.length);
                          for (let k = 0; k < max; k++) {
                            rows.push({
                              left: removed[k] ?? '',
                              leftType: k < removed.length ? 'del' : 'empty',
                              right: added[k] ?? '',
                              rightType: k < added.length ? 'add' : 'empty',
                            });
                          }
                          continue;
                        }
                        if (ln.startsWith('+')) {
                          rows.push({ left: '', leftType: 'empty', right: ln.slice(1), rightType: 'add' });
                          i++;
                          continue;
                        }
                        rows.push({ left: ln.startsWith(' ') ? ln.slice(1) : ln, leftType: 'ctx', right: ln.startsWith(' ') ? ln.slice(1) : ln, rightType: 'ctx' });
                        i++;
                      }
                      if (rows.length === 0) {
                        return <div className="p-4 text-slate-500">(No textual differences)</div>;
                      }
                      return rows.map((r, idx) => (
                        <div key={idx} className="grid grid-cols-2">
                          <div
                            className={`px-2 py-0.5 whitespace-pre-wrap break-all border-r border-slate-800 ${
                              r.leftType === 'del'
                                ? 'bg-rose-950/45 text-rose-300'
                                : r.leftType === 'hunk'
                                  ? 'bg-slate-900 text-sky-300'
                                  : r.leftType === 'empty'
                                    ? 'bg-slate-950/60'
                                    : 'text-slate-400'
                            }`}
                          >
                            {r.left}
                          </div>
                          <div
                            className={`px-2 py-0.5 whitespace-pre-wrap break-all ${
                              r.rightType === 'add'
                                ? 'bg-emerald-950/45 text-emerald-300'
                                : r.rightType === 'hunk'
                                  ? 'bg-slate-900 text-sky-300'
                                  : r.rightType === 'empty'
                                    ? 'bg-slate-950/60'
                                    : 'text-slate-400'
                            }`}
                          >
                            {r.right}
                          </div>
                        </div>
                      ));
                    })()}
                  </div>
                </div>
              ) : hunks.length > 0 && selectedFile && selectedFile !== 'Working Tree' ? (
                <div className="space-y-3 max-h-[460px] overflow-y-auto">
                  {hunks.map((hunk) => (
                    <div
                      key={hunk.index}
                      className="bg-[#0B0F17] border border-slate-800 rounded-lg overflow-hidden"
                    >
                      <div className="px-3 py-1.5 bg-[#0E1420] border-b border-slate-800 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-sky-300 truncate">{hunk.header}</span>
                        <button
                          type="button"
                          onClick={() => void handleStageHunk(hunk)}
                          className="px-2 py-0.5 text-[11px] font-medium text-emerald-200 bg-emerald-900/50 hover:bg-emerald-800/70 border border-emerald-700/60 rounded flex items-center gap-1 shrink-0"
                        >
                          <Check className="w-3 h-3" />
                          <span>Stage Hunk</span>
                        </button>
                      </div>
                      <div className="p-2 font-mono text-xs overflow-x-auto">
                        {hunk.lines.slice(1).map((line, idx) => (
                          <div
                            key={idx}
                            className={`px-2 whitespace-pre ${
                              line.type === 'add'
                                ? 'bg-emerald-950/40 text-emerald-300'
                                : line.type === 'del'
                                  ? 'bg-rose-950/40 text-rose-300'
                                  : 'text-slate-400'
                            }`}
                          >
                            {line.text}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono text-slate-200 max-h-[460px] overflow-auto whitespace-pre">
                  {diffResult.diffText || '(No textual differences)'}
                </pre>
              )}
            </div>
          )}
        </section>

        {/* Commit Detail & Safe Revert */}
        {selectedCommit && (
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-[#60A5FA]">{selectedCommit.fullHash}</div>
                <h3 className="text-sm font-semibold text-white mt-0.5">{selectedCommit.subject}</h3>
                <p className="text-xs text-slate-400">
                  {selectedCommit.author} &lt;{selectedCommit.authorEmail}&gt; ·{' '}
                  {formatRelativeTime(selectedCommit.date)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmRevertHash(selectedCommit.hash)}
                  className="px-3 py-1.5 text-xs font-medium text-amber-200 bg-amber-950/50 hover:bg-amber-900/60 border border-amber-700/60 rounded-lg flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Revert Commit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCommit(null)}
                  className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
                >
                  Close
                </button>
              </div>
            </div>

            {confirmRevertHash === selectedCommit.hash && (
              <div className="p-3 bg-amber-950/40 border border-amber-700/60 rounded-lg flex items-center justify-between gap-3 text-xs text-amber-200">
                <span>
                  Create a new commit that safely reverts {selectedCommit.hash}? Working tree must be clean.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmRevertHash(null)}
                    className="px-2.5 py-1 bg-slate-800 text-slate-200 rounded"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConfirmRevert(selectedCommit.hash)}
                    className="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded"
                  >
                    Confirm Revert
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 text-xs">
              {selectedCommit.files.map((f) => (
                <span
                  key={f.path}
                  className="px-2 py-1 font-mono bg-[#0B0F17] border border-slate-800 rounded text-slate-300"
                >
                  {f.status} {f.path} (+{f.additions}/-{f.deletions})
                </span>
              ))}
            </div>
            <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs font-mono text-slate-300 max-h-64 overflow-auto whitespace-pre">
              {selectedCommit.diffText}
            </pre>
          </section>
        )}
      </div>
    </div>
  );
}
