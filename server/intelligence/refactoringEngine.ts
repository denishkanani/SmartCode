import fs from 'node:fs';
import path from 'node:path';
import { applyStagedChange, rejectStagedChange } from '../aiEngine.ts';
import { createBackupSnapshot } from '../backups.ts';
import {
  assertRefactoringProposalBelongsToProject,
  createRefactoringProposalRecord,
  createStagedChange,
  getProjectById,
  listStagedChanges,
  logActivity,
  updateRefactoringProposalRecord,
} from '../db.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { computeLineDiff, readWorkspaceFile } from '../files.ts';
import { resolveSafeWorkspacePath, sha256Hex } from '../security.ts';
import { detectProjectVerificationWorkflows, runVerificationWorkflow } from '../testAutomation.ts';
import type {
  RefactorDiffPreview,
  RefactorKind,
  RefactoringProposalRecord,
} from '../../src/types/smartcode.ts';
import { runProjectMappingEngine } from './projectMapper.ts';
import {
  analyzeTsModule,
  extractClassInSource,
  extractFunctionInSource,
  organizeImportsInSource,
  removeUnusedCodeInSource,
  renameIdentifierInSource,
  simplifyComplexFunctionInSource,
} from './tsAst.ts';

export interface ProposeRefactoringInput {
  projectId: string;
  kind: RefactorKind;
  targetFile?: string;
  targetFiles?: string[];
  symbolName?: string;
  replacementName?: string;
  startLine?: number;
  endLine?: number;
  helperName?: string;
  description?: string;
}

const VALID_IDENT_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function validateEditableWorkspaceRelPath(workspaceRoot: string, rawPath: string): string {
  const clean = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean === '.git' || clean.startsWith('.git/') || clean.includes('/.git/')) {
    throw new Error(`Blocked protected path "${rawPath}".`);
  }
  if (isSensitiveSecretFile(clean)) {
    throw new Error(`Blocked refactoring on sensitive secret file "${clean}".`);
  }
  resolveSafeWorkspacePath(workspaceRoot, clean);
  return clean;
}

function readExistingWorkspaceText(workspaceRoot: string, relPath: string): string | null {
  const abs = resolveSafeWorkspacePath(workspaceRoot, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  return fs.readFileSync(abs, 'utf8');
}

export async function proposeRefactoring(input: ProposeRefactoringInput): Promise<RefactoringProposalRecord> {
  const project = getProjectById(input.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const candidateEdits: Array<{
    filePath: string;
    action: 'create' | 'modify';
    beforeContent: string;
    afterContent: string;
    reason: string;
  }> = [];
  const warnings: string[] = [];
  let title = '';
  let description = input.description?.trim() || '';

  const targetFilesInput = Array.from(
    new Set([
      ...(input.targetFile ? [input.targetFile] : []),
      ...(Array.isArray(input.targetFiles) ? input.targetFiles : []),
    ]),
  ).map((p) => validateEditableWorkspaceRelPath(project.rootPath, p));

  if (input.kind === 'rename_symbol') {
    const oldName = String(input.symbolName || '').trim();
    const newName = String(input.replacementName || '').trim();
    if (!VALID_IDENT_REGEX.test(oldName) || !VALID_IDENT_REGEX.test(newName)) {
      throw new Error('Both symbolName and replacementName must be valid JavaScript/TypeScript identifiers.');
    }
    if (oldName === newName) {
      throw new Error('replacementName must differ from symbolName.');
    }

    let searchFiles = targetFilesInput;
    if (searchFiles.length === 0) {
      const mapReport = await runProjectMappingEngine({ projectId: project.id, persist: false });
      searchFiles = Array.from(
        new Set(
          mapReport.dependencies
            .map((d) => d.fromFile)
            .concat(mapReport.symbols.map((s) => s.filePath))
            .filter((p) => /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(p)),
        ),
      );
    }

    for (const relPath of searchFiles) {
      const before = readExistingWorkspaceText(project.rootPath, relPath);
      if (before === null) continue;
      const renamed = renameIdentifierInSource(before, oldName, newName);
      if (renamed.replacements > 0 && renamed.updated !== before) {
        candidateEdits.push({
          filePath: relPath,
          action: 'modify',
          beforeContent: before,
          afterContent: renamed.updated,
          reason: `Rename identifier "${oldName}" -> "${newName}" (${renamed.replacements} occurrence(s))`,
        });
      }
    }

    if (candidateEdits.length === 0) {
      throw new Error(`Symbol "${oldName}" was not found in the targeted workspace files.`);
    }
    title = `Rename symbol ${oldName} -> ${newName}`;
    description = description || `AST-safe identifier rename across ${candidateEdits.length} file(s).`;
  } else if (input.kind === 'extract_function') {
    const relPath = targetFilesInput[0];
    if (!relPath) throw new Error('targetFile is required for extract_function.');
    const fnName = String(input.helperName || input.replacementName || 'extractedHelper').trim();
    if (!VALID_IDENT_REGEX.test(fnName)) {
      throw new Error('helperName must be a valid identifier.');
    }
    const startLine = Number(input.startLine || 0);
    const endLine = Number(input.endLine || 0);
    if (!Number.isFinite(startLine) || !Number.isFinite(endLine) || startLine < 1 || endLine < startLine) {
      throw new Error('Valid startLine and endLine are required for extract_function.');
    }
    const before = readWorkspaceFile(project.rootPath, relPath).content;
    const extracted = extractFunctionInSource(before, startLine, endLine, fnName);
    warnings.push(...extracted.warnings);
    candidateEdits.push({
      filePath: relPath,
      action: 'modify',
      beforeContent: before,
      afterContent: extracted.updated,
      reason: `Extract lines ${startLine}-${endLine} into helper function ${fnName}()`,
    });
    title = `Extract function ${fnName}() in ${relPath}`;
    description = description || `Extract lines ${startLine}–${endLine} into ${fnName}().`;
  } else if (input.kind === 'extract_class') {
    const relPath = targetFilesInput[0];
    if (!relPath) throw new Error('targetFile is required for extract_class.');
    const className = String(input.helperName || input.replacementName || 'ExtractedService').trim();
    if (!VALID_IDENT_REGEX.test(className)) {
      throw new Error('Class name must be a valid identifier.');
    }
    const before = readWorkspaceFile(project.rootPath, relPath).content;
    const lineCount = before.split(/\r?\n/).length;
    const startLine = Math.max(1, Number(input.startLine || 1));
    const endLine = Math.max(startLine, Number(input.endLine || lineCount));
    const extracted = extractClassInSource(before, startLine, endLine, className);
    candidateEdits.push({
      filePath: relPath,
      action: 'modify',
      beforeContent: before,
      afterContent: extracted.updated,
      reason: `Group ${extracted.extractedMethods.length} function(s) into class ${className}`,
    });
    title = `Extract class ${className} in ${relPath}`;
    description = description || `Grouped [${extracted.extractedMethods.join(', ')}] into class ${className}.`;
  } else if (input.kind === 'organize_imports') {
    const filesToCheck =
      targetFilesInput.length > 0
        ? targetFilesInput
        : (await runProjectMappingEngine({ projectId: project.id, persist: false })).dependencies
            .map((d) => d.fromFile)
            .filter((p) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(p));
    for (const relPath of Array.from(new Set(filesToCheck)).slice(0, 25)) {
      const before = readExistingWorkspaceText(project.rootPath, relPath);
      if (before === null) continue;
      const organized = organizeImportsInSource(before);
      if (organized.changed) {
        candidateEdits.push({
          filePath: relPath,
          action: 'modify',
          beforeContent: before,
          afterContent: organized.updated,
          reason: 'Sort, group, and deduplicate ES module imports',
        });
      }
    }
    if (candidateEdits.length === 0) {
      throw new Error('Imports are already organized in the selected files.');
    }
    title = `Organize imports (${candidateEdits.length} file(s))`;
    description = description || 'Grouped built-in, external, and internal imports cleanly.';
  } else if (input.kind === 'remove_dead_code') {
    const filesToCheck =
      targetFilesInput.length > 0
        ? targetFilesInput
        : Array.from(
            new Set(
              (await runProjectMappingEngine({ projectId: project.id, persist: false })).symbols.map(
                (s) => s.filePath,
              ),
            ),
          ).filter((p) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(p));

    for (const relPath of Array.from(new Set(filesToCheck)).slice(0, 25)) {
      const before = readExistingWorkspaceText(project.rootPath, relPath);
      if (before === null) continue;
      const cleaned = removeUnusedCodeInSource(before, relPath);
      if (cleaned.removedCount > 0 && cleaned.updated !== before) {
        candidateEdits.push({
          filePath: relPath,
          action: 'modify',
          beforeContent: before,
          afterContent: cleaned.updated,
          reason: `Remove ${cleaned.removedCount} unused item(s): ${cleaned.removedNames.join(', ')}`,
        });
      }
    }
    if (candidateEdits.length === 0) {
      throw new Error('No deterministic dead imports or unused unexported declarations found in selected files.');
    }
    title = `Remove unused code (${candidateEdits.length} file(s))`;
    description = description || 'Removed unused imports and unreferenced local declarations.';
  } else if (input.kind === 'simplify_function') {
    const relPath = targetFilesInput[0];
    if (!relPath) throw new Error('targetFile is required for simplify_function.');
    const before = readWorkspaceFile(project.rootPath, relPath).content;
    const simplified = simplifyComplexFunctionInSource(before, input.symbolName);
    if (!simplified.changed) {
      warnings.push(simplified.note);
      throw new Error(simplified.note);
    }
    candidateEdits.push({
      filePath: relPath,
      action: 'modify',
      beforeContent: before,
      afterContent: simplified.updated,
      reason: simplified.note,
    });
    title = `Simplify ${simplified.functionName || 'function'} in ${relPath}`;
    description = description || simplified.note;
  } else if (input.kind === 'remove_duplicate_code') {
    const mapReport = await runProjectMappingEngine({ projectId: project.id, persist: false });
    const filtered = targetFilesInput.length
      ? mapReport.duplicateBlocks.filter((cluster) =>
          cluster.occurrences.some((o) => targetFilesInput.includes(o.filePath)),
        )
      : mapReport.duplicateBlocks;
    const cluster = filtered[0];
    if (!cluster || cluster.occurrences.length < 2) {
      throw new Error('No duplicate code clusters >= 5 lines detected for extraction.');
    }
    const firstOcc = cluster.occurrences[0]!;
    const helperName = String(input.helperName || 'sharedExtractedRoutine').trim();
    if (!VALID_IDENT_REGEX.test(helperName)) {
      throw new Error('helperName must be a valid identifier.');
    }
    const sourceContent = readWorkspaceFile(project.rootPath, firstOcc.filePath).content;
    const lines = sourceContent.split(/\r?\n/);
    const snippetLines = lines.slice(firstOcc.startLine - 1, firstOcc.endLine);
    const dir = path.posix.dirname(firstOcc.filePath);
    const sharedPath = validateEditableWorkspaceRelPath(
      project.rootPath,
      `${dir === '.' ? '' : `${dir}/`}shared_${helperName}.ts`,
    );
    const existingShared = readExistingWorkspaceText(project.rootPath, sharedPath);
    const helperFileBody = [
      `// Extracted shared helper for duplicate block (${cluster.lineCount} lines)`,
      `export function ${helperName}(): void {`,
      ...snippetLines.map((l) => `  ${l.trimStart()}`),
      `}`,
      '',
    ].join('\n');

    candidateEdits.push({
      filePath: sharedPath,
      action: existingShared === null ? 'create' : 'modify',
      beforeContent: existingShared ?? '',
      afterContent: helperFileBody,
      reason: `Extract duplicated ${cluster.lineCount}-line block found in ${cluster.occurrences.length} places into ${sharedPath}`,
    });
    warnings.push(
      `Extracted duplicate block from ${firstOcc.filePath}:${firstOcc.startLine}-${firstOcc.endLine} into ${sharedPath}. Review caller arguments before wiring call sites.`,
    );
    title = `Extract duplicated block into ${helperName}()`;
    description =
      description ||
      `Created shared module ${sharedPath} from duplicate block occurring in ${cluster.occurrences.map((o) => `${o.filePath}:${o.startLine}`).join(', ')}.`;
  } else if (input.kind === 'split_oversized_module') {
    const relPath = targetFilesInput[0];
    if (!relPath) throw new Error('targetFile is required for split_oversized_module.');
    const before = readWorkspaceFile(project.rootPath, relPath).content;
    const ast = analyzeTsModule(relPath, before);
    const helperFns = ast.functions.filter((f) => f.kind === 'function' && !f.defaultExported);
    if (helperFns.length < 2) {
      throw new Error(`Module ${relPath} does not have at least 2 top-level functions suitable for splitting.`);
    }
    const splitHalf = helperFns.slice(Math.ceil(helperFns.length / 2));
    const lines = before.split(/\r?\n/);
    const extractedBlocks: string[] = [];
    const remainingLines = [...lines];

    // Remove from bottom up so indices remain valid
    for (const fn of [...splitHalf].sort((a, b) => b.startLine - a.startLine)) {
      const fnText = lines.slice(fn.startLine - 1, fn.endLine).join('\n');
      const ensuredExport = /^\s*export\b/.test(fnText) ? fnText : `export ${fnText}`;
      extractedBlocks.unshift(ensuredExport);
      remainingLines.splice(fn.startLine - 1, fn.endLine - fn.startLine + 1);
    }

    const parsed = path.posix.parse(relPath);
    const newRelPath = validateEditableWorkspaceRelPath(
      project.rootPath,
      `${parsed.dir ? `${parsed.dir}/` : ''}${parsed.name}.helpers${parsed.ext || '.ts'}`,
    );
    const importLine = `import { ${splitHalf.map((f) => f.name).join(', ')} } from './${path.posix.basename(newRelPath)}';`;
    remainingLines.unshift(importLine);

    const existingHelper = readExistingWorkspaceText(project.rootPath, newRelPath);
    candidateEdits.push({
      filePath: newRelPath,
      action: existingHelper === null ? 'create' : 'modify',
      beforeContent: existingHelper ?? '',
      afterContent: `${extractedBlocks.join('\n\n')}\n`,
      reason: `Split ${splitHalf.length} helper function(s) out of ${relPath}`,
    });
    candidateEdits.push({
      filePath: relPath,
      action: 'modify',
      beforeContent: before,
      afterContent: remainingLines.join('\n'),
      reason: `Import extracted helpers from ./${path.posix.basename(newRelPath)}`,
    });
    warnings.push(
      `Verify internal shared imports/types in ${newRelPath} after applying module split.`,
    );
    title = `Split oversized module ${relPath}`;
    description =
      description ||
      `Moved ${splitHalf.map((f) => f.name).join(', ')} into ${newRelPath}.`;
  } else {
    throw new Error(`Unsupported refactoring kind "${String(input.kind)}".`);
  }

  // Stage every change cleanly in staged_changes (never directly write to disk)
  const stagedChangeIds: string[] = [];
  const previews: RefactorDiffPreview[] = [];

  for (const edit of candidateEdits) {
    const diffLines = computeLineDiff(edit.beforeContent, edit.afterContent);
    const baseHash = edit.action === 'modify' ? sha256Hex(edit.beforeContent) : null;
    const staged = createStagedChange({
      projectId: project.id,
      sessionId: null,
      runId: null,
      action: 'write',
      path: edit.filePath,
      proposedContent: edit.afterContent,
      baseHash,
      reason: `[Phase 11 Refactor: ${input.kind}] ${edit.reason}`,
      diff: diffLines,
    });
    stagedChangeIds.push(staged.id);
    previews.push({
      filePath: edit.filePath,
      action: edit.action,
      beforePreview: edit.beforeContent.slice(0, 6000),
      afterPreview: edit.afterContent.slice(0, 6000),
      diffLines: diffLines.slice(0, 400).map((d) => ({
        type: d.type === 'added' ? 'add' : d.type === 'removed' ? 'remove' : 'context',
        text: d.content,
      })),
    });
  }

  const proposal = createRefactoringProposalRecord({
    projectId: project.id,
    kind: input.kind,
    title,
    description,
    targetFiles: candidateEdits.map((e) => e.filePath),
    symbolName: input.symbolName ?? null,
    replacementName: input.replacementName ?? null,
    stagedChangeIds,
    previews,
    warnings,
  });

  logActivity(
    project.id,
    'refactor',
    `Staged refactoring proposal "${proposal.title}" affecting ${proposal.affectedFileCount} file(s); awaiting explicit user approval.`,
    'info',
  );

  return proposal;
}

export async function applyRefactoringProposal(options: {
  projectId: string;
  proposalId: string;
  approved: boolean;
  forceOverwrite?: boolean;
  runVerification?: boolean;
  approvedCommandExecution?: boolean;
  verificationCommand?: string;
}): Promise<RefactoringProposalRecord> {
  if (!options.approved) {
    throw new Error('Explicit user approval (approved: true) is required before applying any refactoring.');
  }

  const proposal = assertRefactoringProposalBelongsToProject(options.proposalId, options.projectId);
  if (proposal.status === 'rejected') {
    throw new Error('Cannot apply a refactoring proposal that has already been rejected.');
  }
  if (proposal.status === 'approved_applied' || proposal.status === 'applied_verified') {
    return proposal;
  }

  // Create automatic safety backup BEFORE applying any file mutations
  const backup = createBackupSnapshot(
    options.projectId,
    `Pre-refactor backup: ${proposal.title}`,
    'before_change',
    `Automatic safety backup created before applying refactoring proposal ${proposal.id}.`,
  );

  const stagedRows = listStagedChanges(options.projectId);
  for (const changeId of proposal.stagedChangeIds) {
    const existing = stagedRows.find((s) => s.id === changeId);
    if (!existing) {
      throw new Error(`Staged change ${changeId} not found.`);
    }
    if (existing.status === 'pending') {
      applyStagedChange(options.projectId, changeId, {
        forceOverwrite: Boolean(options.forceOverwrite),
      });
    }
  }

  let status: RefactoringProposalRecord['status'] = 'approved_applied';
  let verificationPassed: boolean | null = null;
  let verificationOutput: string | null = null;

  if (options.runVerification) {
    if (!options.approvedCommandExecution) {
      verificationOutput =
        'Refactoring applied safely with backup. Test verification skipped until command execution is explicitly approved.';
    } else {
      const workflows = detectProjectVerificationWorkflows(options.projectId);
      const chosen =
        workflows.find((w) => w.category === 'test') ||
        workflows.find((w) => w.category === 'typecheck') ||
        workflows[0];
      const cmd = options.verificationCommand?.trim() || chosen?.command;
      if (cmd) {
        const result = await runVerificationWorkflow(options.projectId, {
          command: cmd,
          approved: true,
        });
        verificationPassed = result.passed;
        verificationOutput = `${result.command} -> exit ${result.exitCode ?? 'null'}\n${result.output || result.stderr}`.slice(
          0,
          4000,
        );
        status = result.passed ? 'applied_verified' : 'verification_failed';
      } else {
        verificationOutput = 'No runnable local verification workflow detected in workspace.';
      }
    }
  }

  const updated = updateRefactoringProposalRecord(proposal.id, {
    status,
    backupId: backup.id,
    verificationPassed,
    verificationOutput,
  });

  logActivity(
    options.projectId,
    'refactor',
    `Applied approved refactoring "${proposal.title}" (backup ${backup.id}, status=${status}).`,
    status === 'verification_failed' ? 'warning' : 'success',
  );

  return updated;
}

export function rejectRefactoringProposal(options: {
  projectId: string;
  proposalId: string;
}): RefactoringProposalRecord {
  const proposal = assertRefactoringProposalBelongsToProject(options.proposalId, options.projectId);
  if (proposal.status === 'approved_applied' || proposal.status === 'applied_verified') {
    throw new Error('Cannot reject an already-applied refactoring; restore from backup instead.');
  }

  const stagedRows = listStagedChanges(options.projectId);
  for (const changeId of proposal.stagedChangeIds) {
    const existing = stagedRows.find((s) => s.id === changeId);
    if (existing && existing.status === 'pending') {
      rejectStagedChange(options.projectId, changeId);
    }
  }

  const updated = updateRefactoringProposalRecord(proposal.id, { status: 'rejected' });
  logActivity(options.projectId, 'refactor', `Rejected refactoring proposal "${proposal.title}".`, 'info');
  return updated;
}
