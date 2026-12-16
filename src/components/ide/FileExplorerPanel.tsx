import { useMemo, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  ClipboardPaste,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Lock,
  RefreshCw,
  Scissors,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type { FileTreeNode } from '../../types/smartcode';

interface IndexedFileMeta {
  path: string;
  name: string;
  ext: string;
  size: number;
  excludedFromAi: boolean;
}

interface FileExplorerPanelProps {
  rootNodes: FileTreeNode[];
  childrenByDir: Record<string, FileTreeNode[]>;
  expandedDirs: Set<string>;
  selectedPath: string;
  selectedPaths: Set<string>;
  favorites: string[];
  recentOpens: Array<{ path: string; openedAt: string }>;
  gitStatusMap: Record<string, string>;
  showHidden: boolean;
  quickFindQuery: string;
  filenameMatches: IndexedFileMeta[];
  onQuickFindChange: (q: string) => void;
  onToggleHidden: () => void;
  onRefresh: () => void;
  onToggleDir: (dirPath: string) => void;
  onOpenFile: (relPath: string) => void;
  onToggleMultiSelect: (relPath: string) => void;
  onToggleFavorite: (relPath: string) => void;
  onCreateFile: (relPath: string) => Promise<void>;
  onCreateFolder: (relPath: string) => Promise<void>;
  onRenamePath: (fromPath: string, toPath: string) => Promise<void>;
  onDeletePath: (relPath: string) => Promise<void>;
  onCopyPath: (fromPath: string, toPath: string) => Promise<void>;
  onMovePath: (fromPath: string, toPath: string) => Promise<void>;
}

function getFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return <FileJson className="w-3.5 h-3.5 text-amber-300 shrink-0" />;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileText className="w-3.5 h-3.5 text-slate-300 shrink-0" />;
  }
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    return <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs')) {
    return <FileCode2 className="w-3.5 h-3.5 text-yellow-300 shrink-0" />;
  }
  if (lower.endsWith('.py')) {
    return <FileCode2 className="w-3.5 h-3.5 text-emerald-300 shrink-0" />;
  }
  return <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
}

function gitBadgeColor(status: string): string {
  if (status === 'U') return 'text-red-400';
  if (status === '??' || status.includes('A')) return 'text-emerald-400';
  if (status.includes('D')) return 'text-rose-400';
  return 'text-amber-300';
}

export function FileExplorerPanel({
  rootNodes,
  childrenByDir,
  expandedDirs,
  selectedPath,
  selectedPaths,
  favorites,
  recentOpens,
  gitStatusMap,
  showHidden,
  quickFindQuery,
  filenameMatches,
  onQuickFindChange,
  onToggleHidden,
  onRefresh,
  onToggleDir,
  onOpenFile,
  onToggleMultiSelect,
  onToggleFavorite,
  onCreateFile,
  onCreateFolder,
  onRenamePath,
  onDeletePath,
  onCopyPath,
  onMovePath,
}: FileExplorerPanelProps) {
  const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'cut'; path: string } | null>(null);
  const [dragSource, setDragSource] = useState<string | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const [inlinePrompt, setInlinePrompt] = useState<{
    kind: 'create_file' | 'create_folder' | 'rename';
    baseDir: string;
    originalPath?: string;
    value: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: FileTreeNode;
  } | null>(null);
  const [favOpen, setFavOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(false);

  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const submitPrompt = async () => {
    if (!inlinePrompt) return;
    const raw = inlinePrompt.value.trim().replace(/^\/+/, '');
    if (!raw) return;
    if (inlinePrompt.kind === 'create_file') {
      const target = inlinePrompt.baseDir ? `${inlinePrompt.baseDir}/${raw}` : raw;
      await onCreateFile(target);
    } else if (inlinePrompt.kind === 'create_folder') {
      const target = inlinePrompt.baseDir ? `${inlinePrompt.baseDir}/${raw}` : raw;
      await onCreateFolder(target);
    } else if (inlinePrompt.kind === 'rename' && inlinePrompt.originalPath) {
      await onRenamePath(inlinePrompt.originalPath, raw);
    }
    setInlinePrompt(null);
  };

  const pasteIntoDir = async (targetDir: string) => {
    if (!clipboard) return;
    const baseName = clipboard.path.split('/').pop() || clipboard.path;
    const targetPath = targetDir ? `${targetDir}/${baseName}` : baseName;
    if (clipboard.mode === 'copy') {
      const safeDest = targetPath === clipboard.path ? `${targetDir ? `${targetDir}/` : ''}copy-${baseName}` : targetPath;
      await onCopyPath(clipboard.path, safeDest);
    } else {
      if (targetPath !== clipboard.path) {
        await onMovePath(clipboard.path, targetPath);
      }
      setClipboard(null);
    }
  };

  const renderNodes = (nodes: FileTreeNode[], depth: number): ReactNode => {
    return nodes.map((node) => {
      if (node.type === 'directory') {
        const isExpanded = expandedDirs.has(node.path);
        const childNodes = childrenByDir[node.path] ?? node.children ?? [];
        const isDropTarget = dropTargetDir === node.path;

        return (
          <div key={node.path}>
            <div
              draggable
              onDragStart={() => setDragSource(node.path)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropTargetDir(node.path);
              }}
              onDragLeave={() => setDropTargetDir((cur) => (cur === node.path ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                setDropTargetDir(null);
                if (dragSource && dragSource !== node.path) {
                  const base = dragSource.split('/').pop() || dragSource;
                  const dest = `${node.path}/${base}`;
                  if (dest !== dragSource) {
                    void onMovePath(dragSource, dest);
                  }
                }
                setDragSource(null);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({ x: e.clientX, y: e.clientY, node });
              }}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className={`group flex items-center gap-1 pr-2 py-1 rounded-md text-xs transition-colors ${
                isDropTarget
                  ? 'bg-[#2563EB]/30 ring-1 ring-sky-400 text-white'
                  : 'text-slate-300 hover:bg-slate-800/60'
              }`}
            >
              <button
                type="button"
                onClick={() => onToggleDir(node.path)}
                className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
              >
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
                {isExpanded ? (
                  <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                ) : (
                  <Folder className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                )}
                <span className="truncate font-medium">{node.name}</span>
              </button>
              <button
                type="button"
                onClick={() => onToggleFavorite(node.path)}
                title={favSet.has(node.path) ? 'Remove from favorites' : 'Favorite folder'}
                className={`p-0.5 rounded ${
                  favSet.has(node.path) ? 'text-amber-400' : 'opacity-0 group-hover:opacity-100 text-slate-500 hover:text-amber-300'
                }`}
              >
                <Star className="w-3 h-3" />
              </button>
            </div>
            {isExpanded && (
              <div>
                {childNodes.length === 0 ? (
                  <div
                    style={{ paddingLeft: `${26 + depth * 12}px` }}
                    className="text-[11px] text-slate-600 py-0.5"
                  >
                    (empty)
                  </div>
                ) : (
                  renderNodes(childNodes, depth + 1)
                )}
              </div>
            )}
          </div>
        );
      }

      const checked = selectedPaths.has(node.path);
      const isActive = selectedPath === node.path;
      const gitStatus = gitStatusMap[node.path];
      const extLabel = node.name.includes('.') ? node.name.split('.').pop()?.slice(0, 4) : '';

      return (
        <div
          key={node.path}
          draggable
          onDragStart={() => setDragSource(node.path)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, node });
          }}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          className={`group flex items-center gap-1.5 pr-2 py-1 rounded-md text-xs transition-colors ${
            isActive
              ? 'bg-[#2563EB]/25 text-white font-medium'
              : 'text-slate-300 hover:bg-slate-800/50'
          }`}
        >
          <input
            type="checkbox"
            aria-label={`Select ${node.path}`}
            checked={checked}
            onChange={() => onToggleMultiSelect(node.path)}
            className="rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6] shrink-0"
          />
          <button
            type="button"
            onClick={() => onOpenFile(node.path)}
            className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
          >
            {getFileIcon(node.name)}
            <span className={`truncate ${gitStatus ? gitBadgeColor(gitStatus) : ''}`}>
              {node.name}
            </span>
          </button>
          <div className="flex items-center gap-1 shrink-0">
            {node.excludedFromAi && (
              <span title="Sensitive secret file (protected)">
                <Lock className="w-3 h-3 text-emerald-400" />
              </span>
            )}
            {gitStatus ? (
              <span className={`text-[10px] font-mono font-semibold ${gitBadgeColor(gitStatus)}`}>
                {gitStatus}
              </span>
            ) : extLabel ? (
              <span className="text-[10px] text-slate-600 uppercase hidden group-hover:inline">
                {extLabel}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => onToggleFavorite(node.path)}
              title={favSet.has(node.path) ? 'Unfavorite' : 'Favorite'}
              className={`p-0.5 rounded ${
                favSet.has(node.path) ? 'text-amber-400' : 'opacity-0 group-hover:opacity-100 text-slate-500 hover:text-amber-300'
              }`}
            >
              <Star className="w-3 h-3" />
            </button>
          </div>
        </div>
      );
    });
  };

  return (
    <div
      className="flex flex-col h-full bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden"
      onClick={() => contextMenu && setContextMenu(null)}
    >
      {/* Explorer Header */}
      <div className="px-3 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-1">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Explorer
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setInlinePrompt({ kind: 'create_file', baseDir: '', value: '' })
            }
            title="New File"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <FilePlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              setInlinePrompt({ kind: 'create_folder', baseDir: '', value: '' })
            }
            title="New Folder"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          {clipboard && (
            <button
              type="button"
              onClick={() => void pasteIntoDir('')}
              title={`Paste ${clipboard.path} at root`}
              className="p-1 rounded bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleHidden}
            title={showHidden ? 'Hide Dotfiles' : 'Show Hidden Files'}
            className={`p-1 rounded ${
              showHidden ? 'text-sky-400 bg-sky-500/10' : 'text-slate-500 hover:bg-slate-800'
            }`}
          >
            {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            title="Refresh Workspace"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Filter */}
      <div className="p-2 border-b border-slate-800/60 space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
          <input
            type="text"
            value={quickFindQuery}
            onChange={(e) => onQuickFindChange(e.target.value)}
            placeholder="Filter files by name..."
            className="w-full pl-8 pr-2 py-1 bg-[#0B0F17] border border-slate-700/80 rounded-md text-xs text-slate-200 focus:outline-none focus:border-[#3B82F6]"
          />
        </div>
        {inlinePrompt && (
          <div className="p-2 bg-[#0B0F17] border border-slate-700 rounded-md space-y-1.5">
            <div className="text-[11px] text-slate-400">
              {inlinePrompt.kind === 'create_file'
                ? `New file${inlinePrompt.baseDir ? ` in ${inlinePrompt.baseDir}` : ''}`
                : inlinePrompt.kind === 'create_folder'
                  ? `New folder${inlinePrompt.baseDir ? ` in ${inlinePrompt.baseDir}` : ''}`
                  : `Rename ${inlinePrompt.originalPath}`}
            </div>
            <input
              autoFocus
              type="text"
              value={inlinePrompt.value}
              onChange={(e) => setInlinePrompt({ ...inlinePrompt, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitPrompt();
                if (e.key === 'Escape') setInlinePrompt(null);
              }}
              className="w-full px-2 py-1 bg-[#111827] border border-slate-600 rounded text-xs text-white"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setInlinePrompt(null)}
                className="px-2 py-0.5 rounded bg-slate-800 text-[11px] text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitPrompt()}
                className="px-2 py-0.5 rounded bg-[#2563EB] text-[11px] text-white"
              >
                Apply
              </button>
            </div>
          </div>
        )}
      </div>

      <div
        className="flex-1 overflow-y-auto p-2 space-y-3"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          if (e.target === e.currentTarget && dragSource && dragSource.includes('/')) {
            const base = dragSource.split('/').pop() || dragSource;
            void onMovePath(dragSource, base);
            setDragSource(null);
          }
        }}
      >
        {/* Filename search mode */}
        {quickFindQuery.trim() ? (
          <div className="space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 px-1">
              Matching Files ({filenameMatches.length})
            </div>
            {filenameMatches.map((m) => (
              <button
                key={m.path}
                type="button"
                onClick={() => onOpenFile(m.path)}
                className="w-full flex items-center gap-1.5 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800/60 text-left"
              >
                {getFileIcon(m.name)}
                <span className="truncate">{m.path}</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            {/* Favorites */}
            {favorites.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setFavOpen((v) => !v)}
                  className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-amber-300/90 px-1 mb-1"
                >
                  {favOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                  Favorites ({favorites.length})
                </button>
                {favOpen && (
                  <div className="space-y-0.5">
                    {favorites.map((fav) => (
                      <div key={fav} className="flex items-center gap-1 px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800/50 rounded">
                        <Star className="w-3 h-3 text-amber-400 shrink-0" />
                        <button
                          type="button"
                          onClick={() => {
                            if (fav.includes('.')) onOpenFile(fav);
                            else onToggleDir(fav);
                          }}
                          className="flex-1 truncate text-left"
                        >
                          {fav}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(fav)}
                          className="text-slate-500 hover:text-slate-200 text-[10px]"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Recently Opened */}
            {recentOpens.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setRecentOpen((v) => !v)}
                  className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-400 px-1 mb-1"
                >
                  {recentOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                  <Clock className="w-3 h-3" />
                  Recent ({recentOpens.length})
                </button>
                {recentOpen && (
                  <div className="space-y-0.5">
                    {recentOpens.slice(0, 8).map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        onClick={() => onOpenFile(item.path)}
                        className="w-full flex items-center gap-1.5 px-2 py-0.5 rounded text-xs text-slate-400 hover:text-white hover:bg-slate-800/50 text-left"
                      >
                        {getFileIcon(item.path)}
                        <span className="truncate">{item.path}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Main Directory Tree */}
            <div className="space-y-0.5">{renderNodes(rootNodes, 0)}</div>
          </>
        )}
      </div>

      {/* Explorer Context Menu */}
      {contextMenu && (
        <div
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 220), top: Math.min(contextMenu.y, window.innerHeight - 280) }}
          className="fixed z-50 w-48 bg-[#111827] border border-slate-700 rounded-lg shadow-2xl py-1 text-xs text-slate-200"
        >
          {contextMenu.node.type === 'file' && (
            <button
              type="button"
              onClick={() => {
                onOpenFile(contextMenu.node.path);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800"
            >
              Open in Editor
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onToggleFavorite(contextMenu.node.path);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
          >
            <Star className="w-3.5 h-3.5 text-amber-400" />
            {favSet.has(contextMenu.node.path) ? 'Remove Favorite' : 'Add to Favorites'}
          </button>
          {contextMenu.node.type === 'directory' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setInlinePrompt({
                    kind: 'create_file',
                    baseDir: contextMenu.node.path,
                    value: '',
                  });
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
              >
                <FilePlus className="w-3.5 h-3.5" /> New File Here
              </button>
              <button
                type="button"
                onClick={() => {
                  setInlinePrompt({
                    kind: 'create_folder',
                    baseDir: contextMenu.node.path,
                    value: '',
                  });
                  setContextMenu(null);
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
              >
                <FolderPlus className="w-3.5 h-3.5" /> New Folder Here
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setClipboard({ mode: 'copy', path: contextMenu.node.path });
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
          >
            <Copy className="w-3.5 h-3.5" /> Copy
          </button>
          <button
            type="button"
            onClick={() => {
              setClipboard({ mode: 'cut', path: contextMenu.node.path });
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
          >
            <Scissors className="w-3.5 h-3.5" /> Cut
          </button>
          {clipboard && contextMenu.node.type === 'directory' && (
            <button
              type="button"
              onClick={() => {
                void pasteIntoDir(contextMenu.node.path);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2 text-sky-300"
            >
              <ClipboardPaste className="w-3.5 h-3.5" /> Paste Here
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setInlinePrompt({
                kind: 'rename',
                baseDir: '',
                originalPath: contextMenu.node.path,
                value: contextMenu.node.path,
              });
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2"
          >
            <Edit3 className="w-3.5 h-3.5" /> Rename
          </button>
          <button
            type="button"
            onClick={() => {
              void onDeletePath(contextMenu.node.path);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-red-500/20 text-red-300 flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        </div>
      )}
    </div>
  );
}
