import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, getProjectSettings } from './db.ts';
import { detectErrorsFromOutput } from './errorDetector.ts';
import { classifyCommandRisk } from './security.ts';
import { executeWorkspaceCommand } from './terminal.ts';
import type {
  DetectedVerificationWorkflow,
  VerificationRunResult,
} from '../src/types/smartcode.ts';

function readPackageJsonSafe(rootPath: string): {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
} | null {
  const pkgPath = path.join(rootPath, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
    };
  } catch {
    return null;
  }
}

function hasPythonTests(rootPath: string): boolean {
  if (
    fs.existsSync(path.join(rootPath, 'pytest.ini')) ||
    fs.existsSync(path.join(rootPath, 'pyproject.toml')) ||
    fs.existsSync(path.join(rootPath, 'setup.cfg'))
  ) {
    return true;
  }
  const testsDir = path.join(rootPath, 'tests');
  if (fs.existsSync(testsDir) && fs.statSync(testsDir).isDirectory()) {
    try {
      return fs.readdirSync(testsDir).some((f) => f.endsWith('.py'));
    } catch {
      return false;
    }
  }
  return false;
}

function inferScriptCategory(name: string): DetectedVerificationWorkflow['category'] {
  const lower = name.toLowerCase();
  if (lower.startsWith('test')) return 'test';
  if (lower.includes('lint')) return 'lint';
  if (lower.includes('typecheck') || lower === 'check' || lower === 'tsc') return 'typecheck';
  if (lower.includes('build') || lower.includes('compile')) return 'build';
  return 'script';
}

/**
 * Discovers real, runnable verification workflows directly from workspace manifests.
 * Never invents fake verification commands when no test/build scripts exist.
 */
export function detectProjectVerificationWorkflows(
  projectId: string,
): DetectedVerificationWorkflow[] {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');
  if (!fs.existsSync(project.rootPath)) return [];

  const settings = getProjectSettings(project.id);
  const workflows: DetectedVerificationWorkflow[] = [];
  const pkg = readPackageJsonSafe(project.rootPath);

  const pushWorkflow = (
    id: string,
    label: string,
    category: DetectedVerificationWorkflow['category'],
    command: string,
    sourceManifest: string,
  ) => {
    const risk = classifyCommandRisk(command, {
      workspaceRoot: project.rootPath,
      cwd: project.rootPath,
      approvalPolicy: settings.terminalApprovalPolicy ?? 'standard',
    });
    if (risk.blockedReason) return;
    workflows.push({
      id,
      label,
      category,
      command,
      cwd: project.rootPath,
      sourceManifest,
      classification: risk.classification,
      requiresApproval: risk.requiresApproval,
      approvalReason: risk.reasons,
    });
  };

  if (pkg?.scripts && typeof pkg.scripts === 'object') {
    const priorityOrder = ['test', 'typecheck', 'lint', 'build'];
    const entries = Object.entries(pkg.scripts).filter(
      ([name, val]) =>
        typeof val === 'string' &&
        val.trim().length > 0 &&
        !val.includes('no test specified'),
    );

    entries.sort(([a], [b]) => {
      const ia = priorityOrder.indexOf(a);
      const ib = priorityOrder.indexOf(b);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      }
      return a.localeCompare(b);
    });

    for (const [scriptName] of entries) {
      if (!/^[a-zA-Z0-9:_-]+$/.test(scriptName)) continue;
      const cat = inferScriptCategory(scriptName);
      if (cat === 'script' && !/^(verify|check|ci|package|format:check)/i.test(scriptName)) {
        continue;
      }
      const cmd = scriptName === 'test' ? 'npm test' : `npm run ${scriptName}`;
      pushWorkflow(`npm:${scriptName}`, `NPM: ${scriptName}`, cat, cmd, 'package.json');
    }
  }

  // Standalone TypeScript check if tsconfig.json exists and no npm typecheck script already exists
  if (
    fs.existsSync(path.join(project.rootPath, 'tsconfig.json')) &&
    !workflows.some((w) => w.category === 'typecheck') &&
    (fs.existsSync(path.join(project.rootPath, 'node_modules', '.bin', 'tsc')) ||
      pkg?.devDependencies?.['typescript'] ||
      pkg?.dependencies?.['typescript'])
  ) {
    pushWorkflow('tsc:noEmit', 'TypeScript Type Check', 'typecheck', 'npx tsc --noEmit', 'tsconfig.json');
  }

  // Python verification workflows if Python manifests or tests exist
  if (hasPythonTests(project.rootPath)) {
    const pyManifest = fs.existsSync(path.join(project.rootPath, 'pyproject.toml'))
      ? 'pyproject.toml'
      : fs.existsSync(path.join(project.rootPath, 'pytest.ini'))
        ? 'pytest.ini'
        : 'tests/*.py';
    pushWorkflow('py:pytest', 'Python Pytest', 'test', 'python3 -m pytest', pyManifest);
  }

  // Git repository status inspection
  if (fs.existsSync(path.join(project.rootPath, '.git'))) {
    pushWorkflow('git:status', 'Git Working Tree Status', 'git', 'git status', '.git');
  }

  return workflows;
}

/**
 * Executes a verification workflow or custom verification command through the full
 * terminal security & approval pipeline (never bypassing approval checks).
 */
export async function runVerificationWorkflow(
  projectId: string,
  input: {
    workflowId?: string;
    command?: string;
    cwd?: string;
    approved?: boolean;
    terminalSessionId?: string | null;
    sessionId?: string | null;
    taskId?: string | null;
    timeoutMs?: number;
  },
): Promise<VerificationRunResult> {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  let command = input.command?.trim() || '';
  let workflowId: string | null = input.workflowId || null;
  let cwd = input.cwd || project.rootPath;

  if (workflowId) {
    const detected = detectProjectVerificationWorkflows(projectId).find((w) => w.id === workflowId);
    if (!detected) {
      throw new Error(`Verification workflow "${workflowId}" was not found in this workspace.`);
    }
    command = detected.command;
    cwd = detected.cwd;
  }

  if (!command) {
    throw new Error('Verification workflowId or command is required.');
  }

  const execRes = await executeWorkspaceCommand({
    projectId: project.id,
    command,
    cwd,
    approved: input.approved,
    terminalSessionId: input.terminalSessionId,
    sessionId: input.sessionId,
    timeoutMs: input.timeoutMs ?? 60_000,
  });

  const log = execRes.log;
  const errorReport = detectErrorsFromOutput({
    command: log.command,
    stdout: log.stdout,
    stderr: log.stderr,
    exitCode: log.exitCode,
    taskId: input.taskId ?? null,
  });

  return {
    workflowId,
    command: log.command,
    cwd: log.cwd || cwd,
    startedAt: log.startedAt,
    finishedAt: log.finishedAt,
    durationMs: log.durationMs ?? 0,
    exitCode: log.exitCode,
    passed: log.status === 'completed' && log.exitCode === 0,
    status: log.status,
    output: log.stdout,
    stderr: log.stderr,
    log,
    approval: execRes.approval,
    errorReport,
  };
}
