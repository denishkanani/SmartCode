import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Cpu, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { formatRelativeTime, phase9Api } from '../../lib/api';
import type {
  AiTaskComplexity,
  AiTaskKind,
  AiUsageSummary,
  ModelSelectionDecision,
  OrchestratorModelCapability,
} from '../../types/smartcode';

interface ModelOrchestrationPanelProps {
  projectId?: string | null;
}

export function ModelOrchestrationPanel({ projectId }: ModelOrchestrationPanelProps) {
  const [executionMode, setExecutionMode] = useState<'local' | 'cloud_ai'>('local');
  const [models, setModels] = useState<OrchestratorModelCapability[]>([]);
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [taskKind, setTaskKind] = useState<AiTaskKind>('coding');
  const [complexity, setComplexity] = useState<AiTaskComplexity>('complex');
  const [decision, setDecision] = useState<ModelSelectionDecision | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [modRes, usageRes, selRes] = await Promise.all([
        phase9Api.getOrchestratorModels(),
        phase9Api.getOrchestratorUsage(projectId || undefined, 25),
        phase9Api.selectOptimalModel({ taskKind: 'coding', complexity: 'complex' }),
      ]);
      setExecutionMode(modRes.executionMode);
      setModels(modRes.models);
      setUsage(usageRes.usage);
      setDecision(selRes.decision);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load orchestrator telemetry');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSimulateSelect = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await phase9Api.selectOptimalModel({
        taskKind,
        complexity,
      });
      setDecision(res.decision);
      setModels(res.catalog);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model selection failed');
    }
  };

  return (
    <div className="space-y-6">
      {/* Execution Mode & Token Summary */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[#3B82F6]" />
            <h2 className="text-base font-semibold text-white">
              AI Model Orchestration & Usage Telemetry
            </h2>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span
              className={`flex items-center gap-1.5 font-medium ${
                executionMode === 'local' ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {executionMode === 'local' ? (
                <Lock className="w-3.5 h-3.5" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>{executionMode === 'local' ? 'LOCAL MODE Active' : 'CLOUD AI MODE Authorized'}</span>
            </span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="p-1.5 text-slate-400 hover:text-white bg-[#0B0F17] border border-slate-800 rounded"
              title="Refresh models & usage"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
            {error}
          </div>
        )}

        {usage && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800/80">
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Orchestrated Calls</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums">
                {usage.totalCalls}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {usage.successfulCalls} ok · {usage.failedCalls} failed
              </div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Total Tokens</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums">
                {usage.totalTokens.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {usage.totalInputTokens.toLocaleString()} in / {usage.totalOutputTokens.toLocaleString()} out
              </div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Fallbacks Triggered</div>
              <div className="text-lg font-semibold text-amber-400 font-mono tabular-nums">
                {usage.fallbackCalls}
              </div>
              <div className="text-[11px] text-slate-500">Cross-provider recovery</div>
            </div>
            <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <div className="text-[11px] text-slate-400">Providers Active</div>
              <div className="text-lg font-semibold text-emerald-400 font-mono tabular-nums">
                {new Set(models.filter((m) => m.available).map((m) => m.provider)).size}
              </div>
              <div className="text-[11px] text-slate-500">Server-side credentials only</div>
            </div>
          </div>
        )}
      </section>

      {/* Automatic Model Selection Simulator */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
        <h3 className="text-sm font-semibold text-white">Automatic Model Selection Policy</h3>
        <form onSubmit={handleSimulateSelect} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <select
            aria-label="Task kind"
            value={taskKind}
            onChange={(e) => setTaskKind(e.target.value as AiTaskKind)}
            className="px-2.5 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
          >
            <option value="quick_qa">Quick Q&amp;A</option>
            <option value="chat">Contextual Chat</option>
            <option value="coding">Coding</option>
            <option value="planning">Planning</option>
            <option value="debugging">Debugging</option>
            <option value="code_review">Code Review</option>
            <option value="test_generation">Test Generation</option>
            <option value="architecture_analysis">Architecture Analysis</option>
          </select>
          <select
            aria-label="Task complexity"
            value={complexity}
            onChange={(e) => setComplexity(e.target.value as AiTaskComplexity)}
            className="px-2.5 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200"
          >
            <option value="basic">Basic</option>
            <option value="standard">Standard</option>
            <option value="complex">Complex</option>
            <option value="deep_reasoning">Deep Reasoning</option>
          </select>
          <button
            type="submit"
            className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg"
          >
            Evaluate Local Policy
          </button>
        </form>

        {decision && (
          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-white">
                Selected: {decision.selectedProvider} / {decision.selectedModel}
              </span>
              <span
                className={`font-mono text-[11px] ${
                  decision.cloudTransmissionAllowed ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {decision.cloudTransmissionAllowed ? 'Cloud transmission authorized' : 'Blocked by LOCAL MODE'}
              </span>
            </div>
            <p className="text-slate-400">{decision.reason}</p>
            {decision.fallbackChain.length > 0 && (
              <div className="text-[11px] font-mono text-slate-500">
                Fallback chain:{' '}
                {decision.fallbackChain.map((f) => `${f.provider}/${f.model}`).join(' → ')}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Capability Registry */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 text-sm font-semibold text-white">
          Model Capability & Provider Availability Matrix
        </div>
        <div className="divide-y divide-slate-800/70">
          {models.map((m) => (
            <div
              key={`${m.provider}-${m.id}`}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
            >
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">{m.displayName}</span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {m.provider} · {m.id}
                  </span>
                  <span className="text-[11px] text-[#60A5FA] capitalize">{m.tier}</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  Max context:{' '}
                  <span className="font-mono tabular-nums">
                    {(m.maxContextTokens / 1000).toLocaleString()}k
                  </span>{' '}
                  · Streaming: {m.supportsStreaming ? 'Yes' : 'No'} · JSON:{' '}
                  {m.supportsStructuredJson ? 'Yes' : 'No'}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div
                  className={`font-medium ${m.available ? 'text-emerald-400' : 'text-amber-400'}`}
                >
                  {m.available ? 'Available' : 'Unavailable'}
                </div>
                {m.unavailableReason && (
                  <div className="text-[11px] text-slate-500 max-w-xs truncate">
                    {m.unavailableReason}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Recent Model Usage Records */}
      {usage && usage.recentRecords.length > 0 && (
        <section className="bg-[#111827] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 text-sm font-semibold text-white">
            Recent Model Invocations ({usage.recentRecords.length})
          </div>
          <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
            {usage.recentRecords.map((rec) => (
              <div
                key={rec.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className={rec.succeeded ? 'text-emerald-400' : 'text-rose-400'}>
                    {rec.succeeded ? 'OK' : rec.errorCode || 'ERR'}
                  </span>
                  <span className="text-slate-200">{rec.taskKind}</span>
                  <span className="text-slate-400">
                    {rec.provider}/{rec.model}
                  </span>
                  {rec.fallbackUsed && <span className="text-amber-400">fallback</span>}
                </div>
                <div className="text-[11px] text-slate-400 tabular-nums">
                  {rec.totalTokens} tok · {rec.durationMs}ms · {formatRelativeTime(rec.createdAt)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
