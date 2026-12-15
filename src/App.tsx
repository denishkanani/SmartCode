import { useCallback, useEffect, useState } from 'react';
import { Menu, Plus } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiRequest, setAuthToken } from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { ProjectsView } from './components/ProjectsView';
import { AssistantView } from './components/AssistantView';
import { WorkspaceView } from './components/WorkspaceView';
import { SessionsView } from './components/SessionsView';
import { MemoryView } from './components/MemoryView';
import { GitHubView } from './components/GitHubView';
import { TasksView } from './components/TasksView';
import { TerminalView } from './components/TerminalView';
import { BackupsView } from './components/BackupsView';
import { SetupWizardView } from './components/SetupWizardView';
import { SettingsView } from './components/SettingsView';
import type {
  DashboardSummary,
  NavSection,
  ProjectRecord,
  SmartCodeUser,
} from './types/smartcode';

const SECTION_LABELS: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  projects: 'My Projects',
  assistant: 'AI Coding Assistant',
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
    }
  }, [user, loadProjectsAndDashboard]);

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

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#0B0F17] text-[#E6EDF7] flex">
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

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Clean Contextual Top Header */}
        <header className="h-14 px-4 lg:px-6 border-b border-slate-800/80 bg-[#0E1420] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-400 hover:text-white rounded-lg"
            >
              <Menu className="w-4 h-4" />
            </button>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-2 text-xs text-slate-400 min-w-0"
            >
              <span className="font-semibold text-white whitespace-nowrap shrink-0">SmartCode</span>
              <span aria-hidden="true">/</span>
              <span className="truncate max-w-[180px] sm:max-w-[260px]">
                {activeProject?.name || 'No Project'}
              </span>
              <span aria-hidden="true">/</span>
              <span className="text-slate-200 font-medium whitespace-nowrap shrink-0">
                {SECTION_LABELS[activeSection]}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {dashboard?.executionPolicy && (
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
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
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Project</span>
            </button>
          </div>
        </header>

        {/* Main Scrollable Viewport */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <div className="max-w-[1400px] mx-auto">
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
                  />
                )}
                {activeSection === 'terminal' && (
                  <TerminalView
                    project={activeProject}
                    onRefreshDashboard={() => void loadProjectsAndDashboard()}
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
                    onPolicyChanged={() => void loadProjectsAndDashboard()}
                    onLogout={() => void handleLogout()}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>
    </div>
  );
}
