import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Compass,
  ExternalLink,
  FileCode2,
  GitBranch,
  Search,
} from 'lucide-react';
import type {
  CodeNavigationResult,
  FileOutlineResponse,
  FileSymbolOutlineItem,
} from '../../types/smartcode';

interface CodeNavigationPanelProps {
  activeFilePath: string;
  outline: FileOutlineResponse | null;
  loadingOutline: boolean;
  navResult: CodeNavigationResult | null;
  navQueryLabel: string | null;
  symbolSearchResults: FileSymbolOutlineItem[];
  searchingSymbols: boolean;
  onSearchSymbols: (query: string) => void;
  onJumpToLocation: (path: string, line: number, column?: number) => void;
  onLookupSymbol: (path: string, symbol: string, mode: 'definition' | 'references') => void;
}

export function CodeNavigationPanel({
  activeFilePath,
  outline,
  loadingOutline,
  navResult,
  navQueryLabel,
  symbolSearchResults,
  searchingSymbols,
  onSearchSymbols,
  onJumpToLocation,
  onLookupSymbol,
}: CodeNavigationPanelProps) {
  const [symbolQuery, setSymbolQuery] = useState('');
  const [subTab, setSubTab] = useState<'outline' | 'imports' | 'symbols' | 'refs'>('outline');

  const handleSymbolSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubTab('symbols');
    onSearchSymbols(symbolQuery);
  };

  return (
    <div className="flex flex-col h-full text-xs">
      <div className="flex items-center gap-1 p-2 border-b border-slate-800/80 overflow-x-auto">
        {(
          [
            { id: 'outline', label: `Outline (${outline?.symbols.length ?? 0})` },
            { id: 'imports', label: `Imports (${outline?.imports.length ?? 0})` },
            { id: 'symbols', label: 'Workspace Symbols' },
            { id: 'refs', label: 'Def / Refs' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap ${
              subTab === t.id
                ? 'bg-[#2563EB] text-white'
                : 'bg-[#0B0F17] text-slate-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Workspace Symbol Search Form */}
      <form onSubmit={handleSymbolSubmit} className="p-2 border-b border-slate-800/60 flex gap-1.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-2" />
          <input
            type="text"
            value={symbolQuery}
            onChange={(e) => setSymbolQuery(e.target.value)}
            placeholder="Search workspace symbols..."
            className="w-full pl-7 pr-2 py-1 bg-[#0B0F17] border border-slate-700/80 rounded text-xs text-white placeholder:text-slate-500"
          />
        </div>
        <button
          type="submit"
          disabled={searchingSymbols}
          className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
        >
          Go
        </button>
      </form>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {subTab === 'outline' && (
          <>
            {!activeFilePath ? (
              <div className="text-slate-500 py-4 text-center">Open a file to inspect its outline.</div>
            ) : loadingOutline ? (
              <div className="text-slate-400 py-4 text-center">Parsing symbols...</div>
            ) : outline && !outline.supported ? (
              <div className="p-3 bg-amber-950/30 border border-amber-800/50 rounded-lg text-amber-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Symbol Outline Unsupported ({outline.language})</div>
                  <p className="text-[11px] text-amber-200/80 mt-0.5">
                    {outline.unsupportedReason || 'Structural outline extraction is unavailable for this file type.'}
                  </p>
                </div>
              </div>
            ) : !outline || outline.symbols.length === 0 ? (
              <div className="text-slate-500 py-4 text-center">
                No classes, functions, interfaces, or sections detected in {activeFilePath}.
              </div>
            ) : (
              <div className="space-y-1">
                {outline.symbols.map((sym, idx) => (
                  <div
                    key={`${sym.name}-${sym.line}-${idx}`}
                    className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded hover:bg-slate-800/50"
                  >
                    <button
                      type="button"
                      onClick={() => onJumpToLocation(sym.filePath, sym.line, sym.column)}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                    >
                      <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-slate-800 text-sky-300 shrink-0">
                        {sym.kind}
                      </span>
                      <span className="font-mono text-slate-200 truncate">{sym.name}</span>
                      {sym.exported && (
                        <span className="text-[10px] text-emerald-400 shrink-0">exp</span>
                      )}
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        title="Find references"
                        onClick={() => {
                          setSubTab('refs');
                          onLookupSymbol(sym.filePath, sym.name, 'references');
                        }}
                        className="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 text-[10px] bg-slate-800 hover:bg-slate-700 text-slate-300 rounded"
                      >
                        Refs
                      </button>
                      <span className="text-[10px] font-mono text-slate-500">:{sym.line}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {subTab === 'imports' && (
          <>
            {!outline || outline.imports.length === 0 ? (
              <div className="text-slate-500 py-4 text-center">
                No imports detected in {activeFilePath || 'current file'}.
              </div>
            ) : (
              <div className="space-y-1.5">
                {outline.imports.map((imp, idx) => (
                  <div
                    key={`${imp.specifier}-${imp.line}-${idx}`}
                    className="p-2 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-slate-200 truncate">{imp.specifier}</span>
                      <span
                        className={`text-[10px] font-mono shrink-0 ${
                          imp.kind === 'internal'
                            ? 'text-emerald-400'
                            : imp.kind === 'unresolved'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {imp.kind} · L{imp.line}
                      </span>
                    </div>
                    {imp.importedNames.length > 0 && (
                      <div className="text-[11px] font-mono text-slate-400 truncate">
                        {imp.importedNames.join(', ')}
                      </div>
                    )}
                    {imp.resolvedPath && (
                      <button
                        type="button"
                        onClick={() => onJumpToLocation(imp.resolvedPath!, 1, 1)}
                        className="text-[11px] text-[#60A5FA] hover:underline flex items-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span className="truncate">{imp.resolvedPath}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {subTab === 'symbols' && (
          <>
            {symbolSearchResults.length === 0 ? (
              <div className="text-slate-500 py-4 text-center">
                {searchingSymbols
                  ? 'Indexing workspace symbols...'
                  : 'Enter a symbol name above to search functions, classes, types, and routes across the project.'}
              </div>
            ) : (
              <div className="space-y-1">
                {symbolSearchResults.map((sym, idx) => (
                  <button
                    key={`${sym.filePath}-${sym.name}-${sym.line}-${idx}`}
                    type="button"
                    onClick={() => onJumpToLocation(sym.filePath, sym.line, sym.column)}
                    className="w-full text-left p-2 bg-[#0B0F17] hover:bg-slate-800/70 border border-slate-800/80 rounded-lg space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-slate-100 font-medium truncate">
                        {sym.name}
                      </span>
                      <span className="text-[10px] font-mono text-sky-400 shrink-0">
                        {sym.kind}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate flex items-center gap-1">
                      <FileCode2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {sym.filePath}:{sym.line}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {subTab === 'refs' && (
          <>
            {!navResult ? (
              <div className="text-slate-500 py-4 text-center space-y-1">
                <Compass className="w-5 h-5 mx-auto text-slate-600" />
                <p>Right-click any identifier in the editor and choose Go to Definition or Find References.</p>
              </div>
            ) : !navResult.supported ? (
              <div className="p-3 bg-amber-950/30 border border-amber-800/50 rounded-lg text-amber-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Unsupported Navigation ({navResult.language})</div>
                  <p className="text-[11px] text-amber-200/80 mt-0.5">
                    {navResult.unsupportedReason}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {navQueryLabel && (
                  <div className="text-[11px] font-mono text-sky-300">{navQueryLabel}</div>
                )}
                {navResult.definitions.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">
                      Definitions ({navResult.definitions.length})
                    </div>
                    {navResult.definitions.map((def, i) => (
                      <button
                        key={`${def.filePath}-${def.line}-${i}`}
                        type="button"
                        onClick={() => onJumpToLocation(def.filePath, def.line, def.column)}
                        className="w-full text-left p-2 bg-[#0B0F17] hover:bg-slate-800/70 border border-slate-800 rounded flex items-center justify-between gap-2"
                      >
                        <span className="font-mono text-emerald-300 truncate">
                          {def.filePath}:{def.line}
                        </span>
                        <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}

                {navResult.references.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">
                      References ({navResult.references.length})
                    </div>
                    {navResult.references.map((ref, i) => (
                      <button
                        key={`${ref.filePath}-${ref.line}-${ref.column}-${i}`}
                        type="button"
                        onClick={() => onJumpToLocation(ref.filePath, ref.line, ref.column)}
                        className="w-full text-left p-2 bg-[#0B0F17] hover:bg-slate-800/70 border border-slate-800 rounded space-y-0.5"
                      >
                        <div className="flex items-center justify-between text-[11px] font-mono">
                          <span className="text-[#60A5FA] truncate">
                            {ref.filePath}:{ref.line}:{ref.column}
                          </span>
                          {ref.isDefinition && (
                            <span className="text-[10px] text-emerald-400">def</span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {ref.lineText}
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {navResult.definitions.length === 0 && navResult.references.length === 0 && (
                  <div className="text-slate-500 py-3 text-center flex items-center justify-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5" />
                    <span>No definitions or references found locally.</span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
