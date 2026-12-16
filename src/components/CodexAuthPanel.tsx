import { Lock, ShieldCheck, MessageSquareCode } from 'lucide-react';
import type { CodexDetailedStatus, ProviderDescriptor } from '../types/smartcode';

interface CodexAuthPanelProps {
  codex?: CodexDetailedStatus;
  providers?: ProviderDescriptor[];
  onRefresh?: () => Promise<void>;
}

/**
 * Legacy Codex / External AI Provider panel replaced under SmartCode Phase 10 Zero-API Policy.
 * Preserves component export while ensuring zero external API keys or Codex CLI auth flows exist.
 */
export function CodexAuthPanel(_props: CodexAuthPanelProps) {
  return (
    <section className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">
            Zero-API Local-First Execution Policy Active
          </h2>
        </div>
        <span className="text-xs font-medium text-emerald-400">No External AI APIs</span>
      </div>

      <p className="text-xs text-slate-400 leading-relaxed max-w-3xl">
        External OpenAI Codex CLI, OpenAI API, Gemini API, Anthropic, Groq, DeepSeek, and Hugging
        Face endpoints are permanently disabled. SmartCode runs local deterministic agents directly
        on your workspace and uses manual ChatGPT Free copy/paste when extra reasoning is helpful.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1">
          <div className="flex items-center gap-1.5 font-medium text-slate-200">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Built-In Multi-Agent Engine</span>
          </div>
          <p className="text-slate-400">
            Architect, Developer, Tester, Security Auditor, and Code Reviewer agents run offline
            using deterministic static analysis and approved local test runners.
          </p>
        </div>

        <div className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1">
          <div className="flex items-center gap-1.5 font-medium text-slate-200">
            <MessageSquareCode className="w-3.5 h-3.5 text-[#3B82F6]" />
            <span>Manual ChatGPT Free Bridge</span>
          </div>
          <p className="text-slate-400">
            Export bounded, secret-free context prompts, paste manually into ChatGPT Free in your
            browser, and import responses through strict diff review and path validation.
          </p>
        </div>
      </div>
    </section>
  );
}
