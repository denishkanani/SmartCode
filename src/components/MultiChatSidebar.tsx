import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  Edit3,
  GitBranch,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import type { AiSessionRecord } from '../types/smartcode';

interface MultiChatSidebarProps {
  projectId: string;
  activeSessionId: string;
  onSelectSession: (session: AiSessionRecord) => void;
  onSessionsChanged?: (sessions: AiSessionRecord[]) => void;
  defaultProvider?: string;
  compact?: boolean;
}

export function MultiChatSidebar({
  projectId,
  activeSessionId,
  onSelectSession,
  onSessionsChanged,
  defaultProvider = 'gemini',
  compact = false,
}: MultiChatSidebarProps) {
  const [sessions, setSessions] = useState<AiSessionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [limit, setLimit] = useState(20);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'active' | 'archived'>('active');
  const [newTitle, setNewTitle] = useState('');
  const [showNewForm, setShowNewForm] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadChats = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', '0');
      if (filterMode === 'archived') {
        params.set('archivedOnly', '1');
      }
      if (search.trim()) {
        params.set('search', search.trim());
      }
      const res = await apiRequest<{
        sessions: AiSessionRecord[];
        total: number;
        hasMore: boolean;
      }>(`/api/projects/${projectId}/sessions?${params.toString()}`);
      setSessions(res.sessions);
      setTotal(res.total);
      setHasMore(res.hasMore);
      onSessionsChanged?.(res.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversations');
    }
  }, [projectId, limit, filterMode, search, onSessionsChanged]);

  useEffect(() => {
    void loadChats();
  }, [loadChats]);

  const handleCreateChat = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusyId('__new__');
    try {
      const res = await apiRequest<{ session: AiSessionRecord }>(
        `/api/projects/${projectId}/sessions`,
        {
          method: 'POST',
          body: {
            title: newTitle.trim() || 'New Development Chat',
            provider: defaultProvider,
          },
        },
      );
      setNewTitle('');
      setShowNewForm(false);
      setFilterMode('active');
      setNotice(`Created "${res.session.title}" with full SQLite project memory.`);
      await loadChats();
      onSelectSession(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create conversation');
    } finally {
      setBusyId(null);
    }
  };

  const handleRenameSubmit = async (sessionId: string) => {
    if (!renameDraft.trim()) return;
    setBusyId(sessionId);
    setError(null);
    try {
      const res = await apiRequest<{ session: AiSessionRecord }>(
        `/api/projects/${projectId}/sessions/${sessionId}/rename`,
        { method: 'POST', body: { title: renameDraft.trim() } },
      );
      setRenamingId(null);
      await loadChats();
      if (activeSessionId === sessionId) {
        onSelectSession(res.session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (session: AiSessionRecord) => {
    setBusyId(session.id);
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/sessions/${session.id}/pin`, {
        method: 'POST',
        body: { pinned: !session.pinned },
      });
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update pin');
    } finally {
      setBusyId(null);
    }
  };

  const handleArchiveToggle = async (session: AiSessionRecord, archived: boolean) => {
    setBusyId(session.id);
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/sessions/${session.id}/archive`, {
        method: 'POST',
        body: { archived },
      });
      setNotice(archived ? `Archived "${session.title}".` : `Restored "${session.title}".`);
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Archive action failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteConfirmed = async (session: AiSessionRecord) => {
    setBusyId(session.id);
    setError(null);
    try {
      const res = await apiRequest<{ deleted: boolean; preservedNotice: string }>(
        `/api/projects/${projectId}/sessions/${session.id}`,
        { method: 'DELETE' },
      );
      setConfirmDeleteId(null);
      setNotice(res.preservedNotice);
      await loadChats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Project Conversations"
      className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col"
    >
      <div className="p-3.5 border-b border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white">Conversations</h2>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
              {total} {filterMode === 'archived' ? 'archived' : 'active'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowNewForm((prev) => !prev)}
            className="px-2.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>

        {showNewForm && (
          <form onSubmit={handleCreateChat} className="flex items-center gap-1.5">
            <label htmlFor="multichat-new-title" className="sr-only">
              New conversation title
            </label>
            <input
              id="multichat-new-title"
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Chat title (e.g., Auth refactor)"
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <button
              type="submit"
              disabled={busyId === '__new__'}
              className="px-2.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-lg whitespace-nowrap"
            >
              Create
            </button>
          </form>
        )}

        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <label htmlFor="multichat-search" className="sr-only">
              Search conversations
            </label>
            <input
              id="multichat-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search chats & messages..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
          </div>
          <div className="flex rounded-lg bg-[#0B0F17] border border-slate-800 p-0.5 text-[11px] shrink-0">
            <button
              type="button"
              onClick={() => setFilterMode('active')}
              className={`px-2 py-1 rounded-md transition-colors ${
                filterMode === 'active' ? 'bg-[#1B2538] text-white font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Active
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('archived')}
              className={`px-2 py-1 rounded-md transition-colors ${
                filterMode === 'archived' ? 'bg-[#1B2538] text-white font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Archived
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-2 text-[11px] text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-2 text-[11px] text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
            {notice}
          </div>
        )}
      </div>

      <div className={`divide-y divide-slate-800/70 overflow-y-auto ${compact ? 'max-h-[420px]' : 'max-h-[560px]'}`}>
        {sessions.length === 0 ? (
          <div className="p-4 text-xs text-slate-400">
            {search.trim()
              ? 'No conversations matched your search query.'
              : filterMode === 'archived'
                ? 'No archived conversations for this project.'
                : 'No active conversations yet. Start a new chat above.'}
          </div>
        ) : (
          sessions.map((sess) => {
            const isSelected = activeSessionId === sess.id;
            const isRenaming = renamingId === sess.id;
            const isConfirmingDelete = confirmDeleteId === sess.id;

            return (
              <div
                key={sess.id}
                className={`p-3 transition-colors ${
                  isSelected ? 'bg-[#1B2538]' : 'hover:bg-slate-800/35'
                }`}
              >
                {isRenaming ? (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={`rename-${sess.id}`} className="sr-only">
                      Rename conversation
                    </label>
                    <input
                      id={`rename-${sess.id}`}
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRenameSubmit(sess.id);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      className="flex-1 min-w-0 px-2 py-1 text-xs bg-[#0B0F17] border border-[#3B82F6] rounded text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label={`Save rename for ${sess.title}`}
                      onClick={() => void handleRenameSubmit(sess.id)}
                      className="p-1 text-emerald-400 hover:bg-slate-800 rounded"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Cancel rename"
                      onClick={() => setRenamingId(null)}
                      className="p-1 text-slate-400 hover:bg-slate-800 rounded"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectSession(sess)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        {sess.pinned && (
                          <Pin className="w-3 h-3 text-amber-400 shrink-0" aria-label="Pinned" />
                        )}
                        {sess.parentSessionId && (
                          <GitBranch
                            className="w-3 h-3 text-[#60A5FA] shrink-0"
                            aria-label="Continued session"
                          />
                        )}
                        <span className="text-xs font-semibold text-white truncate">
                          {sess.title}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 font-mono tabular-nums">
                        <span>{sess.provider}</span>
                        {sess.model && <span className="text-slate-500">· {sess.model}</span>}
                        <span>· {sess.messageCount} msg</span>
                        <span>· {formatRelativeTime(sess.updatedAt)}</span>
                      </div>
                      {sess.lastTaskStatus && (
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Last task:{' '}
                          <span className="font-mono text-slate-300">{sess.lastTaskStatus}</span>
                        </div>
                      )}
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === sess.id}
                        aria-label={sess.pinned ? `Unpin ${sess.title}` : `Pin ${sess.title}`}
                        onClick={() => void handleTogglePin(sess)}
                        className="p-1 text-slate-400 hover:text-amber-300 hover:bg-slate-800/70 rounded"
                      >
                        {sess.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === sess.id}
                        aria-label={`Rename ${sess.title}`}
                        onClick={() => {
                          setRenamingId(sess.id);
                          setRenameDraft(sess.title);
                        }}
                        className="p-1 text-slate-400 hover:text-white hover:bg-slate-800/70 rounded"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === sess.id}
                        aria-label={
                          sess.archived ? `Restore ${sess.title}` : `Archive ${sess.title}`
                        }
                        onClick={() => void handleArchiveToggle(sess, !sess.archived)}
                        className="p-1 text-slate-400 hover:text-[#60A5FA] hover:bg-slate-800/70 rounded"
                      >
                        {sess.archived ? (
                          <ArchiveRestore className="w-3.5 h-3.5" />
                        ) : (
                          <Archive className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === sess.id}
                        aria-label={`Delete ${sess.title}`}
                        onClick={() => setConfirmDeleteId(sess.id)}
                        className="p-1 text-slate-400 hover:text-rose-400 hover:bg-slate-800/70 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {isConfirmingDelete && (
                  <div className="mt-2 p-2.5 bg-rose-950/40 border border-rose-800/60 rounded-lg space-y-2 text-[11px]">
                    <p className="text-rose-200 leading-relaxed">
                      Delete conversation &ldquo;{sess.title}&rdquo;? Project memory, accepted code
                      changes, backups, and tasks will remain intact.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleDeleteConfirmed(sess)}
                        className="px-2.5 py-1 text-white bg-rose-700 hover:bg-rose-600 rounded font-medium"
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 text-slate-300 bg-slate-800 hover:bg-slate-700 rounded"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {hasMore && (
        <div className="p-2.5 border-t border-slate-800/80 text-center">
          <button
            type="button"
            onClick={() => setLimit((prev) => prev + 20)}
            className="text-xs text-[#60A5FA] hover:text-blue-300 font-medium"
          >
            Load more conversations ({sessions.length} / {total})
          </button>
        </div>
      )}
    </section>
  );
}
