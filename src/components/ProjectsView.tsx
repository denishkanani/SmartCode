import { useEffect, useState, type FormEvent } from 'react';
import {
  FolderPlus,
  FolderOpen,
  Layers,
  Eye,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { apiRequest, formatRelativeTime, phase12Api } from '../lib/api';
import type {
  NavSection,
  ProjectRecord,
  ProjectTemplateDefinition,
  ProjectTemplateId,
  ProjectTemplatePreviewResponse,
} from '../types/smartcode';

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

  // Phase 12 Local Project Templates state
  const [templates, setTemplates] = useState<ProjectTemplateDefinition[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<ProjectTemplateId>('nodejs');
  const [tplProjectName, setTplProjectName] = useState('');
  const [tplDestSlug, setTplDestSlug] = useState('');
  const [tplDescription, setTplDescription] = useState('');
  const [tplPreview, setTplPreview] = useState<ProjectTemplatePreviewResponse | null>(null);
  const [tplPreviewFileIdx, setTplPreviewFileIdx] = useState(0);
  const [tplBusy, setTplBusy] = useState(false);
  const [tplNotice, setTplNotice] = useState<string | null>(null);
  const [tplError, setTplError] = useState<string | null>(null);

  useEffect(() => {
    void phase12Api
      .listTemplates()
      .then((res) => setTemplates(res.templates))
      .catch(() => {});
  }, []);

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

  const handlePreviewTemplate = async () => {
    if (!tplProjectName.trim()) {
      setTplError('Enter a project name to preview the template output.');
      return;
    }
    setTplBusy(true);
    setTplError(null);
    setTplNotice(null);
    try {
      const res = await phase12Api.previewTemplate({
        templateId: selectedTemplateId,
        projectName: tplProjectName.trim(),
        destinationDirName: tplDestSlug.trim() || undefined,
      });
      setTplPreview(res.preview);
      setTplPreviewFileIdx(0);
    } catch (err) {
      setTplError(err instanceof Error ? err.message : 'Template preview failed');
    } finally {
      setTplBusy(false);
    }
  };

  const handleCreateFromTemplate = async () => {
    if (!tplPreview || !tplPreview.canCreate) return;
    setTplBusy(true);
    setTplError(null);
    try {
      const res = await phase12Api.createFromTemplate({
        templateId: selectedTemplateId,
        projectName: tplProjectName.trim(),
        destinationDirName: tplDestSlug.trim() || undefined,
        description: tplDescription.trim() || undefined,
        confirmed: true,
      });
      setTplNotice(
        `Created "${res.project.name}" (${res.createdFiles.length} file(s) scaffolded locally).`,
      );
      setTplProjectName('');
      setTplDestSlug('');
      setTplDescription('');
      setTplPreview(null);
      onProjectsChanged(res.project.id);
      onSelectProject(res.project.id);
    } catch (err) {
      setTplError(err instanceof Error ? err.message : 'Template creation failed');
    } finally {
      setTplBusy(false);
    }
  };

  return (
    <div className="space-y-6">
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
                <div
                  key={proj.id}
                  className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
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
                Overview &amp; Goal
              </label>
              <textarea
                id="proj-desc"
                rows={2}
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
              <label
                htmlFor="proj-existing-path"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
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
              <div
                role="alert"
                className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
              >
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

      {/* Phase 12: Local Project Templates with Preview & Conflict Check */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Layers className="w-4 h-4 text-[#3B82F6]" />
              <h2>Scaffold from Local Project Template</h2>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Offline deterministic starter scaffolds without external AI APIs. Preview generated
              files and directory conflicts before creating.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">{templates.length} templates</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {templates.map((tpl) => {
            const selected = tpl.id === selectedTemplateId;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setSelectedTemplateId(tpl.id);
                  setTplPreview(null);
                }}
                className={`p-3.5 text-left rounded-xl border transition-colors space-y-1.5 ${
                  selected
                    ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                    : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-semibold">{tpl.name}</div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{tpl.description}</p>
                <div className="text-[10px] font-mono text-sky-400">
                  {tpl.files.length} files · {tpl.defaultCommand}
                </div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <input
            type="text"
            value={tplProjectName}
            onChange={(e) => setTplProjectName(e.target.value)}
            placeholder="New template project name..."
            className="px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
          />
          <input
            type="text"
            value={tplDestSlug}
            onChange={(e) => setTplDestSlug(e.target.value)}
            placeholder="Optional folder slug (auto if empty)"
            className="px-3 py-2 font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={tplDescription}
              onChange={(e) => setTplDescription(e.target.value)}
              placeholder="Optional description..."
              className="flex-1 px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500"
            />
            <button
              type="button"
              disabled={tplBusy}
              onClick={() => void handlePreviewTemplate()}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg flex items-center gap-1.5 shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
          </div>
        </div>

        {tplError && (
          <div className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {tplError}
          </div>
        )}
        {tplNotice && (
          <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{tplNotice}</span>
          </div>
        )}

        {tplPreview && (
          <div className="p-4 bg-[#0B0F17] border border-slate-700/80 rounded-xl space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-white">
                  Preview: {tplPreview.template.name} → {tplPreview.projectName}
                </div>
                <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                  Target path: {tplPreview.targetPath}
                </div>
              </div>
              <button
                type="button"
                disabled={tplBusy || !tplPreview.canCreate}
                onClick={() => void handleCreateFromTemplate()}
                className="px-4 py-2 bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 text-white font-medium rounded-lg"
              >
                {tplBusy ? 'Scaffolding...' : 'Confirm & Create Project'}
              </button>
            </div>

            {tplPreview.conflicts.length > 0 && (
              <div className="p-3 bg-rose-950/40 border border-rose-800/60 rounded-lg text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Destination Conflict Detected</div>
                  <p className="text-[11px]">{tplPreview.conflicts.join('; ')}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-4 space-y-1">
                {tplPreview.template.files.map((f, idx) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setTplPreviewFileIdx(idx)}
                    className={`w-full text-left px-2.5 py-1.5 rounded font-mono text-[11px] ${
                      tplPreviewFileIdx === idx
                        ? 'bg-[#2563EB]/25 text-white'
                        : 'text-slate-300 hover:bg-slate-800/60'
                    }`}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
              <div className="lg:col-span-8">
                <pre className="p-3 bg-[#111827] border border-slate-800 rounded-lg font-mono text-[11px] text-slate-200 max-h-56 overflow-auto whitespace-pre-wrap">
                  {tplPreview.template.files[tplPreviewFileIdx]?.content || ''}
                </pre>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
