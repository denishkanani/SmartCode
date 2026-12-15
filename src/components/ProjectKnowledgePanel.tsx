import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bug,
  CheckCircle2,
  FileCode2,
  FolderTree,
  GitBranch,
  Layers,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  TestTube2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { KnowledgeNodeRecord, KnowledgeQueryResult } from '../types/smartcode';

interface ProjectKnowledgePanelProps {
  projectId: string;
}

export function ProjectKnowledgePanel({ projectId }: ProjectKnowledgePanelProps) {
  const [knowledge, setKnowledge] = useState<KnowledgeQueryResult | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadKnowledge = useCallback(
    async (opts?: { nodeId?: string; q?: string }) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (opts?.nodeId) params.set('nodeId', opts.nodeId);
        if (opts?.q) params.set('q', opts.q);
        const res = await apiRequest<{ knowledge: KnowledgeQueryResult }>(
          `/api/projects/${projectId}/knowledge?${params.toString()}`,
        );
        setKnowledge(res.knowledge);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load project knowledge graph');
      } finally {
        setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    void loadKnowledge();
  }, [loadKnowledge]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await apiRequest<{ knowledge: KnowledgeQueryResult }>(
        `/api/projects/${projectId}/knowledge/sync`,
        { method: 'POST' },
      );
      setKnowledge(res.knowledge);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Knowledge graph sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    void loadKnowledge({ q: query.trim() || undefined });
  };

  const nodeLabelById = new Map<string, KnowledgeNodeRecord>();
  if (knowledge) {
    for (const n of knowledge.nodes) {
      nodeLabelById.set(n.id, n);
    }
  }

  const groups: Array<{
    key: keyof KnowledgeQueryResult['grouped'];
    label: string;
    icon: typeof FileCode2;
    tone: string;
  }> = [
    { key: 'features', label: 'Features & Requirements', icon: Sparkles, tone: 'text-[#60A5FA]' },
    { key: 'decisions', label: 'Architecture Decisions', icon: GitBranch, tone: 'text-emerald-400' },
    { key: 'modules', label: 'Modules', icon: FolderTree, tone: 'text-sky-400' },
    { key: 'files', label: 'Related Files', icon: FileCode2, tone: 'text-slate-300' },
    { key: 'tasks', label: 'Related Tasks', icon: CheckCircle2, tone: 'text-amber-400' },
    { key: 'conversations', label: 'Conversations', icon: MessageSquare, tone: 'text-indigo-400' },
    { key: 'bugs', label: 'Known & Resolved Bugs', icon: Bug, tone: 'text-rose-400' },
    { key: 'tests', label: 'Verification Tests', icon: TestTube2, tone: 'text-emerald-300' },
    { key: 'dependencies', label: 'Dependencies', icon: Package, tone: 'text-slate-400' },
  ];

  return (
    <div className="space-y-5">
      <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Local SQLite Project Knowledge Graph</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Click any node to traverse linked features, files, modules, tasks, conversations,
              decisions, bugs, and verification tests.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {knowledge?.focusNode && knowledge.focusNode.nodeType !== 'project' && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  void loadKnowledge();
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg"
              >
                Reset Focus
              </button>
            )}
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSync()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Sync Knowledge Graph'}</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <label htmlFor="knowledge-search" className="sr-only">
            Search project knowledge graph
          </label>
          <input
            id="knowledge-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by feature, file, module, decision, bug, or test (e.g., invoice or formatter)..."
            className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
          />
          <button
            type="submit"
            disabled={loading}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#1B2538] hover:bg-[#24324B] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Explore</span>
          </button>
        </form>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}

        {knowledge?.focusNode && (
          <div className="p-3.5 bg-[#0B0F17] border border-[#2563EB]/40 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                <span className="font-mono uppercase text-[11px] text-[#60A5FA]">
                  {knowledge.focusNode.nodeType}
                </span>
                <span className="font-semibold text-white truncate">{knowledge.focusNode.label}</span>
              </div>
              {knowledge.focusNode.summary && (
                <p className="text-slate-400 mt-1 line-clamp-2">{knowledge.focusNode.summary}</p>
              )}
            </div>
            <div className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
              {knowledge.nodes.length} nodes · {knowledge.edges.length} relationships
            </div>
          </div>
        )}
      </div>

      {knowledge && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {groups.map(({ key, label, icon: Icon, tone }) => {
              const items = knowledge.grouped[key];
              return (
                <section
                  key={key}
                  className="bg-[#111827] border border-slate-800/80 rounded-xl p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Icon className={`w-3.5 h-3.5 ${tone}`} />
                      <span>{label}</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {items.length}
                    </span>
                  </div>
                  {items.length === 0 ? (
                    <p className="text-xs text-slate-500">None linked in current view.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                      {items.map((node) => (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => void loadKnowledge({ nodeId: node.id })}
                          className={`w-full text-left p-2 rounded-lg border transition-colors ${
                            knowledge.focusNode?.id === node.id
                              ? 'bg-[#1B2538] border-[#3B82F6]/60'
                              : 'bg-[#0B0F17] border-slate-800/80 hover:border-slate-700'
                          }`}
                        >
                          <div className="text-xs font-medium text-slate-100 truncate">
                            {node.label}
                          </div>
                          {node.summary && (
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">
                              {node.summary}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {knowledge.edges.length > 0 && (
            <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-4 space-y-2.5">
              <h3 className="text-xs font-semibold text-white">
                Active Relationship Links ({knowledge.edges.length})
              </h3>
              <div className="divide-y divide-slate-800/70 max-h-52 overflow-y-auto text-xs font-mono">
                {knowledge.edges.slice(0, 35).map((edge) => {
                  const fromNode = nodeLabelById.get(edge.fromNodeId);
                  const toNode = nodeLabelById.get(edge.toNodeId);
                  if (!fromNode || !toNode) return null;
                  return (
                    <div key={edge.id} className="py-1.5 flex flex-wrap items-center gap-2 text-slate-300">
                      <span className="text-slate-100">{fromNode.label}</span>
                      <span className="text-[#60A5FA]">→ {edge.relation} →</span>
                      <span className="text-slate-200">{toNode.label}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
