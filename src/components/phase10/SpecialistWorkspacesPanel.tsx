import { useState } from 'react';
import {
  Check,
  Code2,
  Compass,
  Copy,
  Eye,
  FlaskConical,
  Hammer,
  ShieldAlert,
} from 'lucide-react';
import { phase10Api } from '../../lib/api';
import type {
  AiCodeReviewRecord,
  ArchitecturalProblem,
  CodeReviewScope,
  DuplicateCodeCluster,
  SecurityAuditReport,
  StagedChangeRecord,
} from '../../types/smartcode';

interface SpecialistWorkspacesPanelProps {
  projectId: string;
  latestSecurityAudit: SecurityAuditReport | null;
  onSecurityAuditCreated: (report: SecurityAuditReport) => void;
  onRefreshDashboard: () => void;
}

type SpecialistTab = 'architect' | 'developer' | 'tester' | 'security_auditor' | 'code_reviewer';

export function SpecialistWorkspacesPanel({
  projectId,
  latestSecurityAudit,
  onSecurityAuditCreated,
  onRefreshDashboard,
}: SpecialistWorkspacesPanelProps) {
  const [activeTab, setActiveTab] = useState<SpecialistTab>('architect');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Architect state
  const [archRequest, setArchRequest] = useState(
    'Analyze codebase structure, circular dependencies, duplicate blocks, and affected modules',
  );
  const [archTargetFiles, setArchTargetFiles] = useState('');
  const [archCreateTasks, setArchCreateTasks] = useState(false);
  const [archResult, setArchResult] = useState<{
    architectureSummary: string;
    frameworks: string[];
    entryPoints: string[];
    affectedFiles: string[];
    inconsistencies: ArchitecturalProblem[];
    duplicateBlocks: DuplicateCodeCluster[];
    circularDependencies: string[][];
    implementationPlan: Array<{ order: number; title: string; description: string; agentHint: string }>;
    recommendedVerificationCommand: string | null;
  } | null>(null);

  // Developer state
  const [devGoal, setDevGoal] = useState('');
  const [devFiles, setDevFiles] = useState('src/utils/exampleHelper.ts');
  const [devTemplate, setDevTemplate] = useState<'module' | 'route' | 'service' | 'test'>('module');
  const [devResult, setDevResult] = useState<{
    stagedChanges: StagedChangeRecord[];
    rejectedOperations: Array<{ path: string; reason: string }>;
    gitDiffPreview: string;
    manualChatGptPrompt: string;
    notes: string[];
  } | null>(null);
  const [copiedDevPrompt, setCopiedDevPrompt] = useState(false);

  // Tester state
  const [testerTargets, setTesterTargets] = useState('');
  const [testerGenerateTemplates, setTesterGenerateTemplates] = useState(false);
  const [testerExecuteApproved, setTesterExecuteApproved] = useState(false);
  const [testerResult, setTesterResult] = useState<{
    discoveredWorkflows: Array<{ id: string; label: string; command: string; category: string }>;
    coverageGaps: {
      totalSourceFiles: number;
      totalTestFiles: number;
      untestedFiles: Array<{ path: string; reason: string; suggestedTestPath: string }>;
    };
    generatedProposals: Array<{ id: string; testFilePath: string; framework: string }>;
    executionResult: { command: string; passed: boolean; exitCode: number | null; output: string; stderr: string } | null;
    verified: boolean;
    summary: string;
  } | null>(null);

  // Security Auditor state
  const [securityReport, setSecurityReport] = useState<SecurityAuditReport | null>(
    latestSecurityAudit,
  );

  // Code Reviewer state
  const [reviewScope, setReviewScope] = useState<CodeReviewScope>('files');
  const [reviewTargetRef, setReviewTargetRef] = useState('');
  const [reviewFiles, setReviewFiles] = useState('');
  const [reviewResult, setReviewResult] = useState<AiCodeReviewRecord | null>(null);

  const runArchitect = async () => {
    setBusy(true);
    setError(null);
    try {
      const files = archTargetFiles
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.runArchitect(projectId, {
        userRequest: archRequest.trim() || 'Inspect architecture',
        targetFiles: files.length > 0 ? files : undefined,
        createTasks: archCreateTasks,
      });
      setArchResult(res.result as typeof archResult);
      if (archCreateTasks) onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Architect agent failed');
    } finally {
      setBusy(false);
    }
  };

  const runDeveloper = async () => {
    setBusy(true);
    setError(null);
    try {
      const files = devFiles
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.runDeveloper(projectId, {
        goal: devGoal.trim() || 'Generate modular local starter code',
        targetFiles: files.length > 0 ? files : undefined,
        templateKind: devTemplate,
      });
      setDevResult(res.result);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Developer agent failed');
    } finally {
      setBusy(false);
    }
  };

  const runTester = async () => {
    setBusy(true);
    setError(null);
    try {
      const targets = testerTargets
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.runTester(projectId, {
        executeTests: testerExecuteApproved,
        approved: testerExecuteApproved,
        generateTemplatesForUntested: testerGenerateTemplates,
        targetFiles: targets.length > 0 ? targets : undefined,
      });
      setTesterResult(res.report as typeof testerResult);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tester agent failed');
    } finally {
      setBusy(false);
    }
  };

  const runSecurityAudit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await phase10Api.runSecurityAudit(projectId);
      setSecurityReport(res.report);
      onSecurityAuditCreated(res.report);
      onRefreshDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Security audit failed');
    } finally {
      setBusy(false);
    }
  };

  const runCodeReview = async () => {
    setBusy(true);
    setError(null);
    try {
      const files = reviewFiles
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await phase10Api.runCodeReview(projectId, {
        scope: reviewScope,
        targetRef: reviewTargetRef.trim() || null,
        filePaths: files.length > 0 ? files : undefined,
      });
      setReviewResult(res.review);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code review failed');
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ id: SpecialistTab; label: string; icon: typeof Compass }> = [
    { id: 'architect', label: 'AI Architect', icon: Compass },
    { id: 'developer', label: 'AI Developer', icon: Hammer },
    { id: 'tester', label: 'AI Tester', icon: FlaskConical },
    { id: 'security_auditor', label: 'Security Auditor', icon: ShieldAlert },
    { id: 'code_reviewer', label: 'Code Reviewer', icon: Eye },
  ];

  const activeSecurity = securityReport || latestSecurityAudit;

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 pb-3">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setError(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                  : 'bg-[#111827] border-slate-800 text-slate-300 hover:bg-[#0E1420]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
        >
          {error}
        </div>
      )}

      {/* 1. AI Architect */}
      {activeTab === 'architect' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <section className="xl:col-span-5 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">AI Architect Agent (Read-Only)</h3>
            <p className="text-slate-400">
              Analyzes project structure, dependency edges, duplicate code clusters, database
              relations, and Knowledge Graph consistency without calling any external API.
            </p>
            <textarea
              aria-label="Architectural request"
              rows={3}
              value={archRequest}
              onChange={(e) => setArchRequest(e.target.value)}
              className="w-full p-2.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white focus:outline-none focus:border-[#3B82F6]"
            />
            <input
              aria-label="Target files"
              type="text"
              value={archTargetFiles}
              onChange={(e) => setArchTargetFiles(e.target.value)}
              placeholder="Optional target files (comma-separated)"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={archCreateTasks}
                onChange={(e) => setArchCreateTasks(e.target.checked)}
                className="accent-[#2563EB]"
              />
              <span>Also decompose blueprint into Tracked Tasks</span>
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runArchitect()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
            >
              {busy ? 'Analyzing...' : 'Run Architect Analysis'}
            </button>
          </section>

          <section className="xl:col-span-7 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
            {!archResult ? (
              <div className="text-slate-400">
                Run Architect Analysis to inspect implementation steps, affected files, duplicate
                clusters, and architectural inconsistencies.
              </div>
            ) : (
              <>
                <div>
                  <div className="font-semibold text-white mb-1">Architecture Summary</div>
                  <p className="text-slate-300">{archResult.architectureSummary}</p>
                </div>
                <div className="grid grid-cols-3 gap-2.5 tabular-nums">
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Affected Files</div>
                    <div className="text-lg font-semibold text-white">
                      {archResult.affectedFiles.length}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Inconsistencies</div>
                    <div className="text-lg font-semibold text-amber-300">
                      {archResult.inconsistencies.length}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Duplicate Clusters</div>
                    <div className="text-lg font-semibold text-sky-300">
                      {archResult.duplicateBlocks.length}
                    </div>
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="font-semibold text-white">Implementation Plan</div>
                  {archResult.implementationPlan.map((step) => (
                    <div
                      key={step.order}
                      className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-white">
                          {step.order}. {step.title}
                        </span>
                        <span className="font-mono text-[10px] text-[#60A5FA]">{step.agentHint}</span>
                      </div>
                      <p className="text-slate-400">{step.description}</p>
                    </div>
                  ))}
                </div>
                {archResult.inconsistencies.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-amber-300">
                      Architectural Inconsistencies
                    </div>
                    {archResult.inconsistencies.slice(0, 6).map((p) => (
                      <div
                        key={p.id}
                        className="p-2.5 bg-amber-950/20 border border-amber-800/50 rounded-lg"
                      >
                        <div className="font-medium text-amber-200">
                          [{p.severity}] {p.title}
                        </div>
                        <div className="text-slate-300 mt-0.5">{p.description}</div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* 2. AI Developer */}
      {activeTab === 'developer' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <section className="xl:col-span-5 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">AI Developer Agent (Staging-Only)</h3>
            <p className="text-slate-400">
              Prepares workspace-confined starter templates and diffs into the approval staging queue
              plus a copyable ChatGPT Free prompt. Never modifies files directly.
            </p>
            <textarea
              aria-label="Developer task goal"
              rows={3}
              value={devGoal}
              onChange={(e) => setDevGoal(e.target.value)}
              placeholder="Goal (e.g., Create safe input validator helper)"
              className="w-full p-2.5 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <input
              aria-label="Target file path"
              type="text"
              value={devFiles}
              onChange={(e) => setDevFiles(e.target.value)}
              placeholder="Target relative path (e.g., src/utils/validator.ts)"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <select
              aria-label="Template kind"
              value={devTemplate}
              onChange={(e) =>
                setDevTemplate(e.target.value as 'module' | 'route' | 'service' | 'test')
              }
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
            >
              <option value="module">Module Scaffold</option>
              <option value="service">Service Class Scaffold</option>
              <option value="route">Route Handler Scaffold</option>
              <option value="test">Unit Test Scaffold</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runDeveloper()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
            >
              {busy ? 'Staging...' : 'Stage Template & Export Prompt'}
            </button>
          </section>

          <section className="xl:col-span-7 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
            {!devResult ? (
              <div className="text-slate-400">
                Run the Developer Agent to stage diffs into the History & Approvals queue and
                generate a secret-free ChatGPT Free prompt.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Staged Changes ({devResult.stagedChanges.length})
                  </span>
                  {devResult.rejectedOperations.length > 0 && (
                    <span className="text-rose-400">
                      Rejected unsafe paths: {devResult.rejectedOperations.length}
                    </span>
                  )}
                </div>
                {devResult.notes.map((n, i) => (
                  <div key={i} className="text-slate-300">
                    · {n}
                  </div>
                ))}
                {devResult.gitDiffPreview && (
                  <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] font-mono text-slate-300 overflow-x-auto max-h-52">
                    {devResult.gitDiffPreview}
                  </pre>
                )}
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sky-300">
                      Manual ChatGPT Free Prompt (Secret-Free)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(devResult.manualChatGptPrompt);
                        setCopiedDevPrompt(true);
                        setTimeout(() => setCopiedDevPrompt(false), 1800);
                      }}
                      className="px-2.5 py-1 text-[11px] bg-[#0B0F17] border border-slate-700 text-slate-200 rounded flex items-center gap-1"
                    >
                      {copiedDevPrompt ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedDevPrompt ? 'Copied' : 'Copy Prompt'}</span>
                    </button>
                  </div>
                  <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] font-mono text-slate-300 overflow-x-auto max-h-48 whitespace-pre-wrap">
                    {devResult.manualChatGptPrompt}
                  </pre>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* 3. AI Tester */}
      {activeTab === 'tester' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <section className="xl:col-span-5 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">AI Tester Agent</h3>
            <p className="text-slate-400">
              Discovers project test suites, reports untested source modules, optionally stages test
              templates, and runs approved test commands via Phase 7 without fabricating results.
            </p>
            <input
              aria-label="Target untested files"
              type="text"
              value={testerTargets}
              onChange={(e) => setTesterTargets(e.target.value)}
              placeholder="Optional target files for test templates"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
            />
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={testerGenerateTemplates}
                onChange={(e) => setTesterGenerateTemplates(e.target.checked)}
                className="accent-[#2563EB]"
              />
              <span>Stage unit test templates for untested modules</span>
            </label>
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={testerExecuteApproved}
                onChange={(e) => setTesterExecuteApproved(e.target.checked)}
                className="accent-[#2563EB]"
              />
              <span>Approve executing primary discovered test suite</span>
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runTester()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg"
            >
              {busy ? 'Running Tester...' : 'Run Tester Agent'}
            </button>
          </section>

          <section className="xl:col-span-7 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
            {!testerResult ? (
              <div className="text-slate-400">
                Run Tester Agent to inspect verification workflows, coverage gaps, and real test
                execution output.
              </div>
            ) : (
              <>
                <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200">
                  {testerResult.summary}
                </div>
                <div className="grid grid-cols-3 gap-2.5 tabular-nums">
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Workflows</div>
                    <div className="text-lg font-semibold text-white">
                      {testerResult.discoveredWorkflows.length}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Source / Test Files</div>
                    <div className="text-lg font-semibold text-white">
                      {testerResult.coverageGaps.totalSourceFiles} /{' '}
                      {testerResult.coverageGaps.totalTestFiles}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg">
                    <div className="text-slate-400 text-[11px]">Untested Modules</div>
                    <div className="text-lg font-semibold text-amber-300">
                      {testerResult.coverageGaps.untestedFiles.length}
                    </div>
                  </div>
                </div>
                {testerResult.executionResult && (
                  <div className="space-y-1.5">
                    <div
                      className={`font-semibold ${
                        testerResult.executionResult.passed ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      Command: {testerResult.executionResult.command} ·{' '}
                      {testerResult.executionResult.passed ? 'PASSED' : 'FAILED'}
                    </div>
                    <pre className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg text-[11px] font-mono text-slate-300 overflow-x-auto max-h-48">
                      {testerResult.executionResult.output ||
                        testerResult.executionResult.stderr ||
                        '(no output)'}
                    </pre>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* 4. AI Security Auditor */}
      {activeTab === 'security_auditor' && (
        <div className="space-y-4">
          <div className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="space-y-1 max-w-2xl">
              <h3 className="text-sm font-semibold text-white">AI Security Auditor Agent</h3>
              <p className="text-slate-400">
                Scans project files locally for exposed secrets, unsafe sinks (`eval`, `new Function`),
                command/SQL/XSS injection patterns, and insecure configs. Evidence previews are always
                masked; `.env` contents are never read.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runSecurityAudit()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg shrink-0"
            >
              {busy ? 'Scanning...' : 'Run Security Audit'}
            </button>
          </div>

          {activeSecurity && (
            <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">
                    Security Score: <span className="tabular-nums">{activeSecurity.score}/100</span>
                  </div>
                  <div className="text-slate-400 mt-0.5">{activeSecurity.summary}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="px-2 py-1 rounded bg-rose-950/40 border border-rose-800/60 text-rose-300">
                    Critical: {activeSecurity.countsBySeverity.critical}
                  </span>
                  <span className="px-2 py-1 rounded bg-amber-950/40 border border-amber-800/60 text-amber-300">
                    High: {activeSecurity.countsBySeverity.high}
                  </span>
                  <span className="px-2 py-1 rounded bg-sky-950/40 border border-sky-800/60 text-sky-300">
                    Medium: {activeSecurity.countsBySeverity.medium}
                  </span>
                </div>
              </div>

              {activeSecurity.findings.length === 0 ? (
                <div className="p-4 bg-emerald-950/20 border border-emerald-800/50 rounded-lg text-emerald-300">
                  No static security findings detected across {activeSecurity.filesScanned} scanned
                  file(s).
                </div>
              ) : (
                <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                  {activeSecurity.findings.map((f) => (
                    <div
                      key={f.id}
                      className="p-3.5 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">{f.title}</span>
                        <span className="font-mono text-[11px] uppercase text-amber-300">
                          {f.severity} · {f.category}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-[#60A5FA]">
                        {f.filePath}
                        {f.line ? `:${f.line}` : ''}
                      </div>
                      <p className="text-slate-300">{f.description}</p>
                      {f.evidencePreview && (
                        <pre className="p-2 bg-[#111827] border border-slate-800 rounded text-[11px] font-mono text-slate-400 overflow-x-auto">
                          {f.evidencePreview}
                        </pre>
                      )}
                      <div className="text-[11px] text-emerald-300">
                        Remediation: {f.remediation}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 5. AI Code Reviewer */}
      {activeTab === 'code_reviewer' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <section className="xl:col-span-5 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">AI Code Reviewer Agent (Read-Only)</h3>
            <p className="text-slate-400">
              Reviews workspace files, staged/unstaged Git diffs, commits, or PR drafts locally for
              maintainability, error-handling gaps, duplication, and security issues.
            </p>
            <select
              aria-label="Review scope"
              value={reviewScope}
              onChange={(e) => setReviewScope(e.target.value as CodeReviewScope)}
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-[#3B82F6]"
            >
              <option value="files">Selected / Project Files</option>
              <option value="unstaged">Unstaged Git Changes</option>
              <option value="staged">Staged Git Changes</option>
              <option value="commit">Specific Commit Ref</option>
              <option value="pr">PR Draft</option>
            </select>
            {(reviewScope === 'commit' || reviewScope === 'pr') && (
              <input
                aria-label="Commit or PR reference"
                type="text"
                value={reviewTargetRef}
                onChange={(e) => setReviewTargetRef(e.target.value)}
                placeholder={reviewScope === 'commit' ? 'Commit SHA (e.g., HEAD)' : 'PR draft ID'}
                className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500"
              />
            )}
            <input
              aria-label="Specific file paths"
              type="text"
              value={reviewFiles}
              onChange={(e) => setReviewFiles(e.target.value)}
              placeholder="Optional file paths (comma-separated)"
              className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white font-mono placeholder:text-slate-500"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void runCodeReview()}
              className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg flex items-center gap-1.5"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>{busy ? 'Reviewing...' : 'Run Local Code Review'}</span>
            </button>
          </section>

          <section className="xl:col-span-7 p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4 text-xs">
            {!reviewResult ? (
              <div className="text-slate-400">
                Run Code Reviewer Agent to inspect quality score, findings, and concrete fixes.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">
                    Overall Score:{' '}
                    <span className="tabular-nums text-emerald-400">
                      {reviewResult.overallScore}/100
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {reviewResult.filesReviewed.length} file(s) reviewed
                  </span>
                </div>
                <p className="text-slate-300">{reviewResult.summary}</p>
                {reviewResult.findings.length === 0 ? (
                  <div className="p-3 bg-emerald-950/20 border border-emerald-800/50 rounded-lg text-emerald-300">
                    No issues reported in this review scope.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                    {reviewResult.findings.map((finding) => (
                      <div
                        key={finding.id}
                        className="p-3 bg-[#0B0F17] border border-slate-800 rounded-lg space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-white">{finding.title}</span>
                          <span className="font-mono text-[10px] uppercase text-amber-300">
                            {finding.severity} · {finding.category}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-[#60A5FA]">
                          {finding.filePath}
                          {finding.lineStart ? `:${finding.lineStart}` : ''}
                        </div>
                        <p className="text-slate-300">{finding.explanation}</p>
                        <div className="text-[11px] text-emerald-300">
                          Fix: {finding.suggestedFix}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
