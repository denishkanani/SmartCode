import { useEffect, useMemo, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentSelection,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands';
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentRange,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';
import {
  ChevronRight,
  Crosshair,
  Eye,
  FileCode2,
  GitCompare,
  Lock,
  Pin,
  PinOff,
  Redo2,
  Save,
  Search,
  Sparkles,
  Undo2,
  WrapText,
  X,
} from 'lucide-react';
import type { FileSymbolOutlineItem } from '../../types/smartcode';

export interface OpenEditorTab {
  path: string;
  content: string;
  originalContent: string;
  hash: string | null;
  pinned: boolean;
  readOnly: boolean;
  excludedFromAi?: boolean;
  cursorLine: number;
  cursorCol: number;
}

interface CodeEditorPaneProps {
  tabs: OpenEditorTab[];
  activePath: string | null;
  outlineSymbols?: FileSymbolOutlineItem[];
  jumpRequest?: { path: string; line: number; column?: number; nonce: number } | null;
  editorCommandTrigger?: {
    type: 'find' | 'replace' | 'goto_line' | 'save' | 'save_all';
    nonce: number;
  } | null;
  saving?: boolean;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string, mode?: 'prompt' | 'force') => void;
  onTogglePinTab: (path: string) => void;
  onReorderTabs: (fromPath: string, toPath: string) => void;
  onChangeContent: (path: string, nextContent: string) => void;
  onToggleReadOnly: (path: string) => void;
  onSaveFile: (path: string) => Promise<void>;
  onSaveAll: () => Promise<void>;
  onCursorMove?: (path: string, line: number, col: number) => void;
  onGoToDefinition?: (path: string, symbol: string) => void;
  onFindReferences?: (path: string, symbol: string) => void;
  onOpenAiDiffModal?: () => void;
  onNavigateBreadcrumb?: (folderPath: string) => void;
}

const smartCodeTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#0B0F17',
      color: '#E6EDF7',
      fontSize: '13px',
      height: '100%',
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    },
    '.cm-content': {
      caretColor: '#60A5FA',
      padding: '10px 0',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#60A5FA',
      borderLeftWidth: '2px',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(59, 130, 246, 0.28)',
    },
    '.cm-gutters': {
      backgroundColor: '#0D131F',
      color: '#64748B',
      borderRight: '1px solid rgba(51, 65, 85, 0.5)',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(30, 41, 59, 0.45)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(37, 99, 235, 0.14)',
      color: '#93C5FD',
    },
    '.cm-foldPlaceholder': {
      backgroundColor: '#1E293B',
      border: '1px solid #334155',
      color: '#93C5FD',
      padding: '0 6px',
      borderRadius: '4px',
    },
    '.cm-matchingBracket, .cm-nonmatchingBracket': {
      backgroundColor: 'rgba(59, 130, 246, 0.22)',
      outline: '1px solid rgba(96, 165, 250, 0.55)',
    },
    '.cm-panels': {
      backgroundColor: '#111827',
      color: '#E6EDF7',
      borderTop: '1px solid #1E293B',
      borderBottom: '1px solid #1E293B',
    },
    '.cm-searchMatch': {
      backgroundColor: 'rgba(245, 158, 11, 0.25)',
      outline: '1px solid rgba(245, 158, 11, 0.6)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'rgba(59, 130, 246, 0.35)',
    },
    '.cm-textfield': {
      backgroundColor: '#0B0F17',
      border: '1px solid #334155',
      color: '#E6EDF7',
      borderRadius: '6px',
      padding: '3px 8px',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: '#1E293B',
      border: '1px solid #334155',
      color: '#E6EDF7',
      borderRadius: '6px',
      padding: '3px 8px',
    },
  },
  { dark: true },
);

const smartCodeHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword], color: '#C084FC' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#60A5FA' },
  { tag: [tags.definition(tags.variableName), tags.className, tags.typeName], color: '#38BDF8' },
  { tag: [tags.string, tags.special(tags.string)], color: '#34D399' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#FBBF24' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#64748B', fontStyle: 'italic' },
  { tag: [tags.propertyName, tags.attributeName], color: '#93C5FD' },
  { tag: [tags.tagName], color: '#F472B6' },
  { tag: [tags.punctuation, tags.bracket], color: '#94A3B8' },
]);

function getLanguageExtension(filePath: string) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return javascript({ typescript: true, jsx: true });
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return javascript({ typescript: true, jsx: false });
  }
  if (lower.endsWith('.jsx')) return javascript({ typescript: false, jsx: true });
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return javascript({ typescript: false, jsx: false });
  }
  if (lower.endsWith('.py')) return python();
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.svg')) return html();
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return css();
  if (lower.endsWith('.json')) return json();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return markdown();
  return [];
}

function getLanguageBadge(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'ts':
    case 'mts':
      return 'TypeScript';
    case 'tsx':
      return 'TSX';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript';
    case 'jsx':
      return 'JSX';
    case 'py':
      return 'Python';
    case 'json':
      return 'JSON';
    case 'html':
      return 'HTML';
    case 'css':
    case 'scss':
      return 'CSS';
    case 'md':
      return 'Markdown';
    default:
      return ext ? ext.toUpperCase() : 'Text';
  }
}

export function CodeEditorPane({
  tabs,
  activePath,
  outlineSymbols = [],
  jumpRequest,
  editorCommandTrigger,
  saving,
  onSelectTab,
  onCloseTab,
  onTogglePinTab,
  onReorderTabs,
  onChangeContent,
  onToggleReadOnly,
  onSaveFile,
  onSaveAll,
  onCursorMove,
  onGoToDefinition,
  onFindReferences,
  onOpenAiDiffModal,
  onNavigateBreadcrumb,
}: CodeEditorPaneProps) {
  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath) || null,
    [tabs, activePath],
  );

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageComp = useRef(new Compartment());
  const readOnlyComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const suppressingSyncRef = useRef(false);
  const activePathRef = useRef<string | null>(activePath);
  activePathRef.current = activePath;

  const callbacksRef = useRef({
    onChangeContent,
    onSaveFile,
    onSaveAll,
    onCursorMove,
  });
  callbacksRef.current = { onChangeContent, onSaveFile, onSaveAll, onCursorMove };

  const [wordWrap, setWordWrap] = useState(true);
  const [goToLineOpen, setGoToLineOpen] = useState(false);
  const [goToLineValue, setGoToLineValue] = useState('1');
  const [dirtyConfirmPath, setDirtyConfirmPath] = useState<string | null>(null);
  const [dragTabPath, setDragTabPath] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    symbol: string;
  } | null>(null);

  const wordWrapRef = useRef(wordWrap);
  wordWrapRef.current = wordWrap;

  // Mount CodeMirror once when activeTab container exists
  useEffect(() => {
    if (!editorHostRef.current || !activeTab) return;
    if (viewRef.current) return;

    const autoIndentPasteHandler = EditorView.domEventHandlers({
      paste(event, view) {
        const pasted = event.clipboardData?.getData('text/plain');
        if (!pasted || !pasted.includes('\n')) return false;
        const sel = view.state.selection.main;
        // Let CodeMirror insert multi-line text, then re-indent pasted range automatically on next frame
        const lineStart = view.state.doc.lineAt(sel.from).number;
        const pastedLineCount = pasted.split(/\r?\n/).length;
        requestAnimationFrame(() => {
          const endLine = Math.min(view.state.doc.lines, lineStart + pastedLineCount - 1);
          const fromPos = view.state.doc.line(lineStart).from;
          const toPos = view.state.doc.line(endLine).to;
          const changes = indentRange(view.state, fromPos, toPos);
          if (!changes.empty) {
            view.dispatch({ changes });
          }
        });
        return false;
      },
    });

    const state = EditorState.create({
      doc: activeTab.content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
        indentUnit.of('  '),
        indentOnInput(),
        bracketMatching(),
        search({ top: true }),
        smartCodeTheme,
        syntaxHighlighting(smartCodeHighlight),
        languageComp.current.of(getLanguageExtension(activeTab.path)),
        readOnlyComp.current.of(EditorState.readOnly.of(Boolean(activeTab.readOnly))),
        wrapComp.current.of(wordWrapRef.current ? EditorView.lineWrapping : []),
        autoIndentPasteHandler,
        keymap.of([
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...searchKeymap,
          {
            key: 'Mod-s',
            run: () => {
              if (activePathRef.current) {
                void callbacksRef.current.onSaveFile(activePathRef.current);
              }
              return true;
            },
          },
          {
            key: 'Mod-Shift-s',
            run: () => {
              void callbacksRef.current.onSaveAll();
              return true;
            },
          },
          {
            key: 'Mod-g',
            run: () => {
              setGoToLineOpen(true);
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          const pathNow = activePathRef.current;
          if (!pathNow) return;
          if (update.docChanged && !suppressingSyncRef.current) {
            callbacksRef.current.onChangeContent(pathNow, update.state.doc.toString());
          }
          if (update.selectionSet) {
            const head = update.state.selection.main.head;
            const lineInfo = update.state.doc.lineAt(head);
            callbacksRef.current.onCursorMove?.(pathNow, lineInfo.number, head - lineInfo.from + 1);
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: editorHostRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(activeTab)]);

  // Sync active tab document/language/readonly when switching tabs or saving/updating externally
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;
    const currentDoc = view.state.doc.toString();
    const effects = [
      languageComp.current.reconfigure(getLanguageExtension(activeTab.path)),
      readOnlyComp.current.reconfigure(EditorState.readOnly.of(Boolean(activeTab.readOnly))),
    ];
    if (currentDoc !== activeTab.content) {
      suppressingSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: activeTab.content },
        effects,
      });
      suppressingSyncRef.current = false;
    } else {
      view.dispatch({ effects });
    }
  }, [activeTab?.path, activeTab?.content, activeTab?.readOnly]);

  // Sync word wrap
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapComp.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // Handle jump to line/column from Outline, Diagnostics, Search, Go-to-Def
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpRequest || !activeTab || jumpRequest.path !== activeTab.path) return;
    const targetLine = Math.max(1, Math.min(view.state.doc.lines, jumpRequest.line));
    const lineInfo = view.state.doc.line(targetLine);
    const colOffset = Math.max(0, Math.min(lineInfo.length, (jumpRequest.column ?? 1) - 1));
    const pos = lineInfo.from + colOffset;
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }, [jumpRequest, activeTab?.path]);

  // External command triggers from Command Palette / Global Shortcuts
  useEffect(() => {
    if (!editorCommandTrigger) return;
    const view = viewRef.current;
    if (editorCommandTrigger.type === 'find' || editorCommandTrigger.type === 'replace') {
      if (view) openSearchPanel(view);
    } else if (editorCommandTrigger.type === 'goto_line') {
      setGoToLineOpen(true);
    } else if (editorCommandTrigger.type === 'save' && activePathRef.current) {
      void onSaveFile(activePathRef.current);
    } else if (editorCommandTrigger.type === 'save_all') {
      void onSaveAll();
    }
  }, [editorCommandTrigger, onSaveAll, onSaveFile]);

  const jumpToLineNow = (lineNum: number) => {
    const view = viewRef.current;
    if (!view) return;
    const clamped = Math.max(1, Math.min(view.state.doc.lines, lineNum));
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    view.focus();
    setGoToLineOpen(false);
  };

  const getWordAtCursor = (): string => {
    const view = viewRef.current;
    if (!view) return '';
    const sel = view.state.selection.main;
    if (!sel.empty) {
      return view.state.sliceDoc(sel.from, sel.to).trim();
    }
    const word = view.state.wordAt(sel.head);
    return word ? view.state.sliceDoc(word.from, word.to).trim() : '';
  };

  const requestCloseTab = (tab: OpenEditorTab) => {
    if (tab.content !== tab.originalContent) {
      setDirtyConfirmPath(tab.path);
      return;
    }
    onCloseTab(tab.path, 'force');
  };

  const sortedTabs = useMemo(() => {
    const pinned = tabs.filter((t) => t.pinned);
    const regular = tabs.filter((t) => !t.pinned);
    return [...pinned, ...regular];
  }, [tabs]);

  const dirtyTabsCount = useMemo(
    () => tabs.filter((t) => t.content !== t.originalContent).length,
    [tabs],
  );

  const breadcrumbs = useMemo(() => {
    if (!activeTab) return [];
    const parts = activeTab.path.split('/');
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
      isFile: idx === parts.length - 1,
    }));
  }, [activeTab]);

  const activeSymbolAtLine = useMemo(() => {
    if (!activeTab || outlineSymbols.length === 0) return null;
    const candidates = outlineSymbols.filter((s) => s.line <= activeTab.cursorLine);
    return candidates[candidates.length - 1] ?? null;
  }, [activeTab, outlineSymbols]);

  const dirtyTargetTab = dirtyConfirmPath
    ? tabs.find((t) => t.path === dirtyConfirmPath) || null
    : null;

  return (
    <div
      className="flex flex-col h-full min-h-[420px] bg-[#0B0F17] border border-slate-800/80 rounded-xl overflow-hidden relative"
      onClick={() => contextMenu && setContextMenu(null)}
    >
      {/* Multi-Tab Strip */}
      <div className="flex items-center gap-1 px-2 py-1.5 bg-[#0F172A] border-b border-slate-800/80 overflow-x-auto">
        {sortedTabs.length === 0 ? (
          <div className="text-xs text-slate-500 px-2 py-1">No open editor tabs</div>
        ) : (
          sortedTabs.map((tab) => {
            const isActive = tab.path === activePath;
            const isDirty = tab.content !== tab.originalContent;
            const fileName = tab.path.split('/').pop() || tab.path;
            return (
              <div
                key={tab.path}
                draggable
                onDragStart={() => setDragTabPath(tab.path)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragTabPath && dragTabPath !== tab.path) {
                    onReorderTabs(dragTabPath, tab.path);
                  }
                  setDragTabPath(null);
                }}
                onClick={() => onSelectTab(tab.path)}
                title={`${tab.path}${isDirty ? ' (unsaved changes)' : ''}`}
                className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer shrink-0 border transition-colors ${
                  isActive
                    ? 'bg-[#0B0F17] text-white border-[#3B82F6]/60'
                    : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="max-w-[140px] truncate">{fileName}</span>
                {tab.readOnly && <Lock className="w-3 h-3 text-slate-400" />}
                {isDirty && (
                  <span
                    className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                    title="Unsaved changes"
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePinTab(tab.path);
                  }}
                  title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
                  className={`p-0.5 rounded hover:bg-slate-700/60 ${
                    tab.pinned ? 'text-amber-300' : 'opacity-0 group-hover:opacity-100 text-slate-400'
                  }`}
                >
                  {tab.pinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${fileName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseTab(tab);
                  }}
                  className="p-0.5 rounded hover:bg-slate-700/60 text-slate-400 hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })
        )}

        <div className="ml-auto flex items-center gap-1.5 pl-2 shrink-0">
          {dirtyTabsCount > 1 && (
            <button
              type="button"
              onClick={() => void onSaveAll()}
              disabled={saving}
              className="px-2 py-1 rounded text-[11px] bg-amber-600/20 border border-amber-500/40 text-amber-200 hover:bg-amber-600/30 flex items-center gap-1"
              title="Save All Dirty Files (Ctrl+Shift+S)"
            >
              <Save className="w-3 h-3" />
              Save All ({dirtyTabsCount})
            </button>
          )}
        </div>
      </div>

      {/* Breadcrumbs & Editor Toolbar */}
      {activeTab ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#111827] border-b border-slate-800/80 text-xs">
            <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
              {breadcrumbs.map((bc, i) => (
                <span key={bc.path} className="flex items-center gap-1 shrink-0">
                  {i > 0 && <ChevronRight className="w-3 h-3 text-slate-600" />}
                  <button
                    type="button"
                    onClick={() => {
                      if (!bc.isFile) onNavigateBreadcrumb?.(bc.path);
                    }}
                    className={`hover:text-white ${
                      bc.isFile ? 'text-slate-200 font-medium' : 'text-slate-400'
                    }`}
                  >
                    {bc.name}
                  </button>
                </span>
              ))}
              {activeSymbolAtLine && (
                <>
                  <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />
                  <button
                    type="button"
                    onClick={() => jumpToLineNow(activeSymbolAtLine.line)}
                    className="text-sky-300 hover:text-sky-200 font-mono truncate max-w-[160px]"
                    title={`Active symbol (${activeSymbolAtLine.kind}) at line ${activeSymbolAtLine.line}`}
                  >
                    {activeSymbolAtLine.name}
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => viewRef.current && undo(viewRef.current)}
                title="Undo"
                className="p-1.5 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => viewRef.current && redo(viewRef.current)}
                title="Redo"
                className="p-1.5 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => viewRef.current && openSearchPanel(viewRef.current)}
                title="Find & Replace in File (Ctrl+F / Ctrl+H)"
                className="px-2 py-1 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300 flex items-center gap-1"
              >
                <Search className="w-3 h-3" />
                Find
              </button>
              <button
                type="button"
                onClick={() => {
                  setGoToLineValue(String(activeTab.cursorLine || 1));
                  setGoToLineOpen((v) => !v);
                }}
                title="Go to Line (Ctrl+G)"
                className="px-2 py-1 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300 flex items-center gap-1"
              >
                <Crosshair className="w-3 h-3" />
                Ln {activeTab.cursorLine}
              </button>
              <button
                type="button"
                onClick={() => setWordWrap((w) => !w)}
                title="Toggle Word Wrap"
                className={`px-2 py-1 rounded flex items-center gap-1 border ${
                  wordWrap
                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                    : 'bg-slate-800/70 border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <WrapText className="w-3 h-3" />
                Wrap
              </button>
              <button
                type="button"
                onClick={() => onToggleReadOnly(activeTab.path)}
                title="Toggle Read-Only Mode"
                className={`px-2 py-1 rounded flex items-center gap-1 border ${
                  activeTab.readOnly
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                    : 'bg-slate-800/70 border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {activeTab.readOnly ? <Lock className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {activeTab.readOnly ? 'Read-Only' : 'Editable'}
              </button>
              {onOpenAiDiffModal && (
                <button
                  type="button"
                  onClick={onOpenAiDiffModal}
                  className="px-2 py-1 rounded bg-slate-800/70 hover:bg-slate-700 text-slate-300 flex items-center gap-1"
                  title="Compare proposed diff"
                >
                  <GitCompare className="w-3 h-3" />
                  Diff
                </button>
              )}
              <button
                type="button"
                disabled={saving || activeTab.readOnly || activeTab.content === activeTab.originalContent}
                onClick={() => void onSaveFile(activeTab.path)}
                className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-blue-500 disabled:opacity-40 text-white font-medium flex items-center gap-1"
                title="Save File (Ctrl+S)"
              >
                <Save className="w-3 h-3" />
                Save
              </button>
            </div>
          </div>

          {goToLineOpen && (
            <div className="flex items-center gap-2 px-3 py-1.5 bg-[#0F172A] border-b border-slate-800 text-xs">
              <span className="text-slate-400">Go to line:</span>
              <input
                type="number"
                min={1}
                value={goToLineValue}
                onChange={(e) => setGoToLineValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') jumpToLineNow(Number(goToLineValue) || 1);
                  if (e.key === 'Escape') setGoToLineOpen(false);
                }}
                className="w-24 px-2 py-1 bg-[#0B0F17] border border-slate-700 rounded text-white"
              />
              <button
                type="button"
                onClick={() => jumpToLineNow(Number(goToLineValue) || 1)}
                className="px-2.5 py-1 rounded bg-[#2563EB] text-white"
              >
                Jump
              </button>
              <button
                type="button"
                onClick={() => setGoToLineOpen(false)}
                className="px-2 py-1 rounded bg-slate-800 text-slate-300"
              >
                Cancel
              </button>
            </div>
          )}

          {/* CodeMirror Surface */}
          <div
            ref={editorHostRef}
            className="flex-1 min-h-0 overflow-hidden"
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu({
                x: e.clientX,
                y: e.clientY,
                symbol: getWordAtCursor(),
              });
            }}
          />

          {/* Editor Status Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 bg-[#0F172A] border-t border-slate-800/80 text-[11px] text-slate-400">
            <div className="flex items-center gap-3">
              <span>{getLanguageBadge(activeTab.path)}</span>
              <span>
                Ln {activeTab.cursorLine}, Col {activeTab.cursorCol}
              </span>
              <span>{activeTab.content.split(/\r?\n/).length} lines</span>
              {activeTab.excludedFromAi && (
                <span className="text-emerald-300 flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Protected
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span>{wordWrap ? 'Wrap: On' : 'Wrap: Off'}</span>
              <span>{activeTab.readOnly ? 'Read-Only' : 'UTF-8'}</span>
            </div>
          </div>
        </>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-400">
          <Sparkles className="w-8 h-8 text-sky-400 mb-3 opacity-80" />
          <p className="text-sm font-medium text-slate-200">Professional Multi-Tab IDE Editor</p>
          <p className="text-xs text-slate-500 mt-1 max-w-md">
            Select any workspace file from the Explorer, press Ctrl+P to quick-open a file, or press Ctrl+Shift+P for the Command Palette.
          </p>
        </div>
      )}

      {/* Editor Context Menu */}
      {contextMenu && activeTab && (
        <div
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 230), top: Math.min(contextMenu.y, window.innerHeight - 260) }}
          className="fixed z-50 w-52 bg-[#111827] border border-slate-700 rounded-lg shadow-2xl py-1 text-xs text-slate-200"
        >
          {contextMenu.symbol && onGoToDefinition && (
            <button
              type="button"
              onClick={() => {
                onGoToDefinition(activeTab.path, contextMenu.symbol);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex justify-between"
            >
              <span>Go to Definition ({contextMenu.symbol})</span>
              <span className="text-slate-500">F12</span>
            </button>
          )}
          {contextMenu.symbol && onFindReferences && (
            <button
              type="button"
              onClick={() => {
                onFindReferences(activeTab.path, contextMenu.symbol);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex justify-between"
            >
              <span>Find References</span>
              <span className="text-slate-500">Shift+F12</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (viewRef.current) {
                indentSelection(viewRef.current);
              }
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800"
          >
            Auto-Indent Selection
          </button>
          <button
            type="button"
            onClick={() => {
              if (viewRef.current) openSearchPanel(viewRef.current);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex justify-between"
          >
            <span>Find / Replace</span>
            <span className="text-slate-500">Ctrl+F</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setGoToLineOpen(true);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex justify-between"
          >
            <span>Go to Line</span>
            <span className="text-slate-500">Ctrl+G</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setWordWrap((w) => !w);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800"
          >
            {wordWrap ? 'Disable Word Wrap' : 'Enable Word Wrap'}
          </button>
          <button
            type="button"
            onClick={() => {
              onToggleReadOnly(activeTab.path);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800"
          >
            {activeTab.readOnly ? 'Switch to Editable' : 'Switch to Read-Only'}
          </button>
        </div>
      )}

      {/* Dirty-File Protection Modal */}
      {dirtyTargetTab && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-slate-700 rounded-xl max-w-md w-full p-5 space-y-4">
            <h4 className="text-sm font-semibold text-white">Unsaved Changes</h4>
            <p className="text-xs text-slate-300">
              <span className="font-mono text-amber-200">{dirtyTargetTab.path}</span> has unsaved edits. Save before closing?
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDirtyConfirmPath(null)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = dirtyTargetTab.path;
                  setDirtyConfirmPath(null);
                  onCloseTab(target, 'force');
                }}
                className="px-3 py-1.5 rounded-lg bg-red-600/20 border border-red-500/40 text-xs text-red-200"
              >
                Discard Changes
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = dirtyTargetTab.path;
                  await onSaveFile(target);
                  setDirtyConfirmPath(null);
                  onCloseTab(target, 'force');
                }}
                className="px-3 py-1.5 rounded-lg bg-[#2563EB] text-xs font-medium text-white"
              >
                Save & Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
