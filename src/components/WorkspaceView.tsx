import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Folder,
  FolderOpen,
  FileCode2,
  Search,
  Save,
  Trash2,
  FolderPlus,
  FilePlus2,
  GitCompare,
  Plug,
  RefreshCw,
  Copy,
  Check,
  KeyRound,
  ChevronRight,
  ChevronDown,
  Pencil,
  ExternalLink,
  Unplug,
  Clock,
  History,
  AlertTriangle,
  Sparkles,
  Lock,
  Cpu,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest, ApiError, formatRelativeTime } from '../lib/api';
import { streamSseEndpoint } from '../lib/sse';
import { ProjectContextPanel } from './ProjectContextPanel';
import { WorkspaceSettingsPanel } from './WorkspaceSettingsPanel';
import type {
  DiffLine,
  FileChangeHistoryRecord,
  FileConflictDetail,
  FileSearchMatch,
  FileTreeNode,
  ProjectRecord,
  RecentFileEntry,
  VSCodeBridgeStatus,
} from '../types/smartcode';

interface WorkspaceViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  onSendFilesToAssistant?: (files: string[], promptHint?: string) => void;
}

type WorkspaceTab = 'explorer' | 'context' | 'history' | 'vscode' | 'settings';

export function WorkspaceView({
  project,
  onRefreshDashboard,
  onSendFilesToAssistant,
}: WorkspaceViewProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('explorer');

  // Lazy tree state: root nodes + map of loaded children by directory path + expanded set
  const [rootNodes, setRootNodes] = useState<FileTreeNode[]>([]);
  const [childrenByDir, setChildrenByDir] = useState<Record<string, FileTreeNode[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());

  // Multi-file selection & recent files
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([]);
  const [changeHistory, setChangeHistory] = useState<FileChangeHistoryRecord[]>([]);

  // Active editor state + optimistic concurrency hash + conflict state
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [originalContent, setOriginalContent] = useState<string>('');
  const [loadedFileHash, setLoadedFileHash] = useState<string | null>(null);
  const [fileExcludedFromAi, setFileExcludedFromAi] = useState(false);
  const [saveConflict, setSaveConflict] = useState<FileConflictDetail | null>(null);

  // Diff & file-vs-file comparison state
  const [showDiff, setShowDiff] = useState(false);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [compareTargetPath, setCompareTargetPath] = useState('');
  const [compareHeader, setCompareHeader] = useState<string | null>(null);

  // Search (filename OR content)
  const [searchMode, setSearchMode] = useState<'files' | 'content'>('files');
  const [searchQuery, setSearchQuery] = useState('');
  const [filenameMatches, setFilenameMatches] = useState<RecentFileEntry[]>([]);
  const [contentMatches, setContentMatches] = useState<FileSearchMatch[]>([]);

  // Create & Rename forms
  const [newItemPath, setNewItemPath] = useState('');
  const [newItemType, setNewItemType] = useState<'file' | 'folder'>('file');
  const [renameMode, setRenameMode] = useState(false);
  const [renameTarget, setRenameTarget] = useState('');

  // VS Code bridge state
  const [vscodeStatus, setVscodeStatus] = useState<VSCodeBridgeStatus | null>(null);
  const [bridgeToken, setBridgeToken] = useState<string>('');
  const [tokenCopied, setTokenCopied] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [openingVSCode, setOpeningVSCode] = useState(false);

  // Live sync notification & status messages
  const [liveSyncNotice, setLiveSyncNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedPathRef = useRef<string>('');
  selectedPathRef.current = selectedPath;

  const loadDirectory = useCallback(
    async (relDir: string) => {
      if (!project) return;
      if (relDir) {
        setLoadingDirs((prev) => new Set(prev).add(relDir));
      }
      try {
        const res = await apiRequest<{ tree: FileTreeNode[] }>(
          `/api/projects/${project.id}/files/tree?lazy=1&dir=${encodeURIComponent(relDir)}`,
        );
        if (!relDir) {
          setRootNodes(res.tree);
        } else {
          setChildrenByDir((prev) => ({ ...prev, [relDir]: res.tree }));
        }
      } finally {
        if (relDir) {
          setLoadingDirs((prev) => {
            const next = new Set(prev);
            next.delete(relDir);
            return next;
          });
        }
      }
    },
    [project],
  );

  const loadWorkspaceOverview = useCallback(async () => {
    if (!project) return;
    try {
      const [treeRes, recentRes, histRes, vscRes, tokenRes] = await Promise.all([
        apiRequest<{ tree: FileTreeNode[] }>(`/api/projects/${project.id}/files/tree?lazy=1`),
        apiRequest<{ files: RecentFileEntry[] }>(`/api/projects/${project.id}/files/recent?limit=12`),
        apiRequest<{ history: FileChangeHistoryRecord[] }>(
          `/api/projects/${project.id}/files/history?limit=40`,
        ),
        apiRequest<VSCodeBridgeStatus>('/api/vscode/status'),
        apiRequest<{ bridgeToken: string }>('/api/vscode/token'),
      ]);
      setRootNodes(treeRes.tree);
      setRecentFiles(recentRes.files);
      setChangeHistory(histRes.history);
      setVscodeStatus(vscRes);
      setBridgeToken(tokenRes.bridgeToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace');
    }
  }, [project]);

  const openFile = useCallback(
    async (relPath: string) => {
      if (!project) return;
      setError(null);
      setShowDiff(false);
      setCompareHeader(null);
      setSaveConflict(null);
      setRenameMode(false);
      try {
        const res = await apiRequest<{
          file: { path: string; content: string; hash: string; excludedFromAi?: boolean };
        }>(`/api/projects/${project.id}/files/read?path=${encodeURIComponent(relPath)}`);
        setSelectedPath(res.file.path);
        setFileContent(res.file.content);
        setOriginalContent(res.file.content);
        setLoadedFileHash(res.file.hash);
        setFileExcludedFromAi(Boolean(res.file.excludedFromAi));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to open file');
      }
    },
    [project],
  );

  // Reset state cleanly on project switch
  useEffect(() => {
    setRootNodes([]);
    setChildrenByDir({});
    setExpandedDirs(new Set());
    setSelectedPaths(new Set());
    setSelectedPath('');
    setFileContent('');
    setOriginalContent('');
    setLoadedFileHash(null);
    setSaveConflict(null);
    setShowDiff(false);
    setFilenameMatches([]);
    setContentMatches([]);
    setSearchQuery('');
    setNotice(null);
    setError(null);
    setLiveSyncNotice(null);
    void loadWorkspaceOverview();
  }, [loadWorkspaceOverview]);

  // Auto-open first root file if nothing selected yet
  useEffect(() => {
    if (!selectedPath && rootNodes.length > 0) {
      const firstFile = rootNodes.find((n) => n.type === 'file');
      if (firstFile) {
        void openFile(firstFile.path);
      }
    }
  }, [rootNodes, selectedPath, openFile]);

  // Subscribe to real-time bidirectional workspace sync SSE events
  useEffect(() => {
    if (!project) return;
    const ctrl = new AbortController();
    void streamSseEndpoint({
      url: `/api/projects/${project.id}/workspace/events`,
      signal: ctrl.signal,
      onEvent: (evt) => {
        if (evt.event === 'file_sync') {
          const changedPath = String(evt.data['path'] || '');
          const source = String(evt.data['source'] || 'external');
          const eventType = String(evt.data['eventType'] || 'modified');
          setLiveSyncNotice(`Synced ${eventType} (${source}): ${changedPath}`);
          void loadWorkspaceOverview();
          // Refresh any expanded parent directories
          const parts = changedPath.split('/');
          if (parts.length > 1) {
            const parentDir = parts.slice(0, -1).join('/');
            if (expandedDirs.has(parentDir)) {
              void loadDirectory(parentDir);
            }
          }
        } else if (evt.event === 'vscode_status' || evt.event === 'vscode_command') {
          void apiRequest<VSCodeBridgeStatus>('/api/vscode/status')
            .then(setVscodeStatus)
            .catch(() => {});
        }
      },
    }).catch(() => {});

    return () => {
      ctrl.abort();
    };
  }, [project, loadWorkspaceOverview, loadDirectory, expandedDirs]);

  const toggleDirectory = async (dirPath: string) => {
    const next = new Set(expandedDirs);
    if (next.has(dirPath)) {
      next.delete(dirPath);
      setExpandedDirs(next);
      return;
    }
    next.add(dirPath);
    setExpandedDirs(next);
    if (!childrenByDir[dirPath]) {
      await loadDirectory(dirPath);
    }
  };

  const toggleMultiSelect = (filePath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const handleSave = async (forceOverwrite = false) => {
    if (!project || !selectedPath) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    setSaveConflict(null);
    try {
      const res = await apiRequest<{ file: { path: string; hash: string } }>(
        `/api/projects/${project.id}/files/write`,
        {
          method: 'POST',
          body: {
            path: selectedPath,
            content: fileContent,
            createCheckpoint: true,
            expectedHash: forceOverwrite ? undefined : loadedFileHash || undefined,
            forceOverwrite,
          },
        },
      );
      setOriginalContent(fileContent);
      setLoadedFileHash(res.file.hash);
      setShowDiff(false);
      setNotice(
        forceOverwrite
          ? `Overwrote disk changes & synced "${selectedPath}" (backup snapshot captured).`
          : `Saved "${selectedPath}" with automatic pre-change backup & VS Code sync.`,
      );
      await loadWorkspaceOverview();
      onRefreshDashboard();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data && err.data['conflict']) {
        setSaveConflict(err.data['conflict'] as FileConflictDetail);
      } else {
        setError(err instanceof Error ? err.message : 'Save failed');
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePreviewDiff = async () => {
    if (!project || !selectedPath) return;
    setError(null);
    try {
      const res = await apiRequest<{ diff: DiffLine[] }>(`/api/projects/${project.id}/files/diff`, {
        method: 'POST',
        body: { path: selectedPath, proposedContent: fileContent },
      });
      setDiffLines(res.diff);
      setCompareHeader(`Unsaved edits vs disk: ${selectedPath}`);
      setShowDiff(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute diff');
    }
  };

  const handleCompareWithFile = async () => {
    if (!project || !selectedPath || !compareTargetPath.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<{
        leftPath: string;
        rightPath: string;
        identical: boolean;
        diff: DiffLine[];
      }>(`/api/projects/${project.id}/files/compare`, {
        method: 'POST',
        body: { leftPath: selectedPath, rightPath: compareTargetPath.trim() },
      });
      setDiffLines(res.diff);
      setCompareHeader(
        `${res.leftPath} ↔ ${res.rightPath}${res.identical ? ' (identical)' : ''}`,
      );
      setShowDiff(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File comparison failed');
    }
  };

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !selectedPath || !renameTarget.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ from: string; to: string }>(
        `/api/projects/${project.id}/files/rename`,
        {
          method: 'POST',
          body: { from: selectedPath, to: renameTarget.trim() },
        },
      );
      setRenameMode(false);
      setNotice(`Renamed "${res.from}" → "${res.to}".`);
      await loadWorkspaceOverview();
      await openFile(res.to);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed');
    }
  };

  const handleCreateItem = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !newItemPath.trim()) return;
    setError(null);
    setNotice(null);
    try {
      if (newItemType === 'folder') {
        await apiRequest(`/api/projects/${project.id}/files/mkdir`, {
          method: 'POST',
          body: { path: newItemPath.trim() },
        });
        setNotice(`Created folder "${newItemPath.trim()}".`);
      } else {
        await apiRequest(`/api/projects/${project.id}/files/write`, {
          method: 'POST',
          body: { path: newItemPath.trim(), content: '', createCheckpoint: false },
        });
        setNotice(`Created file "${newItemPath.trim()}".`);
        await openFile(newItemPath.trim());
      }
      setNewItemPath('');
      await loadWorkspaceOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create failed');
    }
  };

  const handleRequestDelete = async (pathsToDelete: string[]) => {
    if (!project || pathsToDelete.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      for (const p of pathsToDelete) {
        await apiRequest(`/api/projects/${project.id}/files/delete`, {
          method: 'POST',
          body: { path: p, confirmed: false },
        });
      }
      setSelectedPaths(new Set());
      setNotice(
        `Queued ${pathsToDelete.length} file deletion approval request(s). Review in AI Coding Assistant > Approval Requests.`,
      );
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete request failed');
    }
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !searchQuery.trim()) {
      setFilenameMatches([]);
      setContentMatches([]);
      return;
    }
    setError(null);
    try {
      if (searchMode === 'files') {
        const res = await apiRequest<{ files: RecentFileEntry[] }>(
          `/api/projects/${project.id}/files/find?q=${encodeURIComponent(searchQuery.trim())}`,
        );
        setFilenameMatches(res.files);
        setContentMatches([]);
      } else {
        const res = await apiRequest<{ matches: FileSearchMatch[] }>(
          `/api/projects/${project.id}/files/search?q=${encodeURIComponent(searchQuery.trim())}`,
        );
        setContentMatches(res.matches);
        setFilenameMatches([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    }
  };

  const handleCopyToken = async () => {
    if (!bridgeToken) return;
    try {
      await navigator.clipboard.writeText(bridgeToken);
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRotateToken = async () => {
    setRotatingToken(true);
    setError(null);
    try {
      const res = await apiRequest<{ bridgeToken: string }>('/api/vscode/token/rotate', {
        method: 'POST',
      });
      setBridgeToken(res.bridgeToken);
      setNotice('Rotated VS Code pairing token. Update smartcode.bridgeToken in VS Code settings.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate token');
    } finally {
      setRotatingToken(false);
    }
  };

  const handleOpenInVSCode = async () => {
    if (!project) return;
    setOpeningVSCode(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ launched: boolean; message: string; command: string }>(
        `/api/projects/${project.id}/vscode/open`,
        { method: 'POST' },
      );
      if (res.launched) {
        setNotice(res.message);
      } else {
        setError(`${res.message} Manual command: ${res.command}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch VS Code');
    } finally {
      setOpeningVSCode(false);
    }
  };

  const handleDisconnectVSCode = async (clientId?: string) => {
    setError(null);
    try {
      const res = await apiRequest<{ disconnectedCount: number; status: VSCodeBridgeStatus }>(
        '/api/vscode/disconnect',
        { method: 'POST', body: clientId ? { clientId } : {} },
      );
      setVscodeStatus(res.status);
      setNotice(`Disconnected ${res.disconnectedCount} VS Code workspace session(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    }
  };

  const renderTreeNodes = (nodes: FileTreeNode[], depth = 0) => {
    return nodes.map((node) => {
      const isExpanded = expandedDirs.has(node.path);
      const isLoading = loadingDirs.has(node.path);
      const children = childrenByDir[node.path] || [];

      if (node.type === 'directory') {
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => void toggleDirectory(node.path)}
              style={{ paddingLeft: `${10 + depth * 14}px` }}
              className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-left text-xs text-slate-300 hover:bg-slate-800/40 rounded-md transition-colors"
            >
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              {isExpanded ? (
                <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
              <span className="truncate">{node.name}</span>
              {isLoading && <span className="text-[10px] text-slate-500 ml-auto">...</span>}
            </button>
            {isExpanded && <div>{renderTreeNodes(children, depth + 1)}</div>}
          </div>
        );
      }

      const checked = selectedPaths.has(node.path);
      const isActive = selectedPath === node.path;
      return (
        <div
          key={node.path}
          style={{ paddingLeft: `${10 + depth * 14}px` }}
          className={`flex items-center gap-1.5 pr-2 py-1 rounded-md text-xs transition-colors ${
            isActive
              ? 'bg-[#2563EB]/20 text-white font-medium'
              : 'text-slate-300 hover:bg-slate-800/40'
          }`}
        >
          <input
            type="checkbox"
            aria-label={`Select ${node.path}`}
            checked={checked}
            onChange={() => toggleMultiSelect(node.path)}
            className="rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6] shrink-0"
          />
          <button
            type="button"
            onClick={() => void openFile(node.path)}
            className="flex-1 min-w-0 flex items-center gap-1.5 text-left py-0.5"
          >
            <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">{node.name}</span>
            {node.excludedFromAi && (
              <span title="Excluded from AI context (secret file)" className="ml-auto shrink-0">
                <Lock className="w-3 h-3 text-emerald-400" />
              </span>
            )}
          </button>
        </div>
      );
    });
  };

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a workspace project first.
      </div>
    );
  }

  const isDirty = fileContent !== originalContent;
  const selectedList = Array.from(selectedPaths);

  return (
    <div className="space-y-5">
      {/* Workspace Header & Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'explorer', label: 'Project Explorer', icon: FolderOpen },
              { id: 'context', label: 'Project Context', icon: Cpu },
              { id: 'history', label: `Sync History (${changeHistory.length})`, icon: History },
              {
                id: 'vscode',
                label: `VS Code Bridge (${vscodeStatus?.extensionConnected ? 'Connected' : 'Ready'})`,
                icon: Plug,
              },
              { id: 'settings', label: 'Workspace Settings', icon: SlidersHorizontal },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 ${
                  activeTab === tab.id
                    ? 'bg-[#2563EB]/20 border-[#3B82F6]/60 text-white'
                    : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={openingVSCode}
            onClick={() => void handleOpenInVSCode()}
            className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#111827] hover:bg-slate-800 border border-slate-700/80 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5 text-[#3B82F6]" />
            <span>{openingVSCode ? 'Opening...' : 'Open in VS Code'}</span>
          </button>
        </div>
      </div>

      {liveSyncNotice && (
        <div className="px-3.5 py-2 text-xs text-sky-200 bg-sky-950/30 border border-sky-800/50 rounded-lg flex items-center justify-between gap-2">
          <span>Live Sync: {liveSyncNotice}</span>
          <button
            type="button"
            onClick={() => setLiveSyncNotice(null)}
            className="text-sky-400 hover:text-white text-[11px]"
          >
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
          {error}
        </div>
      )}

      {/* TAB 1: ADVANCED PROJECT EXPLORER */}
      {activeTab === 'explorer' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left File Explorer Panel */}
          <div className="xl:col-span-4 space-y-4">
            <section className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3">
              {/* Search Mode + Input */}
              <form onSubmit={handleSearch} className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSearchMode('files')}
                    className={`px-2 py-0.5 rounded ${
                      searchMode === 'files'
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#0B0F17] text-slate-400 hover:text-white'
                    }`}
                  >
                    File Search
                  </button>
                  <button
                    type="button"
                    onClick={() => setSearchMode('content')}
                    className={`px-2 py-0.5 rounded ${
                      searchMode === 'content'
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#0B0F17] text-slate-400 hover:text-white'
                    }`}
                  >
                    Content Search
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        searchMode === 'files'
                          ? 'Find files by name or path...'
                          : 'Search code content...'
                      }
                      className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                  >
                    Find
                  </button>
                </div>
              </form>

              {filenameMatches.length > 0 && (
                <div className="p-2 bg-[#0B0F17] border border-slate-800 rounded-lg max-h-36 overflow-y-auto space-y-1">
                  <div className="text-[10px] text-slate-500 px-1">
                    {filenameMatches.length} matching file(s)
                  </div>
                  {filenameMatches.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => void openFile(f.path)}
                      className="w-full text-left px-1.5 py-1 text-xs font-mono text-slate-200 hover:bg-slate-800/70 rounded truncate"
                    >
                      {f.path}
                    </button>
                  ))}
                </div>
              )}

              {contentMatches.length > 0 && (
                <div className="p-2 bg-[#0B0F17] border border-slate-800 rounded-lg max-h-40 overflow-y-auto space-y-1">
                  <div className="text-[10px] text-slate-500 px-1">
                    {contentMatches.length} content match(es)
                  </div>
                  {contentMatches.map((m, idx) => (
                    <button
                      key={`${m.path}-${m.line}-${idx}`}
                      type="button"
                      onClick={() => void openFile(m.path)}
                      className="w-full text-left px-1.5 py-1 text-xs hover:bg-slate-800/70 rounded"
                    >
                      <div className="font-mono text-[11px] text-[#60A5FA]">
                        {m.path}:{m.line}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 truncate">
                        {m.preview}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Multi-File Selection Batch Actions */}
              {selectedList.length > 0 && (
                <div className="p-2.5 bg-[#0B0F17] border border-[#2563EB]/50 rounded-lg space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-200">
                    <span>{selectedList.length} file(s) selected</span>
                    <button
                      type="button"
                      onClick={() => setSelectedPaths(new Set())}
                      className="text-[11px] text-slate-400 hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {onSendFilesToAssistant && (
                      <button
                        type="button"
                        onClick={() => onSendFilesToAssistant(selectedList)}
                        className="px-2.5 py-1 text-[11px] font-medium bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded flex items-center gap-1"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>Send to AI</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRequestDelete(selectedList)}
                      className="px-2.5 py-1 text-[11px] font-medium bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 text-rose-200 rounded flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete Selected</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Lazy Collapsible Folder Tree */}
              <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                <span>Workspace Tree (Lazy Loaded)</span>
                <button
                  type="button"
                  onClick={() => void loadWorkspaceOverview()}
                  className="hover:text-white flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Refresh</span>
                </button>
              </div>
              <div className="max-h-[340px] overflow-y-auto space-y-0.5 pr-1">
                {rootNodes.length === 0 ? (
                  <div className="text-xs text-slate-500 py-3">Workspace directory is empty.</div>
                ) : (
                  renderTreeNodes(rootNodes)
                )}
              </div>

              {/* Create File / Folder */}
              <form onSubmit={handleCreateItem} className="pt-3 border-t border-slate-800/80 space-y-2">
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setNewItemType('file')}
                    className={`px-2 py-1 rounded flex items-center gap-1 ${
                      newItemType === 'file'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <FilePlus2 className="w-3 h-3" />
                    <span>New File</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewItemType('folder')}
                    className={`px-2 py-1 rounded flex items-center gap-1 ${
                      newItemType === 'folder'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>New Folder</span>
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newItemPath}
                    onChange={(e) => setNewItemPath(e.target.value)}
                    placeholder={newItemType === 'file' ? 'src/utils.mjs' : 'src/services'}
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 text-xs bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded-lg"
                  >
                    Add
                  </button>
                </div>
              </form>
            </section>

            {/* Recently Modified Files */}
            <section className="p-4 bg-[#111827] border border-slate-800/80 rounded-xl space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Clock className="w-3.5 h-3.5 text-[#3B82F6]" />
                <h3>Recently Modified Files</h3>
              </div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {recentFiles.slice(0, 8).map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => void openFile(f.path)}
                    className="w-full flex items-center justify-between gap-2 text-left px-2 py-1 text-xs rounded hover:bg-slate-800/50"
                  >
                    <span className="font-mono text-slate-300 truncate">{f.path}</span>
                    <span className="text-[10px] text-slate-500 shrink-0">
                      {formatRelativeTime(f.modifiedAt)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </div>

          {/* Right Code Editor & Diff Panel */}
          <div className="xl:col-span-8">
            <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileCode2 className="w-4 h-4 text-[#3B82F6] shrink-0" />
                  <span className="font-mono text-xs text-white truncate">
                    {selectedPath || 'No file selected'}
                  </span>
                  {isDirty && (
                    <span className="text-[11px] font-mono text-amber-400 shrink-0">modified</span>
                  )}
                  {fileExcludedFromAi && (
                    <span className="text-[11px] text-emerald-400 flex items-center gap-1 shrink-0">
                      <Lock className="w-3 h-3" />
                      <span>Excluded from AI</span>
                    </span>
                  )}
                </div>

                {selectedPath && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRenameTarget(selectedPath);
                        setRenameMode((v) => !v);
                      }}
                      className="px-2.5 py-1.5 text-xs text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-md flex items-center gap-1"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Rename</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePreviewDiff()}
                      className="px-2.5 py-1.5 text-xs text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-md flex items-center gap-1"
                    >
                      <GitCompare className="w-3 h-3" />
                      <span>Diff</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving || !isDirty}
                      onClick={() => void handleSave(false)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-md flex items-center gap-1"
                    >
                      <Save className="w-3 h-3" />
                      <span>{saving ? 'Saving...' : 'Save'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRequestDelete([selectedPath])}
                      className="px-2.5 py-1.5 text-xs text-rose-300 bg-rose-950/50 hover:bg-rose-900/60 border border-rose-800/50 rounded-md flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Inline Rename Bar */}
              {renameMode && selectedPath && (
                <form
                  onSubmit={handleRenameSubmit}
                  className="px-4 py-2.5 bg-[#0E1420] border-b border-slate-800 flex items-center gap-2"
                >
                  <span className="text-xs text-slate-400">Rename to:</span>
                  <input
                    type="text"
                    value={renameTarget}
                    onChange={(e) => setRenameTarget(e.target.value)}
                    className="flex-1 px-2.5 py-1 text-xs font-mono bg-[#0B0F17] border border-slate-700 rounded text-white"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1 text-xs bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded"
                  >
                    Apply Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenameMode(false)}
                    className="px-2.5 py-1 text-xs text-slate-400 hover:text-white"
                  >
                    Cancel
                  </button>
                </form>
              )}

              {/* File-vs-File Comparison Bar */}
              {selectedPath && (
                <div className="px-4 py-2 bg-[#0E1420] border-b border-slate-800/80 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400">Compare with file:</span>
                  <input
                    type="text"
                    value={compareTargetPath}
                    onChange={(e) => setCompareTargetPath(e.target.value)}
                    placeholder="e.g. src/formatter.mjs"
                    className="w-56 px-2.5 py-1 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded text-white placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCompareWithFile()}
                    disabled={!compareTargetPath.trim()}
                    className="px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 rounded"
                  >
                    Compare Files
                  </button>
                  {showDiff && (
                    <button
                      type="button"
                      onClick={() => setShowDiff(false)}
                      className="ml-auto text-xs text-[#60A5FA] hover:underline"
                    >
                      Back to Editor
                    </button>
                  )}
                </div>
              )}

              {/* Conflict Resolution Banner (HTTP 409) */}
              {saveConflict && (
                <div className="p-4 bg-amber-950/30 border-b border-amber-800/60 space-y-3">
                  <div className="flex items-start gap-2 text-xs text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">
                        Sync Conflict Detected — External Edit Preserved
                      </div>
                      <p className="mt-0.5 text-amber-300/90">{saveConflict.message}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFileContent(saveConflict.diskContent);
                        setOriginalContent(saveConflict.diskContent);
                        setLoadedFileHash(saveConflict.currentHash);
                        setSaveConflict(null);
                        setNotice('Loaded newer disk version safely.');
                      }}
                      className="px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded-md"
                    >
                      Reload Newer Disk Version
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSave(true)}
                      className="px-3 py-1.5 text-xs font-medium bg-amber-700 hover:bg-amber-600 text-white rounded-md"
                    >
                      Overwrite Disk Changes (With Backup)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiffLines(saveConflict.diff);
                        setCompareHeader(`Disk version vs your buffer: ${saveConflict.path}`);
                        setShowDiff(true);
                      }}
                      className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
                    >
                      Inspect Conflict Diff
                    </button>
                  </div>
                </div>
              )}

              {/* Editor OR Diff Viewer */}
              {showDiff ? (
                <div className="p-4 bg-[#0B0F17] max-h-[540px] overflow-auto">
                  {compareHeader && (
                    <div className="text-xs font-mono text-slate-400 mb-3 pb-2 border-b border-slate-800">
                      {compareHeader}
                    </div>
                  )}
                  <div className="font-mono text-xs space-y-0.5">
                    {diffLines.map((line, i) => (
                      <div
                        key={i}
                        className={`px-2 py-0.5 whitespace-pre ${
                          line.type === 'added'
                            ? 'bg-emerald-950/50 text-emerald-300'
                            : line.type === 'removed'
                              ? 'bg-rose-950/50 text-rose-300'
                              : 'text-slate-400'
                        }`}
                      >
                        <span className="inline-block w-5 select-none opacity-60">
                          {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                        </span>
                        {line.content}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <textarea
                  aria-label="Workspace file code editor"
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  spellCheck={false}
                  rows={24}
                  className="w-full p-4 font-mono text-xs leading-relaxed bg-[#0B0F17] text-slate-200 focus:outline-none resize-y"
                />
              )}
            </section>
          </div>
        </div>
      )}

      {/* TAB 2: PROJECT CONTEXT ENGINE */}
      {activeTab === 'context' && (
        <ProjectContextPanel
          project={project}
          onSelectFile={(p) => {
            setActiveTab('explorer');
            void openFile(p);
          }}
        />
      )}

      {/* TAB 3: FILE MODIFICATION HISTORY */}
      {activeTab === 'history' && (
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Bidirectional File Modification History
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Audit trail of edits made by SmartCode, VS Code, and the AI Coding Agent for{' '}
                {project.name}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadWorkspaceOverview()}
              className="px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh</span>
            </button>
          </div>
          <div className="divide-y divide-slate-800/70 max-h-[520px] overflow-y-auto">
            {changeHistory.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No file modifications recorded yet for this workspace.
              </div>
            ) : (
              changeHistory.map((item) => (
                <div
                  key={item.id}
                  className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-slate-200 truncate">
                      {item.previousPath ? `${item.previousPath} → ${item.path}` : item.path}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Event: <span className="text-slate-300">{item.eventType}</span> · Source:{' '}
                      <span
                        className={
                          item.source === 'vscode'
                            ? 'text-sky-400'
                            : item.source === 'ai_agent'
                              ? 'text-emerald-400'
                              : 'text-slate-300'
                        }
                      >
                        {item.source}
                      </span>
                      {item.contentHash && ` · sha256:${item.contentHash.slice(0, 10)}`}
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 shrink-0">
                    {formatRelativeTime(item.createdAt)}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* TAB 4: VS CODE EXTENSION BRIDGE */}
      {activeTab === 'vscode' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Plug className="w-4 h-4 text-[#3B82F6]" />
                <h2 className="text-sm font-semibold text-white">VS Code Connection & Pairing</h2>
              </div>
              <span
                className={`text-xs font-mono ${
                  vscodeStatus?.extensionConnected ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {vscodeStatus?.extensionConnected ? 'Connected' : 'Waiting for Extension'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-slate-500">VS Code CLI</div>
                <div className="mt-1 font-mono text-white">
                  {vscodeStatus?.vscodeInstalled
                    ? `Installed (${vscodeStatus.vscodeVersion || 'detected'})`
                    : 'Not detected on host'}
                </div>
              </div>
              <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <div className="text-slate-500">Local IPC Bridge</div>
                <div className="mt-1 font-mono text-slate-200 truncate">
                  {vscodeStatus?.bridgeEndpoint || 'ws://localhost:3000/ws/vscode'}
                </div>
              </div>
            </div>

            {/* Pairing Token */}
            <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 font-medium flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#3B82F6]" />
                  <span>Extension Pairing Token (smartcode.bridgeToken)</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyToken()}
                    className="px-2 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 rounded flex items-center gap-1"
                  >
                    {tokenCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{tokenCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={rotatingToken}
                    onClick={() => void handleRotateToken()}
                    className="px-2 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
                  >
                    {rotatingToken ? 'Rotating...' : 'Rotate'}
                  </button>
                </div>
              </div>
              <code className="block text-[11px] font-mono text-emerald-300 break-all">
                {bridgeToken || 'Loading...'}
              </code>
            </div>

            {/* Connected Multi-Root Workspaces */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300 font-medium">Connected VS Code Workspaces</span>
                {vscodeStatus && vscodeStatus.connectedWorkspaces.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleDisconnectVSCode()}
                    className="text-xs text-rose-300 hover:text-rose-200 flex items-center gap-1"
                  >
                    <Unplug className="w-3 h-3" />
                    <span>Disconnect All</span>
                  </button>
                )}
              </div>
              {!vscodeStatus || vscodeStatus.connectedWorkspaces.length === 0 ? (
                <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400">
                  No active VS Code session connected yet. Install{' '}
                  <code className="text-slate-200">release/smartcode-vscode-bridge-1.1.0.vsix</code>{' '}
                  in VS Code, paste the pairing token above, and run{' '}
                  <strong className="text-slate-200">SmartCode: Connect Workspace</strong>.
                </div>
              ) : (
                vscodeStatus.connectedWorkspaces.map((ws) => (
                  <div
                    key={ws.clientId}
                    className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">{ws.workspaceName}</span>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectVSCode(ws.clientId)}
                        className="text-[11px] text-rose-300 hover:underline"
                      >
                        Disconnect
                      </button>
                    </div>
                    <div className="font-mono text-[11px] text-slate-400 truncate">
                      {ws.workspacePath}
                    </div>
                    {ws.workspaceFolders && ws.workspaceFolders.length > 1 && (
                      <div className="pt-1 text-[11px] text-sky-300">
                        Multi-root folders ({ws.workspaceFolders.length}):{' '}
                        {ws.workspaceFolders.map((f) => f.name).join(', ')}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Inbound VS Code Commands & Live Diagnostics */}
          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <h2 className="text-sm font-semibold text-white">
              VS Code Commands, Diagnostics & Sync Log
            </h2>

            <div className="text-xs text-slate-400 space-y-1">
              <div className="font-medium text-slate-300">Available VS Code Commands (9):</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 font-mono text-[11px] text-slate-400">
                <span>• Connect Workspace</span>
                <span>• Disconnect Workspace</span>
                <span>• Open SmartCode</span>
                <span>• Analyze Current Project</span>
                <span>• Explain Selected Code</span>
                <span>• Fix Selected Code</span>
                <span>• Send Selection to AI</span>
                <span>• Continue Current Task</span>
                <span>• View Project Memory</span>
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">
                Recent VS Code Commands ({vscodeStatus?.recentCommands?.length ?? 0})
              </div>
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-36 overflow-y-auto">
                {!vscodeStatus?.recentCommands?.length ? (
                  <div className="p-3 text-xs text-slate-500">
                    Commands triggered from VS Code Command Palette appear here live.
                  </div>
                ) : (
                  vscodeStatus.recentCommands.map((cmd) => (
                    <div key={cmd.id} className="p-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[#60A5FA]">{cmd.command}</span>
                        <span className="text-[10px] text-slate-500">
                          {formatRelativeTime(cmd.createdAt)}
                        </span>
                      </div>
                      <div className="text-slate-300 mt-0.5">{cmd.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-300 mb-1.5">
                Live Workspace Diagnostics ({vscodeStatus?.diagnostics.length ?? 0})
              </div>
              <div className="bg-[#0B0F17] border border-slate-800 rounded-lg divide-y divide-slate-800/70 max-h-36 overflow-y-auto">
                {!vscodeStatus?.diagnostics.length ? (
                  <div className="p-3 text-xs text-slate-500">
                    No errors or warnings reported from connected VS Code workspace.
                  </div>
                ) : (
                  vscodeStatus.diagnostics.slice(0, 15).map((d, i) => (
                    <div key={i} className="p-2.5 text-xs font-mono">
                      <span
                        className={
                          d.severity === 'error'
                            ? 'text-rose-400'
                            : d.severity === 'warning'
                              ? 'text-amber-400'
                              : 'text-slate-400'
                        }
                      >
                        [{d.severity}]
                      </span>{' '}
                      <span className="text-slate-200">
                        {d.file}:{d.line}
                      </span>{' '}
                      <span className="text-slate-400">{d.message}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB 5: ISOLATED PER-WORKSPACE SETTINGS */}
      {activeTab === 'settings' && (
        <WorkspaceSettingsPanel
          project={project}
          onSettingsUpdated={() => void loadWorkspaceOverview()}
        />
      )}
    </div>
  );
}
