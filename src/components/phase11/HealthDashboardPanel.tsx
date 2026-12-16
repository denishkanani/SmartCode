import { RefreshCw, ShieldCheck, AlertTriangle, Clock, Database } from 'lucide-react';
import type { ProjectHealthSnapshot } from '../../types/smartcode';

interface HealthDashboardPanelProps {
  health: ProjectHealthSnapshot | null;
  loading: boolean;
  onRefreshHealth: (refreshAll: boolean) => void;
  onSyncMemory: () => void;
  onSelectTab: (tab: string) => void;
}

function statusStyles(status: string): string {
  switch (status) {
    case 'pass':
      return 'text-emerald-300 bg-emerald-950/40 border-emerald-800/60';
    case 'warn':
      return 'text-amber-300 bg-amber-950/40 border-amber-800/60';
    case 'fail':
      return 'text-rose-300 bg-rose-950/40 border-rose-800/60';
    case 'stale':
      return 'text-amber-300 bg-slate-900 border-amber-700/60';
    default:
      return 'text-slate-400 bg-slate-900 border-slate-700/80';
  }
}

export function HealthDashboardPanel({
  health,
  loading,
  onRefreshHealth,
  onSyncMemory,
  onSelectTab,
}: HealthDashboardPanelProps) {
  if (!health) {
    return (
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-6 text-center">
        <p className="text-sm text-slate-300 mb-3">
          No development health snapshot has been computed for this workspace yet.
        </p>
        <button
          type="button"
          disabled={loading}
          onClick={() => onRefreshHealth(true)}
          className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
        >
          {loading ? 'Running Local Audit...' : 'Run Full Health Check'}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-3xl font-bold font-mono tabular-nums text-white">
                {health.overallScore !== null ? `${health.overallScore}/100` : 'Unscored'}
              </span>
              <span
                className={`px-2 py-1 text-[11px] font-mono border rounded ${
                  health.hasCompleteVerification
                    ? 'text-emerald-300 bg-emerald-950/40 border-emerald-800/60'
                    : 'text-amber-300 bg-amber-950/40 border-amber-800/60'
                }`}
              >
                {health.hasCompleteVerification ? 'VERIFIED FRESH' : 'INCOMPLETE OR STALE VERIFICATION'}
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1.5">{health.scoredRatioLabel}</p>
            <p className="text-xs text-slate-400 mt-1">
              Last verification:{' '}
              <span className="font-mono text-slate-300">
                {health.lastVerificationAt
                  ? `${health.lastVerificationCommand || 'check'} (${new Date(health.lastVerificationAt).toLocaleString()})`
                  : 'None recorded yet'}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => onSyncMemory()}
              className="px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>Sync Memory &amp; Graph</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRefreshHealth(false)}
              className="px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>Recompute</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => onRefreshHealth(true)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
              <span>Run Full Health Scan</span>
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mt-5 pt-4 border-t border-slate-800/80">
          {[
            { label: 'Circular Cycles', value: health.counts.circularDependencies },
            { label: 'Dependency Risks', value: health.counts.dependencyRisks },
            { label: 'Regression Risks', value: health.counts.regressionRisks },
            { label: 'Perf Warnings', value: health.counts.performanceWarnings },
            { label: 'Unresolved Errors', value: health.counts.unresolvedErrors },
          ].map((stat) => (
            <div key={stat.label} className="bg-[#0B0F17] border border-slate-800/80 rounded-lg px-3 py-2.5">
              <div className="text-[11px] text-slate-400">{stat.label}</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Transparent Score Breakdown */}
      <div className="bg-[#0E1420] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-[#3B82F6]" />
            <span>Transparent Health Breakdown</span>
          </div>
          <span className="text-[11px] text-slate-400">
            Scores are computed only from executed local checks; missing/stale items are never faked.
          </span>
        </div>

        <div className="divide-y divide-slate-800/70">
          {health.breakdown.map((item) => (
            <div
              key={item.key}
              className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-100">{item.label}</span>
                  <span className={`px-1.5 py-0.5 text-[10px] font-mono uppercase border rounded ${statusStyles(item.status)}`}>
                    {item.status}
                  </span>
                  {item.status === 'stale' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                      <AlertTriangle className="w-3 h-3" />
                      Modified after check
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1">{item.detail}</p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-mono tabular-nums text-slate-200 w-16 text-right">
                  {item.score !== null ? `${item.score}/${item.maxScore}` : `—/${item.maxScore}`}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectTab(item.targetTab)}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 rounded-md whitespace-nowrap"
                >
                  Inspect
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
