import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bug,
  Gauge,
  GitCompare,
  Map as MapIcon,
  PackageSearch,
  PlaySquare,
  ShieldCheck,
  Wand2,
} from 'lucide-react';
import { phase11Api } from '../../lib/api';
import type {
  AllowlistedAutomationStepType,
  AutomationWorkflowDefinitionRecord,
  AutomationWorkflowRunRecord,
  DependencyAnalysisReport,
  DocumentationArtifactRecord,
  ErrorCorrelationReport,
  PerformanceReportRecord,
  ProjectHealthSnapshot,
  ProjectMapReport,
  ProjectRecord,
  RefactoringProposalRecord,
  RegressionReportRecord,
} from '../../types/smartcode';
import { DependencyAnalyzerPanel } from './DependencyAnalyzerPanel';
import { ErrorsAutomationPanel } from './ErrorsAutomationPanel';
import { HealthDashboardPanel } from './HealthDashboardPanel';
import { DocumentationStudioPanel, PerformanceInspectorPanel } from './PerformanceDocsPanel';
import { ProjectMapPanel } from './ProjectMapPanel';
import { RefactoringStudioPanel } from './RefactoringStudioPanel';
import { RegressionInspectorPanel } from './RegressionInspectorPanel';

type DevIntelTab =
  | 'health'
  | 'map'
  | 'dependencies'
  | 'refactor'
  | 'regressions'
  | 'performance'
  | 'docs'
  | 'errors'
  | 'workflows';

const TABS: Array<{ id: DevIntelTab; label: string; icon: typeof Activity }> = [
  { id: 'health', label: 'Health Dashboard', icon: Activity },
  { id: 'map', label: 'Project Map', icon: MapIcon },
  { id: 'dependencies', label: 'Dependencies', icon: PackageSearch },
  { id: 'refactor', label: 'Refactoring', icon: Wand2 },
  { id: 'regressions', label: 'Regressions', icon: GitCompare },
  { id: 'performance', label: 'Performance', icon: Gauge },
  { id: 'docs', label: 'Documentation', icon: BookOpen },
  { id: 'errors', label: 'Error Correlation', icon: Bug },
  { id: 'workflows', label: 'Workflows', icon: PlaySquare },
];

interface DevIntelligenceViewProps {
  project: ProjectRecord | null;
  onRefreshDashboard: () => void;
}

export function DevIntelligenceView({ project, onRefreshDashboard }: DevIntelligenceViewProps) {
  const [activeTab, setActiveTab] = useState<DevIntelTab>('health');
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [health, setHealth] = useState<ProjectHealthSnapshot | null>(null);
  const [mapReport, setMapReport] = useState<ProjectMapReport | null>(null);
  const [dependencyReport, setDependencyReport] = useState<DependencyAnalysisReport | null>(null);
  const [regressionReport, setRegressionReport] = useState<RegressionReportRecord | null>(null);
  const [performanceReport, setPerformanceReport] = useState<PerformanceReportRecord | null>(null);
  const [proposals, setProposals] = useState<RefactoringProposalRecord[]>([]);
  const [docs, setDocs] = useState<DocumentationArtifactRecord[]>([]);
  const [errorReport, setErrorReport] = useState<ErrorCorrelationReport | null>(null);
  const [definitions, setDefinitions] = useState<AutomationWorkflowDefinitionRecord[]>([]);
  const [runs, setRuns] = useState<AutomationWorkflowRunRecord[]>([]);
  const [allowlistedSteps, setAllowlistedSteps] = useState<AllowlistedAutomationStepType[]>([]);

  const loadOverview = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const res = await phase11Api.getOverview(project.id);
      setHealth(res.health);
      setMapReport(res.mapReport);
      setDependencyReport(res.dependencyReport);
      setRegressionReport(res.regressionReport);
      setPerformanceReport(res.performanceReport);
      setProposals(res.refactoringProposals);
      setDocs(res.docs);
      setDefinitions(res.workflowDefinitions);
      setRuns(res.workflowRuns);
      setAllowlistedSteps(res.allowlistedSteps);
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Dev Intelligence workspace.',
      });
    } finally {
      setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  if (!project) {
    return (
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-sm text-slate-400">
        Select or create a project workspace to access Local Development Intelligence &amp; Automation.
      </div>
    );
  }

  const runAction = async (fn: () => Promise<void>, successText?: string) => {
    setLoading(true);
    setStatusMessage(null);
    try {
      await fn();
      if (successText) {
        setStatusMessage({ kind: 'success', text: successText });
      }
      onRefreshDashboard();
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Operation failed.',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">
            Local Development Intelligence &amp; Automation
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Deterministic static mapping, AST refactoring, dependency auditing, regression &amp; performance inspection, documentation, and local workflows.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-mono text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-lg whitespace-nowrap shrink-0 self-start sm:self-auto">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>ZERO-API LOCAL ENGINE</span>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-1.5 pb-1" role="tablist" aria-label="Dev Intelligence sections">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[#1B2538] border-[#3B82F6]/60 text-white'
                  : 'bg-[#0E1420] border-slate-800/80 text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#3B82F6]' : 'text-slate-500'}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {statusMessage && (
        <div
          role="status"
          className={`px-3.5 py-2.5 text-xs rounded-lg border ${
            statusMessage.kind === 'error'
              ? 'bg-rose-950/40 border-rose-800/60 text-rose-200'
              : 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {activeTab === 'health' && (
        <HealthDashboardPanel
          health={health}
          loading={loading}
          onRefreshHealth={(refreshAll) =>
            void runAction(async () => {
              const res = await phase11Api.refreshHealth(project.id, refreshAll);
              setHealth(res.health);
              await loadOverview();
            }, refreshAll ? 'Completed full local health audit.' : 'Recomputed health snapshot.')
          }
          onSyncMemory={() =>
            void runAction(async () => {
              const res = await phase11Api.syncMemoryIntelligence(project.id);
              setStatusMessage({
                kind: 'success',
                text: `Memory synced: ${res.result.createdCount} created, ${res.result.updatedCount} updated, ${res.result.deduplicatedCount} deduplicated.`,
              });
            })
          }
          onSelectTab={(tab) => setActiveTab(tab as DevIntelTab)}
        />
      )}

      {activeTab === 'map' && (
        <ProjectMapPanel
          report={mapReport}
          loading={loading}
          onRunMap={(forceRefresh) =>
            void runAction(async () => {
              const res = await phase11Api.runProjectMap(project.id, forceRefresh);
              setMapReport(res.report);
            }, 'Updated project workspace map and Knowledge Graph.')
          }
        />
      )}

      {activeTab === 'dependencies' && (
        <DependencyAnalyzerPanel
          report={dependencyReport}
          loading={loading}
          onRunAnalysis={() =>
            void runAction(async () => {
              const res = await phase11Api.runDependencyAnalysis(project.id);
              setDependencyReport(res.report);
            }, 'Completed local dependency & import analysis.')
          }
        />
      )}

      {activeTab === 'refactor' && (
        <RefactoringStudioPanel
          proposals={proposals}
          loading={loading}
          onPropose={(payload) =>
            void runAction(async () => {
              const res = await phase11Api.proposeRefactoring(project.id, payload);
              setProposals((prev) => [res.proposal, ...prev]);
            }, 'Staged refactoring preview diff (awaiting your explicit approval).')
          }
          onApprove={(proposalId, runVerification) =>
            void runAction(async () => {
              const res = await phase11Api.applyRefactoringProposal(project.id, proposalId, {
                approved: true,
                runVerification,
                approvedCommandExecution: runVerification,
              });
              setProposals((prev) => prev.map((p) => (p.id === proposalId ? res.proposal : p)));
            }, 'Created backup snapshot and applied approved refactoring.')
          }
          onReject={(proposalId) =>
            void runAction(async () => {
              const res = await phase11Api.rejectRefactoringProposal(project.id, proposalId);
              setProposals((prev) => prev.map((p) => (p.id === proposalId ? res.proposal : p)));
            }, 'Rejected refactoring proposal cleanly.')
          }
        />
      )}

      {activeTab === 'regressions' && (
        <RegressionInspectorPanel
          report={regressionReport}
          loading={loading}
          onRunRegression={(payload) =>
            void runAction(async () => {
              const res = await phase11Api.runRegressionAnalysis(project.id, payload);
              setRegressionReport(res.report);
            }, 'Completed regression impact analysis.')
          }
        />
      )}

      {activeTab === 'performance' && (
        <PerformanceInspectorPanel
          report={performanceReport}
          loading={loading}
          onRunPerformance={() =>
            void runAction(async () => {
              const res = await phase11Api.runPerformanceAnalysis(project.id);
              setPerformanceReport(res.report);
            }, 'Completed performance and bundle measurement scan.')
          }
        />
      )}

      {activeTab === 'docs' && (
        <DocumentationStudioPanel
          docs={docs}
          loading={loading}
          onGenerateDocs={(payload) =>
            void runAction(async () => {
              const res = await phase11Api.generateDocs(project.id, payload);
              setDocs((prev) => [res.doc, ...prev]);
            }, payload.stageChange ? 'Staged documentation change for user approval.' : 'Generated verified documentation preview.')
          }
        />
      )}

      {(activeTab === 'errors' || activeTab === 'workflows') && (
        <ErrorsAutomationPanel
          mode={activeTab}
          errorReport={errorReport}
          definitions={definitions}
          runs={runs}
          allowlistedSteps={allowlistedSteps}
          loading={loading}
          onCorrelateErrors={() =>
            void runAction(async () => {
              const res = await phase11Api.correlateErrors(project.id);
              setErrorReport(res.report);
            }, 'Correlated errors across logs, incidents, and Git commits.')
          }
          onRunWorkflow={(definitionId, approveVerification) =>
            void runAction(async () => {
              const res = await phase11Api.runWorkflow(project.id, definitionId, {
                autoAdvance: true,
                approvedCommandExecution: approveVerification,
              });
              setRuns((prev) => [res.run, ...prev]);
            }, 'Executed local automation workflow.')
          }
          onAdvanceRun={(runId, approve) =>
            void runAction(async () => {
              const res = await phase11Api.advanceWorkflowRun(project.id, runId, {
                approveStep: approve,
                skipApprovalStep: !approve,
                approvedCommandExecution: approve,
              });
              setRuns((prev) => prev.map((r) => (r.id === runId ? res.run : r)));
            })
          }
          onCancelRun={(runId) =>
            void runAction(async () => {
              const res = await phase11Api.cancelWorkflowRun(project.id, runId);
              setRuns((prev) => prev.map((r) => (r.id === runId ? res.run : r)));
            }, 'Cancelled workflow run.')
          }
          onRecoverRun={(runId) =>
            void runAction(async () => {
              const res = await phase11Api.recoverWorkflowRun(project.id, runId);
              setRuns((prev) => prev.map((r) => (r.id === runId ? res.run : r)));
            }, 'Recovered workflow checkpoint.')
          }
          onCreateCustomWorkflow={(payload) =>
            void runAction(async () => {
              const res = await phase11Api.createCustomWorkflow(project.id, payload);
              setDefinitions((prev) => [...prev, res.definition]);
            }, 'Saved custom allowlisted workflow template.')
          }
        />
      )}
    </div>
  );
}
