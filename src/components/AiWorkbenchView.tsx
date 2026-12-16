import { useState } from 'react';
import {
  Bot,
  Bug,
  Cpu,
  Eye,
  FlaskConical,
  ListChecks,
  Network,
} from 'lucide-react';
import { CodebaseIntelligencePanel } from './ai/CodebaseIntelligencePanel';
import { AiAgentPlansPanel } from './ai/AiAgentPlansPanel';
import { AiDebuggerPanel } from './ai/AiDebuggerPanel';
import { AiCodeReviewPanel } from './ai/AiCodeReviewPanel';
import { AiTaskPlannerPanel } from './ai/AiTaskPlannerPanel';
import { AiTestGeneratorPanel } from './ai/AiTestGeneratorPanel';
import { ModelOrchestrationPanel } from './ai/ModelOrchestrationPanel';
import type { ExecutionMode, ProjectRecord } from '../types/smartcode';

export type AiWorkbenchTab =
  | 'intelligence'
  | 'agent'
  | 'debugger'
  | 'review'
  | 'planner'
  | 'tests'
  | 'models';

interface AiWorkbenchViewProps {
  project: ProjectRecord | null;
  executionMode: ExecutionMode;
  onRefreshDashboard: () => void;
}

const WORKBENCH_TABS: Array<{ id: AiWorkbenchTab; label: string; icon: typeof Network }> = [
  { id: 'intelligence', label: 'Codebase Intelligence', icon: Network },
  { id: 'agent', label: 'Agent & Q&A', icon: Bot },
  { id: 'debugger', label: 'AI Debugger', icon: Bug },
  { id: 'review', label: 'Code Review', icon: Eye },
  { id: 'planner', label: 'Task Planner', icon: ListChecks },
  { id: 'tests', label: 'Test Generator', icon: FlaskConical },
  { id: 'models', label: 'Models & Usage', icon: Cpu },
];

export function AiWorkbenchView({
  project,
  executionMode,
  onRefreshDashboard,
}: AiWorkbenchViewProps) {
  const [activeTab, setActiveTab] = useState<AiWorkbenchTab>('intelligence');

  if (!project) {
    return (
      <div className="p-8 bg-[#111827] border border-slate-800/80 rounded-xl text-sm text-slate-400">
        Select or create a project workspace in My Projects to use the AI Workbench.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Workbench Header + Tab Bar */}
      <section className="p-5 bg-[#111827] border border-slate-800/80 rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-white">
              Advanced AI Workbench — {project.name}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Architecture intelligence, bounded coding agent plans, deep debugging, read-only code review, dependency task planning, test synthesis, and model orchestration.
            </p>
          </div>
          <span
            className={`text-xs font-mono shrink-0 ${
              executionMode === 'local' ? 'text-emerald-400' : 'text-amber-400'
            }`}
          >
            {executionMode === 'local' ? 'LOCAL MODE' : 'CLOUD AI MODE'}
          </span>
        </div>

        <div
          role="tablist"
          aria-label="AI Workbench Modules"
          className="flex flex-wrap items-center gap-1.5 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg"
        >
          {WORKBENCH_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  selected
                    ? 'bg-[#1E293B] text-white'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-[#3B82F6]' : 'text-slate-500'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {activeTab === 'intelligence' && (
        <CodebaseIntelligencePanel projectId={project.id} projectName={project.name} />
      )}
      {activeTab === 'agent' && (
        <AiAgentPlansPanel
          projectId={project.id}
          activeSessionId={project.activeSessionId}
          executionMode={executionMode}
          onRefreshDashboard={onRefreshDashboard}
        />
      )}
      {activeTab === 'debugger' && <AiDebuggerPanel projectId={project.id} />}
      {activeTab === 'review' && <AiCodeReviewPanel projectId={project.id} />}
      {activeTab === 'planner' && (
        <AiTaskPlannerPanel
          projectId={project.id}
          activeSessionId={project.activeSessionId}
          onRefreshDashboard={onRefreshDashboard}
        />
      )}
      {activeTab === 'tests' && (
        <AiTestGeneratorPanel projectId={project.id} onRefreshDashboard={onRefreshDashboard} />
      )}
      {activeTab === 'models' && <ModelOrchestrationPanel projectId={project.id} />}
    </div>
  );
}
