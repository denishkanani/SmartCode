import { useState, type FormEvent } from 'react';
import { FolderPlus, FolderOpen } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import type { NavSection, ProjectRecord } from '../types/smartcode';

interface ProjectsViewProps {
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onProjectsChanged: (newProjectId?: string) => void;
  onNavigate: (section: NavSection) => void;
}

export function ProjectsView({
  projects,
  activeProjectId,
  onSelectProject,
  onProjectsChanged,
  onNavigate,
}: ProjectsViewProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [techStackInput, setTechStackInput] = useState('TypeScript, Node.js');
  const [architecture, setArchitecture] = useState('');
  const [existingPath, setExistingPath] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const techStack = techStackInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await apiRequest<{ project: ProjectRecord }>('/api/projects', {
        method: 'POST',
        body: {
          name: name.trim(),
          description: description.trim(),
          techStack,
          architecture: architecture.trim() || undefined,
          existingPath: existingPath.trim() || undefined,
        },
      });
      setName('');
      setDescription('');
      setArchitecture('');
      setExistingPath('');
      onProjectsChanged(res.project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create project');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Existing Local Workspaces */}
      <section className="xl:col-span-7 bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold text-white">Local Project Workspaces</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Source code stays strictly on disk; SmartCode SQLite memory and backups live in an
              isolated app-data directory.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {projects.length} total
          </span>
        </div>

        <div className="divide-y divide-slate-800/70">
          {projects.map((proj) => {
            const isActive = proj.id === activeProjectId;
            return (
              <div key={proj.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-white">{proj.name}</h2>
                    {isActive && (
                      <span className="text-xs text-emerald-400 font-medium">· Active</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">{proj.description}</p>
                  <div className="mt-2 text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                    <span className="font-mono text-slate-400 truncate max-w-md">
                      {proj.rootPath}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{proj.techStack.join(', ')}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Updated {formatRelativeTime(proj.updatedAt)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => onSelectProject(proj.id)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg transition-colors whitespace-nowrap"
                    >
                      Switch Active
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onSelectProject(proj.id);
                      onNavigate('workspace');
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Open</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Create New Project Workspace */}
      <section className="xl:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl p-6 h-fit">
        <div className="flex items-center gap-2">
          <FolderPlus className="w-4 h-4 text-[#3B82F6]" />
          <h2 className="text-sm font-semibold text-white">Create New Local Project</h2>
        </div>
        <p className="text-xs text-slate-400 mt-1">
          Scaffolds a clean local directory, initializes SQLite project memory, and captures an
          initial checkpoint.
        </p>

        <form onSubmit={handleCreateProject} className="mt-5 space-y-4">
          <div>
            <label htmlFor="proj-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              Project Name
            </label>
            <input
              id="proj-name"
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Inventory Sync Service"
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="proj-desc" className="block text-xs font-medium text-slate-300 mb-1.5">
              Overview & Goal
            </label>
            <textarea
              id="proj-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what this software project builds and its primary requirements."
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="proj-stack" className="block text-xs font-medium text-slate-300 mb-1.5">
              Technology Stack (comma-separated)
            </label>
            <input
              id="proj-stack"
              type="text"
              value={techStackInput}
              onChange={(e) => setTechStackInput(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="proj-existing-path" className="block text-xs font-medium text-slate-300 mb-1.5">
              Existing Local Folder Path (optional — leave blank to scaffold new)
            </label>
            <input
              id="proj-existing-path"
              type="text"
              value={existingPath}
              onChange={(e) => setExistingPath(e.target.value)}
              placeholder="e.g., C:\\Users\\dev\\Projects\\my-app"
              className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="proj-arch" className="block text-xs font-medium text-slate-300 mb-1.5">
              Initial Architecture Notes (optional)
            </label>
            <textarea
              id="proj-arch"
              rows={2}
              value={architecture}
              onChange={(e) => setArchitecture(e.target.value)}
              placeholder="e.g., Hexagonal modules with unit-tested domain services."
              className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          {error && (
            <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={creating}
            className="w-full py-2.5 px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
          >
            {creating ? 'Creating Workspace...' : 'Create Local Workspace'}
          </button>
        </form>
      </section>
    </div>
  );
}
