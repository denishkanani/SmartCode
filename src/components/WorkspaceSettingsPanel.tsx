import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Save, SlidersHorizontal, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ProjectRecord, ProjectSettingsRecord } from '../types/smartcode';

interface WorkspaceSettingsPanelProps {
  project: ProjectRecord;
  onSettingsUpdated?: () => void;
}

export function WorkspaceSettingsPanel({
  project,
  onSettingsUpdated,
}: WorkspaceSettingsPanelProps) {
  const [settings, setSettings] = useState<ProjectSettingsRecord | null>(null);
  const [excludedText, setExcludedText] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setError(null);
    try {
      const res = await apiRequest<{ settings: ProjectSettingsRecord }>(
        `/api/projects/${project.id}/settings`,
      );
      setSettings(res.settings);
      setExcludedText(res.settings.excludedPatterns.join('\n'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace settings');
    }
  }, [project.id]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const patterns = excludedText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const res = await apiRequest<{ settings: ProjectSettingsRecord }>(
        `/api/projects/${project.id}/settings`,
        {
          method: 'PUT',
          body: {
            excludedPatterns: patterns,
            autoSyncVSCode: settings.autoSyncVSCode,
            reviewChangesBeforeApply: settings.reviewChangesBeforeApply,
            defaultProvider: settings.defaultProvider,
            defaultShell: settings.defaultShell,
            maxIndexFiles: settings.maxIndexFiles,
            terminalApprovalPolicy: settings.terminalApprovalPolicy || 'standard',
          },
        },
      );
      setSettings(res.settings);
      setExcludedText(res.settings.excludedPatterns.join('\n'));
      setNotice(`Saved isolated workspace settings for "${project.name}".`);
      onSettingsUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save workspace settings');
    } finally {
      setSaving(false);
    }
  };

  if (!settings) {
    return (
      <div className="p-6 bg-[#111827] border border-slate-800/80 rounded-xl text-xs text-slate-400">
        Loading workspace settings...
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSave}
      className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-5 max-w-3xl"
    >
      <div className="flex items-start gap-2.5">
        <SlidersHorizontal className="w-4 h-4 text-[#3B82F6] mt-0.5 shrink-0" />
        <div>
          <h2 className="text-sm font-semibold text-white">
            Isolated Workspace Settings — {project.name}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Settings stored here apply exclusively to this workspace and never affect other
            projects.
          </p>
        </div>
      </div>

      {notice && (
        <div className="p-3 text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg">
          {notice}
        </div>
      )}
      {error && (
        <div className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label htmlFor="ws-default-provider" className="block text-xs text-slate-300 mb-1.5">
            Default AI Provider
          </label>
          <select
            id="ws-default-provider"
            value={settings.defaultProvider}
            onChange={(e) =>
              setSettings({
                ...settings,
                defaultProvider:
                  e.target.value === 'openai_codex' || e.target.value === 'openai_api'
                    ? e.target.value
                    : 'gemini',
              })
            }
            className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
          >
            <option value="gemini">Google Gemini (Built-in AI Engine)</option>
            <option value="openai_codex">OpenAI Codex CLI (ChatGPT OAuth)</option>
            <option value="openai_api">OpenAI API (Server API Key)</option>
          </select>
        </div>

        <div>
          <label htmlFor="ws-default-shell" className="block text-xs text-slate-300 mb-1.5">
            Default Terminal Shell
          </label>
          <input
            id="ws-default-shell"
            type="text"
            value={settings.defaultShell}
            onChange={(e) => setSettings({ ...settings, defaultShell: e.target.value })}
            className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
          />
        </div>

        <div>
          <label htmlFor="ws-terminal-policy" className="block text-xs text-slate-300 mb-1.5">
            Terminal Approval Policy
          </label>
          <select
            id="ws-terminal-policy"
            value={settings.terminalApprovalPolicy || 'standard'}
            onChange={(e) =>
              setSettings({
                ...settings,
                terminalApprovalPolicy:
                  e.target.value === 'auto_safe' || e.target.value === 'strict_review_all'
                    ? e.target.value
                    : 'standard',
              })
            }
            className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
          >
            <option value="standard">Standard (Auto-run safe, review mutating)</option>
            <option value="auto_safe">Auto-Safe (Safe checks run directly)</option>
            <option value="strict_review_all">Strict (Require approval for all commands)</option>
          </select>
        </div>
      </div>

      <div className="space-y-3 text-xs text-slate-200">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.autoSyncVSCode}
            onChange={(e) => setSettings({ ...settings, autoSyncVSCode: e.target.checked })}
            className="mt-0.5 rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6]"
          />
          <div>
            <div className="font-medium">Auto-sync file edits to connected VS Code workspace</div>
            <div className="text-slate-400">
              Pushes file refresh notifications over the authenticated local bridge whenever
              SmartCode or the AI agent modifies files.
            </div>
          </div>
        </label>

        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.reviewChangesBeforeApply}
            onChange={(e) =>
              setSettings({ ...settings, reviewChangesBeforeApply: e.target.checked })
            }
            className="mt-0.5 rounded border-slate-600 bg-[#0B0F17] text-[#3B82F6]"
          />
          <div>
            <div className="font-medium">Stage AI file edits for diff inspection before applying</div>
            <div className="text-slate-400">
              AI proposals are held in Staged Changes so you can review line-by-line diffs and
              explicitly accept or reject each file edit.
            </div>
          </div>
        </label>
      </div>

      <div>
        <label htmlFor="ws-max-files" className="block text-xs text-slate-300 mb-1.5">
          Maximum Indexed Files (Large Repo Guard)
        </label>
        <input
          id="ws-max-files"
          type="number"
          min={500}
          max={50000}
          step={500}
          value={settings.maxIndexFiles}
          onChange={(e) =>
            setSettings({
              ...settings,
              maxIndexFiles: Number(e.target.value) || 12000,
            })
          }
          className="w-44 px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white"
        />
      </div>

      <div>
        <label htmlFor="ws-exclusions" className="block text-xs text-slate-300 mb-1.5">
          Additional Exclusion Patterns (one glob per line; .gitignore is always respected)
        </label>
        <textarea
          id="ws-exclusions"
          rows={4}
          value={excludedText}
          onChange={(e) => setExcludedText(e.target.value)}
          placeholder={'*.log\nfixtures/large-data/\ntmp/**'}
          className="w-full p-3 text-xs font-mono bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 placeholder:text-slate-600"
        />
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-emerald-400">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>
            Sensitive files (.env, .env.*, *.pem, *.key, SSH keys, credentials.json) are always
            excluded from AI context automatically.
          </span>
        </div>
      </div>

      <button
        type="submit"
        disabled={saving}
        className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5"
      >
        <Save className="w-3.5 h-3.5" />
        <span>{saving ? 'Saving Settings...' : 'Save Workspace Settings'}</span>
      </button>
    </form>
  );
}
