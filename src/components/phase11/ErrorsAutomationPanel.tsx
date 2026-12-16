import { useState } from 'react';
import { Bug, Play, Plus, RefreshCw, RotateCcw, StopCircle, Check } from 'lucide-react';
import type {
  AllowlistedAutomationStepType,
  AutomationWorkflowDefinitionRecord,
  AutomationWorkflowRunRecord,
  ErrorCorrelationReport,
} from '../../types/smartcode';

interface ErrorsAutomationPanelProps {
  mode: 'errors' | 'workflows';
  errorReport: ErrorCorrelationReport | null;
  definitions: AutomationWorkflowDefinitionRecord[];
  runs: AutomationWorkflowRunRecord[];
  allowlistedSteps: AllowlistedAutomationStepType[];
  loading: boolean;
  onCorrelateErrors: () => void;
  onRunWorkflow: (definitionId: string, approveVerification: boolean) => void;
  onAdvanceRun: (runId: string, approve: boolean) => void;
  onCancelRun: (runId: string) => void;
  onRecoverRun: (runId: string) => void;
  onCreateCustomWorkflow: (payload: {
    name: string;
    description: string;
    steps: Array<{ stepType: AllowlistedAutomationStepType }>;
  }) => void;
}

export function ErrorsAutomationPanel({
  mode,
  errorReport,
  definitions,
  runs,
  allowlistedSteps,
  loading,
  onCorrelateErrors,
  onRunWorkflow,
  onAdvanceRun,
  onCancelRun,
  onRecoverRun,
  onCreateCustomWorkflow,
}: ErrorsAutomationPanelProps) {
  const [customName, setCustomName] = useState('');
  const [customSteps, setCustomSteps] = useState<AllowlistedAutomationStepType[]>([
    'map_project',
    'analyze_dependencies',
    'compute_health_snapshot',
  ]);
  const [selectedStepToAdd, setSelectedStepToAdd] = useState<AllowlistedAutomationStepType>('correlate_errors');

  if (mode === 'errors') {
    return (
      <div className="space-y-4">
        <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Smart Error Correlation Engine</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Clusters recurring terminal, debugging, and workflow errors and links them to affected files, commits, and suggested tests.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCorrelateErrors}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Correlate Errors</span>
          </button>
        </div>

        {!errorReport ? (
          <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center text-xs text-slate-400">
            Click Correlate Errors to inspect failure patterns across terminal logs, debugging incidents, and Git commits.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-xs text-slate-300 bg-[#0E1420] border border-slate-800/80 rounded-xl p-3">
              {errorReport.summary}
            </div>
            {errorReport.clusters.map((cluster) => (
              <div key={cluster.id} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bug className="w-4 h-4 text-rose-400 shrink-0" />
                    <span className="text-xs font-semibold text-white font-mono">
                      {cluster.category}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">
                      {cluster.occurrences} occurrence(s) | {cluster.status}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    Latest: {new Date(cluster.latestSeenAt).toLocaleString()}
                  </span>
                </div>
                <pre className="bg-[#0B0F17] border border-slate-800 rounded p-2 text-[11px] font-mono text-slate-300 overflow-x-auto">
                  {cluster.messageSample}
                </pre>
                {cluster.affectedFiles.length > 0 && (
                  <div className="text-xs text-slate-400">
                    Files: <span className="font-mono text-slate-300">{cluster.affectedFiles.join(', ')}</span>
                  </div>
                )}
                {cluster.linkedCommits.length > 0 && (
                  <div className="text-xs text-slate-400">
                    Correlated Commits:{' '}
                    <span className="font-mono text-slate-300">
                      {cluster.linkedCommits.map((c) => `${c.hash} (${c.subject})`).join(' | ')}
                    </span>
                  </div>
                )}
                <div className="text-xs text-slate-400">
                  {cluster.possibleCauses.map((p, idx) => (
                    <div key={idx}>
                      {p.verified ? '[Verified Fix] ' : '[Unverified Hypothesis] '}
                      {p.description}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Built-in & Custom Templates */}
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Local Workflow Automation Templates</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Runs multi-step local checks using strictly allowlisted SmartCode operations with SQLite checkpoints and approval gates.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {definitions.map((def) => (
            <div key={def.id} className="bg-[#0B0F17] border border-slate-800/80 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{def.name}</span>
                  <span className="text-[10px] font-mono uppercase text-slate-400">
                    {def.isBuiltIn ? 'Built-in' : 'Custom'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">{def.description}</p>
                <div className="text-[11px] font-mono text-slate-500 mt-2">
                  {def.steps.map((s) => s.stepType).join(' -> ')}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loading}
                  aria-label={`Run workflow ${def.name}`}
                  onClick={() => onRunWorkflow(def.id, false)}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Run Workflow</span>
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Custom Allowlisted Workflow Builder */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!customName.trim() || customSteps.length === 0) return;
            onCreateCustomWorkflow({
              name: customName.trim(),
              description: 'User-defined allowlisted local automation pipeline.',
              steps: customSteps.map((stepType) => ({ stepType })),
            });
            setCustomName('');
          }}
          className="pt-3 border-t border-slate-800/80 space-y-2.5"
        >
          <div className="text-xs font-semibold text-slate-200">
            Create Custom Allowlisted Workflow
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Custom workflow name..."
              aria-label="Custom workflow name"
              className="px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
            />
            <select
              value={selectedStepToAdd}
              onChange={(e) => setSelectedStepToAdd(e.target.value as AllowlistedAutomationStepType)}
              aria-label="Select allowlisted step"
              className="px-2.5 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-100"
            >
              {allowlistedSteps.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setCustomSteps((prev) => [...prev, selectedStepToAdd].slice(0, 8))}
              className="px-2.5 py-1.5 text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Step</span>
            </button>
            <button
              type="submit"
              disabled={loading || !customName.trim()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-700 hover:bg-slate-600 rounded-lg disabled:opacity-50"
            >
              Save Template
            </button>
          </div>
          <div className="text-[11px] font-mono text-slate-400">
            Pipeline: {customSteps.join(' -> ')}
          </div>
        </form>
      </div>

      {/* Runs History & Checkpoints */}
      <div className="space-y-3">
        {runs.map((run) => (
          <div key={run.id} className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-4 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-white">{run.workflowName}</span>
                  <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase border border-slate-700 rounded text-slate-300">
                    {run.status}
                  </span>
                </div>
                <div className="text-xs text-slate-400 mt-0.5">{run.summary || 'Initialized'}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {run.status === 'waiting_for_approval' && (
                  <>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onAdvanceRun(run.id, true)}
                      className="px-2.5 py-1 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve Step</span>
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onAdvanceRun(run.id, false)}
                      className="px-2.5 py-1 text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg"
                    >
                      Skip Gate
                    </button>
                  </>
                )}
                {(run.status === 'running' || run.status === 'waiting_for_approval' || run.status === 'pending') && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => onCancelRun(run.id)}
                    className="px-2.5 py-1 text-xs text-rose-200 bg-rose-950/40 hover:bg-rose-950/70 border border-rose-800/60 rounded-lg flex items-center gap-1"
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                    <span>Cancel</span>
                  </button>
                )}
                {(run.status === 'interrupted' || run.status === 'failed') && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => onRecoverRun(run.id)}
                    className="px-2.5 py-1 text-xs text-amber-200 bg-amber-950/40 hover:bg-amber-950/70 border border-amber-800/60 rounded-lg flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Recover</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {run.steps.map((st) => (
                <div key={st.id} className="bg-[#0B0F17] border border-slate-800 rounded p-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-slate-200 truncate">
                      {st.stepOrder}. {st.title}
                    </span>
                    <span className="font-mono text-[10px] uppercase text-slate-400 shrink-0">
                      {st.status}
                    </span>
                  </div>
                  {st.outputSummary && (
                    <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{st.outputSummary}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
