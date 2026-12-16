import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  History,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { apiRequest, phase10Api } from '../../lib/api';
import type {
  ApprovalRecord,
  ChatGptBridgeSessionRecord,
  LocalAgentProfile,
  MultiAgentWorkflowRecord,
  NavSection,
  ProjectRecord,
  SecurityAuditReport,
  StagedChangeRecord,
} from '../../types/smartcode';
import { AgentMonitorPanel } from './AgentMonitorPanel';
import { ChatGptBridgePanel } from './ChatGptBridgePanel';
import { ExecutionHistoryAndApprovalsPanel } from './ExecutionHistoryAndApprovalsPanel';
import { SpecialistWorkspacesPanel } from './SpecialistWorkspacesPanel';

interface MultiAgentWorkbenchViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
  onNavigate: (section: NavSection) => void;
}

type StudioTab = 'orchestrator' | 'specialists' | 'bridge' | 'history';

export function MultiAgentWorkbenchView({
  project,
  onRefreshDashboard,
  onNavigate,
}: MultiAgentWorkbenchViewProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>('orchestrator');
  const [agents, setAgents] = useState<LocalAgentProfile[]>([]);
  const [workflows, setWorkflows] = useState<MultiAgentWorkflowRecord[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [bridgeSessions, setBridgeSessions] = useState<ChatGptBridgeSessionRecord[]>([]);
  const [activeBridgeSessionId, setActiveBridgeSessionId] = useState<string | null>(null);
  const [securityAudits, setSecurityAudits] = useState<SecurityAuditReport[]>([]);
  const [stagedChanges, setStagedChanges] = useState<StagedChangeRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const [regRes, wfRes, brRes, secRes, stRes, apRes] = await Promise.all([
        phase10Api.listAgentRegistry(),
        phase10Api.listWorkflows(project.id),
        phase10Api.listBridgeSessions(project.id),
        phase10Api.listSecurityAudits(project.id),
        apiRequest<{ changes: StagedChangeRecord[] }>(
          `/api/projects/${encodeURIComponent(project.id)}/staged-changes`,
        ),
        apiRequest<{ approvals: ApprovalRecord[] }>(
          `/api/projects/${encodeURIComponent(project.id)}/approvals`,
        ),
      ]);
      setAgents(regRes.agents);
      setWorkflows(wfRes.workflows);
      setBridgeSessions(brRes.sessions);
      setSecurityAudits(secRes.reports);
      setStagedChanges(stRes.changes);
      setApprovals(apRes.approvals);
    } catch {
      // non-fatal load fallback
    } finally {
      setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs text-slate-300">
        <div className="text-base font-semibold text-white">No Active Project Selected</div>
        <p className="text-slate-400">
          Select or create a project to use SmartCode&apos;s Local-First Multi-Agent Studio and
          Manual ChatGPT Free Bridge.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('projects')}
          className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg"
        >
          Go to My Projects
        </button>
      </div>
    );
  }

  const pendingStagedCount = stagedChanges.filter((c) => c.status === 'pending').length;
  const pendingApprovalCount = approvals.filter((a) => a.status === 'pending').length;
  const latestAudit = securityAudits[0] || null;

  const tabs: Array<{ id: StudioTab; label: string; icon: typeof Activity; badge?: number }> = [
    { id: 'orchestrator', label: 'Orchestrator & Monitor', icon: Activity },
    { id: 'specialists', label: 'Specialist Agents', icon: Wrench },
    { id: 'bridge', label: 'ChatGPT Free Bridge', icon: MessageSquareText },
    {
      id: 'history',
      label: 'History & Approvals',
      icon: History,
      badge: pendingStagedCount + pendingApprovalCount,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Studio Header */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <Bot className="w-5 h-5 text-[#3B82F6]" />
            <h1 className="text-lg font-semibold text-white">
              Local-First Multi-Agent Studio
            </h1>
            <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-emerald-950/50 border border-emerald-800/60 text-emerald-300 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3" />
              <span>Zero External AI APIs</span>
            </span>
          </div>
          <p className="text-xs text-slate-400">
            5 specialized local agents coordinated with bounded DAG orchestration, SQLite
            checkpoints, static security audits, and Manual ChatGPT Free copy/paste integration.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
          <div className="px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-[10px] text-slate-400">Workflows</div>
            <div className="font-semibold text-white">{workflows.length}</div>
          </div>
          <div className="px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-[10px] text-slate-400">Pending Reviews</div>
            <div className="font-semibold text-amber-300">
              {pendingStagedCount + pendingApprovalCount}
            </div>
          </div>
          <div className="px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-[10px] text-slate-400">Security Score</div>
            <div className="font-semibold text-emerald-400">
              {latestAudit ? `${latestAudit.score}/100` : 'Unscanned'}
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            aria-label="Refresh Multi-Agent Studio"
            className="p-2.5 bg-[#0B0F17] hover:bg-slate-900 border border-slate-700/80 rounded-lg text-slate-300"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </section>

      {/* Main Studio Tabs */}
      <nav aria-label="Multi-Agent Studio Tabs" className="flex flex-wrap items-center gap-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg border flex items-center gap-2 transition-colors ${
                active
                  ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                  : 'bg-[#111827] border-slate-800 text-slate-300 hover:bg-[#0E1420]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-amber-950/60 border border-amber-700/70 text-amber-200 tabular-nums">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Tab Content */}
      {activeTab === 'orchestrator' && (
        <AgentMonitorPanel
          projectId={project.id}
          agents={agents}
          workflows={workflows}
          activeWorkflowId={activeWorkflowId}
          onSelectWorkflow={setActiveWorkflowId}
          onWorkflowChanged={(wf) => {
            setWorkflows((prev) => [wf, ...prev.filter((item) => item.id !== wf.id)]);
            void loadAll();
            onRefreshDashboard();
          }}
          onOpenBridgeSession={(sessionId) => {
            setActiveBridgeSessionId(sessionId);
            setActiveTab('bridge');
          }}
        />
      )}

      {activeTab === 'specialists' && (
        <SpecialistWorkspacesPanel
          projectId={project.id}
          latestSecurityAudit={latestAudit}
          onSecurityAuditCreated={(report) => {
            setSecurityAudits((prev) => [report, ...prev.filter((r) => r.id !== report.id)]);
          }}
          onRefreshDashboard={() => {
            void loadAll();
            onRefreshDashboard();
          }}
        />
      )}

      {activeTab === 'bridge' && (
        <ChatGptBridgePanel
          projectId={project.id}
          sessions={bridgeSessions}
          activeSessionId={activeBridgeSessionId}
          onSelectSession={setActiveBridgeSessionId}
          onSessionChanged={(session) => {
            setBridgeSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
          }}
          onRefreshDashboard={() => {
            void loadAll();
            onRefreshDashboard();
          }}
        />
      )}

      {activeTab === 'history' && (
        <ExecutionHistoryAndApprovalsPanel
          projectId={project.id}
          workflows={workflows}
          securityAudits={securityAudits}
          stagedChanges={stagedChanges}
          approvals={approvals}
          onRefreshAll={() => {
            void loadAll();
            onRefreshDashboard();
          }}
          onSelectWorkflow={(wfId) => {
            setActiveWorkflowId(wfId);
            setActiveTab('orchestrator');
          }}
        />
      )}
    </div>
  );
}
