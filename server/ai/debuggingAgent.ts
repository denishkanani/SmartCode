import fs from 'node:fs';
import path from 'node:path';
import { createOrAnalyzeDebugIncident } from '../debugEngine.ts';
import { getExecutionPolicy, getProjectById } from '../db.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { readWorkspaceFile } from '../files.ts';
import { redactSecrets, resolveSafeWorkspacePath } from '../security.ts';
import { wrapUntrustedContent } from './aiSecurity.ts';
import { invokeOrchestratedAi } from './orchestrator.ts';
import type {
  AdvancedDebugInvestigation,
  AiProviderId,
  DebuggingHypothesis,
  DetectedErrorItem,
} from '../../src/types/smartcode.ts';

function toSafeRelPath(workspaceRoot: string, rawPath: string | null): string | null {
  if (!rawPath) return null;
  const cleaned = rawPath.trim().replace(/^file:\/\/\/?/, '');
  if (!cleaned) return null;
  try {
    const absRoot = path.resolve(workspaceRoot);
    let rel = cleaned;
    if (path.isAbsolute(cleaned) || /^[a-zA-Z]:[/\\]/.test(cleaned)) {
      rel = path.relative(absRoot, path.resolve(cleaned)).replace(/\\/g, '/');
    } else {
      rel = cleaned.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    }
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (isSensitiveSecretFile(rel)) return null;
    resolveSafeWorkspacePath(absRoot, rel);
    return rel;
  } catch {
    return null;
  }
}

function readPackageDependencies(rootPath: string): Set<string> {
  const pkgPath = path.join(rootPath, 'package.json');
  const set = new Set<string>();
  if (!fs.existsSync(pkgPath)) return set;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const k of Object.keys(parsed.dependencies || {})) set.add(k);
    for (const k of Object.keys(parsed.devDependencies || {})) set.add(k);
  } catch {
    // ignore malformed package.json
  }
  return set;
}

function extractLineSnippet(content: string, line: number | null): string {
  const lines = content.split(/\r?\n/);
  if (!line || line < 1) return lines.slice(0, 40).join('\n');
  const start = Math.max(0, line - 8);
  const end = Math.min(lines.length, line + 10);
  return lines
    .slice(start, end)
    .map((l, idx) => `${start + idx + 1}: ${l}`)
    .join('\n');
}

function buildDeterministicHypotheses(
  errors: DetectedErrorItem[],
  relatedSourceFiles: Array<{ path: string; line: number | null; excerpt: string }>,
  installedDeps: Set<string>,
): { hypotheses: DebuggingHypothesis[]; dependencyClues: string[] } {
  const hypotheses: DebuggingHypothesis[] = [];
  const dependencyClues: string[] = [];

  for (let i = 0; i < Math.min(errors.length, 4); i++) {
    const err = errors[i]!;
    const matchedSource = err.filePath
      ? relatedSourceFiles.find((f) => err.filePath!.endsWith(f.path) || f.path === err.filePath)
      : relatedSourceFiles[0];

    // Check missing package clue
    const pkgMatch = err.message.match(/Cannot find (?:module|package) ['"]([^'"./][^'"]*)['"]/i) ||
      err.message.match(/No module named ['"]([^'"]+)['"]/i);
    if (pkgMatch?.[1]) {
      const pkgName = pkgMatch[1].startsWith('@')
        ? pkgMatch[1].split('/').slice(0, 2).join('/')
        : pkgMatch[1].split('/')[0]!;
      const inPkgJson = installedDeps.has(pkgName);
      dependencyClues.push(
        inPkgJson
          ? `Package "${pkgName}" is declared in package.json, so node_modules installation or resolution may be incomplete.`
          : `Package "${pkgName}" is NOT declared in package.json dependencies.`,
      );
      hypotheses.push({
        id: `hyp-${hypotheses.length + 1}`,
        certainty: inPkgJson ? 'probable_cause' : 'confirmed_root_cause',
        confidence: inPkgJson ? 78 : 94,
        title: `Missing or unresolved package "${pkgName}"`,
        explanation: inPkgJson
          ? `"${pkgName}" appears in package.json but could not be resolved at runtime.`
          : `"${pkgName}" is imported/required without being installed in package.json.`,
        evidence: [
          err.message,
          matchedSource ? `Referenced in ${matchedSource.path}${err.line ? `:${err.line}` : ''}` : 'Captured from command stderr',
        ],
        relatedFiles: matchedSource
          ? [{ path: matchedSource.path, line: err.line, snippet: matchedSource.excerpt.slice(0, 600) }]
          : [],
        suggestedSolutions: [
          {
            title: inPkgJson ? 'Reinstall project dependencies' : `Install missing package "${pkgName}"`,
            description: inPkgJson
              ? 'Run approved `npm ci` or `npm install` inside the workspace to restore node_modules.'
              : `Install "${pkgName}" after review or update the import path if it is an internal module.`,
            riskLevel: 'medium',
            verified: false,
          },
          {
            title: 'Verify relative import path',
            description: 'If the target is an internal file, change the specifier to a relative `./` or `../` path.',
            riskLevel: 'low',
            verified: false,
          },
        ],
      });
      continue;
    }

    // Exact compiler / syntax / runtime file+line match
    const hasExactLocation = Boolean(matchedSource && err.line !== null);
    const isCompilerOrSyntax =
      err.category === 'typescript_error' ||
      err.category === 'python_exception' ||
      err.category === 'python_import_error';

    const certainty: DebuggingHypothesis['certainty'] =
      hasExactLocation && isCompilerOrSyntax
        ? 'confirmed_root_cause'
        : hasExactLocation || err.category === 'test_failure'
          ? 'probable_cause'
          : 'unverified_hypothesis';

    const confidence =
      certainty === 'confirmed_root_cause' ? 91 : certainty === 'probable_cause' ? 74 : 48;

    hypotheses.push({
      id: `hyp-${hypotheses.length + 1}`,
      certainty,
      confidence,
      title: `${err.category.replace(/_/g, ' ')}${err.code ? ` (${err.code})` : ''}${matchedSource ? ` in ${matchedSource.path}` : ''}`,
      explanation: err.message,
      evidence: [
        `Category: ${err.category}`,
        err.filePath ? `Location: ${err.filePath}${err.line ? `:${err.line}` : ''}` : 'No exact file:line location parsed',
        ...(err.stackTrace ? [`Stack frame captured (${err.stackTrace.split('\n').length} lines)`] : []),
      ],
      relatedFiles: matchedSource
        ? [{ path: matchedSource.path, line: err.line, snippet: matchedSource.excerpt.slice(0, 700) }]
        : [],
      suggestedSolutions: [
        {
          title: 'Primary targeted fix',
          description: err.suggestedNextStep,
          riskLevel: 'low',
          verified: false,
        },
        {
          title: 'Add regression test before verification',
          description:
            'Stage a focused regression test reproducing this failure, apply the fix, and verify via approved Phase 7 workflow.',
          riskLevel: 'low',
          verified: false,
        },
      ],
    });
  }

  if (hypotheses.length === 0) {
    hypotheses.push({
      id: 'hyp-1',
      certainty: 'unverified_hypothesis',
      confidence: 35,
      title: 'Unclassified execution failure',
      explanation: 'Command failed without a structured stack trace or compiler diagnostic.',
      evidence: ['No known compiler/runtime stack trace pattern matched stderr/stdout.'],
      relatedFiles: relatedSourceFiles.slice(0, 2).map((f) => ({ path: f.path, line: f.line })),
      suggestedSolutions: [
        {
          title: 'Inspect full command output & environment',
          description: 'Review raw command logs, working directory, and prerequisite services.',
          riskLevel: 'low',
          verified: false,
        },
      ],
    });
  } else if (!hypotheses.some((h) => h.certainty === 'unverified_hypothesis')) {
    hypotheses.push({
      id: `hyp-${hypotheses.length + 1}`,
      certainty: 'unverified_hypothesis',
      confidence: 38,
      title: 'Possible secondary environment, cache, or transitive configuration mismatch',
      explanation:
        'Alongside the primary diagnostic, stale build caches, mismatched TypeScript/runtime flags, or transitive dependency drift could contribute if the primary fix alone does not pass tests.',
      evidence: [
        'Heuristic secondary check added so alternative root causes are tracked separately from deterministic diagnostics.',
      ],
      relatedFiles: relatedSourceFiles.slice(0, 2).map((f) => ({ path: f.path, line: f.line })),
      suggestedSolutions: [
        {
          title: 'Verify clean install & compiler config if primary fix is insufficient',
          description:
            'Confirm lockfile/node_modules consistency and tsconfig moduleResolution settings, then re-run verification.',
          riskLevel: 'low',
          verified: false,
        },
      ],
    });
  }

  return { hypotheses, dependencyClues };
}

/**
 * Phase 9 Advanced AI Debugging investigation extending Phase 7 `createOrAnalyzeDebugIncident`:
 * - Analyzes stack traces, TypeScript errors, Python exceptions, test failures, and dependency clues.
 * - Explicitly separates `confirmed_root_cause`, `probable_cause`, and `unverified_hypothesis`.
 * - Supplies confidence indicators & multiple candidate fixes (always marked `verified: false`
 *   until an actual verification command passes).
 */
export async function investigateDebuggingIncident(input: {
  projectId: string;
  terminalLogId?: string | null;
  command?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  stackTrace?: string;
  taskId?: string | null;
  provider?: AiProviderId;
  mockExecutor?: Parameters<typeof invokeOrchestratedAi>[0]['mockExecutor'];
}): Promise<AdvancedDebugInvestigation> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const combinedStderr = [input.stderr || '', input.stackTrace || ''].filter(Boolean).join('\n');
  const baseResult = await createOrAnalyzeDebugIncident({
    projectId: project.id,
    terminalLogId: input.terminalLogId ?? null,
    command: input.command,
    stdout: input.stdout,
    stderr: combinedStderr,
    exitCode: input.exitCode,
    taskId: input.taskId ?? null,
    provider: input.provider,
  });

  // Extract safe source excerpts for each referenced error path
  const relatedSourceFiles: AdvancedDebugInvestigation['relatedSourceFiles'] = [];
  const seenPaths = new Set<string>();
  for (const err of baseResult.errorReport.errors) {
    const rel = toSafeRelPath(project.rootPath, err.filePath);
    if (!rel || seenPaths.has(rel)) continue;
    seenPaths.add(rel);
    try {
      const read = readWorkspaceFile(project.rootPath, rel);
      relatedSourceFiles.push({
        path: read.path,
        line: err.line,
        excerpt: extractLineSnippet(read.content, err.line),
      });
    } catch {
      // skip missing files
    }
  }

  const installedDeps = readPackageDependencies(project.rootPath);
  const { hypotheses, dependencyClues } = buildDeterministicHypotheses(
    baseResult.errorReport.errors,
    relatedSourceFiles,
    installedDeps,
  );

  let aiUsed = baseResult.aiTransmissionUsed;
  let providerNotice = baseResult.aiProviderNotice;

  const policy = getExecutionPolicy();
  if ((policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) || input.mockExecutor) {
    try {
      const wrappedStderr = wrapUntrustedContent(
        'terminal-stderr',
        redactSecrets(combinedStderr || baseResult.incident.rootCauseAnalysis),
        3500,
      ).wrappedText;
      const sourceBlock = relatedSourceFiles
        .slice(0, 3)
        .map((f) => wrapUntrustedContent(`source:${f.path}`, f.excerpt, 1800).wrappedText)
        .join('\n\n');

      const resp = await invokeOrchestratedAi({
        projectId: project.id,
        workspaceRoot: project.rootPath,
        taskKind: 'debugging',
        complexity: 'complex',
        preferredProvider: input.provider,
        systemPrompt:
          'Analyze this failure and output JSON: {"hypotheses": [{"certainty": "confirmed_root_cause"|"probable_cause"|"unverified_hypothesis", "confidence": number, "title": string, "explanation": string, "evidence": string[], "solutions": [{"title": string, "description": string, "riskLevel": "low"|"medium"|"high"}]}]}. Never claim a fix is verified.',
        prompt: `Command: ${baseResult.incident.commandExecuted}\nErrors: ${JSON.stringify(
          baseResult.errorReport.errors.slice(0, 5),
        )}\n\nStderr:\n${wrappedStderr}\n\nRelated Source:\n${sourceBlock}`,
        mockExecutor: input.mockExecutor,
        timeoutMs: 25_000,
      });

      const match = resp.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { hypotheses?: Array<Record<string, unknown>> };
        if (Array.isArray(parsed.hypotheses) && parsed.hypotheses.length > 0) {
          const aiHypotheses: DebuggingHypothesis[] = parsed.hypotheses.slice(0, 4).map((h, idx) => {
            const rawCert = String(h['certainty'] || 'unverified_hypothesis');
            const certainty: DebuggingHypothesis['certainty'] =
              rawCert === 'confirmed_root_cause' || rawCert === 'probable_cause'
                ? rawCert
                : 'unverified_hypothesis';
            const rawConf = Number(h['confidence'] ?? 60);
            const confidence = Number.isFinite(rawConf)
              ? Math.max(5, Math.min(99, Math.round(rawConf)))
              : 60;
            const rawSols = Array.isArray(h['solutions']) ? h['solutions'] : [];
            return {
              id: `ai-hyp-${idx + 1}`,
              certainty,
              confidence,
              title: redactSecrets(String(h['title'] || 'AI Debugging Hypothesis')).slice(0, 140),
              explanation: redactSecrets(String(h['explanation'] || '')).slice(0, 1000),
              evidence: Array.isArray(h['evidence'])
                ? h['evidence'].map((e) => redactSecrets(String(e))).slice(0, 5)
                : [],
              relatedFiles: relatedSourceFiles
                .slice(0, 2)
                .map((f) => ({ path: f.path, line: f.line })),
              suggestedSolutions: rawSols.slice(0, 3).map((s) => {
                const so = (s || {}) as Record<string, unknown>;
                const rl = String(so['riskLevel'] || 'medium');
                return {
                  title: redactSecrets(String(so['title'] || 'Proposed fix')).slice(0, 120),
                  description: redactSecrets(String(so['description'] || '')).slice(0, 600),
                  riskLevel: (rl === 'low' || rl === 'high' ? rl : 'medium') as
                    | 'low'
                    | 'medium'
                    | 'high',
                  // CRITICAL: never mark an unexecuted suggestion as verified
                  verified: false,
                };
              }),
            };
          });
          hypotheses.splice(0, hypotheses.length, ...aiHypotheses);
          aiUsed = true;
          providerNotice = `Investigated via ${resp.provider}/${resp.model}. All suggested fixes remain unverified until Phase 7 verification passes.`;
        }
      }
    } catch (err) {
      providerNotice = redactSecrets(
        err instanceof Error ? err.message : 'External AI unavailable; using structured local investigation.',
      );
    }
  }

  return {
    incident: baseResult.incident,
    errorReport: baseResult.errorReport,
    hypotheses,
    relatedSourceFiles,
    dependencyClues,
    stagedChanges: baseResult.stagedChanges,
    verificationStatus:
      baseResult.incident.resolutionStatus === 'resolved'
        ? 'passed'
        : baseResult.incident.verificationExitCode !== null &&
            baseResult.incident.verificationExitCode !== 0
          ? 'failed'
          : 'unverified',
    aiUsed,
    providerNotice,
  };
}
