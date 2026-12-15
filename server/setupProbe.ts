/**
 * Real Host Environment Probe for the SmartCode First-Run Setup Wizard.
 * Never fabricates connected/installed states: checks real local binaries,
 * Node.js version, Git, VS Code CLI, official OpenAI Codex CLI & login status,
 * and writable workspace directories.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getCodexDetailedStatus } from './codex.ts';
import { getAppSetting, getDataDir, getWorkspacesDir, listProjects, setAppSetting } from './db.ts';
import { resolvePlatformBinary } from './windowsCompat.ts';
import type {
  SetupDependencyCheck,
  SetupEnvironmentReport,
  SetupWorkspaceCandidate,
} from '../src/types/smartcode.ts';

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function probeBinaryVersion(bin: string, args: string[]): { installed: boolean; version: string | null } {
  try {
    const out = execFileSync(bin, args, {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const firstLine = out.split(/\r?\n/)[0]?.trim() || 'installed';
    return { installed: true, version: firstLine };
  } catch {
    return { installed: false, version: null };
  }
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    fs.accessSync(dirPath, fs.constants.W_OK | fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function parseMajorNodeVersion(version: string): number {
  const match = version.replace(/^v/i, '').match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
}

export function probeHostEnvironment(): SetupEnvironmentReport {
  const nodeVersion = process.version;
  const nodeMajor = parseMajorNodeVersion(nodeVersion);
  const gitProbe = probeBinaryVersion(resolvePlatformBinary('git'), ['--version']);
  const codeProbe = probeBinaryVersion(resolvePlatformBinary('code'), ['--version']);
  const codexStatus = getCodexDetailedStatus();

  const dependencies: SetupDependencyCheck[] = [
    {
      id: 'node',
      name: 'Node.js Runtime (22+ LTS)',
      status: nodeMajor >= 22 ? 'ready' : 'outdated',
      detectedVersion: nodeVersion,
      details:
        nodeMajor >= 22
          ? `Node.js ${nodeVersion} detected with built-in node:sqlite support.`
          : `Detected ${nodeVersion}. SmartCode requires Node.js 22.x LTS or newer for built-in SQLite.`,
      requiredFor: 'Local SmartCode server, SQLite project memory, and test runner',
      installCommands:
        nodeMajor >= 22
          ? []
          : [
              'winget install --id OpenJS.NodeJS.LTS -e',
              'Or download Node.js 22 LTS from https://nodejs.org/',
            ],
    },
    {
      id: 'git',
      name: 'Git (Git for Windows)',
      status: gitProbe.installed ? 'ready' : 'missing',
      detectedVersion: gitProbe.version,
      details: gitProbe.installed
        ? `${gitProbe.version} detected and ready for local commits, branches, and GitHub clones.`
        : 'Git executable was not found on PATH.',
      requiredFor: 'Local version control, branch workflows, diffs, and GitHub cloning',
      installCommands: gitProbe.installed
        ? []
        : [
            'winget install --id Git.Git -e',
            'Or download Git for Windows from https://git-scm.com/download/win',
          ],
    },
    {
      id: 'vscode',
      name: 'Visual Studio Code & CLI (`code`)',
      status: codeProbe.installed ? 'ready' : 'missing',
      detectedVersion: codeProbe.version,
      details: codeProbe.installed
        ? `VS Code ${codeProbe.version} detected on PATH. Install the SmartCode VSIX to connect the live workspace bridge.`
        : 'VS Code CLI (`code` / `code.cmd`) was not detected on this host.',
      requiredFor: 'Live editor diagnostics, file watchers, and VS Code Extension Bridge',
      installCommands: codeProbe.installed
        ? ['code --install-extension release/smartcode-vscode-bridge-1.0.0.vsix']
        : [
            'winget install --id Microsoft.VisualStudioCode -e',
            'Enable "Add to PATH" during VS Code installation, then run: code --install-extension release/smartcode-vscode-bridge-1.0.0.vsix',
          ],
    },
    {
      id: 'codex_cli',
      name: 'Official OpenAI Codex CLI',
      status: codexStatus.cliInstalled ? 'ready' : 'missing',
      detectedVersion: codexStatus.cliVersion,
      details: codexStatus.cliInstalled
        ? `Official Codex CLI (${codexStatus.cliVersion}) detected on host.`
        : 'Official OpenAI Codex CLI (`codex`) is not installed on this host.',
      requiredFor: 'Local OpenAI Codex agent execution using official ChatGPT OAuth',
      installCommands: codexStatus.cliInstalled
        ? []
        : ['npm install -g @openai/codex', 'codex --version'],
    },
    {
      id: 'codex_auth',
      name: 'OpenAI Codex Authentication (ChatGPT OAuth)',
      status: codexStatus.chatGptOAuthAuthenticated ? 'ready' : 'unauthenticated',
      detectedVersion: codexStatus.chatGptOAuthAuthenticated ? 'Authenticated' : null,
      details: codexStatus.chatGptOAuthAuthenticated
        ? codexStatus.chatGptOAuthStatusText
        : `${codexStatus.chatGptOAuthStatusText} SmartCode never collects ChatGPT passwords or simulates login.`,
      requiredFor: 'Autonomous coding turns via your ChatGPT account (when CLOUD AI MODE is authorized)',
      installCommands: codexStatus.chatGptOAuthAuthenticated
        ? ['codex login status']
        : ['codex login', 'codex login status'],
    },
  ];

  const workspacesDir = getWorkspacesDir();
  const projects = listProjects();
  const candidateMap = new Map<string, SetupWorkspaceCandidate>();

  candidateMap.set(workspacesDir, {
    path: workspacesDir,
    label: 'Active SmartCode Workspaces Root',
    exists: fs.existsSync(workspacesDir),
    writable: isDirectoryWritable(workspacesDir),
    projectCount: projects.filter((p) => p.rootPath.startsWith(workspacesDir)).length,
  });

  const docsWorkspaces = path.join(os.homedir(), 'Documents', 'SmartCodeWorkspaces');
  if (!candidateMap.has(docsWorkspaces)) {
    const exists = fs.existsSync(docsWorkspaces);
    candidateMap.set(docsWorkspaces, {
      path: docsWorkspaces,
      label: 'Windows Default (Documents\\SmartCodeWorkspaces)',
      exists,
      writable: exists ? isDirectoryWritable(docsWorkspaces) : isDirectoryWritable(path.dirname(docsWorkspaces)),
      projectCount: projects.filter((p) => p.rootPath.startsWith(docsWorkspaces)).length,
    });
  }

  for (const proj of projects.slice(0, 6)) {
    if (!candidateMap.has(proj.rootPath)) {
      candidateMap.set(proj.rootPath, {
        path: proj.rootPath,
        label: `Project: ${proj.name}`,
        exists: fs.existsSync(proj.rootPath),
        writable: isDirectoryWritable(proj.rootPath),
        projectCount: 1,
      });
    }
  }

  const completed = getAppSetting('setup_wizard_completed') === 'true';
  const completedAt = getAppSetting('setup_wizard_completed_at');

  return {
    platform: process.platform,
    arch: process.arch,
    appVersion: readAppVersion(),
    setupCompleted: completed,
    setupCompletedAt: completedAt || null,
    dataDir: getDataDir(),
    workspacesDir,
    dependencies,
    workspaceDirectories: Array.from(candidateMap.values()),
    checkedAt: new Date().toISOString(),
  };
}

export function markSetupWizardCompleted(completed = true): SetupEnvironmentReport {
  setAppSetting('setup_wizard_completed', completed ? 'true' : 'false');
  setAppSetting('setup_wizard_completed_at', completed ? new Date().toISOString() : '');
  return probeHostEnvironment();
}
