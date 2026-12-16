import { runAiCodeReview } from '../ai/codeReview.ts';
import { analyzeCodebaseIntelligence } from '../ai/codebaseIntelligence.ts';
import { createAiCodeReviewRecord, getProjectById, logActivity } from '../db.ts';
import type {
  AiCodeReviewRecord,
  CodeReviewFinding,
  CodeReviewScope,
} from '../../src/types/smartcode.ts';

/**
 * Local-First AI Code Reviewer Agent (Strictly Read-Only, Zero-API).
 * Reviews diffs/commits/files via deterministic static rules and cross-file
 * duplicate code detection without calling any external AI service or modifying disk.
 */
export async function runCodeReviewerAgent(input: {
  projectId: string;
  scope?: CodeReviewScope;
  targetRef?: string | null;
  filePaths?: string[];
  prDraftId?: string | null;
}): Promise<AiCodeReviewRecord> {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const scope: CodeReviewScope = input.scope || 'files';
  const intel = analyzeCodebaseIntelligence(project.id, { syncKnowledgeGraph: false });

  let effectiveFiles = input.filePaths;
  if (scope === 'files' && (!effectiveFiles || effectiveFiles.length === 0)) {
    effectiveFiles = Array.from(
      new Set([
        ...intel.entryPoints,
        ...intel.symbols.filter((s) => s.exported).map((s) => s.filePath),
      ]),
    ).slice(0, 8);
  }

  const baseReview = await runAiCodeReview({
    projectId: project.id,
    scope,
    targetRef: input.targetRef,
    filePaths: effectiveFiles,
    prDraftId: input.prDraftId,
  });

  // Enrich with cross-file duplicate code block findings if touching reviewed files
  const extraFindings: CodeReviewFinding[] = [];
  const reviewedSet = new Set(baseReview.filesReviewed);
  for (const cluster of intel.duplicateBlocks || []) {
    const overlapping = cluster.occurrences.filter(
      (occ) => reviewedSet.size === 0 || reviewedSet.has(occ.filePath),
    );
    if (overlapping.length > 0) {
      extraFindings.push({
        id: `crev-dup-${extraFindings.length + 1}`,
        severity: 'low',
        category: 'duplication',
        filePath: overlapping[0]!.filePath,
        lineStart: overlapping[0]!.startLine,
        lineEnd: overlapping[0]!.endLine,
        title: `Cross-file duplicate code block (${cluster.lineCount} lines)`,
        explanation: `Repeated across ${cluster.occurrences.map((o) => `${o.filePath}:${o.startLine}`).join(', ')}.`,
        suggestedFix: 'Consolidate repeated logic into a shared helper module.',
        confidence: 85,
      });
    }
  }

  if (extraFindings.length === 0) {
    return {
      ...baseReview,
      aiUsed: false,
      provider: 'local_code_reviewer',
      model: 'deterministic-static-v1',
    };
  }

  const combinedFindings = [...baseReview.findings, ...extraFindings].slice(0, 40);
  const adjustedScore = Math.max(10, baseReview.overallScore - extraFindings.length * 3);
  const updated = createAiCodeReviewRecord({
    projectId: project.id,
    scope,
    targetRef: baseReview.targetRef,
    filesReviewed: baseReview.filesReviewed,
    summary: `${baseReview.summary} Added ${extraFindings.length} cross-file duplication finding(s).`,
    overallScore: adjustedScore,
    findings: combinedFindings,
    aiUsed: false,
    provider: 'local_code_reviewer',
    model: 'deterministic-static-v1',
  });

  logActivity(
    project.id,
    'multi_agent',
    `AI Code Reviewer Agent completed ${scope} review (${updated.findings.length} finding(s), score ${updated.overallScore}/100).`,
    'info',
  );

  return updated;
}
