import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  FolderOpen,
  Plug,
  RefreshCw,
  Copy,
  Check,
  KeyRound,
  ExternalLink,
  Unplug,
  History,
  AlertTriangle,
  Sparkles,
  Cpu,
  SlidersHorizontal,
  PanelLeft,
  PanelRight,
  PanelBottom,
  Maximize2,
  Minimize2,
  Focus,
  RotateCcw,
  Trash2,
  Compass,
  Search,
  TerminalSquare,
  AlertCircle,
  GitBranch,
  Activity,
} from 'lucide-react';
import { apiRequest, ApiError, formatRelativeTime, phase11Api, phase12Api } from '../lib/api';
import { streamSseEndpoint } from '../lib/sse';
import { ProjectContextPanel } from './ProjectContextPanel';
import { WorkspaceSettingsPanel } from './WorkspaceSettingsPanel';
import { TerminalView } from './TerminalView';
import { CodeEditorPane, type OpenEditorTab } from './ide/CodeEditorPane';
import { FileExplorerPanel } from './ide/FileExplorerPanel';
import { CodeNavigationPanel } from './ide/CodeNavigationPanel';
import { WorkspaceSearchPanel } from './ide/WorkspaceSearchPanel';
import { DiagnosticsPanel } from './ide/DiagnosticsPanel';
import type {
  CodeNavigationResult,
  DiffLine,
  FileChangeHistoryRecord,
  FileConflictDetail,
  FileOutlineResponse,
  FileSymbolOutlineItem,
  FileTreeNode,
  GitLocalStatus,
  IdeLayoutPreferences,
  ProjectHealthSnapshot,
  ProjectRecord,
  RecentFileEntry,
  VSCodeBridgeStatus,
} from '../types/smartcode';

export interface WorkspaceExternalCommand {
  type:
    | 'find'
    | 'replace'
    | 'goto_line'
    | 'save'
    | 'save_all'
    | 'workspace_search'
    | 'toggle_terminal'
    | 'diagnostics'
    | 'open_file';
  path?: string;
  line?: number;
  column?: number;
  nonce: number;
}

interface WorkspaceViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  onSendFilesToAssistant?: (files: string[], promptHint?: string) => void;
  layoutPrefs?: IdeLayoutPreferences;
  onUpdateLayoutPrefs?: (patch: Partial<IdeLayoutPreferences>) => void;
  onResetLayoutPrefs?: () => void;
  externalCommandTrigger?: WorkspaceExternalCommand | null;
  onFileCatalogChange?: (files: Array<{ path: string; name: string }>) => void;
}

type WorkspaceTab = 'explorer' | 'context' | 'history' | 'vscode' | 'settings';

const DEFAULT_LAYOUT: IdeLayoutPreferences = {
  sidebarWidth: 256,
  explorerWidth: 270,
  bottomPanelHeight: 240,
  rightPanelWidth: 320,
  showSidebar: true,
  showExplorer: true,
  showBottomPanel: true,
  bottomPanelTab: 'terminal',
  showRightPanel: true,
  rightPanelTab: 'outline',
  editorFocusMode: false,
  fullscreenWorkspace: false,
};

export function WorkspaceView({
  project,
  onRefreshDashboard,
  onSendFilesToAssistant,
  layoutPrefs,
  onUpdateLayoutPrefs,
  onResetLayoutPrefs,
  externalCommandTrigger,
  onFileCatalogChange,
}: WorkspaceViewProps) {
  const layout = layoutPrefs || DEFAULT_LAYOUT;
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('explorer');

  // Explorer state
  const [rootNodes, setRootNodes] = useState<FileTreeNode[]>([]);
  const [childrenByDir, setChildrenByDir] = useState<Record<string, FileTreeNode[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [showHidden, setShowHidden] = useState(true);
  const [quickFindQuery, setQuickFindQuery] = useState('');
  const [filenameMatches, setFilenameMatches] = useState<
    Array<{ path: string; name: string; ext: string; size: number; excludedFromAi: boolean }>
  >([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recentOpens, setRecentOpens] = useState<Array<{ path: string; openedAt: string }>>([]);
  const [changeHistory, setChangeHistory] = useState<FileChangeHistoryRecord[]>([]);
  const [gitStatus, setGitStatus] = useState<GitLocalStatus | null>(null);
  const [healthSnapshot, setHealthSnapshot] = useState<ProjectHealthSnapshot | null>(null);

  // Multi-tab editor state
  const [openTabs, setOpenTabs] = useState<OpenEditorTab[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{
    path: string;
    line: number;
    column?: number;
    nonce: number;
  } | null>(null);
  const [editorCommandTrigger, setEditorCommandTrigger] = useState<{
    type: 'find' | 'replace' | 'goto_line' | 'save' | 'save_all';
    nonce: number;
  } | null>(null);
  const [saveConflict, setSaveConflict] = useState<FileConflictDetail | null>(null);
  const [saving, setSaving] = useState(false);

  // Diff & File Comparison Modal
  const [showDiffOverlay, setShowDiffOverlay] = useState(false);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [compareTargetPath, setCompareTargetPath] = useState('');
  const [compareHeader, setCompareHeader] = useState<string | null>(null);

  // Code Navigation state
  const [outline, setOutline] = useState<FileOutlineResponse | null>(null);
  const [loadingOutline, setLoadingOutline] = useState(false);
  const [navResult, setNavResult] = useState<CodeNavigationResult | null>(null);
  const [navQueryLabel, setNavQueryLabel] = useState<string | null>(null);
  const [symbolSearchResults, setSymbolSearchResults] = useState<FileSymbolOutlineItem[]>([]);
  const [searchingSymbols, setSearchingSymbols] = useState(false);

  // Delete confirmation modal
  const [pendingDeletePaths, setPendingDeletePaths] = useState<string[] | null>(null);

  // VS Code bridge state
  const [vscodeStatus, setVscodeStatus] = useState<VSCodeBridgeStatus | null>(null);
  const [bridgeToken, setBridgeToken] = useState<string>('');
  const [tokenCopied, setTokenCopied] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [openingVSCode, setOpeningVSCode] = useState(false);

  // Notices & Errors
  const [liveSyncNotice, setLiveSyncNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openTabsRef = useRef<OpenEditorTab[]>([]);
  openTabsRef.current = openTabs;
  const activeFilePathRef = useRef<string | null>(null);
  activeFilePathRef.current = activeFilePath;
  const persistTabTimerRef = useRef<number | null>(null);
  const lastHandledCommandNonceRef = useRef<number | null>(null);

  const persistTabs = useCallback(
    (tabsToSave: OpenEditorTab[], active: string | null) => {
      if (!project) return;
      if (persistTabTimerRef.current) window.clearTimeout(persistTabTimerRef.current);
      persistTabTimerRef.current = window.setTimeout(() => {
        void phase12Api
          .saveOpenTabs(
            project.id,
            tabsToSave.map((t) => ({
              path: t.path,
              pinned: t.pinned,
              readOnly: t.readOnly,
              cursorLine: t.cursorLine,
              cursorCol: t.cursorCol,
            })),
            active,
          )
          .catch(() => {});
      }, 250);
    },
    [project],
  );

  const loadDirectory = useCallback(
    async (relDir: string, hiddenFlag = showHidden) => {
      if (!project) return;
      const res = await apiRequest<{ tree: FileTreeNode[] }>(
        `/api/projects/${project.id}/files/tree?lazy=1&dir=${encodeURIComponent(relDir)}&showHidden=${hiddenFlag ? '1' : '0'}`,
      );
      if (!relDir) {
        setRootNodes(res.tree);
      } else {
        setChildrenByDir((prev) => ({ ...prev, [relDir]: res.tree }));
      }
    },
    [project, showHidden],
  );

  const loadWorkspaceOverview = useCallback(
    async (hiddenFlag = showHidden) => {
      if (!project) return;
      try {
        const [treeRes, histRes, ideRes, gitRes, vscRes, tokenRes, allFilesRes] = await Promise.all([
          apiRequest<{ tree: FileTreeNode[] }>(
            `/api/projects/${project.id}/files/tree?lazy=1&showHidden=${hiddenFlag ? '1' : '0'}`,
          ),
          apiRequest<{ history: FileChangeHistoryRecord[] }>(
            `/api/projects/${project.id}/files/history?limit=40`,
          ),
          phase12Api.getIdeState(project.id).catch(() => null),
          apiRequest<{ git: GitLocalStatus }>(`/api/projects/${project.id}/git`).catch(() => null),
          apiRequest<VSCodeBridgeStatus>('/api/vscode/status').catch(() => null),
          apiRequest<{ bridgeToken: string }>('/api/vscode/token').catch(() => ({ bridgeToken: '' })),
          apiRequest<{ files: RecentFileEntry[] }>(`/api/projects/${project.id}/files/find?q=`).catch(() => ({
            files: [],
          })),
        ]);

        setRootNodes(treeRes.tree);
        setChangeHistory(histRes.history);
        if (ideRes) {
          setFavorites(ideRes.state.favorites);
          setRecentOpens(ideRes.state.recentOpens);
        }
        if (gitRes) setGitStatus(gitRes.git);
        if (vscRes) setVscodeStatus(vscRes);
        if (tokenRes) setBridgeToken(tokenRes.bridgeToken);
        if (onFileCatalogChange) {
          onFileCatalogChange(
            allFilesRes.files.map((f) => ({
              path: f.path,
              name: f.path.split('/').pop() || f.path,
            })),
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load workspace');
      }
    },
    [project, showHidden, onFileCatalogChange],
  );

  const openFile = useCallback(
    async (relPath: string, jumpTo?: { line: number; column?: number }) => {
      if (!project) return;
      setError(null);
      setSaveConflict(null);

      const existing = openTabsRef.current.find((t) => t.path === relPath);
      if (existing) {
        setActiveFilePath(relPath);
        persistTabs(openTabsRef.current, relPath);
        if (jumpTo) {
          setJumpRequest({
            path: relPath,
            line: jumpTo.line,
            column: jumpTo.column,
            nonce: Date.now() + Math.random(),
          });
        }
        void phase12Api.recordRecentOpen(project.id, relPath).then((r) => setRecentOpens(r.state.recentOpens)).catch(() => {});
        return;
      }

      try {
        const res = await apiRequest<{
          file: { path: string; content: string; hash: string; excludedFromAi?: boolean };
        }>(`/api/projects/${project.id}/files/read?path=${encodeURIComponent(relPath)}`);

        const newTab: OpenEditorTab = {
          path: res.file.path,
          content: res.file.content,
          originalContent: res.file.content,
          hash: res.file.hash,
          pinned: false,
          readOnly: false,
          excludedFromAi: Boolean(res.file.excludedFromAi),
          cursorLine: jumpTo?.line ?? 1,
          cursorCol: jumpTo?.column ?? 1,
        };

        setOpenTabs((prev) => {
          if (prev.some((t) => t.path === newTab.path)) return prev;
          const next = [...prev, newTab];
          persistTabs(next, newTab.path);
          return next;
        });
        setActiveFilePath(newTab.path);
        if (jumpTo) {
          setJumpRequest({
            path: newTab.path,
            line: jumpTo.line,
            column: jumpTo.column,
            nonce: Date.now() + Math.random(),
          });
        }
        const recentRes = await phase12Api.recordRecentOpen(project.id, newTab.path).catch(() => null);
        if (recentRes) setRecentOpens(recentRes.state.recentOpens);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to open file');
      }
    },
    [project, persistTabs],
  );

  // Restore saved tabs & reset cleanly on project change
  useEffect(() => {
    setRootNodes([]);
    setChildrenByDir({});
    setExpandedDirs(new Set());
    setSelectedPaths(new Set());
    setOpenTabs([]);
    setActiveFilePath(null);
    setOutline(null);
    setNavResult(null);
    setSaveConflict(null);
    setNotice(null);
    setError(null);
    setLiveSyncNotice(null);

    if (!project) return;

    void (async () => {
      await loadWorkspaceOverview(showHidden);
      try {
        const ideState = await phase12Api.getIdeState(project.id);
        setFavorites(ideState.state.favorites);
        setRecentOpens(ideState.state.recentOpens);
        if (ideState.state.openTabs.length > 0) {
          const loaded: OpenEditorTab[] = [];
          for (const saved of ideState.state.openTabs.slice(0, 12)) {
            try {
              const res = await apiRequest<{
                file: { path: string; content: string; hash: string; excludedFromAi?: boolean };
              }>(`/api/projects/${project.id}/files/read?path=${encodeURIComponent(saved.path)}`);
              loaded.push({
                path: res.file.path,
                content: res.file.content,
                originalContent: res.file.content,
                hash: res.file.hash,
                pinned: Boolean(saved.pinned),
                readOnly: Boolean(saved.readOnly),
                excludedFromAi: Boolean(res.file.excludedFromAi),
                cursorLine: saved.cursorLine || 1,
                cursorCol: saved.cursorCol || 1,
              });
            } catch {
              // ignore deleted/protected files
            }
          }
          if (loaded.length > 0) {
            setOpenTabs(loaded);
            const activeTarget =
              ideState.state.activeTabPath &&
              loaded.some((t) => t.path === ideState.state.activeTabPath)
                ? ideState.state.activeTabPath
                : loaded[0]!.path;
            setActiveFilePath(activeTarget);
            return;
          }
        }
      } catch {
        // fallback below
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  // Auto-open first root file when explorer loads and nothing is open yet
  useEffect(() => {
    if (openTabs.length === 0 && !activeFilePath && rootNodes.length > 0) {
      const firstFile = rootNodes.find((n) => n.type === 'file' && !n.excludedFromAi);
      if (firstFile) {
        void openFile(firstFile.path);
      }
    }
  }, [rootNodes, openTabs.length, activeFilePath, openFile]);

  // Quick find query handler
  useEffect(() => {
    if (!project || !quickFindQuery.trim()) {
      setFilenameMatches([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void apiRequest<{ files: RecentFileEntry[] }>(
        `/api/projects/${project.id}/files/find?q=${encodeURIComponent(quickFindQuery.trim())}`,
      )
        .then((res) => {
          setFilenameMatches(
            res.files.map((f) => ({
              path: f.path,
              name: f.path.split('/').pop() || f.path,
              ext: f.path.includes('.') ? f.path.split('.').pop() || '' : '',
              size: f.size,
              excludedFromAi: Boolean(f.excludedFromAi),
            })),
          );
        })
        .catch(() => {});
    }, 150);
    return () => window.clearTimeout(timer);
  }, [project, quickFindQuery]);

  // Fetch file outline whenever active file changes
  useEffect(() => {
    if (!project || !activeFilePath) {
      setOutline(null);
      return;
    }
    setLoadingOutline(true);
    void phase12Api
      .getFileOutline(project.id, activeFilePath)
      .then((res) => setOutline(res.outline))
      .catch(() => setOutline(null))
      .finally(() => setLoadingOutline(false));
  }, [project, activeFilePath]);

  // Fetch project health snapshot lazily when right panel is on intelligence
  useEffect(() => {
    if (!project || layout.rightPanelTab !== 'intelligence') return;
    void phase11Api
      .getOverview(project.id)
      .then((res) => setHealthSnapshot(res.health))
      .catch(() => {});
  }, [project, layout.rightPanelTab]);

  // Handle external command triggers from App.tsx Command Palette & Shortcuts
  useEffect(() => {
    if (!externalCommandTrigger) return;
    if (lastHandledCommandNonceRef.current === externalCommandTrigger.nonce) return;
    lastHandledCommandNonceRef.current = externalCommandTrigger.nonce;
    const { type, path, line, column, nonce } = externalCommandTrigger;
    if (type === 'open_file' && path) {
      setActiveTab('explorer');
      void openFile(path, line ? { line, column } : undefined);
    } else if (type === 'workspace_search') {
      setActiveTab('explorer');
      onUpdateLayoutPrefs?.({ showRightPanel: true, rightPanelTab: 'search', editorFocusMode: false });
    } else if (type === 'diagnostics') {
      setActiveTab('explorer');
      onUpdateLayoutPrefs?.({ showBottomPanel: true, bottomPanelTab: 'diagnostics', editorFocusMode: false });
    } else if (type === 'toggle_terminal') {
      setActiveTab('explorer');
      onUpdateLayoutPrefs?.({
        showBottomPanel: layout.bottomPanelTab === 'terminal' ? !layout.showBottomPanel : true,
        bottomPanelTab: 'terminal',
        editorFocusMode: false,
      });
    } else if (type === 'find' || type === 'replace' || type === 'goto_line' || type === 'save' || type === 'save_all') {
      setActiveTab('explorer');
      setEditorCommandTrigger({ type, nonce });
    }
  }, [externalCommandTrigger, layout.bottomPanelTab, layout.showBottomPanel, onUpdateLayoutPrefs, openFile]);

  // Subscribe to real-time SSE workspace sync events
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
          void loadWorkspaceOverview(showHidden);
          const parts = changedPath.split('/');
          if (parts.length > 1) {
            const parentDir = parts.slice(0, -1).join('/');
            if (expandedDirs.has(parentDir)) {
              void loadDirectory(parentDir, showHidden);
            }
          }
        } else if (evt.event === 'vscode_status' || evt.event === 'vscode_command') {
          void apiRequest<VSCodeBridgeStatus>('/api/vscode/status')
            .then(setVscodeStatus)
            .catch(() => {});
        }
      },
    }).catch(() => {});
    return () => ctrl.abort();
  }, [project, loadWorkspaceOverview, loadDirectory, expandedDirs, showHidden]);

  const gitStatusMap = useMemo(() => {
    const map: Record<string, string> = {};
    if (!gitStatus) return map;
    for (const f of gitStatus.untrackedFiles || []) map[f.path] = '??';
    for (const f of gitStatus.unstagedFiles || []) map[f.path] = f.workTreeStatus || 'M';
    for (const f of gitStatus.stagedFiles || []) map[f.path] = f.indexStatus || 'A';
    return map;
  }, [gitStatus]);

  const activeTabRecord = useMemo(
    () => openTabs.find((t) => t.path === activeFilePath) || null,
    [openTabs, activeFilePath],
  );

  const toggleDirectory = async (dirPath: string) => {
    const next = new Set(expandedDirs);
    if (next.has(dirPath)) {
      next.delete(dirPath);
      setExpandedDirs(next);
      return;
    }
    next.add(dirPath);
    setExpandedDirs(next);
    await loadDirectory(dirPath, showHidden);
  };

  const handleSaveFile = async (targetPath: string, forceOverwrite = false) => {
    if (!project) return;
    const tab = openTabsRef.current.find((t) => t.path === targetPath);
    if (!tab) return;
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
            path: tab.path,
            content: tab.content,
            createCheckpoint: true,
            expectedHash: forceOverwrite ? undefined : tab.hash || undefined,
            forceOverwrite,
          },
        },
      );
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path === targetPath
            ? { ...t, originalContent: t.content, hash: res.file.hash }
            : t,
        ),
      );
      setNotice(
        forceOverwrite
          ? `Overwrote disk changes & synced "${tab.path}" (backup snapshot captured).`
          : `Saved "${tab.path}" with automatic pre-change backup & VS Code sync.`,
      );
      await loadWorkspaceOverview(showHidden);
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

  const handleSaveAll = async () => {
    const dirtyTabs = openTabsRef.current.filter((t) => t.content !== t.originalContent);
    for (const tab of dirtyTabs) {
      await handleSaveFile(tab.path, false);
    }
  };

  const handleCloseTab = (pathToClose: string) => {
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.path !== pathToClose);
      if (activeFilePathRef.current === pathToClose) {
        const nextActive = next[next.length - 1]?.path || null;
        setActiveFilePath(nextActive);
        persistTabs(next, nextActive);
      } else {
        persistTabs(next, activeFilePathRef.current);
      }
      return next;
    });
  };

  const handleTogglePinTab = (targetPath: string) => {
    setOpenTabs((prev) => {
      const next = prev.map((t) => (t.path === targetPath ? { ...t, pinned: !t.pinned } : t));
      persistTabs(next, activeFilePathRef.current);
      return next;
    });
  };

  const handleReorderTabs = (fromPath: string, toPath: string) => {
    setOpenTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.path === fromPath);
      const toIdx = prev.findIndex((t) => t.path === toPath);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      if (moved) copy.splice(toIdx, 0, moved);
      persistTabs(copy, activeFilePathRef.current);
      return copy;
    });
  };

  const handleCreateFile = async (relPath: string) => {
    if (!project) return;
    setError(null);
    await apiRequest(`/api/projects/${project.id}/files/write`, {
      method: 'POST',
      body: { path: relPath, content: '', createCheckpoint: false },
    });
    setNotice(`Created file "${relPath}".`);
    await loadWorkspaceOverview(showHidden);
    await openFile(relPath);
  };

  const handleCreateFolder = async (relPath: string) => {
    if (!project) return;
    setError(null);
    await apiRequest(`/api/projects/${project.id}/files/mkdir`, {
      method: 'POST',
      body: { path: relPath },
    });
    setNotice(`Created folder "${relPath}".`);
    await loadWorkspaceOverview(showHidden);
  };

  const handleRenamePath = async (fromPath: string, toPath: string) => {
    if (!project) return;
    setError(null);
    const res = await apiRequest<{ from: string; to: string }>(
      `/api/projects/${project.id}/files/rename`,
      { method: 'POST', body: { from: fromPath, to: toPath } },
    );
    setOpenTabs((prev) => prev.map((t) => (t.path === res.from ? { ...t, path: res.to } : t)));
    if (activeFilePath === res.from) setActiveFilePath(res.to);
    setNotice(`Renamed "${res.from}" → "${res.to}".`);
    await loadWorkspaceOverview(showHidden);
  };

  const handleCopyPath = async (fromPath: string, toPath: string) => {
    if (!project) return;
    setError(null);
    const res = await phase12Api.copyPath(project.id, fromPath, toPath);
    setNotice(`Copied "${res.from}" → "${res.to}" (${res.copiedFiles} file(s)).`);
    await loadWorkspaceOverview(showHidden);
  };

  const handleMovePath = async (fromPath: string, toPath: string) => {
    if (!project) return;
    setError(null);
    const res = await phase12Api.movePath(project.id, fromPath, toPath);
    setOpenTabs((prev) => prev.map((t) => (t.path === res.from ? { ...t, path: res.to } : t)));
    if (activeFilePath === res.from) setActiveFilePath(res.to);
    setNotice(`Moved "${res.from}" → "${res.to}".`);
    await loadWorkspaceOverview(showHidden);
  };

  const executeDeletePaths = async (paths: string[], confirmedDirect: boolean) => {
    if (!project || paths.length === 0) return;
    setError(null);
    setNotice(null);
    try {
      for (const p of paths) {
        await apiRequest(`/api/projects/${project.id}/files/delete`, {
          method: 'POST',
          body: { path: p, confirmed: confirmedDirect },
        });
        if (confirmedDirect) {
          setOpenTabs((prev) => prev.filter((t) => t.path !== p && !t.path.startsWith(`${p}/`)));
          if (activeFilePath === p) setActiveFilePath(null);
        }
      }
      setSelectedPaths(new Set());
      setPendingDeletePaths(null);
      setNotice(
        confirmedDirect
          ? `Deleted ${paths.length} item(s) safely after creating a backup snapshot.`
          : `Queued ${paths.length} deletion approval request(s). Review in AI Coding Assistant > Approval Requests.`,
      );
      await loadWorkspaceOverview(showHidden);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete operation failed');
    }
  };

  const handleLookupSymbol = async (
    filePath: string,
    symbol: string,
    mode: 'definition' | 'references',
  ) => {
    if (!project || !symbol) return;
    onUpdateLayoutPrefs?.({ showRightPanel: true, rightPanelTab: 'outline', editorFocusMode: false });
    try {
      const res =
        mode === 'definition'
          ? await phase12Api.findDefinition(project.id, filePath, symbol)
          : await phase12Api.findReferences(project.id, filePath, symbol);
      setNavResult(res.result);
      setNavQueryLabel(`${mode === 'definition' ? 'Definition' : 'References'} for "${symbol}"`);
      if (mode === 'definition' && res.result.supported && res.result.definitions.length === 1) {
        const d = res.result.definitions[0]!;
        await openFile(d.filePath, { line: d.line, column: d.column });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Symbol lookup failed');
    }
  };

  const handleSearchWorkspaceSymbols = async (query: string) => {
    if (!project) return;
    setSearchingSymbols(true);
    try {
      const res = await phase12Api.searchSymbols(project.id, query, 80);
      setSymbolSearchResults(res.symbols);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Symbol search failed');
    } finally {
      setSearchingSymbols(false);
    }
  };

  const handlePreviewActiveDiff = async () => {
    if (!project || !activeTabRecord) return;
    try {
      const res = await apiRequest<{ diff: DiffLine[] }>(`/api/projects/${project.id}/files/diff`, {
        method: 'POST',
        body: { path: activeTabRecord.path, proposedContent: activeTabRecord.content },
      });
      setDiffLines(res.diff);
      setCompareHeader(`Unsaved edits vs disk: ${activeTabRecord.path}`);
      setShowDiffOverlay(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute diff');
    }
  };

  const handleCompareWithFile = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !activeTabRecord || !compareTargetPath.trim()) return;
    try {
      const res = await apiRequest<{
        leftPath: string;
        rightPath: string;
        identical: boolean;
        diff: DiffLine[];
      }>(`/api/projects/${project.id}/files/compare`, {
        method: 'POST',
        body: { leftPath: activeTabRecord.path, rightPath: compareTargetPath.trim() },
      });
      setDiffLines(res.diff);
      setCompareHeader(`${res.leftPath} ↔ ${res.rightPath}${res.identical ? ' (identical)' : ''}`);
      setShowDiffOverlay(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File comparison failed');
    }
  };

  const startHorizontalResize = (
    which: 'explorer' | 'right',
    startX: number,
    initialWidth: number,
  ) => {
    const onMove = (ev: MouseEvent) => {
      const delta = which === 'explorer' ? ev.clientX - startX : startX - ev.clientX;
      const clamped = Math.max(190, Math.min(540, initialWidth + delta));
      onUpdateLayoutPrefs?.(
        which === 'explorer' ? { explorerWidth: clamped } : { rightPanelWidth: clamped },
      );
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startVerticalResize = (startY: number, initialHeight: number) => {
    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      const clamped = Math.max(140, Math.min(520, initialHeight + delta));
      onUpdateLayoutPrefs?.({ bottomPanelHeight: clamped });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // VS Code bridge actions
  const handleCopyToken = async () => {
    if (!bridgeToken) return;
    try {
      await navigator.clipboard.writeText(bridgeToken);
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 1800);
    } catch {
      // ignore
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
    try {
      const res = await apiRequest<{ launched: boolean; message: string; command: string }>(
        `/api/projects/${project.id}/vscode/open`,
        { method: 'POST' },
      );
      if (res.launched) setNotice(res.message);
      else setError(`${res.message} Manual command: ${res.command}`);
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

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select a workspace project first.
      </div>
    );
  }

  const selectedList = Array.from(selectedPaths);
  const showExplorerPane = !layout.editorFocusMode && layout.showExplorer;
  const showRightPane = !layout.editorFocusMode && layout.showRightPanel;
  const showBottomPane = !layout.editorFocusMode && layout.showBottomPanel;

  return (
    <div
      className={`space-y-4 ${
        layout.fullscreenWorkspace
          ? 'fixed inset-0 z-40 bg-[#0B0F17] p-4 overflow-y-auto'
          : ''
      }`}
    >
      {/* Workspace Header & IDE Layout Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'explorer', label: 'IDE Workbench', icon: FolderOpen },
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

        <div className="flex flex-wrap items-center gap-1.5">
          {activeTab === 'explorer' && (
            <>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayoutPrefs?.({
                    showExplorer: !layout.showExplorer,
                    editorFocusMode: false,
                  })
                }
                title="Toggle Explorer Panel (Ctrl+B)"
                className={`px-2 py-1.5 text-xs rounded-lg border flex items-center gap-1 ${
                  showExplorerPane
                    ? 'bg-[#1B2538] border-[#3B82F6]/50 text-white'
                    : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <PanelLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Explorer</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayoutPrefs?.({
                    showBottomPanel: !layout.showBottomPanel,
                    editorFocusMode: false,
                  })
                }
                title="Toggle Bottom Panel (Ctrl+`)"
                className={`px-2 py-1.5 text-xs rounded-lg border flex items-center gap-1 ${
                  showBottomPane
                    ? 'bg-[#1B2538] border-[#3B82F6]/50 text-white'
                    : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <PanelBottom className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Bottom</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayoutPrefs?.({
                    showRightPanel: !layout.showRightPanel,
                    editorFocusMode: false,
                  })
                }
                title="Toggle Side Inspector"
                className={`px-2 py-1.5 text-xs rounded-lg border flex items-center gap-1 ${
                  showRightPane
                    ? 'bg-[#1B2538] border-[#3B82F6]/50 text-white'
                    : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <PanelRight className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Inspector</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayoutPrefs?.({ editorFocusMode: !layout.editorFocusMode })
                }
                title="Editor Focus Mode"
                className={`px-2 py-1.5 text-xs rounded-lg border flex items-center gap-1 ${
                  layout.editorFocusMode
                    ? 'bg-sky-600/25 border-sky-500/60 text-sky-200'
                    : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Focus className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Focus</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateLayoutPrefs?.({ fullscreenWorkspace: !layout.fullscreenWorkspace })
                }
                title="Toggle Fullscreen Workspace"
                className="px-2 py-1.5 text-xs rounded-lg border bg-[#111827] border-slate-800 text-slate-300 hover:text-white flex items-center gap-1"
              >
                {layout.fullscreenWorkspace ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
              {onResetLayoutPrefs && (
                <button
                  type="button"
                  onClick={onResetLayoutPrefs}
                  title="Restore Default Layout"
                  className="px-2 py-1.5 text-xs rounded-lg border bg-[#111827] border-slate-800 text-slate-400 hover:text-white flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}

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

      {/* TAB 1: PROFESSIONAL IDE WORKBENCH */}
      {activeTab === 'explorer' && (
        <div className="space-y-3">
          {/* Conflict Resolution Banner (HTTP 409) */}
          {saveConflict && (
            <div className="p-4 bg-amber-950/30 border border-amber-800/60 rounded-xl space-y-3">
              <div className="flex items-start gap-2 text-xs text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Sync Conflict Detected — External Edit Preserved ({saveConflict.path})
                  </div>
                  <p className="mt-0.5 text-amber-300/90">{saveConflict.message}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOpenTabs((prev) =>
                      prev.map((t) =>
                        t.path === saveConflict.path
                          ? {
                              ...t,
                              content: saveConflict.diskContent,
                              originalContent: saveConflict.diskContent,
                              hash: saveConflict.currentHash,
                            }
                          : t,
                      ),
                    );
                    setSaveConflict(null);
                    setNotice('Loaded newer disk version safely.');
                  }}
                  className="px-3 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-600 text-white rounded-md"
                >
                  Reload Newer Disk Version
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveFile(saveConflict.path, true)}
                  className="px-3 py-1.5 text-xs font-medium bg-amber-700 hover:bg-amber-600 text-white rounded-md"
                >
                  Overwrite Disk Changes (With Backup)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiffLines(saveConflict.diff);
                    setCompareHeader(`Disk version vs your buffer: ${saveConflict.path}`);
                    setShowDiffOverlay(true);
                  }}
                  className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
                >
                  Inspect Conflict Diff
                </button>
              </div>
            </div>
          )}

          {/* Batch Multi-Select Bar */}
          {selectedList.length > 0 && (
            <div className="p-2.5 bg-[#111827] border border-[#2563EB]/50 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-200">{selectedList.length} file(s) selected in Explorer</span>
              <div className="flex flex-wrap items-center gap-2">
                {onSendFilesToAssistant && (
                  <button
                    type="button"
                    onClick={() => onSendFilesToAssistant(selectedList)}
                    className="px-2.5 py-1 text-[11px] font-medium bg-[#2563EB] hover:bg-[#3B82F6] text-white rounded flex items-center gap-1"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Send to Assistant</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPendingDeletePaths(selectedList)}
                  className="px-2.5 py-1 text-[11px] font-medium bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 text-rose-200 rounded flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete Selected</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPaths(new Set())}
                  className="text-[11px] text-slate-400 hover:text-white px-2"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Main Horizontal IDE Split */}
          <div className="flex flex-col lg:flex-row gap-2 lg:gap-0 min-h-[540px]">
            {/* Left Resizable File Explorer */}
            {showExplorerPane && (
              <>
                <div
                  style={{ width: undefined }}
                  className="w-full lg:w-[var(--exp-w)] shrink-0 h-[420px] lg:h-[580px]"
                  ref={(el) => {
                    if (el) el.style.setProperty('--exp-w', `${layout.explorerWidth}px`);
                  }}
                >
                  <FileExplorerPanel
                    rootNodes={rootNodes}
                    childrenByDir={childrenByDir}
                    expandedDirs={expandedDirs}
                    selectedPath={activeFilePath || ''}
                    selectedPaths={selectedPaths}
                    favorites={favorites}
                    recentOpens={recentOpens}
                    gitStatusMap={gitStatusMap}
                    showHidden={showHidden}
                    quickFindQuery={quickFindQuery}
                    filenameMatches={filenameMatches}
                    onQuickFindChange={setQuickFindQuery}
                    onToggleHidden={() => {
                      const next = !showHidden;
                      setShowHidden(next);
                      void loadWorkspaceOverview(next);
                    }}
                    onRefresh={() => void loadWorkspaceOverview(showHidden)}
                    onToggleDir={(d) => void toggleDirectory(d)}
                    onOpenFile={(p) => void openFile(p)}
                    onToggleMultiSelect={(p) =>
                      setSelectedPaths((prev) => {
                        const next = new Set(prev);
                        if (next.has(p)) next.delete(p);
                        else next.add(p);
                        return next;
                      })
                    }
                    onToggleFavorite={(p) =>
                      void phase12Api
                        .toggleFavorite(project.id, p)
                        .then((r) => setFavorites(r.state.favorites))
                        .catch(() => {})
                    }
                    onCreateFile={handleCreateFile}
                    onCreateFolder={handleCreateFolder}
                    onRenamePath={handleRenamePath}
                    onDeletePath={async (p) => setPendingDeletePaths([p])}
                    onCopyPath={handleCopyPath}
                    onMovePath={handleMovePath}
                  />
                </div>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  onMouseDown={(e) => startHorizontalResize('explorer', e.clientX, layout.explorerWidth)}
                  className="hidden lg:block w-1.5 mx-0.5 cursor-col-resize rounded hover:bg-[#3B82F6]/40 transition-colors shrink-0"
                  title="Drag to resize Explorer"
                />
              </>
            )}

            {/* Center Multi-Tab CodeMirror Editor + Diff Bar */}
            <div className="flex-1 min-w-0 flex flex-col gap-2 h-[540px] lg:h-[580px]">
              <div className="flex-1 min-h-0">
                <CodeEditorPane
                  tabs={openTabs}
                  activePath={activeFilePath}
                  outlineSymbols={outline?.symbols || []}
                  jumpRequest={jumpRequest}
                  editorCommandTrigger={editorCommandTrigger}
                  saving={saving}
                  onSelectTab={(p) => {
                    setActiveFilePath(p);
                    persistTabs(openTabs, p);
                  }}
                  onCloseTab={(p) => handleCloseTab(p)}
                  onTogglePinTab={handleTogglePinTab}
                  onReorderTabs={handleReorderTabs}
                  onChangeContent={(p, nextContent) =>
                    setOpenTabs((prev) =>
                      prev.map((t) => (t.path === p ? { ...t, content: nextContent } : t)),
                    )
                  }
                  onToggleReadOnly={(p) =>
                    setOpenTabs((prev) =>
                      prev.map((t) => (t.path === p ? { ...t, readOnly: !t.readOnly } : t)),
                    )
                  }
                  onSaveFile={(p) => handleSaveFile(p, false)}
                  onSaveAll={handleSaveAll}
                  onCursorMove={(p, line, col) =>
                    setOpenTabs((prev) =>
                      prev.map((t) =>
                        t.path === p ? { ...t, cursorLine: line, cursorCol: col } : t,
                      ),
                    )
                  }
                  onGoToDefinition={(p, sym) => void handleLookupSymbol(p, sym, 'definition')}
                  onFindReferences={(p, sym) => void handleLookupSymbol(p, sym, 'references')}
                  onOpenAiDiffModal={() => void handlePreviewActiveDiff()}
                  onNavigateBreadcrumb={(folder) => {
                    if (!expandedDirs.has(folder)) {
                      void toggleDirectory(folder);
                    }
                  }}
                />
              </div>

              {/* Compact File Compare Bar */}
              {activeTabRecord && (
                <form
                  onSubmit={handleCompareWithFile}
                  className="px-3 py-1.5 bg-[#111827] border border-slate-800/80 rounded-lg flex flex-wrap items-center gap-2 text-xs shrink-0"
                >
                  <span className="text-slate-400">Compare with file:</span>
                  <input
                    type="text"
                    value={compareTargetPath}
                    onChange={(e) => setCompareTargetPath(e.target.value)}
                    placeholder="e.g. src/utils.ts"
                    className="flex-1 min-w-[140px] max-w-xs px-2 py-1 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded text-white placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    disabled={!compareTargetPath.trim()}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 rounded"
                  >
                    Compare
                  </button>
                </form>
              )}
            </div>

            {/* Right Resizable Inspector (Navigation / Search & Replace / Git / Health) */}
            {showRightPane && (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  onMouseDown={(e) => startHorizontalResize('right', e.clientX, layout.rightPanelWidth)}
                  className="hidden lg:block w-1.5 mx-0.5 cursor-col-resize rounded hover:bg-[#3B82F6]/40 transition-colors shrink-0"
                  title="Drag to resize Right Inspector"
                />
                <div
                  className="w-full lg:w-[var(--right-w)] shrink-0 h-[440px] lg:h-[580px] bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col"
                  ref={(el) => {
                    if (el) el.style.setProperty('--right-w', `${layout.rightPanelWidth}px`);
                  }}
                >
                  <div className="flex items-center gap-1 p-1.5 border-b border-slate-800/80 bg-[#0E1420] overflow-x-auto">
                    {(
                      [
                        { id: 'outline', label: 'Nav', icon: Compass },
                        { id: 'search', label: 'Search', icon: Search },
                        { id: 'git', label: 'Git', icon: GitBranch },
                        { id: 'intelligence', label: 'Health', icon: Activity },
                      ] as const
                    ).map((rt) => {
                      const Icon = rt.icon;
                      return (
                        <button
                          key={rt.id}
                          type="button"
                          onClick={() => onUpdateLayoutPrefs?.({ rightPanelTab: rt.id })}
                          className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 whitespace-nowrap ${
                            layout.rightPanelTab === rt.id
                              ? 'bg-[#2563EB] text-white'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          <span>{rt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex-1 min-h-0 overflow-hidden">
                    {layout.rightPanelTab === 'outline' && (
                      <CodeNavigationPanel
                        activeFilePath={activeFilePath || ''}
                        outline={outline}
                        loadingOutline={loadingOutline}
                        navResult={navResult}
                        navQueryLabel={navQueryLabel}
                        symbolSearchResults={symbolSearchResults}
                        searchingSymbols={searchingSymbols}
                        onSearchSymbols={(q) => void handleSearchWorkspaceSymbols(q)}
                        onJumpToLocation={(p, line, col) => void openFile(p, { line, column: col })}
                        onLookupSymbol={(p, sym, mode) => void handleLookupSymbol(p, sym, mode)}
                      />
                    )}

                    {layout.rightPanelTab === 'search' && (
                      <WorkspaceSearchPanel
                        projectId={project.id}
                        onJumpToLocation={(p, line, col) => void openFile(p, { line, column: col })}
                        onFilesModified={() => void loadWorkspaceOverview(showHidden)}
                      />
                    )}

                    {layout.rightPanelTab === 'git' && (
                      <div className="h-full overflow-y-auto p-3 space-y-2 text-xs">
                        {!gitStatus?.isGitRepo ? (
                          <div className="text-slate-400 p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                            This workspace is not yet a Git repository. Open the GitHub section to initialize Git.
                          </div>
                        ) : (
                          <>
                            <div className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-lg flex items-center justify-between">
                              <span className="font-mono text-emerald-400">{gitStatus.branch || 'HEAD'}</span>
                              <span className="text-slate-400">
                                {gitStatus.changedFiles.length} changed
                              </span>
                            </div>
                            {gitStatus.changedFiles.slice(0, 20).map((f) => (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() => void openFile(f.path)}
                                className="w-full px-2.5 py-1.5 bg-[#0B0F17] hover:bg-slate-800/70 border border-slate-800 rounded flex items-center justify-between gap-2 text-left"
                              >
                                <span className="font-mono text-slate-200 truncate">{f.path}</span>
                                <span className="font-mono text-[10px] text-amber-300 shrink-0">
                                  {f.status || 'M'}
                                </span>
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}

                    {layout.rightPanelTab === 'intelligence' && (
                      <div className="h-full overflow-y-auto p-3 space-y-2.5 text-xs">
                        {!healthSnapshot ? (
                          <div className="text-slate-400 p-3">Loading Project Health...</div>
                        ) : (
                          <>
                            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                              <div className="text-slate-400">Overall Health Score</div>
                              <div className="mt-1 text-xl font-mono font-bold text-white">
                                {healthSnapshot.overallScore !== null
                                  ? `${healthSnapshot.overallScore} / 100`
                                  : 'Partial'}
                              </div>
                              <div className="text-[11px] text-slate-400 mt-1">
                                {healthSnapshot.summary}
                              </div>
                            </div>
                            {healthSnapshot.breakdown.slice(0, 6).map((b) => (
                              <div
                                key={b.key}
                                className="p-2 bg-[#0B0F17] border border-slate-800 rounded-lg flex items-center justify-between gap-2"
                              >
                                <span className="text-slate-300 truncate">{b.label}</span>
                                <span
                                  className={`font-mono text-[11px] shrink-0 ${
                                    b.status === 'pass'
                                      ? 'text-emerald-400'
                                      : b.status === 'warn'
                                        ? 'text-amber-400'
                                        : 'text-rose-400'
                                  }`}
                                >
                                  {b.score !== null ? `${b.score}/${b.maxScore}` : b.status}
                                </span>
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Bottom Resizable Panel: Terminal OR Problems/Diagnostics */}
          {showBottomPane && (
            <div>
              <div
                role="separator"
                aria-orientation="horizontal"
                onMouseDown={(e) => startVerticalResize(e.clientY, layout.bottomPanelHeight)}
                className="h-1.5 my-0.5 cursor-row-resize rounded hover:bg-[#3B82F6]/40 transition-colors"
                title="Drag to resize bottom panel"
              />
              <div
                style={{ height: `${layout.bottomPanelHeight}px` }}
                className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col"
              >
                <div className="px-3 py-1.5 bg-[#0E1420] border-b border-slate-800/80 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateLayoutPrefs?.({ bottomPanelTab: 'terminal' })}
                      className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 ${
                        layout.bottomPanelTab === 'terminal'
                          ? 'bg-[#2563EB] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <TerminalSquare className="w-3.5 h-3.5" />
                      <span>Terminal</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateLayoutPrefs?.({ bottomPanelTab: 'diagnostics' })}
                      className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 ${
                        layout.bottomPanelTab === 'diagnostics' || layout.bottomPanelTab === 'problems'
                          ? 'bg-[#2563EB] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>Problems &amp; Diagnostics</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => onUpdateLayoutPrefs?.({ showBottomPanel: false })}
                    className="text-[11px] text-slate-400 hover:text-white px-2"
                  >
                    Hide
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto">
                  {layout.bottomPanelTab === 'terminal' ? (
                    <div className="p-3">
                      <TerminalView project={project} onRefreshDashboard={onRefreshDashboard} />
                    </div>
                  ) : (
                    <DiagnosticsPanel
                      projectId={project.id}
                      onJumpToLocation={(p, line, col) => void openFile(p, { line, column: col })}
                    />
                  )}
                </div>
              </div>
            </div>
          )}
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
                Audit trail of edits made by SmartCode, VS Code, and local workflows for{' '}
                {project.name}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadWorkspaceOverview(showHidden)}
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
                <h2 className="text-sm font-semibold text-white">VS Code Connection &amp; Pairing</h2>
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
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
            <h2 className="text-sm font-semibold text-white">
              VS Code Commands, Diagnostics &amp; Sync Log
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
          </section>
        </div>
      )}

      {/* TAB 5: ISOLATED PER-WORKSPACE SETTINGS */}
      {activeTab === 'settings' && (
        <WorkspaceSettingsPanel
          project={project}
          onSettingsUpdated={() => void loadWorkspaceOverview(showHidden)}
        />
      )}

      {/* Diff Overlay Modal */}
      {showDiffOverlay && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-slate-700 rounded-xl max-w-4xl w-full max-h-[80vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between text-xs">
              <span className="font-mono text-white">{compareHeader || 'Diff Preview'}</span>
              <button
                type="button"
                onClick={() => setShowDiffOverlay(false)}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
              >
                Close
              </button>
            </div>
            <div className="p-4 bg-[#0B0F17] overflow-auto font-mono text-xs space-y-0.5">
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
        </div>
      )}

      {/* Destructive File Deletion Confirmation Modal */}
      {pendingDeletePaths && pendingDeletePaths.length > 0 && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#111827] border border-slate-700 rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center gap-2 text-rose-300">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3 className="text-sm font-semibold text-white">Confirm File Deletion</h3>
            </div>
            <p className="text-xs text-slate-300">
              Delete {pendingDeletePaths.length} item(s) inside workspace? A backup snapshot is
              captured automatically before permanent deletion.
            </p>
            <div className="max-h-28 overflow-y-auto p-2 bg-[#0B0F17] border border-slate-800 rounded text-xs font-mono text-slate-300 space-y-0.5">
              {pendingDeletePaths.map((p) => (
                <div key={p} className="truncate">
                  {p}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeletePaths(null)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeDeletePaths(pendingDeletePaths, false)}
                className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs text-slate-100"
              >
                Queue for Approval
              </button>
              <button
                type="button"
                onClick={() => void executeDeletePaths(pendingDeletePaths, true)}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white"
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
