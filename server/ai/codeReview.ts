import {
  createAiCodeReviewRecord,
  getExecutionPolicy,
  getProjectById,
  listGitHubPrDrafts,
  logActivity,
} from '../db.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { readWorkspaceFile } from '../files.ts';
import {
  compareGitRefs,
  getGitCommitDetail,
  getGitFileDiff,
  getLocalGitStatus,
} from '../git.ts';
import { redactSecrets } from '../security.ts';
import { auditAiAction, wrapUntrustedContent } from './aiSecurity.ts';
import { invokeOrchestratedAi } from './orchestrator.ts';
import type {
  AiCodeReviewRecord,
  AiProviderId,
  CodeReviewFinding,
  CodeReviewScope,
} from '../../src/types/smartcode.ts';

interface ReviewTargetFile {
  path: string;
  content: string;
  addedLines?: Array<{ line: number; text: string }>;
}

function isTestFilePath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/')
  );
}

function extractAddedLinesFromDiff(
  diffText: string,
): Map<string, Array<{ line: number; text: string }>> {
  const result = new Map<string, Array<{ line: number; text: string }>>();
  let currentFile = '(diff)';
  let currentNewLine = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    const fileHeader = rawLine.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
    if (fileHeader?.[1] && fileHeader[1] !== '/dev/null') {
      currentFile = fileHeader[1].trim();
      if (!result.has(currentFile)) result.set(currentFile, []);
      continue;
    }
    const hunk = rawLine.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (hunk?.[1]) {
      currentNewLine = Number(hunk[1]);
      continue;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      const arr = result.get(currentFile) || [];
      arr.push({ line: currentNewLine, text: rawLine.slice(1) });
      result.set(currentFile, arr);
      currentNewLine += 1;
    } else if (rawLine.startsWith(' ')) {
      currentNewLine += 1;
    }
  }
  return result;
}

function analyzeFileStaticFindings(
  target: ReviewTargetFile,
  allWorkspaceTestPaths: Set<string>,
): CodeReviewFinding[] {
  const findings: CodeReviewFinding[] = [];
  const lines = target.content.split(/\r?\n/);
  const isTest = isTestFilePath(target.path);

  const lineEntries =
    target.addedLines && target.addedLines.length > 0
      ? target.addedLines
      : lines.map((text, idx) => ({ line: idx + 1, text }));

  // Check duplication across non-trivial lines (>= 36 trimmed chars)
  const lineFreq = new Map<string, number[]>();

  for (const entry of lineEntries) {
    const trimmed = entry.text.trim();
    if (!trimmed) continue;

    if (trimmed.length >= 36 && !trimmed.startsWith('import ') && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      const locs = lineFreq.get(trimmed) || [];
      locs.push(entry.line);
      lineFreq.set(trimmed, locs);
    }

    // Security checks
    if (!isTest && /\beval\s*\(|new\s+Function\s*\(/i.test(trimmed)) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'critical',
        category: 'security',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Dynamic code execution detected',
        explanation: 'Using eval() or new Function() creates remote code execution and injection risks.',
        suggestedFix: 'Replace dynamic evaluation with safe data parsing (e.g. JSON.parse) or an explicit dispatch table.',
        confidence: 95,
      });
    }

    if (!isTest && /\bdangerouslySetInnerHTML\b|\.innerHTML\s*=/i.test(trimmed)) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'high',
        category: 'security',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Potential XSS HTML injection sink',
        explanation: 'Direct assignment to innerHTML or dangerouslySetInnerHTML bypasses framework escaping.',
        suggestedFix: 'Use safe declarative text bindings or sanitize untrusted HTML strictly before rendering.',
        confidence: 88,
      });
    }

    if (
      !isTest &&
      /(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*\$\{/i.test(trimmed)
    ) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'critical',
        category: 'security',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Interpolated SQL query string',
        explanation: 'Template literal interpolation inside SQL statements risks SQL injection.',
        suggestedFix: 'Use parameterized prepared statements (`?` or `$1` placeholders).',
        confidence: 90,
      });
    }

    // Empty catch blocks
    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(trimmed)) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'medium',
        category: 'error_handling',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Silent empty catch block',
        explanation: 'Swallowing exceptions silently hides runtime failures and makes debugging harder.',
        suggestedFix: 'Handle, log cleanly (with secret redaction), or rethrow a structured contextual error.',
        confidence: 92,
      });
    }

    // Potential bugs / readability
    if (!isTest && /\bTODO\b|\bFIXME\b|\bXXX\b/.test(trimmed)) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'low',
        category: 'maintainability',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Unresolved TODO/FIXME marker',
        explanation: `Code contains marker "${trimmed.slice(0, 80)}".`,
        suggestedFix: 'Resolve or convert into a tracked SmartCode task before merging.',
        confidence: 84,
      });
    }

    if (!isTest && /\bconsole\.log\s*\(/.test(trimmed) && !target.path.startsWith('scripts/')) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'info',
        category: 'quality',
        filePath: target.path,
        lineStart: entry.line,
        lineEnd: entry.line,
        title: 'Debug console.log statement present',
        explanation: 'Stray console.log calls clutter production stdout and risk leaking sensitive payloads.',
        suggestedFix: 'Remove debug logging or route through structured server audit logger.',
        confidence: 82,
      });
    }
  }

  // Duplication finding
  for (const [snippet, locs] of lineFreq.entries()) {
    if (locs.length >= 3) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'low',
        category: 'duplication',
        filePath: target.path,
        lineStart: locs[0]!,
        lineEnd: locs[locs.length - 1]!,
        title: `Repeated logic pattern (${locs.length} occurrences)`,
        explanation: `Statement "${snippet.slice(0, 60)}..." is repeated on lines ${locs.slice(0, 4).join(', ')}.`,
        suggestedFix: 'Extract a shared helper function to reduce duplication.',
        confidence: 76,
      });
      break;
    }
  }

  // Long file readability warning
  if (!isTest && lines.length > 500) {
    findings.push({
      id: `revf-${findings.length + 1}`,
      severity: 'medium',
      category: 'architecture',
      filePath: target.path,
      lineStart: 1,
      lineEnd: lines.length,
      title: `Large module (${lines.length} lines)`,
      explanation: 'Large monolithic files increase review complexity and coupling.',
      suggestedFix: 'Split distinct responsibilities into cohesive sub-modules.',
      confidence: 80,
    });
  }

  // Missing tests indicator for modified source module
  if (!isTest && /\.(ts|tsx|js|jsx|mjs|py|go)$/i.test(target.path)) {
    const stem = target.path.replace(/^.*\//, '').replace(/\.[^.]+$/, '').toLowerCase();
    const hasMatchingTest = Array.from(allWorkspaceTestPaths).some((tp) =>
      tp.toLowerCase().includes(stem),
    );
    if (!hasMatchingTest) {
      findings.push({
        id: `revf-${findings.length + 1}`,
        severity: 'low',
        category: 'missing_tests',
        filePath: target.path,
        lineStart: 1,
        lineEnd: null,
        title: 'No matching unit test file detected',
        explanation: `Modified module "${target.path}" has no clearly matching test file for "${stem}".`,
        suggestedFix: 'Generate unit/regression tests covering edge cases and failure paths.',
        confidence: 72,
      });
    }
  }

  return findings;
}

/**
 * Phase 9 AI Code Review Engine.
 * Supports unstaged, staged, commit, PR, and explicit file scopes.
 * Strictly read-only: AI suggestions are persisted as review findings and NEVER auto-modify workspace files.
 */
export async function runAiCodeReview(input: {
  projectId: string;
  scope: CodeReviewScope;
  targetRef?: string | null;
  filePaths?: string[];
  prDraftId?: string | null;
  provider?: AiProviderId;
  mockExecutor?: Parameters<typeof invokeOrchestratedAi>[0]['mockExecutor'];
}): Promise<AiCodeReviewRecord> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const reviewTargets: ReviewTargetFile[] = [];
  let resolvedTargetRef = input.targetRef?.trim() || null;
  let combinedDiffText = '';

  if (input.scope === 'files') {
    for (const rel of (input.filePaths || []).slice(0, 12)) {
      if (isSensitiveSecretFile(rel)) continue;
      try {
        const read = readWorkspaceFile(project.rootPath, rel);
        reviewTargets.push({ path: read.path, content: read.content });
      } catch {
        // skip unreadable/missing file
      }
    }
  } else if (input.scope === 'unstaged' || input.scope === 'staged') {
    const gitStatus = getLocalGitStatus(project.rootPath, project.id);
    if (!gitStatus.isGitRepo) {
      throw new Error('Cannot review Git working tree changes because this workspace is not a Git repository.');
    }
    const diff = getGitFileDiff(project.id, { staged: input.scope === 'staged' });
    combinedDiffText = diff.diffText;
    const addedByFile = extractAddedLinesFromDiff(diff.diffText);

    const candidateEntries =
      input.scope === 'staged'
        ? gitStatus.stagedFiles || []
        : [...(gitStatus.unstagedFiles || []), ...(gitStatus.untrackedFiles || [])];

    const paths = Array.from(
      new Set([
        ...candidateEntries.map((e) => e.path),
        ...Array.from(addedByFile.keys()),
      ]),
    ).filter((p) => p !== '(diff)' && !isSensitiveSecretFile(p));

    for (const p of paths.slice(0, 12)) {
      let content = '';
      try {
        content = readWorkspaceFile(project.rootPath, p).content;
      } catch {
        // deleted or inaccessible
      }
      reviewTargets.push({
        path: p,
        content,
        addedLines: addedByFile.get(p),
      });
    }
  } else if (input.scope === 'commit') {
    const gitStatus = getLocalGitStatus(project.rootPath, project.id);
    const hash = resolvedTargetRef || gitStatus.commits[0]?.hash;
    if (!hash) {
      throw new Error('Specify a Git commit hash or ensure the repository has at least one commit.');
    }
    resolvedTargetRef = hash;
    const detail = getGitCommitDetail(project.id, hash);
    combinedDiffText = detail.diffText;
    const addedByFile = extractAddedLinesFromDiff(detail.diffText);

    for (const f of detail.files.slice(0, 12)) {
      if (isSensitiveSecretFile(f.path)) continue;
      let content = '';
      try {
        content = readWorkspaceFile(project.rootPath, f.path).content;
      } catch {
        // file may not exist on HEAD
      }
      reviewTargets.push({
        path: f.path,
        content,
        addedLines: addedByFile.get(f.path),
      });
    }
  } else if (input.scope === 'pr') {
    const drafts = listGitHubPrDrafts(project.id, 10);
    const draft = input.prDraftId ? drafts.find((d) => d.id === input.prDraftId) : drafts[0];
    const baseBranch = draft?.baseBranch || 'main';
    const headBranch = draft?.headBranch || resolvedTargetRef || 'HEAD';
    resolvedTargetRef = `${baseBranch}..${headBranch}`;

    const compared = compareGitRefs(project.id, baseBranch, headBranch);
    combinedDiffText = compared.diff.diffText;
    const addedByFile = extractAddedLinesFromDiff(compared.diff.diffText);

    const files = Array.from(
      new Set([...(draft?.changedFiles || []), ...Array.from(addedByFile.keys())]),
    ).filter((p) => p !== '(diff)' && !isSensitiveSecretFile(p));

    for (const p of files.slice(0, 12)) {
      let content = '';
      try {
        content = readWorkspaceFile(project.rootPath, p).content;
      } catch {
        // ignore missing
      }
      reviewTargets.push({
        path: p,
        content,
        addedLines: addedByFile.get(p),
      });
    }
  }

  // Gather existing test file stems across project for missing-test heuristic
  const testPaths = new Set<string>(
    reviewTargets.map((t) => t.path).filter((p) => isTestFilePath(p)),
  );

  const staticFindings: CodeReviewFinding[] = [];
  for (const target of reviewTargets) {
    staticFindings.push(...analyzeFileStaticFindings(target, testPaths));
  }
  staticFindings.forEach((finding, idx) => {
    finding.id = `revf-${idx + 1}`;
  });

  let finalFindings = staticFindings;
  let aiUsed = false;
  let aiProvider: string | null = null;
  let aiModel: string | null = null;

  const policy = getExecutionPolicy();
  if (
    reviewTargets.length > 0 &&
    ((policy.executionMode === 'cloud_ai' && policy.cloudAiAuthorized) || input.mockExecutor)
  ) {
    try {
      const reviewPayload = [
        `Scope: ${input.scope}${resolvedTargetRef ? ` (${resolvedTargetRef})` : ''}`,
        `Files (${reviewTargets.length}): ${reviewTargets.map((t) => t.path).join(', ')}`,
        combinedDiffText
          ? `Diff:\n${wrapUntrustedContent('git-diff', combinedDiffText, 6000).wrappedText}`
          : '',
        reviewTargets
          .slice(0, 4)
          .map((t) => wrapUntrustedContent(`file:${t.path}`, t.content, 2400).wrappedText)
          .join('\n\n'),
      ]
        .filter(Boolean)
        .join('\n\n');

      const resp = await invokeOrchestratedAi({
        projectId: project.id,
        workspaceRoot: project.rootPath,
        taskKind: 'code_review',
        complexity: 'complex',
        preferredProvider: input.provider,
        systemPrompt:
          'You are a strict senior code reviewer. Never modify files. Output JSON: {"summary": string, "findings": [{"severity": "critical"|"high"|"medium"|"low"|"info", "category": "quality"|"maintainability"|"readability"|"performance"|"security"|"error_handling"|"duplication"|"architecture"|"potential_bug"|"missing_tests", "filePath": string, "lineStart": number|null, "title": string, "explanation": string, "suggestedFix": string, "confidence": number}]}.',
        prompt: reviewPayload,
        mockExecutor: input.mockExecutor,
        timeoutMs: 30_000,
      });

      const match = resp.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { findings?: Array<Record<string, unknown>> };
        if (Array.isArray(parsed.findings)) {
          const aiFindings: CodeReviewFinding[] = parsed.findings.slice(0, 20).map((f, idx) => ({
            id: `airev-${idx + 1}`,
            severity: (['critical', 'high', 'medium', 'low', 'info'].includes(String(f['severity']))
              ? String(f['severity'])
              : 'medium') as CodeReviewFinding['severity'],
            category: (f['category'] ? String(f['category']) : 'quality') as CodeReviewFinding['category'],
            filePath: redactSecrets(String(f['filePath'] || reviewTargets[0]?.path || 'workspace')),
            lineStart: typeof f['lineStart'] === 'number' ? f['lineStart'] : null,
            lineEnd: typeof f['lineEnd'] === 'number' ? f['lineEnd'] : null,
            title: redactSecrets(String(f['title'] || 'Review Finding')).slice(0, 140),
            explanation: redactSecrets(String(f['explanation'] || '')).slice(0, 800),
            suggestedFix: redactSecrets(String(f['suggestedFix'] || '')).slice(0, 600),
            confidence: Number.isFinite(Number(f['confidence']))
              ? Math.max(5, Math.min(99, Math.round(Number(f['confidence']))))
              : 78,
          }));
          finalFindings = [...aiFindings, ...staticFindings].slice(0, 35);
          aiUsed = true;
          aiProvider = resp.provider;
          aiModel = resp.model;
        }
      }
    } catch {
      // Static findings preserved cleanly if AI call fails
    }
  }

  // Score calculation: 100 minus severity deductions
  const deduction = finalFindings.reduce((acc, f) => {
    if (f.severity === 'critical') return acc + 25;
    if (f.severity === 'high') return acc + 15;
    if (f.severity === 'medium') return acc + 8;
    if (f.severity === 'low') return acc + 3;
    return acc + 1;
  }, 0);
  const overallScore = reviewTargets.length === 0 ? 100 : Math.max(10, Math.min(100, 100 - deduction));

  const summary =
    reviewTargets.length === 0
      ? `No ${input.scope} file changes found to review.`
      : `Reviewed ${reviewTargets.length} file(s) (${input.scope}${
          resolvedTargetRef ? `:${resolvedTargetRef}` : ''
        }): detected ${finalFindings.length} finding(s), overall quality score ${overallScore}/100. No workspace files were modified.`;

  const record = createAiCodeReviewRecord({
    projectId: project.id,
    scope: input.scope,
    targetRef: resolvedTargetRef,
    filesReviewed: reviewTargets.map((t) => t.path),
    summary,
    overallScore,
    findings: finalFindings,
    aiUsed,
    provider: aiProvider,
    model: aiModel,
  });

  auditAiAction(
    project.id,
    'code_review',
    `Completed ${input.scope} review (${record.id}) across ${record.filesReviewed.length} files (${record.findings.length} findings, score ${record.overallScore}).`,
    'info',
  );
  logActivity(
    project.id,
    'ai_agent',
    `AI Code Review (${input.scope}): ${record.findings.length} findings across ${record.filesReviewed.length} file(s)`,
    'info',
  );

  return record;
}
