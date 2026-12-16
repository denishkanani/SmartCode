import { useEffect, useMemo, useState } from 'react';
import { Command, FileCode2, Search, X } from 'lucide-react';
import type { KeyboardShortcutBinding } from '../../types/smartcode';

export interface PaletteActionItem {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteModalProps {
  open: boolean;
  mode: 'commands' | 'quick_open';
  actions: PaletteActionItem[];
  quickOpenFiles: Array<{ path: string; name: string }>;
  shortcuts: KeyboardShortcutBinding[];
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onChangeMode: (mode: 'commands' | 'quick_open') => void;
}

const RECENT_COMMANDS_KEY = 'smartcode_recent_palette_commands';

export function CommandPaletteModal({
  open,
  mode,
  actions,
  quickOpenFiles,
  shortcuts,
  onClose,
  onOpenFile,
  onChangeMode,
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_COMMANDS_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [open, mode]);

  const shortcutById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of shortcuts) map.set(s.commandId, s.keys);
    return map;
  }, [shortcuts]);

  const filteredCommands = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const sorted = [...actions].sort((a, b) => {
      const aRec = recentIds.indexOf(a.id);
      const bRec = recentIds.indexOf(b.id);
      if (aRec !== -1 && bRec === -1) return -1;
      if (aRec === -1 && bRec !== -1) return 1;
      if (aRec !== -1 && bRec !== -1) return aRec - bRec;
      return a.category.localeCompare(b.category) || a.label.localeCompare(b.label);
    });
    if (!needle) return sorted.slice(0, 40);
    return sorted
      .filter(
        (item) =>
          item.label.toLowerCase().includes(needle) ||
          item.category.toLowerCase().includes(needle) ||
          item.id.toLowerCase().includes(needle),
      )
      .slice(0, 40);
  }, [actions, query, recentIds]);

  const filteredFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return quickOpenFiles.slice(0, 35);
    return quickOpenFiles
      .filter((f) => f.path.toLowerCase().includes(needle) || f.name.toLowerCase().includes(needle))
      .slice(0, 35);
  }, [quickOpenFiles, query]);

  const itemCount = mode === 'commands' ? filteredCommands.length : filteredFiles.length;

  useEffect(() => {
    if (selectedIdx >= itemCount) {
      setSelectedIdx(Math.max(0, itemCount - 1));
    }
  }, [itemCount, selectedIdx]);

  if (!open) return null;

  const executeCommand = (item: PaletteActionItem) => {
    const nextRecent = [item.id, ...recentIds.filter((id) => id !== item.id)].slice(0, 8);
    setRecentIds(nextRecent);
    try {
      localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(nextRecent));
    } catch {
      // ignore storage errors
    }
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center pt-16 px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-[#111827] border border-slate-700 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-800">
          {mode === 'commands' ? (
            <Command className="w-4 h-4 text-sky-400 shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-sky-400 shrink-0" />
          )}
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(Math.max(0, itemCount - 1), i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (mode === 'commands') {
                  const chosen = filteredCommands[selectedIdx];
                  if (chosen) executeCommand(chosen);
                } else {
                  const file = filteredFiles[selectedIdx];
                  if (file) {
                    onClose();
                    onOpenFile(file.path);
                  }
                }
              }
            }}
            placeholder={
              mode === 'commands'
                ? 'Type a SmartCode command...'
                : 'Type a workspace file path to open...'
            }
            className="flex-1 bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
          />
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onChangeMode(mode === 'commands' ? 'quick_open' : 'commands')}
              className="px-2 py-0.5 rounded bg-slate-800 text-[11px] text-slate-300 hover:text-white"
            >
              {mode === 'commands' ? 'Files (Ctrl+P)' : 'Commands (Ctrl+Shift+P)'}
            </button>
            <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/60">
          {mode === 'commands' ? (
            filteredCommands.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No matching commands.
              </div>
            ) : (
              filteredCommands.map((cmd, idx) => {
                const isSelected = idx === selectedIdx;
                const isRecent = recentIds.includes(cmd.id);
                const shortcut = cmd.shortcut || shortcutById.get(cmd.id);
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => executeCommand(cmd)}
                    className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs ${
                      isSelected ? 'bg-[#2563EB]/25 text-white' : 'text-slate-300 hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="text-[10px] uppercase tracking-wider text-slate-500 mr-2">
                        {cmd.category}
                      </span>
                      <span className="font-medium">{cmd.label}</span>
                      {isRecent && (
                        <span className="ml-2 text-[10px] text-sky-400">Recent</span>
                      )}
                    </div>
                    {shortcut && (
                      <kbd className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono text-slate-300 shrink-0">
                        {shortcut}
                      </kbd>
                    )}
                  </button>
                );
              })
            )
          ) : filteredFiles.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No workspace files match "{query}".
            </div>
          ) : (
            filteredFiles.map((file, idx) => {
              const isSelected = idx === selectedIdx;
              return (
                <button
                  key={file.path}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => {
                    onClose();
                    onOpenFile(file.path);
                  }}
                  className={`w-full px-3.5 py-2 flex items-center gap-2 text-left text-xs ${
                    isSelected ? 'bg-[#2563EB]/25 text-white' : 'text-slate-300 hover:bg-slate-800/50'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="truncate font-medium">{file.name}</span>
                  <span className="text-[11px] text-slate-500 truncate ml-auto">{file.path}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
