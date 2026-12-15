import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Edit3,
  History,
  Layers,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import { ProjectKnowledgePanel } from './ProjectKnowledgePanel';
import type {
  MemoryCategory,
  MemoryEntryRecord,
  MemoryProposalRecord,
  MemoryRetrievalMatch,
  MemoryVerificationStatus,
  MemoryVersionRecord,
  ProjectMemoryRecord,
  ProjectRecord,
} from '../types/smartcode';

interface MemoryViewProps {
  project: ProjectRecord | null;
}

type MemoryTab = 'structured' | 'proposals' | 'conflicts' | 'knowledge' | 'overview';

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  project_overview: 'Project Overview',
  project_objectives: 'Project Objectives',
  architecture_decisions: 'Architecture Decisions',
  technology_stack: 'Technology Stack',
  coding_conventions: 'Coding Conventions',
  important_files: 'Important Files & Modules',
  database_structure: 'Database Structure',
  api_structure: 'API Structure',
  dependencies: 'Dependencies',
  completed_features: 'Completed Features',
  pending_features: 'Pending Features',
  known_bugs: 'Known Bugs',
  resolved_bugs: 'Resolved Bugs',
  technical_limitations: 'Technical Limitations',
  user_requirements: 'User Requirements',
  implementation_decisions: 'Implementation Decisions',
  deployment_config: 'Deployment Config Refs',
  testing_verification: 'Testing & Verification',
};

const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as MemoryCategory[];

const STATUS_LABELS: Record<MemoryVerificationStatus, { label: string; tone: string }> = {
  verified_fact: { label: 'Verified Fact', tone: 'text-emerald-400' },
  user_requirement: { label: 'User Requirement', tone: 'text-[#60A5FA]' },
  ai_assumption: { label: 'AI Assumption', tone: 'text-amber-400' },
  pending_decision: { label: 'Pending Decision', tone: 'text-sky-300' },
  outdated: { label: 'Outdated', tone: 'text-rose-400' },
  superseded: { label: 'Superseded', tone: 'text-slate-500' },
};

export function MemoryView({ project }: MemoryViewProps) {
  const [activeTab, setActiveTab] = useState<MemoryTab>('structured');

  // Legacy Overview Memory state
  const [memory, setMemory] = useState<ProjectMemoryRecord | null>(null);
  const [overview, setOverview] = useState('');
  const [architecture, setArchitecture] = useState('');
  const [requirementsText, setRequirementsText] = useState('');
  const [lastWorkingState, setLastWorkingState] = useState('');
  const [saving, setSaving] = useState(false);

  // Structured Memory state
  const [entries, setEntries] = useState<MemoryEntryRecord[]>([]);
  const [totalEntries, setTotalEntries] = useState(0);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategory | 'all'>('all');
  const [selectedStatus, setSelectedStatus] = useState<MemoryVerificationStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [limit, setLimit] = useState(25);

  // Proposals & Conflicts state
  const [proposals, setProposals] = useState<MemoryProposalRecord[]>([]);
  const [conflictEntries, setConflictEntries] = useState<MemoryEntryRecord[]>([]);
  const [outdatedEntries, setOutdatedEntries] = useState<MemoryEntryRecord[]>([]);

  // Create / Edit structured memory form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingEntry, setEditingEntry] = useState<MemoryEntryRecord | null>(null);
  const [formCategory, setFormCategory] = useState<MemoryCategory>('architecture_decisions');
  const [formTitle, setFormTitle] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formImportance, setFormImportance] = useState(75);
  const [formStatus, setFormStatus] = useState<MemoryVerificationStatus>('user_requirement');
  const [formFiles, setFormFiles] = useState('');
  const [formChangeReason, setFormChangeReason] = useState('');

  // Version History Drawer state
  const [historyTarget, setHistoryTarget] = useState<MemoryEntryRecord | null>(null);
  const [versions, setVersions] = useState<MemoryVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  // Proposal inline edit state
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [proposalTitleDraft, setProposalTitleDraft] = useState('');
  const [proposalContentDraft, setProposalContentDraft] = useState('');
  const [proposalStatusDraft, setProposalStatusDraft] =
    useState<MemoryVerificationStatus>('verified_fact');

  // Retrieval Inspector state
  const [retrievalQuery, setRetrievalQuery] = useState('');
  const [retrievedContext, setRetrievedContext] = useState<{
    assembledPromptContext: string;
    estimatedTokens: number;
    matchedFiles: string[];
    structuredMemories?: MemoryRetrievalMatch[];
  } | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAllMemoryData = useCallback(async () => {
    if (!project) return;
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', '0');
      if (selectedCategory !== 'all') params.set('category', selectedCategory);
      if (selectedStatus !== 'all') params.set('verificationStatus', selectedStatus);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());

      const [legacyRes, entriesRes, propRes, confRes, outRes] = await Promise.all([
        apiRequest<{ memory: ProjectMemoryRecord }>(`/api/projects/${project.id}/memory`),
        apiRequest<{
          entries: MemoryEntryRecord[];
          total: number;
          categoryCounts: Record<string, number>;
        }>(`/api/projects/${project.id}/memory/entries?${params.toString()}`),
        apiRequest<{ proposals: MemoryProposalRecord[] }>(
          `/api/projects/${project.id}/memory/proposals?status=pending`,
        ),
        apiRequest<{ entries: MemoryEntryRecord[] }>(
          `/api/projects/${project.id}/memory/entries?conflictsOnly=1&limit=50`,
        ),
        apiRequest<{ entries: MemoryEntryRecord[] }>(
          `/api/projects/${project.id}/memory/entries?outdatedOnly=1&limit=50`,
        ),
      ]);

      setMemory(legacyRes.memory);
      setOverview(legacyRes.memory.overview);
      setArchitecture(legacyRes.memory.architecture);
      setRequirementsText(legacyRes.memory.requirements.join('\n'));
      setLastWorkingState(legacyRes.memory.lastWorkingState);

      setEntries(entriesRes.entries);
      setTotalEntries(entriesRes.total);
      setCategoryCounts(entriesRes.categoryCounts || {});
      setProposals(propRes.proposals || []);
      setConflictEntries(confRes.entries || []);
      setOutdatedEntries(outRes.entries || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load project memory');
    }
  }, [project, limit, selectedCategory, selectedStatus, searchQuery]);

  useEffect(() => {
    void loadAllMemoryData();
  }, [loadAllMemoryData]);

  const openCreateForm = () => {
    setEditingEntry(null);
    setFormCategory('architecture_decisions');
    setFormTitle('');
    setFormContent('');
    setFormImportance(75);
    setFormStatus('user_requirement');
    setFormFiles('');
    setFormChangeReason('Added by developer');
    setShowCreateForm(true);
  };

  const openEditForm = (entry: MemoryEntryRecord) => {
    setEditingEntry(entry);
    setFormCategory(entry.category);
    setFormTitle(entry.title);
    setFormContent(entry.content);
    setFormImportance(entry.importanceScore);
    setFormStatus(entry.verificationStatus);
    setFormFiles(entry.relatedFiles.join(', '));
    setFormChangeReason('');
    setShowCreateForm(true);
  };

  const handleSaveEntry = async (e: FormEvent) => {
    e.preventDefault();
    if (!project || !formTitle.trim() || !formContent.trim()) return;
    setError(null);
    setNotice(null);
    const relatedFiles = formFiles
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      if (editingEntry) {
        await apiRequest(`/api/projects/${project.id}/memory/entries/${editingEntry.id}`, {
          method: 'PATCH',
          body: {
            category: formCategory,
            title: formTitle.trim(),
            content: formContent.trim(),
            importanceScore: formImportance,
            verificationStatus: formStatus,
            relatedFiles,
            changeReason: formChangeReason.trim() || 'Updated in Project Memory UI',
          },
        });
        setNotice(`Saved new version of "${formTitle.trim()}" with full version history.`);
      } else {
        await apiRequest(`/api/projects/${project.id}/memory/entries`, {
          method: 'POST',
          body: {
            category: formCategory,
            title: formTitle.trim(),
            content: formContent.trim(),
            importanceScore: formImportance,
            verificationStatus: formStatus,
            relatedFiles,
            changeReason: formChangeReason.trim() || 'Created in Project Memory UI',
          },
        });
        setNotice(`Added "${formTitle.trim()}" to SQLite structured project memory.`);
      }
      setShowCreateForm(false);
      setEditingEntry(null);
      await loadAllMemoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save structured memory');
    }
  };

  const handleOpenVersions = async (entry: MemoryEntryRecord) => {
    if (!project) return;
    setHistoryTarget(entry);
    setLoadingVersions(true);
    setError(null);
    try {
      const res = await apiRequest<{ versions: MemoryVersionRecord[] }>(
        `/api/projects/${project.id}/memory/entries/${entry.id}/versions`,
      );
      setVersions(res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load version history');
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleRestoreVersion = async (entryId: string, version: number) => {
    if (!project) return;
    setError(null);
    try {
      const res = await apiRequest<{ entry: MemoryEntryRecord }>(
        `/api/projects/${project.id}/memory/entries/${entryId}/restore`,
        { method: 'POST', body: { version, reason: `Restored v${version} from history inspector` } },
      );
      setHistoryTarget(res.entry);
      setNotice(`Restored "${res.entry.title}" to version ${version} (preserved as v${res.entry.version}).`);
      await loadAllMemoryData();
      await handleOpenVersions(res.entry);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore version');
    }
  };

  const handleDeleteEntry = async (entry: MemoryEntryRecord) => {
    if (!project) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/memory/entries/${entry.id}`, {
        method: 'DELETE',
      });
      if (historyTarget?.id === entry.id) setHistoryTarget(null);
      setNotice(`Deleted memory entry "${entry.title}".`);
      await loadAllMemoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete memory');
    }
  };

  const handleReviewProposal = async (
    proposal: MemoryProposalRecord,
    decision: 'approve' | 'reject',
    useEdits = false,
  ) => {
    if (!project) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${project.id}/memory/proposals/${proposal.id}/review`, {
        method: 'POST',
        body:
          decision === 'approve' && useEdits
            ? {
                decision: 'approve',
                editedTitle: proposalTitleDraft,
                editedContent: proposalContentDraft,
                editedVerificationStatus: proposalStatusDraft,
              }
            : { decision },
      });
      setEditingProposalId(null);
      setNotice(
        decision === 'approve'
          ? `Approved proposed memory "${useEdits ? proposalTitleDraft : proposal.title}".`
          : `Rejected proposed memory "${proposal.title}".`,
      );
      await loadAllMemoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proposal review failed');
    }
  };

  const handleSaveLegacyMemory = async (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const requirements = requirementsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const res = await apiRequest<{ memory: ProjectMemoryRecord }>(
        `/api/projects/${project.id}/memory`,
        {
          method: 'PUT',
          body: { overview, architecture, requirements, lastWorkingState },
        },
      );
      setMemory(res.memory);
      setNotice('Saved persistent SQLite project overview memory.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save project memory');
    } finally {
      setSaving(false);
    }
  };

  const handleRetrieveContext = async (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    setError(null);
    try {
      const res = await apiRequest<{
        context: {
          assembledPromptContext: string;
          estimatedTokens: number;
          matchedFiles: string[];
          structuredMemories?: MemoryRetrievalMatch[];
        };
      }>(`/api/projects/${project.id}/memory/retrieve`, {
        method: 'POST',
        body: { query: retrievalQuery },
      });
      setRetrievedContext(res.context);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Context retrieval failed');
    }
  };

  if (!project || !memory) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Loading SQLite project memory...
      </div>
    );
  }

  const issueCount = conflictEntries.length + outdatedEntries.length;

  return (
    <div className="space-y-6">
      {/* Top Memory Header & Navigation Tabs */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold text-white">
              Advanced Project Memory &amp; Knowledge Intelligence
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              100% local SQLite FTS5 memory in isolated SmartCode app data · Zero files written into
              your workspace · {totalEntries} structured record(s)
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateForm}
            className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Memory Record</span>
          </button>
        </div>

        <div role="tablist" aria-label="Project Memory Sections" className="flex flex-wrap gap-2 border-t border-slate-800/80 pt-3">
          {(
            [
              { id: 'structured', label: `Structured Memory (${totalEntries})`, icon: ShieldCheck },
              { id: 'proposals', label: `Pending Approvals (${proposals.length})`, icon: Sparkles },
              { id: 'conflicts', label: `Conflicts & Outdated (${issueCount})`, icon: AlertTriangle },
              { id: 'knowledge', label: 'Project Knowledge', icon: Layers },
              { id: 'overview', label: 'Overview & Retrieval', icon: Search },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              onClick={() => setActiveTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeTab === id
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-[#0B0F17] text-slate-300 hover:bg-[#1B2538] border border-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
            {notice}
          </div>
        )}
      </section>

      {/* Create / Edit Memory Modal Card */}
      {showCreateForm && (
        <form
          onSubmit={handleSaveEntry}
          className="bg-[#111827] border border-[#2563EB]/60 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white">
              {editingEntry
                ? `Edit Memory (creates v${editingEntry.version + 1} snapshot)`
                : 'New Structured Memory Record'}
            </h2>
            <button
              type="button"
              aria-label="Close memory form"
              onClick={() => {
                setShowCreateForm(false);
                setEditingEntry(null);
              }}
              className="p-1 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="mem-cat-select" className="block text-xs font-medium text-slate-300 mb-1">
                Category
              </label>
              <select
                id="mem-cat-select"
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value as MemoryCategory)}
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
              >
                {ALL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mem-status-select" className="block text-xs font-medium text-slate-300 mb-1">
                Verification Status
              </label>
              <select
                id="mem-status-select"
                value={formStatus}
                onChange={(e) => setFormStatus(e.target.value as MemoryVerificationStatus)}
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
              >
                {(Object.keys(STATUS_LABELS) as MemoryVerificationStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABELS[st].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="mem-imp-input" className="block text-xs font-medium text-slate-300 mb-1">
                Importance Score (1–100)
              </label>
              <input
                id="mem-imp-input"
                type="number"
                min={1}
                max={100}
                value={formImportance}
                onChange={(e) => setFormImportance(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="mem-title-input" className="block text-xs font-medium text-slate-300 mb-1">
              Title
            </label>
            <input
              id="mem-title-input"
              type="text"
              required
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="e.g., Store monetary amounts strictly in integer cents"
              className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="mem-content-input" className="block text-xs font-medium text-slate-300 mb-1">
              Content (secrets and private keys are automatically scrubbed)
            </label>
            <textarea
              id="mem-content-input"
              rows={3}
              required
              value={formContent}
              onChange={(e) => setFormContent(e.target.value)}
              placeholder="Document the verified fact, architecture rationale, coding convention, or known issue..."
              className="w-full p-3 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="mem-files-input" className="block text-xs font-medium text-slate-300 mb-1">
                Related Workspace Files (comma-separated)
              </label>
              <input
                id="mem-files-input"
                type="text"
                value={formFiles}
                onChange={(e) => setFormFiles(e.target.value)}
                placeholder="src/invoice.mjs, tests/invoice.test.mjs"
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="mem-reason-input" className="block text-xs font-medium text-slate-300 mb-1">
                Version Change Reason
              </label>
              <input
                id="mem-reason-input"
                type="text"
                value={formChangeReason}
                onChange={(e) => setFormChangeReason(e.target.value)}
                placeholder="Why is this memory being added or updated?"
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setEditingEntry(null);
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingEntry ? 'Save New Version' : 'Save Memory'}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 1: STRUCTURED MEMORY + VERSION HISTORY */}
      {activeTab === 'structured' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className={historyTarget ? 'xl:col-span-7 space-y-4' : 'xl:col-span-12 space-y-4'}>
            {/* Search & Filters */}
            <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-4 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <label htmlFor="structured-memory-search" className="sr-only">
                  Search structured project memory
                </label>
                <input
                  id="structured-memory-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="FTS5 search across titles, content, and related files..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>

              <label htmlFor="filter-mem-category" className="sr-only">
                Filter by category
              </label>
              <select
                id="filter-mem-category"
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value as MemoryCategory | 'all')}
                className="px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
              >
                <option value="all">All 18 Categories ({totalEntries})</option>
                {ALL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]} ({categoryCounts[cat] || 0})
                  </option>
                ))}
              </select>

              <label htmlFor="filter-mem-status" className="sr-only">
                Filter by verification status
              </label>
              <select
                id="filter-mem-status"
                value={selectedStatus}
                onChange={(e) =>
                  setSelectedStatus(e.target.value as MemoryVerificationStatus | 'all')
                }
                className="px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
              >
                <option value="all">All Verification States</option>
                {(Object.keys(STATUS_LABELS) as MemoryVerificationStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {STATUS_LABELS[st].label}
                  </option>
                ))}
              </select>
            </div>

            {/* Structured Memory List */}
            <div className="bg-[#111827] border border-slate-800/80 rounded-xl divide-y divide-slate-800/70">
              {entries.length === 0 ? (
                <div className="p-6 text-xs text-slate-400">
                  No structured memories matched the current filter. Click &ldquo;Add Memory
                  Record&rdquo; or run an AI coding turn to generate proposals.
                </div>
              ) : (
                entries.map((entry) => {
                  const statusMeta = STATUS_LABELS[entry.verificationStatus];
                  return (
                    <article key={entry.id} className="p-4 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                            <span className="text-[#60A5FA]">
                              {CATEGORY_LABELS[entry.category]}
                            </span>
                            <span className={statusMeta.tone}>· {statusMeta.label}</span>
                            <span className="text-slate-400 tabular-nums">
                              · imp {entry.importanceScore}
                            </span>
                            <span className="text-slate-500 tabular-nums">· v{entry.version}</span>
                            {entry.conflictWithIds.length > 0 && (
                              <span className="text-amber-400 font-semibold">
                                · Conflict ({entry.conflictWithIds.length})
                              </span>
                            )}
                          </div>
                          <h3 className="text-sm font-semibold text-white">{entry.title}</h3>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleOpenVersions(entry)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-[#0B0F17] hover:bg-[#1B2538] border border-slate-800 rounded-md flex items-center gap-1"
                          >
                            <History className="w-3 h-3" />
                            <span>History</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit memory ${entry.title}`}
                            onClick={() => openEditForm(entry)}
                            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete memory ${entry.title}`}
                            onClick={() => void handleDeleteEntry(entry)}
                            className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-md"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                        {entry.content}
                      </p>

                      {entry.outdatedReason && (
                        <div className="p-2 text-[11px] text-amber-200 bg-amber-950/30 border border-amber-800/50 rounded-lg">
                          File/Version Notice: {entry.outdatedReason}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono">
                        <div className="truncate">
                          Source: {entry.sourceReference}
                          {entry.relatedFiles.length > 0 &&
                            ` · Files: ${entry.relatedFiles.join(', ')}`}
                        </div>
                        <span className="tabular-nums">
                          Updated {formatRelativeTime(entry.updatedAt)}
                        </span>
                      </div>
                    </article>
                  );
                })
              )}

              {entries.length < totalEntries && (
                <div className="p-3 text-center">
                  <button
                    type="button"
                    onClick={() => setLimit((prev) => prev + 25)}
                    className="text-xs font-medium text-[#60A5FA] hover:text-blue-300"
                  >
                    Load more memory records ({entries.length} / {totalEntries})
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Version History Side Panel */}
          {historyTarget && (
            <aside className="xl:col-span-5 bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4 h-fit">
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-white">Memory Version History</h2>
                  <p className="text-xs text-slate-400 truncate mt-0.5">{historyTarget.title}</p>
                </div>
                <button
                  type="button"
                  aria-label="Close version history"
                  onClick={() => setHistoryTarget(null)}
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {loadingVersions ? (
                <div className="text-xs text-slate-400">Loading version snapshots...</div>
              ) : versions.length === 0 ? (
                <div className="text-xs text-slate-400">No historical snapshots recorded yet.</div>
              ) : (
                <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
                  {versions.map((ver) => (
                    <div
                      key={ver.id}
                      className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="font-semibold text-[#60A5FA]">v{ver.version}</span>
                          <span className="text-slate-400">{ver.changedBy}</span>
                        </div>
                        {ver.version !== historyTarget.version && (
                          <button
                            type="button"
                            onClick={() => void handleRestoreVersion(historyTarget.id, ver.version)}
                            className="px-2 py-1 text-[11px] font-medium text-white bg-[#1B2538] hover:bg-[#2563EB] rounded flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restore v{ver.version}</span>
                          </button>
                        )}
                      </div>
                      <div className="text-xs font-medium text-white">{ver.title}</div>
                      <p className="text-xs text-slate-300 whitespace-pre-wrap">{ver.content}</p>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span>Reason: {ver.changeReason}</span>
                        <span className="font-mono tabular-nums flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatRelativeTime(ver.createdAt)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      {/* TAB 2: PENDING MEMORY APPROVALS */}
      {activeTab === 'proposals' && (
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl divide-y divide-slate-800/70">
          {proposals.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              No pending memory proposals right now. After AI coding turns complete, extracted
              requirements, architecture notes (labeled as AI Assumptions), and verified test
              outcomes appear here for your approval.
            </div>
          ) : (
            proposals.map((prop) => {
              const statusMeta = STATUS_LABELS[prop.verificationStatus];
              const isEditing = editingProposalId === prop.id;
              return (
                <div key={prop.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <span className="text-[#60A5FA]">{CATEGORY_LABELS[prop.category]}</span>
                        <span className={statusMeta.tone}>· {statusMeta.label}</span>
                        <span className="text-slate-400">· imp {prop.importanceScore}</span>
                        <span className="text-slate-500">· {prop.sourceReference}</span>
                      </div>
                      {!isEditing && <h3 className="text-sm font-semibold text-white">{prop.title}</h3>}
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleReviewProposal(prop, 'approve')}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded-lg flex items-center gap-1"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProposalId(prop.id);
                            setProposalTitleDraft(prop.title);
                            setProposalContentDraft(prop.content);
                            setProposalStatusDraft(prop.verificationStatus);
                          }}
                          className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#1B2538] hover:bg-[#24324B] rounded-lg flex items-center gap-1"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReviewProposal(prop, 'reject')}
                          className="px-3 py-1.5 text-xs font-medium text-rose-200 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 rounded-lg flex items-center gap-1"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {prop.contradictionReason && (
                    <div className="p-2.5 text-xs text-amber-200 bg-amber-950/30 border border-amber-800/60 rounded-lg flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>Potential contradiction detected: {prop.contradictionReason}</span>
                    </div>
                  )}

                  {isEditing ? (
                    <div className="space-y-3 p-3.5 bg-[#0B0F17] border border-slate-700 rounded-lg">
                      <input
                        aria-label="Edit proposal title"
                        type="text"
                        value={proposalTitleDraft}
                        onChange={(e) => setProposalTitleDraft(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-white"
                      />
                      <textarea
                        aria-label="Edit proposal content"
                        rows={3}
                        value={proposalContentDraft}
                        onChange={(e) => setProposalContentDraft(e.target.value)}
                        className="w-full p-2.5 text-xs bg-[#111827] border border-slate-700 rounded text-white"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <select
                          aria-label="Edit proposal verification status"
                          value={proposalStatusDraft}
                          onChange={(e) =>
                            setProposalStatusDraft(e.target.value as MemoryVerificationStatus)
                          }
                          className="px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded text-white"
                        >
                          {(Object.keys(STATUS_LABELS) as MemoryVerificationStatus[]).map((st) => (
                            <option key={st} value={st}>
                              {STATUS_LABELS[st].label}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingProposalId(null)}
                            className="px-3 py-1.5 text-xs text-slate-300 bg-slate-800 rounded"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReviewProposal(prop, 'approve', true)}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-600 rounded"
                          >
                            Save &amp; Approve
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                      {prop.content}
                    </p>
                  )}

                  {prop.relatedFiles.length > 0 && (
                    <div className="text-[11px] font-mono text-slate-500">
                      Related files: {prop.relatedFiles.join(', ')}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {/* TAB 3: CONFLICTS & OUTDATED MEMORIES */}
      {activeTab === 'conflicts' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white">
              Conflicting Decisions &amp; Facts ({conflictEntries.length})
            </h2>
            {conflictEntries.length === 0 ? (
              <p className="text-xs text-slate-400">No conflicting memory entries detected.</p>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {conflictEntries.map((entry) => (
                  <div key={entry.id} className="py-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">{entry.title}</span>
                      <button
                        type="button"
                        onClick={() => openEditForm(entry)}
                        className="text-[11px] text-[#60A5FA] hover:text-blue-300"
                      >
                        Resolve / Edit
                      </button>
                    </div>
                    <p className="text-xs text-slate-400">{entry.content}</p>
                    <div className="text-[11px] font-mono text-amber-400">
                      Conflicts with: {entry.conflictWithIds.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white">
              Outdated or Superseded Memories ({outdatedEntries.length})
            </h2>
            {outdatedEntries.length === 0 ? (
              <p className="text-xs text-slate-400">
                No outdated or superseded memories. When accepted code changes modify referenced
                files, affected memories are flagged here automatically.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {outdatedEntries.map((entry) => (
                  <div key={entry.id} className="py-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">{entry.title}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('structured');
                            void handleOpenVersions(entry);
                          }}
                          className="text-[11px] text-[#60A5FA] hover:text-blue-300"
                        >
                          Versions
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditForm(entry)}
                          className="text-[11px] text-emerald-400 hover:text-emerald-300"
                        >
                          Re-verify
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-400">{entry.content}</p>
                    {entry.outdatedReason && (
                      <div className="text-[11px] text-amber-300">{entry.outdatedReason}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 4: PROJECT KNOWLEDGE GRAPH */}
      {activeTab === 'knowledge' && <ProjectKnowledgePanel projectId={project.id} />}

      {/* TAB 5: LEGACY CORE OVERVIEW & SELECTIVE RETRIEVAL INSPECTOR */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className="xl:col-span-7 space-y-6">
            <form
              onSubmit={handleSaveLegacyMemory}
              className="bg-[#111827] border border-slate-800/80 rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-white">Core Project Summary</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Last updated{' '}
                    <span className="font-mono tabular-nums">
                      {formatRelativeTime(memory.updatedAt)}
                    </span>
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Overview'}</span>
                </button>
              </div>

              <div>
                <label htmlFor="mem-overview" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Project Overview
                </label>
                <textarea
                  id="mem-overview"
                  rows={2}
                  value={overview}
                  onChange={(e) => setOverview(e.target.value)}
                  className="w-full p-3 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>

              <div>
                <label htmlFor="mem-arch" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Architecture &amp; Module Boundaries
                </label>
                <textarea
                  id="mem-arch"
                  rows={3}
                  value={architecture}
                  onChange={(e) => setArchitecture(e.target.value)}
                  className="w-full p-3 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>

              <div>
                <label htmlFor="mem-reqs" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Requirements (one per line)
                </label>
                <textarea
                  id="mem-reqs"
                  rows={4}
                  value={requirementsText}
                  onChange={(e) => setRequirementsText(e.target.value)}
                  className="w-full p-3 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>

              <div>
                <label htmlFor="mem-last-state" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Last Verified Working State
                </label>
                <input
                  id="mem-last-state"
                  type="text"
                  value={lastWorkingState}
                  onChange={(e) => setLastWorkingState(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>
            </form>
          </div>

          <div className="xl:col-span-5 space-y-6">
            <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">
                FTS5 Bounded Context Retrieval Inspector
              </h2>
              <p className="text-xs text-slate-400">
                Inspect exactly which ranked memories and workspace files SmartCode injects within
                the context budget for a task query.
              </p>
              <form onSubmit={handleRetrieveContext} className="flex items-center gap-2">
                <label htmlFor="context-query-input" className="sr-only">
                  Context retrieval query
                </label>
                <input
                  id="context-query-input"
                  type="text"
                  value={retrievalQuery}
                  onChange={(e) => setRetrievalQuery(e.target.value)}
                  placeholder="e.g., integer cents or formatter currency"
                  className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1 whitespace-nowrap"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Retrieve</span>
                </button>
              </form>

              {retrievedContext && (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                    Matched {retrievedContext.matchedFiles.length} files ·{' '}
                    {retrievedContext.structuredMemories?.length ?? 0} ranked memories · ~
                    {retrievedContext.estimatedTokens} tokens
                  </div>
                  <pre className="p-3 text-[11px] font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-300 whitespace-pre-wrap max-h-64 overflow-y-auto">
                    {retrievedContext.assembledPromptContext}
                  </pre>
                </div>
              )}
            </section>

            <section className="bg-[#111827] border border-slate-800/80 rounded-xl p-5">
              <h2 className="text-sm font-semibold text-white mb-3">
                Recorded Error History ({memory.errorHistory.length})
              </h2>
              {memory.errorHistory.length === 0 ? (
                <p className="text-xs text-slate-400">No verification or terminal errors recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
                  {memory.errorHistory.map((err) => (
                    <div key={err.id} className="py-2.5">
                      <div className="text-[11px] font-mono text-rose-400">{err.source}</div>
                      <div className="text-xs text-slate-300 mt-0.5 break-words">{err.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
