import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Command, Menu, Plus, Search } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiRequest, phase12Api, setAuthToken } from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { ProjectsView } from './components/ProjectsView';
import { AssistantView } from './components/AssistantView';
import { AiWorkbenchView } from './components/AiWorkbenchView';
import { MultiAgentWorkbenchView } from './components/phase10/MultiAgentWorkbenchView';
import { DevIntelligenceView } from './components/phase11/DevIntelligenceView';
import { WorkspaceView, type WorkspaceExternalCommand } from './components/WorkspaceView';
import { SessionsView } from './components/SessionsView';
import { MemoryView } from './components/MemoryView';
import { GitHubView } from './components/GitHubView';
import { TasksView } from './components/TasksView';
import { TerminalView } from './components/TerminalView';
import { BackupsView } from './components/BackupsView';
import { SetupWizardView } from './components/SetupWizardView';
import { SettingsView } from './components/SettingsView';
import {
  CommandPaletteModal,
  type PaletteActionItem,
} from './components/ide/CommandPaletteModal';
import type {
  DashboardSummary,
  IdeLayoutPreferences,
  KeyboardShortcutBinding,
  LocalExtensionRecord,
  NavSection,
  ProjectRecord,
  RecentFileEntry,
  SmartCodeUser,
} from './types/smartcode';

const SECTION_LABELS: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  projects: 'My Projects',
  assistant: 'AI Coding Assistant',
  multi_agent: 'Multi-Agent Studio',
  dev_intelligence: 'Dev Intelligence',
  ai_workbench: 'AI Workbench',
  workspace: 'VS Code Workspace',
  sessions: 'AI Sessions',
  memory: 'Project Memory',
  github: 'GitHub',
  tasks: 'Task Manager',
  terminal: 'Terminal',
  backups: 'Backups',
  setup: 'Setup Wizard',
  settings: 'Settings',
};

const DEFAULT_LAYOUT: IdeLayoutPreferences = {
  sidebarWidth: 256,
  explorerWidth: 280,
  bottomPanelHeight: 240,
  rightPanelWidth: 320,
  showSidebar: true,
  showExplorer: true,
  showBottomPanel: false,
  bottomPanelTab: 'terminal',
  showRightPanel: false,
  rightPanelTab: 'outline',
  editorFocusMode: false,
  fullscreenWorkspace: false,
};

const RESERVED_BROWSER_COMBOS = new Set([
  'ctrl+w',
  'ctrl+t',
  'ctrl+r',
  'ctrl+n',
  'ctrl+q',
  'ctrl+tab',
]);

function normalizeKeyboardEventCombo(e: KeyboardEvent): string | null {
  const rawKey = e.key;
  if (!rawKey || rawKey === 'Control' || rawKey === 'Shift' || rawKey === 'Alt' || rawKey === 'Meta') {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  if (parts.length === 0) return null;

  let keyPart = rawKey.toLowerCase();
  if (e.code === 'Backquote' || rawKey === '`' || rawKey === '~') {
    keyPart = '`';
  } else if (keyPart === ' ') {
    keyPart = 'space';
  }
  parts.push(keyPart);
  return parts.join('+');
}

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [hasUsers, setHasUsers] = useState(false);
  const [user, setUser] = useState<SmartCodeUser | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedFilesForAi, setSelectedFilesForAi] = useState<string[]>([]);

  // Phase 12 Global IDE State: Layout, Shortcuts, Command Palette, Quick Open
  const [layoutPrefs, setLayoutPrefs] = useState<IdeLayoutPreferences>(DEFAULT_LAYOUT);
  const [shortcuts, setShortcuts] = useState<KeyboardShortcutBinding[]>([]);
  const [extensions, setExtensions] = useState<LocalExtensionRecord[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'commands' | 'quick_open'>('commands');
  const [quickOpenFiles, setQuickOpenFiles] = useState<Array<{ path: string; name: string }>>([]);
  const [workspaceCmd, setWorkspaceCmd] = useState<WorkspaceExternalCommand | null>(null);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);
  const layoutSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const res = await apiRequest<{
          hasUsers: boolean;
          authenticated: boolean;
          user: SmartCodeUser | null;
        }>('/api/auth/bootstrap');
        if (!cancelled) {
          setHasUsers(res.hasUsers);
          if (res.authenticated && res.user) {
            setUser(res.user);
          }
        }
      } catch {
        // leave unauthenticated
      } finally {
        if (!cancelled) setBootLoading(false);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadProjectsAndDashboard = useCallback(
    async (preferredProjectId?: string) => {
      if (!user) return;
      setDashboardLoading(true);
      try {
        const projRes = await apiRequest<{ projects: ProjectRecord[] }>('/api/projects');
        setProjects(projRes.projects);
        const chosenId =
          preferredProjectId ||
          (activeProjectId && projRes.projects.some((p) => p.id === activeProjectId)
            ? activeProjectId
            : projRes.projects[0]?.id || null);
        setActiveProjectId(chosenId);

        const dashUrl = chosenId
          ? `/api/dashboard?projectId=${encodeURIComponent(chosenId)}`
          : '/api/dashboard';
        const dashRes = await apiRequest<DashboardSummary>(dashUrl);
        setDashboard(dashRes);
      } catch {
        // ignore transient refresh errors
      } finally {
        setDashboardLoading(false);
      }
    },
    [user, activeProjectId],
  );

  useEffect(() => {
    if (user) {
      void loadProjectsAndDashboard();
      void Promise.all([
        phase12Api.getLayoutPreferences().catch(() => null),
        phase12Api.getKeyboardShortcuts().catch(() => null),
        phase12Api.listExtensions().catch(() => null),
      ]).then(([prefRes, scRes, extRes]) => {
        if (prefRes?.preferences) setLayoutPrefs(prefRes.preferences);
        if (scRes?.shortcuts) setShortcuts(scRes.shortcuts);
        if (extRes?.extensions) setExtensions(extRes.extensions);
      });
    }
  }, [user, loadProjectsAndDashboard]);

  // Keep quick-open file catalog populated even before opening WorkspaceView
  useEffect(() => {
    if (!user || !activeProjectId) {
      setQuickOpenFiles([]);
      return;
    }
    let cancelled = false;
    void apiRequest<{ files: RecentFileEntry[] }>(
      `/api/projects/${encodeURIComponent(activeProjectId)}/files/find?q=`,
    )
      .then((res) => {
        if (!cancelled) {
          setQuickOpenFiles(
            res.files.map((f) => ({
              path: f.path,
              name: f.path.split('/').pop() || f.path,
            })),
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, activeProjectId]);

  const handleUpdateLayoutPrefs = useCallback((patch: Partial<IdeLayoutPreferences>) => {
    setLayoutPrefs((prev) => ({ ...prev, ...patch }));
    if (layoutSaveTimerRef.current) window.clearTimeout(layoutSaveTimerRef.current);
    layoutSaveTimerRef.current = window.setTimeout(() => {
      void phase12Api
        .saveLayoutPreferences(patch)
        .then((res) => setLayoutPrefs(res.preferences))
        .catch(() => {});
    }, 150);
  }, []);

  const handleResetLayoutPrefs = useCallback(() => {
    if (layoutSaveTimerRef.current) window.clearTimeout(layoutSaveTimerRef.current);
    void phase12Api
      .resetLayoutPreferences()
      .then((res) => setLayoutPrefs(res.preferences))
      .catch(() => setLayoutPrefs(DEFAULT_LAYOUT));
  }, []);

  const dispatchWorkspaceCommand = useCallback(
    (cmd: Omit<WorkspaceExternalCommand, 'nonce'>) => {
      setActiveSection('workspace');
      setWorkspaceCmd({ ...cmd, nonce: Date.now() + Math.random() });
    },
    [],
  );

  const handleSelectProject = (projectId: string) => {
    setActiveProjectId(projectId);
    setSelectedFilesForAi([]);
    void loadProjectsAndDashboard(projectId);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setDashboard(null);
    setHasUsers(true);
  };

  const commandActions = useMemo<PaletteActionItem[]>(() => {
    const base: PaletteActionItem[] = [
      {
        id: 'quick_open',
        label: 'Quick Open File in Workspace',
        category: 'Navigation',
        run: () => {
          setPaletteMode('quick_open');
          setPaletteOpen(true);
        },
      },
      {
        id: 'workspace_search',
        label: 'Search & Replace Across Project',
        category: 'Search',
        run: () => dispatchWorkspaceCommand({ type: 'workspace_search' }),
      },
      {
        id: 'save_file',
        label: 'Save Active File',
        category: 'Editor',
        run: () => dispatchWorkspaceCommand({ type: 'save' }),
      },
      {
        id: 'save_all',
        label: 'Save All Dirty Files',
        category: 'Editor',
        run: () => dispatchWorkspaceCommand({ type: 'save_all' }),
      },
      {
        id: 'file_find',
        label: 'Find in Current File',
        category: 'Editor',
        run: () => dispatchWorkspaceCommand({ type: 'find' }),
      },
      {
        id: 'file_replace',
        label: 'Find & Replace in Current File',
        category: 'Editor',
        run: () => dispatchWorkspaceCommand({ type: 'replace' }),
      },
      {
        id: 'go_to_line',
        label: 'Go to Line in Active Editor',
        category: 'Navigation',
        run: () => dispatchWorkspaceCommand({ type: 'goto_line' }),
      },
      {
        id: 'toggle_terminal',
        label: 'Toggle Integrated Terminal Panel',
        category: 'Layout',
        run: () => dispatchWorkspaceCommand({ type: 'toggle_terminal' }),
      },
      {
        id: 'open_diagnostics',
        label: 'Open Workspace Problems & Diagnostics',
        category: 'Diagnostics',
        run: () => dispatchWorkspaceCommand({ type: 'diagnostics' }),
      },
      {
        id: 'toggle_sidebar',
        label: 'Toggle Primary Sidebar',
        category: 'Layout',
        run: () => handleUpdateLayoutPrefs({ showSidebar: !layoutPrefs.showSidebar }),
      },
      {
        id: 'toggle_explorer',
        label: 'Toggle IDE Explorer Pane',
        category: 'Layout',
        run: () => {
          setActiveSection('workspace');
          handleUpdateLayoutPrefs({ showExplorer: !layoutPrefs.showExplorer, editorFocusMode: false });
        },
      },
      {
        id: 'toggle_right_panel',
        label: 'Toggle IDE Right Inspector (Nav / Search / Git / Health)',
        category: 'Layout',
        run: () => {
          setActiveSection('workspace');
          handleUpdateLayoutPrefs({ showRightPanel: !layoutPrefs.showRightPanel, editorFocusMode: false });
        },
      },
      {
        id: 'toggle_focus_mode',
        label: 'Toggle Editor Focus Mode',
        category: 'Layout',
        run: () => {
          setActiveSection('workspace');
          handleUpdateLayoutPrefs({ editorFocusMode: !layoutPrefs.editorFocusMode });
        },
      },
      {
        id: 'toggle_fullscreen_workspace',
        label: 'Toggle Fullscreen Workspace Layout',
        category: 'Layout',
        run: () => {
          setActiveSection('workspace');
          handleUpdateLayoutPrefs({ fullscreenWorkspace: !layoutPrefs.fullscreenWorkspace });
        },
      },
      {
        id: 'reset_ide_layout',
        label: 'Restore Default IDE Layout',
        category: 'Layout',
        run: () => handleResetLayoutPrefs(),
      },
      {
        id: 'nav_dashboard',
        label: 'Go to Dashboard',
        category: 'View',
        run: () => setActiveSection('dashboard'),
      },
      {
        id: 'nav_projects',
        label: 'Go to My Projects & Templates',
        category: 'View',
        run: () => setActiveSection('projects'),
      },
      {
        id: 'nav_workspace',
        label: 'Go to VS Code IDE Workspace',
        category: 'View',
        run: () => setActiveSection('workspace'),
      },
      {
        id: 'nav_github',
        label: 'Go to Git & GitHub Source Control',
        category: 'View',
        run: () => setActiveSection('github'),
      },
      {
        id: 'nav_terminal',
        label: 'Go to Dedicated Terminal View',
        category: 'View',
        run: () => setActiveSection('terminal'),
      },
      {
        id: 'nav_dev_intelligence',
        label: 'Go to Dev Intelligence',
        category: 'View',
        run: () => setActiveSection('dev_intelligence'),
      },
      {
        id: 'nav_multi_agent',
        label: 'Go to Multi-Agent Studio',
        category: 'View',
        run: () => setActiveSection('multi_agent'),
      },
      {
        id: 'nav_settings',
        label: 'Go to Settings, Shortcuts & Extensions',
        category: 'View',
        run: () => setActiveSection('settings'),
      },
    ];

    for (const ext of extensions) {
      if (!ext.enabled || !ext.manifest.contributes?.commands) continue;
      for (const cmd of ext.manifest.contributes.commands) {
        base.push({
          id: `ext:${ext.id}:${cmd.id}`,
          label: `${ext.name}: ${cmd.title}`,
          category: 'Extension',
          shortcut: cmd.shortcut,
          run: () => {
            setGlobalNotice(
              `Declarative command "${cmd.title}" from "${ext.name}" invoked (zero arbitrary code executed).`,
            );
            window.setTimeout(() => setGlobalNotice(null), 4000);
          },
        });
      }
    }

    return base;
  }, [
    dispatchWorkspaceCommand,
    extensions,
    handleResetLayoutPrefs,
    handleUpdateLayoutPrefs,
    layoutPrefs.editorFocusMode,
    layoutPrefs.fullscreenWorkspace,
    layoutPrefs.showExplorer,
    layoutPrefs.showRightPanel,
    layoutPrefs.showSidebar,
  ]);

  // Global customizable keyboard shortcuts dispatcher
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const combo = normalizeKeyboardEventCombo(e);
      if (!combo || RESERVED_BROWSER_COMBOS.has(combo)) return;

      const target = e.target as HTMLElement | null;
      const inFormInput =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT');

      const matched = shortcuts.find((s) => s.keys.toLowerCase() === combo);
      if (!matched) {
        // Fallback default for Ctrl+Shift+P / Ctrl+P before shortcuts finish loading
        if (combo === 'ctrl+shift+p') {
          e.preventDefault();
          setPaletteMode('commands');
          setPaletteOpen(true);
        } else if (combo === 'ctrl+p') {
          e.preventDefault();
          setPaletteMode('quick_open');
          setPaletteOpen(true);
        }
        return;
      }

      if (inFormInput && (matched.commandId === 'file_find' || matched.commandId === 'file_replace')) {
        return;
      }

      switch (matched.commandId) {
        case 'command_palette':
          e.preventDefault();
          setPaletteMode('commands');
          setPaletteOpen(true);
          break;
        case 'quick_open':
          e.preventDefault();
          setPaletteMode('quick_open');
          setPaletteOpen(true);
          break;
        case 'workspace_search':
          e.preventDefault();
          dispatchWorkspaceCommand({ type: 'workspace_search' });
          break;
        case 'file_find':
          if (activeSection === 'workspace') {
            e.preventDefault();
            dispatchWorkspaceCommand({ type: 'find' });
          }
          break;
        case 'file_replace':
          if (activeSection === 'workspace') {
            e.preventDefault();
            dispatchWorkspaceCommand({ type: 'replace' });
          }
          break;
        case 'save_file':
          if (activeSection === 'workspace') {
            e.preventDefault();
            dispatchWorkspaceCommand({ type: 'save' });
          }
          break;
        case 'save_all':
          if (activeSection === 'workspace') {
            e.preventDefault();
            dispatchWorkspaceCommand({ type: 'save_all' });
          }
          break;
        case 'toggle_terminal':
          e.preventDefault();
          dispatchWorkspaceCommand({ type: 'toggle_terminal' });
          break;
        case 'toggle_sidebar':
          e.preventDefault();
          handleUpdateLayoutPrefs({ showSidebar: !layoutPrefs.showSidebar });
          break;
        case 'go_to_line':
          if (activeSection === 'workspace') {
            e.preventDefault();
            dispatchWorkspaceCommand({ type: 'goto_line' });
          }
          break;
        case 'toggle_focus_mode':
          e.preventDefault();
          setActiveSection('workspace');
          handleUpdateLayoutPrefs({ editorFocusMode: !layoutPrefs.editorFocusMode });
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    user,
    shortcuts,
    activeSection,
    dispatchWorkspaceCommand,
    handleUpdateLayoutPrefs,
    layoutPrefs.showSidebar,
    layoutPrefs.editorFocusMode,
  ]);

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-slate-400 flex items-center justify-center text-sm">
        Initializing SmartCode desktop runtime...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        hasUsers={hasUsers}
        onAuthenticated={(loggedInUser, token) => {
          setAuthToken(token);
          setUser(loggedInUser);
          setHasUsers(true);
        }}
      />
    );
  }

  const activeProject =
    projects.find((p) => p.id === activeProjectId) || dashboard?.activeProject || null;

  const hideDesktopSidebar =
    !layoutPrefs.showSidebar ||
    layoutPrefs.editorFocusMode ||
    (activeSection === 'workspace' && layoutPrefs.fullscreenWorkspace);

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#0B0F17] text-[#E6EDF7] flex">
      {!hideDesktopSidebar ? (
        <Sidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          projects={projects}
          activeProjectId={activeProject?.id || null}
          onSelectProject={handleSelectProject}
          pendingApprovalsCount={dashboard?.pendingApprovalsCount || 0}
          user={user}
          onLogout={() => void handleLogout()}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />
      ) : (
        mobileMenuOpen && (
          <Sidebar
            activeSection={activeSection}
            onSelectSection={setActiveSection}
            projects={projects}
            activeProjectId={activeProject?.id || null}
            onSelectProject={handleSelectProject}
            pendingApprovalsCount={dashboard?.pendingApprovalsCount || 0}
            user={user}
            onLogout={() => void handleLogout()}
            mobileOpen={mobileMenuOpen}
            onCloseMobile={() => setMobileMenuOpen(false)}
          />
        )
      )}

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Clean Contextual Top Header */}
        <header className="h-14 px-3 sm:px-4 lg:px-6 border-b border-slate-800/80 bg-[#0E1420] flex items-center justify-between gap-2 sm:gap-4 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 overflow-hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-400 hover:text-white rounded-lg shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 sm:gap-2 text-xs text-slate-400 min-w-0 overflow-hidden"
            >
              <span className="hidden sm:inline font-semibold text-white whitespace-nowrap shrink-0">
                SmartCode
              </span>
              <span aria-hidden="true" className="hidden sm:inline shrink-0">/</span>
              <span className="hidden md:inline truncate max-w-[180px] lg:max-w-[260px]">
                {activeProject?.name || 'No Project'}
              </span>
              <span aria-hidden="true" className="hidden md:inline shrink-0">/</span>
              <span className="text-slate-200 font-medium truncate">
                {SECTION_LABELS[activeSection]}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPaletteMode('quick_open');
                setPaletteOpen(true);
              }}
              title="Quick Open File (Ctrl+P)"
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white bg-[#111827] hover:bg-slate-800 border border-slate-700/80 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden xl:inline">Files</span>
              <kbd className="text-[10px] font-mono text-slate-500">Ctrl+P</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setPaletteMode('commands');
                setPaletteOpen(true);
              }}
              title="Open Command Palette (Ctrl+Shift+P)"
              className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white bg-[#111827] hover:bg-slate-800 border border-slate-700/80 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Command className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden md:inline">Commands</span>
            </button>
            {dashboard?.executionPolicy && (
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className={`px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  dashboard.executionPolicy.executionMode === 'local'
                    ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300 hover:bg-emerald-950/50'
                    : 'bg-amber-950/30 border-amber-800/60 text-amber-300 hover:bg-amber-950/50'
                }`}
              >
                {dashboard.executionPolicy.executionMode === 'local'
                  ? 'Local Mode'
                  : 'Cloud AI Mode'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveSection('projects')}
              className="px-2.5 sm:px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">New Project</span>
              <span className="sm:hidden">New</span>
            </button>
          </div>
        </header>

        {globalNotice && (
          <div className="px-4 py-2 text-xs text-sky-200 bg-sky-950/50 border-b border-sky-800/60 flex items-center justify-between gap-2 shrink-0">
            <span>{globalNotice}</span>
            <button
              type="button"
              onClick={() => setGlobalNotice(null)}
              className="text-sky-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Main Scrollable Viewport */}
        <main className={`flex-1 overflow-y-auto ${activeSection === 'workspace' ? 'p-3 lg:p-4' : 'p-4 lg:p-6'}`}>
          <div className={activeSection === 'workspace' ? 'max-w-none' : 'max-w-[1400px] mx-auto'}>
            <AnimatePresence mode="wait">
              <motion.div
                key={`${activeSection}-${activeProject?.id || 'none'}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeSection === 'dashboard' && (
                  <DashboardView
                    summary={dashboard}
                    loading={dashboardLoading}
                    onNavigate={setActiveSection}
                    onSelectProject={handleSelectProject}
                    onOpenWorkspaceFile={(filePath) =>
                      dispatchWorkspaceCommand({ type: 'open_file', path: filePath })
                    }
                  />
                )}
                {activeSection === 'projects' && (
                  <ProjectsView
                    projects={projects}
                    activeProjectId={activeProject?.id || null}
                    onSelectProject={handleSelectProject}
                    onProjectsChanged={(id) => void loadProjectsAndDashboard(id)}
                    onNavigate={setActiveSection}
                  />
                )}
                {activeSection === 'assistant' && (
                  <AssistantView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                    selectedFilesFromWorkspace={selectedFilesForAi}
                    onClearSelectedFiles={() => setSelectedFilesForAi([])}
                    onOpenWorkbench={() => setActiveSection('ai_workbench')}
                  />
                )}
                {activeSection === 'multi_agent' && (
                  <MultiAgentWorkbenchView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                    onNavigate={setActiveSection}
                  />
                )}
                {activeSection === 'dev_intelligence' && (
                  <DevIntelligenceView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'ai_workbench' && (
                  <AiWorkbenchView
                    project={activeProject}
                    executionMode={dashboard?.executionPolicy.executionMode || 'local'}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'workspace' && (
                  <WorkspaceView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                    onSendFilesToAssistant={(files) => {
                      setSelectedFilesForAi(files);
                      setActiveSection('assistant');
                    }}
                    layoutPrefs={layoutPrefs}
                    onUpdateLayoutPrefs={handleUpdateLayoutPrefs}
                    onResetLayoutPrefs={handleResetLayoutPrefs}
                    externalCommandTrigger={workspaceCmd}
                    onFileCatalogChange={setQuickOpenFiles}
                  />
                )}
                {activeSection === 'sessions' && (
                  <SessionsView
                    project={activeProject}
                    onNavigate={setActiveSection}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'memory' && <MemoryView project={activeProject} />}
                {activeSection === 'github' && (
                  <GitHubView
                    project={activeProject}
                    onProjectCloned={(newId) => {
                      void loadProjectsAndDashboard(newId);
                      setActiveSection('workspace');
                    }}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'tasks' && (
                  <TasksView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                    onOpenWorkbench={() => setActiveSection('ai_workbench')}
                  />
                )}
                {activeSection === 'terminal' && (
                  <TerminalView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                    onOpenWorkbench={() => setActiveSection('ai_workbench')}
                  />
                )}
                {activeSection === 'backups' && (
                  <BackupsView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'setup' && (
                  <SetupWizardView
                    onNavigate={setActiveSection}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
                  />
                )}
                {activeSection === 'settings' && (
                  <SettingsView
                    user={user}
                    onNavigate={setActiveSection}
                    onPolicyChanged={() => {
                      void loadProjectsAndDashboard();
                      void phase12Api
                        .listExtensions()
                        .then((r) => setExtensions(r.extensions))
                        .catch(() => {});
                    }}
                    onShortcutsUpdated={setShortcuts}
                    onLogout={() => void handleLogout()}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>

      <CommandPaletteModal
        open={paletteOpen}
        mode={paletteMode}
        actions={commandActions}
        quickOpenFiles={quickOpenFiles}
        shortcuts={shortcuts}
        onClose={() => setPaletteOpen(false)}
        onChangeMode={setPaletteMode}
        onOpenFile={(filePath) => dispatchWorkspaceCommand({ type: 'open_file', path: filePath })}
      />
    </div>
  );
}
