import { useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  LogIn,
  LogOut,
  Terminal,
  XCircle,
  Cpu,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import type {
  AiProviderId,
  CodexDetailedStatus,
  ProviderDescriptor,
} from '../types/smartcode';

interface CodexAuthPanelProps {
  codex: CodexDetailedStatus;
  providers: ProviderDescriptor[];
  onRefresh: () => Promise<void>;
}

const AUTH_STATE_LABELS: Record<CodexDetailedStatus['authState'], string> = {
  authenticated: 'Authenticated (ChatGPT OAuth)',
  unauthenticated: 'Not Authenticated',
  expired: 'Session Expired',
  revoked: 'Session Revoked',
  invalid: 'Invalid Credentials',
  cli_missing: 'CLI Not Installed',
  unknown: 'Status Unverified',
};

export function CodexAuthPanel({ codex, providers, onRefresh }: CodexAuthPanelProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    setError(null);
    setNotice(null);
    setBusyAction('connect');
    try {
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        authNotice?: string | null;
      }>('/api/codex/connect', { method: 'POST' });
      setNotice(res.authNotice ? `${res.message} ${res.authNotice}` : res.message);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch official Codex login.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelConnect = async () => {
    setError(null);
    setBusyAction('cancel');
    try {
      const res = await apiRequest<{ message: string }>('/api/codex/connect/cancel', {
        method: 'POST',
      });
      setNotice(res.message);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel Codex login.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setError(null);
    setNotice(null);
    setBusyAction('disconnect');
    try {
      const res = await apiRequest<{ message: string }>('/api/codex/disconnect', {
        method: 'POST',
      });
      setNotice(res.message);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Codex disconnect failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyProvider = async (providerId: AiProviderId) => {
    setError(null);
    setNotice(null);
    setBusyAction(`verify:${providerId}`);
    try {
      const res = await apiRequest<{ provider: ProviderDescriptor }>(
        `/api/providers/${providerId}/verify`,
        { method: 'POST' },
      );
      setNotice(`${res.provider.name}: ${res.provider.statusLabel}`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Provider verification failed.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Dedicated Official OpenAI Codex Authentication Panel */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#3B82F6]" />
              <h2 className="text-sm font-semibold text-white">
                Official OpenAI Codex CLI Authentication
              </h2>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Uses official <code className="text-slate-300">codex login</code> /{' '}
              <code className="text-slate-300">codex login status</code> /{' '}
              <code className="text-slate-300">codex logout</code>. SmartCode never requests your
              ChatGPT password or scrapes browser cookies.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyProvider('openai_codex')}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${busyAction === 'verify:openai_codex' ? 'animate-spin' : ''}`}
              />
              <span>Re-verify</span>
            </button>

            {codex.loginInProgress ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCancelConnect()}
                className="px-3 py-1.5 text-xs font-medium text-rose-200 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Cancel Login</span>
              </button>
            ) : !codex.chatGptOAuthAuthenticated ? (
              <button
                type="button"
                disabled={busyAction !== null || !codex.cliInstalled}
                onClick={() => void handleConnect()}
                title={
                  codex.cliInstalled
                    ? 'Launch official `codex login` OAuth flow'
                    : 'Install official Codex CLI first'
                }
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-40 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{busyAction === 'connect' ? 'Launching...' : 'Connect Codex'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDisconnect()}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{busyAction === 'disconnect' ? 'Signing out...' : 'Disconnect Codex'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Four Strictly Separated Codex States */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-slate-400">1. CLI Installed</div>
            <div
              className={`mt-1 font-mono font-medium ${
                codex.cliInstalled ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {codex.cliInstalled ? `Yes (${codex.cliVersion || 'detected'})` : 'Not Installed'}
            </div>
          </div>

          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-slate-400">2. User Authenticated</div>
            <div
              className={`mt-1 font-medium ${
                codex.chatGptOAuthAuthenticated
                  ? 'text-emerald-400'
                  : codex.authState === 'expired' ||
                      codex.authState === 'revoked' ||
                      codex.authState === 'invalid'
                    ? 'text-rose-400'
                    : 'text-amber-400'
              }`}
            >
              {AUTH_STATE_LABELS[codex.authState]}
            </div>
          </div>

          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-slate-400">3. Provider Operational</div>
            <div
              className={`mt-1 font-medium flex items-center gap-1.5 ${
                codex.operational ? 'text-emerald-400' : 'text-slate-300'
              }`}
            >
              {codex.operational ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span>{codex.operational ? 'Ready' : 'Not Operational'}</span>
            </div>
          </div>

          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <div className="text-slate-400">4. Last AI Request</div>
            <div
              className={`mt-1 font-medium ${
                codex.lastRequestSucceeded === true
                  ? 'text-emerald-400'
                  : codex.lastRequestSucceeded === false
                    ? 'text-rose-400'
                    : 'text-slate-400'
              }`}
            >
              {codex.lastRequestSucceeded === true
                ? `Succeeded (${codex.lastRequestAt ? formatRelativeTime(codex.lastRequestAt) : 'recent'})`
                : codex.lastRequestSucceeded === false
                  ? `Failed (${codex.lastRequestAt ? formatRelativeTime(codex.lastRequestAt) : 'recent'})`
                  : 'No requests yet'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
          <span>
            CLI Output: <span className="text-slate-300">{codex.chatGptOAuthStatusText}</span>
          </span>
          <span className="font-mono" title={codex.lastVerifiedAt}>
            Last verified: {formatRelativeTime(codex.lastVerifiedAt)}
          </span>
        </div>

        {codex.loginNotice && (
          <div className="p-3 text-xs text-sky-200 bg-sky-950/40 border border-sky-800/60 rounded-lg">
            {codex.loginNotice}
          </div>
        )}

        {notice && (
          <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
            {notice}
          </div>
        )}

        {(error || codex.lastError) && (
          <div
            role="alert"
            className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
          >
            {error || codex.lastError}
          </div>
        )}

        {(codex.recoveryInstructions.length > 0 || codex.setupInstructions.length > 0) && (
          <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg text-xs text-slate-400 space-y-1.5">
            <div className="font-medium text-slate-200">Setup & Recovery Steps</div>
            {(codex.recoveryInstructions.length > 0
              ? codex.recoveryInstructions
              : codex.setupInstructions
            ).map((step, idx) => (
              <div key={idx} className="font-mono text-[11px] text-slate-300">
                {idx + 1}. {step}
              </div>
            ))}
          </div>
        )}

        <p className="text-[11px] text-slate-500 leading-relaxed">{codex.billingNote}</p>
      </section>

      {/* Modular AI Provider Overview (Codex CLI vs OpenAI API vs Gemini) */}
      <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[#3B82F6]" />
          <div>
            <h2 className="text-sm font-semibold text-white">Modular AI Providers</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Official Codex CLI (ChatGPT OAuth), OpenAI API (separate server-side API key), and
              Google Gemini operate as distinct providers. API keys stay strictly in server
              environment secrets.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {providers.map((p) => (
            <div
              key={p.id}
              className="p-4 bg-[#0B0F17] border border-slate-800 rounded-xl flex flex-col justify-between gap-3 text-xs"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-white">{p.name}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{p.authMethodLabel}</div>
                  </div>
                  <span
                    className={`text-[11px] font-medium shrink-0 ${
                      p.operational ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {p.operational ? 'Operational' : 'Not Ready'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-300 font-mono">
                  Model: {p.model} · Context: {Math.round(p.maxContextTokens / 1000)}k tokens
                </div>
                <div className="text-[11px] text-slate-400">{p.statusLabel}</div>
                <p className="text-[11px] text-slate-500 leading-relaxed">{p.billingDisclosure}</p>
                {p.lastError && (
                  <div className="text-[11px] text-rose-300 font-mono break-words">
                    Last error: {p.lastError}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                <span className="text-[11px] text-slate-500 font-mono">
                  Verified {formatRelativeTime(p.lastVerifiedAt)}
                </span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleVerifyProvider(p.id)}
                  className="px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded-md"
                >
                  {busyAction === `verify:${p.id}` ? 'Checking...' : 'Verify'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
