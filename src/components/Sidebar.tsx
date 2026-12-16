import {
  LayoutDashboard,
  FolderKanban,
  Bot,
  Code2,
  MessagesSquare,
  BrainCircuit,
  GitBranch,
  ListChecks,
  TerminalSquare,
  History,
  Wrench,
  Settings,
  LogOut,
  X,
  Sparkles,
  Network,
  Activity,
} from 'lucide-react';
import type { NavSection, ProjectRecord, SmartCodeUser } from '../types/smartcode';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  pendingApprovalsCount: number;
  user: SmartCodeUser;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'projects', label: 'My Projects', icon: FolderKanban },
  { id: 'assistant', label: 'AI Coding Assistant', icon: Bot },
  { id: 'multi_agent', label: 'Multi-Agent Studio', icon: Network },
  { id: 'dev_intelligence', label: 'Dev Intelligence', icon: Activity },
  { id: 'ai_workbench', label: 'AI Workbench', icon: Sparkles },
  { id: 'workspace', label: 'VS Code Workspace', icon: Code2 },
  { id: 'sessions', label: 'AI Sessions', icon: MessagesSquare },
  { id: 'memory', label: 'Project Memory', icon: BrainCircuit },
  { id: 'github', label: 'GitHub', icon: GitBranch },
  { id: 'tasks', label: 'Task Manager', icon: ListChecks },
  { id: 'terminal', label: 'Terminal', icon: TerminalSquare },
  { id: 'backups', label: 'Backups', icon: History },
  { id: 'setup', label: 'Setup Wizard', icon: Wrench },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  projects,
  activeProjectId,
  onSelectProject,
  pendingApprovalsCount,
  user,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const content = (
    <aside
      aria-label="Primary Navigation"
      className="w-64 h-full bg-[#0E1420] border-r border-slate-800/80 flex flex-col shrink-0"
    >
      {/* Brand Header */}
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-800/80 shrink-0">
        <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
          SmartCode
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Active Project Switcher */}
      <div className="p-3 border-b border-slate-800/80">
        <label
          htmlFor="sidebar-project-select"
          className="block text-[11px] font-medium text-slate-400 mb-1.5"
        >
          Active Workspace
        </label>
        <select
          id="sidebar-project-select"
          value={activeProjectId || ''}
          onChange={(e) => onSelectProject(e.target.value)}
          className="w-full px-2.5 py-2 text-xs font-medium bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* Main 11-item navigation */}
      <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const showApprovalCount =
            (item.id === 'assistant' || item.id === 'terminal') && pendingApprovalsCount > 0;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 text-[13px] font-medium rounded-lg transition-colors text-left whitespace-nowrap ${
                isActive
                  ? 'bg-[#1B2538] text-white'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#3B82F6]' : 'text-slate-500'}`} />
                <span className="truncate">{item.label}</span>
              </span>
              {showApprovalCount && (
                <span className="text-[11px] font-mono tabular-nums text-amber-400 shrink-0">
                  {pendingApprovalsCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Account Footer */}
      <div className="p-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-200 truncate">{user.name}</div>
          <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          aria-label="Sign out of SmartCode"
          title="Sign Out"
          className="p-2 text-slate-400 hover:text-white hover:bg-slate-800/60 rounded-lg transition-colors shrink-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <div className="hidden lg:block h-full">{content}</div>

      {/* Mobile slide-over sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
