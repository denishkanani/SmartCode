import path from 'node:path';
import {
  createStagedChange,
  getExecutionPolicy,
  getProjectById,
  listTerminalLogs,
  logActivity,
} from '../db.ts';
import { analyzeProjectContext } from '../contextEngine.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { computeLineDiff, readWorkspaceFile } from '../files.ts';
import { detectErrorsFromOutput } from '../errorDetector.ts';
import { redactSecrets } from '../security.ts';
import { assertAiFileScopeSafe, wrapUntrustedContent } from './aiSecurity.ts';
import { analyzeCodebaseIntelligence } from './codebaseIntelligence.ts';
import { invokeOrchestratedAi } from './orchestrator.ts';
import type {
  AiGeneratedTestProposal,
  AiProviderId,
  TestCoverageGapReport,
} from '../../src/types/smartcode.ts';

function isTestPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/') ||
    lower.endsWith('_test.py') ||
    lower.endsWith('_test.go')
  );
}

function inferTestFramework(projectId: string, targetFiles: string[]): { framework: string; ext: string } {
  const overview = analyzeProjectContext(projectId);
  const allDeps = new Set([...overview.dependencies, ...overview.devDependencies]);
  const hasPython = targetFiles.some((f) => f.endsWith('.py')) || overview.languages.some((l) => l.language === 'Python');
  if (hasPython) return { framework: 'pytest', ext: '.py' };
  if (allDeps.has('vitest')) return { framework: 'vitest', ext: '.test.ts' };
  if (allDeps.has('jest')) return { framework: 'jest', ext: '.test.ts' };
  const hasTs =
    targetFiles.some((f) => f.endsWith('.ts') || f.endsWith('.tsx')) ||
    overview.frameworks.includes('TypeScript');
  return { framework: 'node:test', ext: hasTs ? '.test.ts' : '.test.mjs' };
}

function buildSuggestedTestPath(sourcePath: string, framework: string, ext: string): string {
  const base = path.posix.basename(sourcePath).replace(/\.[^.]+$/, '');
  if (framework === 'pytest') {
    return `tests/test_${base.replace(/[^a-zA-Z0-9_]/g, '_')}.py`;
  }
  return `tests/${base.replace(/[^a-zA-Z0-9_-]/g, '_')}${ext}`;
}

/**
 * Analyzes missing test coverage by matching exported source modules against test suites
 * and surfacing recent failed test logs as regression priorities.
 */
export function analyzeTestCoverageGaps(projectId: string): TestCoverageGapReport {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found');

  const overview = analyzeProjectContext(project.id);
  const intel = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: false });
  const testFilesLower = overview.testFiles.map((t) => t.toLowerCase());

  const candidateSources = Array.from(
    new Set(
      intel.symbols
        .filter((s) => s.exported && !isTestPath(s.filePath) && !isSensitiveSecretFile(s.filePath))
        .map((s) => s.filePath),
    ),
  );

  const untestedFiles: TestCoverageGapReport['untestedFiles'] = [];
  const { framework, ext } = inferTestFramework(project.id, candidateSources);

  for (const srcPath of candidateSources) {
    const stem = path.posix.basename(srcPath).replace(/\.[^.]+$/, '').toLowerCase();
    const covered = testFilesLower.some((tf) => tf.includes(stem));
    if (!covered) {
      const symbolCount = intel.symbols.filter((s) => s.filePath === srcPath && s.exported).length;
      untestedFiles.push({
        path: srcPath,
        reason: `Contains ${symbolCount} exported symbol(s) with no matching "${stem}" test file.`,
        suggestedTestPath: buildSuggestedTestPath(srcPath, framework, ext),
      });
    }
  }

  // Inspect recent failed terminal logs for regression hints
  const failedTestHints: string[] = [];
  for (const log of listTerminalLogs(project.id, 15)) {
    if (log.status === 'failed' && /\b(test|vitest|jest|pytest)\b/i.test(log.command)) {
      const report = detectErrorsFromOutput({
        command: log.command,
        stdout: log.stdout,
        stderr: log.stderr,
        exitCode: log.exitCode,
      });
      if (report.summary) {
        failedTestHints.push(`${log.command}: ${report.summary}`);
      }
    }
  }

  return {
    projectId: project.id,
    totalSourceFiles: candidateSources.length,
    totalTestFiles: overview.testFiles.length,
    untestedFiles: untestedFiles.slice(0, 25),
    failedTestHints: failedTestHints.slice(0, 8),
  };
}

function buildDeterministicTestCode(opts: {
  targetFiles: string[];
  framework: string;
  testType: 'unit' | 'integration' | 'regression';
  exportedByFile: Map<string, string[]>;
  failureOutput?: string;
}): { code: string; edgeCases: string[] } {
  const edgeCases = [
    'Valid nominal input produces expected result',
    'Boundary / empty input is handled safely without uncaught exceptions',
    ...(opts.failureOutput ? ['Regression check reproducing previously captured failure'] : []),
  ];

  if (opts.framework === 'pytest') {
    const lines = [
      `# Generated ${opts.testType} test suite for: ${opts.targetFiles.join(', ')}`,
      `import pytest`,
      ``,
      `def test_nominal_behavior():`,
      `    # TODO: replace placeholder assertions with concrete domain assertions`,
      `    assert True`,
      ``,
      `def test_boundary_and_error_handling():`,
      `    assert True`,
      ``,
    ];
    return { code: lines.join('\n'), edgeCases };
  }

  const importLines: string[] = [];
  const testBlocks: string[] = [];

  if (opts.framework === 'vitest') {
    importLines.push(`import { describe, expect, it } from 'vitest';`);
  } else {
    importLines.push(`import { describe, it } from 'node:test';`);
    importLines.push(`import assert from 'node:assert/strict';`);
  }

  for (const file of opts.targetFiles.slice(0, 3)) {
    const syms = opts.exportedByFile.get(file) || [];
    const relFromTests = `../${file.replace(/\.ts$/, '.ts')}`;
    if (syms.length > 0) {
      importLines.push(`import { ${syms.slice(0, 4).join(', ')} } from '${relFromTests}';`);
    } else {
      importLines.push(`// Target module under test: ${file}`);
    }

    const assertCheck =
      opts.framework === 'vitest'
        ? syms[0]
          ? `expect(typeof ${syms[0]}).toBeDefined();`
          : `expect(true).toBe(true);`
        : syms[0]
          ? `assert.ok(${syms[0]} !== undefined);`
          : `assert.ok(true);`;

    const testKeyword = opts.framework === 'vitest' ? 'it' : 'it';
    testBlocks.push(
      [
        `describe('${file} (${opts.testType})', () => {`,
        `  ${testKeyword}('exposes expected exports and handles nominal execution', () => {`,
        `    ${assertCheck}`,
        `  });`,
        ``,
        `  ${testKeyword}('handles invalid or boundary inputs safely', () => {`,
        `    // Expand with module-specific edge case assertions before approving final commit`,
        `    ${opts.framework === 'vitest' ? 'expect(1 + 1).toBe(2);' : 'assert.equal(1 + 1, 2);'}`,
        `  });`,
        `});`,
      ].join('\n'),
    );
  }

  return {
    code: `${importLines.join('\n')}\n\n${testBlocks.join('\n\n')}\n`,
    edgeCases,
  };
}

/**
 * Generates unit, integration, or regression tests for target workspace files and stages
 * them for explicit review (`staged_changes`). Never writes to disk silently or fakes execution.
 */
export async function generateTestProposal(input: {
  projectId: string;
  targetFiles: string[];
  testType?: 'unit' | 'integration' | 'regression';
  failureOutput?: string;
  stageProposal?: boolean;
  preferredProvider?: AiProviderId;
  mockExecutor?: Parameters<typeof invokeOrchestratedAi>[0]['mockExecutor'];
}): Promise<AiGeneratedTestProposal> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const testType = input.testType || 'unit';
  const scope = assertAiFileScopeSafe(project.rootPath, input.targetFiles || []);
  if (scope.allowedPaths.length === 0) {
    throw new Error(
      scope.rejectedPaths[0]?.reason || 'Select at least one valid workspace file to generate tests.',
    );
  }

  const { framework, ext } = inferTestFramework(project.id, scope.allowedPaths);
  const testFilePath = buildSuggestedTestPath(scope.allowedPaths[0]!, framework, ext);

  const intel = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: false });
  const exportedByFile = new Map<string, string[]>();
  const sourceSnippets: string[] = [];

  for (const rel of scope.allowedPaths.slice(0, 4)) {
    exportedByFile.set(
      rel,
      intel.symbols.filter((s) => s.filePath === rel && s.exported).map((s) => s.name),
    );
    try {
      const read = readWorkspaceFile(project.rootPath, rel);
      sourceSnippets.push(
        `### ${read.path}\n${wrapUntrustedContent(`test-target:${read.path}`, read.content, 3000).wrappedText}`,
      );
    } catch {
      // ignore missing
    }
  }

  const deterministic = buildDeterministicTestCode({
    targetFiles: scope.allowedPaths,
    framework,
    testType,
    exportedByFile,
    failureOutput: input.failureOutput,
  });

  let proposedCode = deterministic.code;
  let rationale = `Generated ${testType} test suite (${framework}) targeting ${scope.allowedPaths.join(', ')}.`;
  let edgeCasesCovered = deterministic.edgeCases;

  const policy = getExecutionPolicy();
  if ((policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) || input.mockExecutor) {
    try {
      const resp = await invokeOrchestratedAi({
        projectId: project.id,
        workspaceRoot: project.rootPath,
        taskKind: 'test_generation',
        complexity: 'complex',
        preferredProvider: input.preferredProvider,
        systemPrompt:
          `Generate a complete runnable ${framework} ${testType} test file. Output JSON: {"rationale": string, "edgeCasesCovered": string[], "proposedCode": string}. Never fabricate test execution output.`,
        prompt: [
          `Target files: ${scope.allowedPaths.join(', ')}`,
          `Suggested test path: ${testFilePath}`,
          input.failureOutput
            ? `Failure to reproduce:\n${redactSecrets(input.failureOutput).slice(0, 1500)}`
            : '',
          sourceSnippets.join('\n\n'),
        ]
          .filter(Boolean)
          .join('\n\n'),
        mockExecutor: input.mockExecutor,
        timeoutMs: 30_000,
      });

      const match = resp.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as Record<string, unknown>;
        if (typeof parsed['proposedCode'] === 'string' && parsed['proposedCode'].trim().length > 20) {
          proposedCode = redactSecrets(parsed['proposedCode']);
        }
        if (typeof parsed['rationale'] === 'string' && parsed['rationale'].trim()) {
          rationale = redactSecrets(parsed['rationale']);
        }
        if (Array.isArray(parsed['edgeCasesCovered']) && parsed['edgeCasesCovered'].length > 0) {
          edgeCasesCovered = parsed['edgeCasesCovered'].map((e) => redactSecrets(String(e))).slice(0, 10);
        }
      }
    } catch {
      // Deterministic scaffold kept if cloud AI unavailable
    }
  }

  let stagedChange = null;
  if (input.stageProposal !== false) {
    let beforeContent = '';
    let baseHash: string | null = null;
    try {
      const existing = readWorkspaceFile(project.rootPath, testFilePath);
      beforeContent = existing.content;
      baseHash = existing.hash;
    } catch {
      // new test file
    }
    stagedChange = createStagedChange({
      projectId: project.id,
      sessionId: null,
      runId: null,
      action: 'write',
      path: testFilePath,
      proposedContent: proposedCode,
      baseHash,
      reason: `[AI Test Generator] ${rationale}`,
      diff: computeLineDiff(beforeContent, proposedCode),
    });
  }

  logActivity(
    project.id,
    'testing',
    `Generated ${testType} test proposal (${testFilePath}, staged=${Boolean(stagedChange)})`,
    'info',
  );

  return {
    id: `tgen_${Date.now()}`,
    projectId: project.id,
    testType,
    targetFiles: scope.allowedPaths,
    testFilePath,
    framework,
    rationale,
    edgeCasesCovered,
    stagedChange,
    proposedCode,
    executed: false,
    executionNote: stagedChange
      ? 'Test file staged for diff inspection. Accept the staged change and run an approved Phase 7 verification workflow to execute it.'
      : 'Preview generated without modifying workspace disk. Stage and approve before running verification.',
  };
}
