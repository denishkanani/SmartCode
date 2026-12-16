import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const testTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-phase12-ext-'));
process.env['SMARTCODE_DATA_DIR'] = path.join(testTempRoot, 'data');
process.env['SMARTCODE_WORKSPACES_DIR'] = path.join(testTempRoot, 'workspaces');

import { createApp } from '../server.ts';
import {
  createProjectRecord,
  getIdeLayoutPreferences,
  getKeyboardShortcuts,
  resetDbForTests,
  resetIdeLayoutPreferences,
  resetKeyboardShortcuts,
  saveIdeLayoutPreferences,
  saveKeyboardShortcuts,
} from '../server/db.ts';
import {
  getRegisteredExtensions,
  installLocalExtensionManifest,
  saveExtensionSettings,
  seedBuiltinExtensionsIfNeeded,
  toggleExtensionState,
  uninstallLocalExtension,
  validateExtensionManifest,
} from '../server/extensions.ts';
import {
  createProjectFromTemplate,
  listProjectTemplates,
  previewProjectFromTemplate,
} from '../server/templates.ts';
import {
  createTerminalSession,
  getTerminalCommandHistory,
  renameTerminalSession,
  resizeTerminalSession,
  startStreamingWorkspaceCommand,
} from '../server/terminal.ts';

test.after(() => {
  resetDbForTests();
  fs.rmSync(testTempRoot, { recursive: true, force: true });
});

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function registerAdmin(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Phase12 Admin',
      email: 'phase12@example.com',
      password: 'StrongPassword123!',
    }),
  });
  const body = (await res.json()) as { token?: string };
  assert.equal(res.status, 201);
  assert(body.token);
  return body.token;
}

test('Phase 12.5: Local extensions system validates manifests, blocks arbitrary code fields, and persists settings', () => {
  resetDbForTests();
  seedBuiltinExtensionsIfNeeded();

  const builtins = getRegisteredExtensions();
  assert(builtins.length >= 3);
  assert(builtins.some((e) => e.id === 'smartcode.ide-typescript-tools'));

  // Reject executable code fields
  assert.throws(
    () =>
      validateExtensionManifest({
        id: 'unsafe.plugin',
        name: 'Unsafe',
        version: '1.0.0',
        minSmartCodeVersion: '1.0.0',
        permissions: ['workspace:read'],
        main: './evil.js',
      }),
    /Security policy violation|executable field/i,
  );

  // Reject unknown permissions
  assert.throws(
    () =>
      validateExtensionManifest({
        id: 'bad.perms',
        name: 'Bad Perms',
        version: '1.0.0',
        minSmartCodeVersion: '1.0.0',
        permissions: ['fs:root_delete'],
      }),
    /not allowed/i,
  );

  // Reject incompatible version
  assert.throws(
    () =>
      validateExtensionManifest({
        id: 'future.pack',
        name: 'Future Pack',
        version: '1.0.0',
        minSmartCodeVersion: '9.0.0',
        permissions: ['workspace:read'],
      }),
    /Incompatible extension/i,
  );

  // Install valid declarative manifest, configure, toggle, uninstall
  const installed = installLocalExtensionManifest({
    id: 'local.custom-eslint-pack',
    name: 'Local Lint Rules Pack',
    version: '1.2.0',
    description: 'Declarative rule toggles only',
    author: 'Tester',
    minSmartCodeVersion: '1.0.0',
    permissions: ['workspace:read', 'diagnostics:read'],
    contributes: {
      commands: [{ id: 'custom.check', title: 'Check Rules' }],
      settings: [{ key: 'strictMode', label: 'Strict', type: 'boolean', defaultValue: true }],
    },
  });
  assert.equal(installed.enabled, true);
  assert.equal(installed.settingsValues['strictMode'], true);

  const toggled = toggleExtensionState(installed.id, false);
  assert.equal(toggled.enabled, false);

  const updated = saveExtensionSettings(installed.id, { strictMode: false });
  assert.equal(updated.settingsValues['strictMode'], false);

  const removed = uninstallLocalExtension(installed.id);
  assert.equal(removed.deleted, true);
});

test('Phase 12.6: Local project templates list 7 starters, detect conflicts, and scaffold safely inside workspaces', () => {
  resetDbForTests();
  const templates = listProjectTemplates();
  const expectedIds = [
    'nodejs',
    'react_vite',
    'express',
    'python',
    'python_fastapi',
    'html_css_js',
    'typescript',
  ];
  for (const id of expectedIds) {
    assert(templates.some((t) => t.id === id), `Missing template: ${id}`);
  }

  const preview = previewProjectFromTemplate({
    templateId: 'typescript',
    projectName: 'Starter TS Service',
    destinationDirName: 'starter-ts-service',
  });
  assert.equal(preview.canCreate, true);
  assert.equal(preview.conflicts.length, 0);

  // Must require explicit confirmation
  assert.throws(
    () =>
      createProjectFromTemplate({
        templateId: 'typescript',
        projectName: 'Starter TS Service',
        destinationDirName: 'starter-ts-service',
        confirmed: false,
      }),
    /confirmation is required/i,
  );

  const created = createProjectFromTemplate({
    templateId: 'typescript',
    projectName: 'Starter TS Service',
    destinationDirName: 'starter-ts-service',
    confirmed: true,
  });
  assert(created.createdFiles.includes('package.json'));
  assert(fs.existsSync(path.join(created.project.rootPath, 'src/index.ts')));

  // Conflict check prevents overwriting existing directory
  const secondPreview = previewProjectFromTemplate({
    templateId: 'typescript',
    projectName: 'Starter TS Service',
    destinationDirName: 'starter-ts-service',
  });
  assert.equal(secondPreview.canCreate, false);
  assert(secondPreview.conflicts.length > 0);
});

test('Phase 12.7: Terminal session rename, resize bounds, searchable redacted history, and approval gates', async () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'term-p12');
  fs.mkdirSync(wsDir, { recursive: true });
  const project = createProjectRecord({ name: 'Term P12', customPath: wsDir });

  const session = createTerminalSession({ projectId: project.id, title: 'Build Runner' });
  const renamed = renameTerminalSession(project.id, session.id, 'Test Watchers');
  assert.equal(renamed.title, 'Test Watchers');

  const resized = resizeTerminalSession(project.id, session.id, 999, 2);
  assert.equal(resized.cols, 400);
  assert.equal(resized.rows, 5);

  // High-risk command still requires approval gate
  const highRisk = await startStreamingWorkspaceCommand({
    projectId: project.id,
    command: 'rm -rf ./tmp-folder',
    terminalSessionId: session.id,
    approved: false,
  });
  assert.equal(highRisk.log.status, 'pending_approval');

  // Safe command logs into searchable history
  const safeRun = await startStreamingWorkspaceCommand({
    projectId: project.id,
    command: 'echo smartcode_phase12_token_check',
    terminalSessionId: session.id,
  });
  assert.equal(safeRun.log.status, 'running');
  await new Promise((r) => setTimeout(r, 400));

  const history = getTerminalCommandHistory(project.id, { search: 'smartcode_phase12' });
  assert(history.some((h) => h.command.includes('smartcode_phase12_token_check')));
});

test('Phase 12.8: Shortcuts, layout preferences, Git hunk/diff endpoints, and real Dashboard metrics API', async () => {
  resetDbForTests();
  const wsDir = path.join(process.env['SMARTCODE_WORKSPACES_DIR']!, 'api-p12');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'src', 'app.ts'), 'export const v = 1;\n', 'utf8');
  execFileSync('git', ['init'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, stdio: 'ignore' });

  // Modify file so Git status & diff exist
  fs.writeFileSync(path.join(wsDir, 'src', 'app.ts'), 'export const v = 2;\nexport const w = 3;\n', 'utf8');
  const project = createProjectRecord({ name: 'API P12', customPath: wsDir });

  // Layout preferences & keyboard shortcuts unit checks
  const savedLayout = saveIdeLayoutPreferences({ explorerWidth: 340, editorFocusMode: true });
  assert.equal(savedLayout.explorerWidth, 340);
  assert.equal(savedLayout.editorFocusMode, true);
  assert.equal(getIdeLayoutPreferences().explorerWidth, 340);
  const resetLayout = resetIdeLayoutPreferences();
  assert.equal(resetLayout.editorFocusMode, false);

  assert.throws(
    () =>
      saveKeyboardShortcuts([
        { commandId: 'command_palette', keys: 'Ctrl+P' },
        { commandId: 'quick_open', keys: 'Ctrl+P' },
      ]),
    /Duplicate keyboard shortcut/i,
  );
  const customShortcuts = saveKeyboardShortcuts([{ commandId: 'toggle_focus_mode', keys: 'Ctrl+Alt+M' }]);
  assert.equal(
    customShortcuts.find((s) => s.commandId === 'toggle_focus_mode')?.keys,
    'Ctrl+Alt+M',
  );
  assert.equal(getKeyboardShortcuts().find((s) => s.commandId === 'toggle_focus_mode')?.keys, 'Ctrl+Alt+M');
  resetKeyboardShortcuts();

  // HTTP API verification
  const srv = await startTestServer();
  try {
    const token = await registerAdmin(srv.baseUrl);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const dashRes = await fetch(`${srv.baseUrl}/api/dashboard?projectId=${encodeURIComponent(project.id)}`, {
      headers,
    });
    assert.equal(dashRes.status, 200);
    const dashBody = (await dashRes.json()) as {
      recentProjects: Array<{ id: string }>;
      openTerminalSessionsCount: number;
      failedTestsCount: number;
      recentlyOpenedFiles: Array<{ path: string }>;
    };
    assert(Array.isArray(dashBody.recentProjects));
    assert(dashBody.recentProjects.some((p) => p.id === project.id));
    assert.equal(typeof dashBody.openTerminalSessionsCount, 'number');
    assert.equal(typeof dashBody.failedTestsCount, 'number');

    const diffRes = await fetch(
      `${srv.baseUrl}/api/projects/${encodeURIComponent(project.id)}/git/diff?filePath=src/app.ts`,
      { headers },
    );
    assert.equal(diffRes.status, 200);
    const diffJson = (await diffRes.json()) as { diff: { diffText: string } };
    assert(diffJson.diff.diffText.includes('+export const v = 2;'));
  } finally {
    await srv.close();
  }
});

test('Phase 12.9: Strict Zero-External-AI-API policy holds across all new Phase 12 modules', () => {
  const phase12Files = [
    'server/ideSearch.ts',
    'server/codeNavigation.ts',
    'server/diagnostics.ts',
    'server/extensions.ts',
    'server/templates.ts',
    'src/components/ide/CodeEditorPane.tsx',
    'src/components/ide/FileExplorerPanel.tsx',
    'src/components/ide/CommandPaletteModal.tsx',
    'src/components/ide/CodeNavigationPanel.tsx',
    'src/components/ide/WorkspaceSearchPanel.tsx',
    'src/components/ide/DiagnosticsPanel.tsx',
  ];
  const forbiddenPattern = /@google\/genai|\bopenai\b|@anthropic-ai\/sdk|generativelanguage\.googleapis\.com|api\.openai\.com/i;
  for (const rel of phase12Files) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(
      forbiddenPattern.test(content),
      false,
      `Forbidden external AI reference detected in ${rel}`,
    );
  }
});
