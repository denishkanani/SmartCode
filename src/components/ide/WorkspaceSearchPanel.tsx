import { useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Replace, Search } from 'lucide-react';
import { phase12Api } from '../../lib/api';
import type { WorkspaceReplaceResult, WorkspaceSearchResult } from '../../types/smartcode';

interface WorkspaceSearchPanelProps {
  projectId: string;
  onJumpToLocation: (path: string, line: number, column?: number) => void;
  onFilesModified: () => void;
}

export function WorkspaceSearchPanel({
  projectId,
  onJumpToLocation,
  onFilesModified,
}: WorkspaceSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [extensionsInput, setExtensionsInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');

  const [searching, setSearching] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<WorkspaceSearchResult | null>(null);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [replacePreview, setReplacePreview] = useState<WorkspaceReplaceResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const parseCsv = (val: string): string[] | undefined => {
    const items = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return items.length > 0 ? items : undefined;
  };

  const runSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    setNotice(null);
    setReplacePreview(null);
    try {
      const res = await phase12Api.searchWorkspace(projectId, {
        query,
        caseSensitive,
        wholeWord,
        isRegex,
        extensions: parseCsv(extensionsInput),
        excludePatterns: parseCsv(excludeInput),
      });
      setResult(res.result);
      setActiveMatchIdx(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workspace search failed');
    } finally {
      setSearching(false);
    }
  };

  const handleReplaceOne = async (path: string, line: number, column: number) => {
    if (!query) return;
    setReplacing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase12Api.executeReplace(projectId, {
        query,
        replacement,
        caseSensitive,
        wholeWord,
        isRegex,
        extensions: parseCsv(extensionsInput),
        excludePatterns: parseCsv(excludeInput),
        targetPath: path,
        targetLine: line,
        targetColumn: column,
      });
      setNotice(
        `Replaced ${res.result.totalReplacements} occurrence in ${path}${
          res.result.backupId ? ` (backup ${res.result.backupId} created)` : ''
        }.`,
      );
      onFilesModified();
      await runSearch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replace failed');
    } finally {
      setReplacing(false);
    }
  };

  const handlePreviewReplaceAll = async () => {
    if (!query) return;
    setReplacing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await phase12Api.previewReplace(projectId, {
        query,
        replacement,
        caseSensitive,
        wholeWord,
        isRegex,
        extensions: parseCsv(extensionsInput),
        excludePatterns: parseCsv(excludeInput),
      });
      setReplacePreview(res.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replace preview failed');
    } finally {
      setReplacing(false);
    }
  };

  const handleExecuteReplaceAll = async () => {
    if (!query) return;
    setReplacing(true);
    setError(null);
    try {
      const res = await phase12Api.executeReplace(projectId, {
        query,
        replacement,
        caseSensitive,
        wholeWord,
        isRegex,
        extensions: parseCsv(extensionsInput),
        excludePatterns: parseCsv(excludeInput),
      });
      setReplacePreview(null);
      setNotice(
        `Replaced ${res.result.totalReplacements} occurrence(s) across ${res.result.filesModified.length} file(s).${
          res.result.backupId ? ` Safety backup ${res.result.backupId} captured.` : ''
        }`,
      );
      onFilesModified();
      await runSearch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Replace all failed');
    } finally {
      setReplacing(false);
    }
  };

  const cycleMatch = (delta: number) => {
    if (!result || result.matches.length === 0) return;
    const nextIdx = (activeMatchIdx + delta + result.matches.length) % result.matches.length;
    setActiveMatchIdx(nextIdx);
    const m = result.matches[nextIdx];
    if (m) onJumpToLocation(m.path, m.line, m.column);
  };

  return (
    <div className="flex flex-col h-full text-xs">
      <form onSubmit={runSearch} className="p-2.5 border-b border-slate-800/80 space-y-2">
        <div className="flex gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search across workspace..."
              className="w-full pl-7 pr-2 py-1 bg-[#0B0F17] border border-slate-700/80 rounded text-xs text-white placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="px-2.5 py-1 bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white rounded"
          >
            {searching ? '...' : 'Find'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            title="Match Case"
            className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
              caseSensitive
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                : 'bg-[#0B0F17] border-slate-800 text-slate-400'
            }`}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setWholeWord((v) => !v)}
            title="Match Whole Word"
            className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
              wholeWord
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                : 'bg-[#0B0F17] border-slate-800 text-slate-400'
            }`}
          >
            \b
          </button>
          <button
            type="button"
            onClick={() => setIsRegex((v) => !v)}
            title="Use Regular Expression"
            className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
              isRegex
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                : 'bg-[#0B0F17] border-slate-800 text-slate-400'
            }`}
          >
            .*
          </button>
        </div>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            placeholder="Replace with..."
            className="flex-1 px-2 py-1 bg-[#0B0F17] border border-slate-700/80 rounded text-xs text-white placeholder:text-slate-500"
          />
          <button
            type="button"
            disabled={replacing || !query.trim()}
            onClick={() => void handlePreviewReplaceAll()}
            className="px-2 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 rounded flex items-center gap-1"
            title="Preview Replace All"
          >
            <Replace className="w-3 h-3" />
            <span>Preview</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <input
            type="text"
            value={extensionsInput}
            onChange={(e) => setExtensionsInput(e.target.value)}
            placeholder="Ext filter (ts,tsx)"
            className="px-2 py-1 bg-[#0B0F17] border border-slate-800 rounded text-[11px] text-slate-300 placeholder:text-slate-500"
          />
          <input
            type="text"
            value={excludeInput}
            onChange={(e) => setExcludeInput(e.target.value)}
            placeholder="Exclude (tests,legacy)"
            className="px-2 py-1 bg-[#0B0F17] border border-slate-800 rounded text-[11px] text-slate-300 placeholder:text-slate-500"
          />
        </div>
      </form>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {error && (
          <div className="p-2 bg-rose-950/40 border border-rose-800/60 rounded text-rose-300 text-[11px]">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-2 bg-emerald-950/30 border border-emerald-800/50 rounded text-emerald-300 text-[11px] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {/* Replace All Preview Confirmation */}
        {replacePreview && (
          <div className="p-2.5 bg-amber-950/30 border border-amber-700/60 rounded-lg space-y-2">
            <div className="flex items-start gap-1.5 text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Replace {replacePreview.totalReplacements} occurrence(s) across{' '}
                  {replacePreview.filesModified.length} file(s)?
                </div>
                <p className="text-[11px] text-amber-200/80">
                  A workspace backup snapshot will be captured automatically before applying.
                </p>
              </div>
            </div>
            <div className="max-h-32 overflow-y-auto space-y-1">
              {replacePreview.previews.map((p) => (
                <div key={p.path} className="p-1.5 bg-[#0B0F17] border border-slate-800 rounded text-[11px] font-mono">
                  <div className="text-sky-300 truncate">
                    {p.path} ({p.occurrences})
                  </div>
                  <div className="text-rose-300 truncate">- {p.beforeSnippet}</div>
                  <div className="text-emerald-300 truncate">+ {p.afterSnippet}</div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setReplacePreview(null)}
                className="px-2.5 py-1 bg-slate-800 text-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={replacing || replacePreview.totalReplacements === 0}
                onClick={() => void handleExecuteReplaceAll()}
                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded"
              >
                Confirm Replace All
              </button>
            </div>
          </div>
        )}

        {/* Search Results Summary & Navigation */}
        {result && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>
                {result.totalMatches} match(es) in {result.filesSearched} file(s) ({result.durationMs}ms)
                {result.truncated ? ' · truncated' : ''}
              </span>
              {result.matches.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => cycleMatch(-1)}
                    className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-slate-200"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => cycleMatch(1)}
                    className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-slate-200"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>

            {result.matches.map((m, idx) => (
              <div
                key={`${m.path}-${m.line}-${m.column}-${idx}`}
                className={`p-2 bg-[#0B0F17] border rounded-lg space-y-1 ${
                  idx === activeMatchIdx ? 'border-sky-500/60' : 'border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveMatchIdx(idx);
                      onJumpToLocation(m.path, m.line, m.column);
                    }}
                    className="font-mono text-[11px] text-[#60A5FA] hover:underline truncate text-left"
                  >
                    {m.path}:{m.line}:{m.column}
                  </button>
                  <button
                    type="button"
                    disabled={replacing}
                    onClick={() => void handleReplaceOne(m.path, m.line, m.column)}
                    className="px-1.5 py-0.5 text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-200 rounded shrink-0"
                  >
                    Replace
                  </button>
                </div>
                {m.beforeContext.length > 0 && (
                  <div className="font-mono text-[10px] text-slate-600 truncate">
                    {m.beforeContext[m.beforeContext.length - 1]}
                  </div>
                )}
                <div className="font-mono text-[11px] text-slate-200 truncate">{m.lineText}</div>
                {m.afterContext.length > 0 && (
                  <div className="font-mono text-[10px] text-slate-600 truncate">
                    {m.afterContext[0]}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
