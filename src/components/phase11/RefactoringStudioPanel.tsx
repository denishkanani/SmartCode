import { useState } from 'react';
import { Check, Wand2, X } from 'lucide-react';
import type { RefactorKind, RefactoringProposalRecord } from '../../types/smartcode';

interface RefactoringStudioPanelProps {
  proposals: RefactoringProposalRecord[];
  loading: boolean;
  onPropose: (payload: {
    kind: RefactorKind;
    targetFile?: string;
    symbolName?: string;
    replacementName?: string;
    startLine?: number;
    endLine?: number;
    helperName?: string;
  }) => void;
  onApprove: (proposalId: string, runVerification: boolean) => void;
  onReject: (proposalId: string) => void;
}

const REFACTOR_OPTIONS: Array<{ value: RefactorKind; label: string }> = [
  { value: 'rename_symbol', label: 'Rename Symbol (AST-Safe)' },
  { value: 'extract_function', label: 'Extract Function from Lines' },
  { value: 'extract_class', label: 'Extract Helper Class' },
  { value: 'organize_imports', label: 'Organize & Deduplicate Imports' },
  { value: 'remove_dead_code', label: 'Remove Dead Imports & Locals' },
  { value: 'simplify_function', label: 'Simplify Nested Function (Guard Clause)' },
  { value: 'remove_duplicate_code', label: 'Extract Duplicated Code Block' },
  { value: 'split_oversized_module', label: 'Split Oversized Module' },
];

export function RefactoringStudioPanel({
  proposals,
  loading,
  onPropose,
  onApprove,
  onReject,
}: RefactoringStudioPanelProps) {
  const [kind, setKind] = useState<RefactorKind>('rename_symbol');
  const [targetFile, setTargetFile] = useState('');
  const [symbolName, setSymbolName] = useState('');
  const [replacementName, setReplacementName] = useState('');
  const [startLine, setStartLine] = useState('');
  const [endLine, setEndLine] = useState('');
  const [helperName, setHelperName] = useState('');
  const [runVerification, setRunVerification] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onPropose({
      kind,
      targetFile: targetFile.trim() || undefined,
      symbolName: symbolName.trim() || undefined,
      replacementName: replacementName.trim() || undefined,
      startLine: startLine ? Number(startLine) : undefined,
      endLine: endLine ? Number(endLine) : undefined,
      helperName: helperName.trim() || undefined,
    });
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit}
        className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Wand2 className="w-4 h-4 text-[#3B82F6]" />
          <span>Automated AST Refactoring Engine (Staged + Backup-Guarded)</span>
        </div>
        <p className="text-xs text-slate-400">
          All refactorings generate diff previews in <code className="font-mono">staged_changes</code> and require explicit approval with an automatic backup before modifying disk files.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="refactor-kind" className="block text-[11px] text-slate-400 mb-1">
              Operation
            </label>
            <select
              id="refactor-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as RefactorKind)}
              className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
            >
              {REFACTOR_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="refactor-file" className="block text-[11px] text-slate-400 mb-1">
              Target File (optional for repo-wide)
            </label>
            <input
              id="refactor-file"
              type="text"
              value={targetFile}
              onChange={(e) => setTargetFile(e.target.value)}
              placeholder="e.g. src/utils.ts"
              className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
            />
          </div>

          {(kind === 'rename_symbol' || kind === 'simplify_function') && (
            <div>
              <label htmlFor="refactor-symbol" className="block text-[11px] text-slate-400 mb-1">
                Symbol / Function Name
              </label>
              <input
                id="refactor-symbol"
                type="text"
                value={symbolName}
                onChange={(e) => setSymbolName(e.target.value)}
                placeholder="oldSymbolName"
                className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
              />
            </div>
          )}

          {kind === 'rename_symbol' && (
            <div>
              <label htmlFor="refactor-replacement" className="block text-[11px] text-slate-400 mb-1">
                New Symbol Name
              </label>
              <input
                id="refactor-replacement"
                type="text"
                value={replacementName}
                onChange={(e) => setReplacementName(e.target.value)}
                placeholder="newSymbolName"
                className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
              />
            </div>
          )}

          {(kind === 'extract_function' || kind === 'extract_class' || kind === 'remove_duplicate_code') && (
            <div>
              <label htmlFor="refactor-helper" className="block text-[11px] text-slate-400 mb-1">
                New Helper / Class Name
              </label>
              <input
                id="refactor-helper"
                type="text"
                value={helperName}
                onChange={(e) => setHelperName(e.target.value)}
                placeholder="extractedHelper"
                className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
              />
            </div>
          )}

          {(kind === 'extract_function' || kind === 'extract_class') && (
            <>
              <div>
                <label htmlFor="refactor-start" className="block text-[11px] text-slate-400 mb-1">
                  Start Line
                </label>
                <input
                  id="refactor-start"
                  type="number"
                  min={1}
                  value={startLine}
                  onChange={(e) => setStartLine(e.target.value)}
                  placeholder="10"
                  className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
                />
              </div>
              <div>
                <label htmlFor="refactor-end" className="block text-[11px] text-slate-400 mb-1">
                  End Line
                </label>
                <input
                  id="refactor-end"
                  type="number"
                  min={1}
                  value={endLine}
                  onChange={(e) => setEndLine(e.target.value)}
                  placeholder="24"
                  className="w-full px-2.5 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 font-mono"
                />
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={runVerification}
              onChange={(e) => setRunVerification(e.target.checked)}
              className="rounded border-slate-600 bg-[#0B0F17]"
            />
            <span>Run project verification tests after approved apply</span>
          </label>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg whitespace-nowrap disabled:opacity-50"
          >
            {loading ? 'Staging Preview...' : 'Stage Refactoring Preview'}
          </button>
        </div>
      </form>

      {/* Proposals List */}
      <div className="space-y-3">
        {proposals.length === 0 ? (
          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
            No staged or completed refactoring proposals yet.
          </div>
        ) : (
          proposals.map((prop) => (
            <div key={prop.id} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-white">{prop.title}</span>
                    <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase border border-slate-700 rounded text-slate-300">
                      {prop.status}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">
                      {prop.affectedFileCount} file(s)
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{prop.description}</p>
                </div>

                {prop.status === 'pending_approval' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onReject(prop.id)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg flex items-center gap-1 whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onApprove(prop.id, runVerification)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg flex items-center gap-1 whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve &amp; Apply</span>
                    </button>
                  </div>
                )}
              </div>

              {prop.warnings.length > 0 && (
                <div className="bg-amber-950/30 border border-amber-800/60 rounded-lg p-2.5 text-xs text-amber-200">
                  {prop.warnings.join(' | ')}
                </div>
              )}

              {prop.previews.slice(0, 3).map((prev) => (
                <div key={prev.filePath} className="bg-[#0B0F17] border border-slate-800 rounded-lg overflow-hidden">
                  <div className="px-3 py-1.5 border-b border-slate-800 text-[11px] font-mono text-slate-300 flex justify-between">
                    <span>{prev.filePath}</span>
                    <span className="uppercase text-slate-400">{prev.action}</span>
                  </div>
                  <pre className="p-2.5 text-[11px] font-mono overflow-x-auto max-h-48 text-slate-300 leading-relaxed">
                    {prev.diffLines.slice(0, 40).map((d, idx) => (
                      <div
                        key={idx}
                        className={
                          d.type === 'add'
                            ? 'text-emerald-300'
                            : d.type === 'remove'
                              ? 'text-rose-300'
                              : 'text-slate-400'
                        }
                      >
                        {d.type === 'add' ? '+ ' : d.type === 'remove' ? '- ' : '  '}
                        {d.text}
                      </div>
                    ))}
                  </pre>
                </div>
              ))}

              {prop.verificationOutput && (
                <pre className="bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 text-[11px] font-mono text-slate-300 overflow-x-auto">
                  {prop.verificationOutput}
                </pre>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
