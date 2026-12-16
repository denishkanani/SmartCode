import fs from 'node:fs';
import path from 'node:path';
import {
  assertDocumentationArtifactBelongsToProject,
  createStagedChange,
  getLatestDependencyReport,
  getLatestProjectAnalysisReport,
  getProjectById,
  listSecurityAuditReports,
  saveDocumentationArtifact,
  updateDocumentationArtifactStagedId,
} from '../db.ts';
import { isSensitiveSecretFile } from '../fileIndex.ts';
import { computeLineDiff } from '../files.ts';
import { getLocalGitStatus } from '../git.ts';
import { resolveSafeWorkspacePath, sha256Hex } from '../security.ts';
import type {
  DocumentationArtifactRecord,
  DocumentationSection,
  DocumentationSectionKey,
} from '../../src/types/smartcode.ts';
import { runDependencyAnalysis } from './dependencyAnalyzer.ts';
import { runProjectMappingEngine } from './projectMapper.ts';

export const ALL_DOCUMENTATION_SECTIONS: readonly DocumentationSectionKey[] = [
  'architecture_overview',
  'module_index',
  'api_reference',
  'database_schema',
  'exports_reference',
  'dependencies_guide',
  'setup_testing_security',
  'recent_changes',
] as const;

export async function generateProjectDocumentation(options: {
  projectId: string;
  sections?: DocumentationSectionKey[];
  targetPath?: string;
  stageChange?: boolean;
  existingArtifactId?: string;
}): Promise<DocumentationArtifactRecord> {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const requestedKeys =
    options.sections && options.sections.length > 0
      ? options.sections.filter((k) => ALL_DOCUMENTATION_SECTIONS.includes(k))
      : [...ALL_DOCUMENTATION_SECTIONS];
  const selectedKeys = requestedKeys.length > 0 ? requestedKeys : [...ALL_DOCUMENTATION_SECTIONS];

  const mapReport =
    getLatestProjectAnalysisReport(project.id) ||
    (await runProjectMappingEngine({ projectId: project.id, persist: true }));
  const depReport =
    getLatestDependencyReport(project.id) ||
    (await runDependencyAnalysis({ projectId: project.id, persist: true }));
  const latestSecurity = listSecurityAuditReports(project.id, 1)[0] || null;
  const gitStatus = getLocalGitStatus(project.rootPath, project.id);

  // Read package.json scripts strictly for accurate setup/test commands
  let pkgScripts: Record<string, string> = {};
  const pkgPath = path.join(project.rootPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      if (parsed.scripts && typeof parsed.scripts === 'object') {
        pkgScripts = parsed.scripts;
      }
    } catch {
      // ignore
    }
  }

  const sectionsByKey = new Map<DocumentationSectionKey, DocumentationSection>();
  if (options.existingArtifactId) {
    const prev = assertDocumentationArtifactBelongsToProject(options.existingArtifactId, project.id);
    for (const sec of prev.sections) {
      sectionsByKey.set(sec.key, sec);
    }
  }

  for (const key of selectedKeys) {
    if (key === 'architecture_overview') {
      const lines = [
        `## Architecture Overview`,
        ``,
        `- **Project Name:** ${project.name}`,
        `- **Detected Frameworks:** ${mapReport.frameworks.join(', ') || 'None detected [Unverified / Needs Review]'}`,
        `- **Languages:** ${mapReport.languages.map((l) => `${l.language} (${l.fileCount} files)`).join(', ') || 'None'}`,
        `- **Entry Points:** ${mapReport.entryPoints.map((e) => `\`${e}\``).join(', ') || 'Not explicitly identified [Unverified / Needs Review]'}`,
        `- **Total Indexed Files:** ${mapReport.incrementalMeta.totalIndexedFiles} (${mapReport.incrementalMeta.analyzedCodeFiles} analyzed code files)`,
        `- **Circular Dependencies:** ${mapReport.circularDependencies.length}`,
        ``,
        mapReport.architectureSummary,
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Architecture Overview',
        markdown: lines.join('\n'),
        verifiedFactCount: 5,
        unverifiedNotesCount: mapReport.frameworks.length === 0 ? 1 : 0,
        sourceFiles: mapReport.entryPoints.slice(0, 10),
      });
    } else if (key === 'module_index') {
      const cfgLines = mapReport.configFiles
        .slice(0, 20)
        .map((c) => `- \`${c.path}\` (${c.kind})`);
      const orphanLines = mapReport.orphanedFiles
        .slice(0, 15)
        .map((o) => `- \`${o.path}\` (${o.sizeBytes} bytes) — ${o.reason} [Unverified / Needs Review]`);
      const lines = [
        `## Modules & Configuration Files`,
        ``,
        `### Configuration & Build Files`,
        ...(cfgLines.length > 0 ? cfgLines : ['- No standard build/config manifests discovered.']),
        ``,
        `### Unreferenced / Potentially Orphaned Modules`,
        ...(orphanLines.length > 0
          ? orphanLines
          : ['- All discovered code modules are referenced or recognized as entry points/tests.']),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Modules & Configuration Files',
        markdown: lines.join('\n'),
        verifiedFactCount: cfgLines.length,
        unverifiedNotesCount: orphanLines.length,
        sourceFiles: mapReport.configFiles.map((c) => c.path).slice(0, 15),
      });
    } else if (key === 'api_reference') {
      const routeLines = mapReport.apiRoutes
        .slice(0, 60)
        .map((r) => `- \`${r.method} ${r.path}\` — defined in \`${r.filePath}:${r.line}\` (${r.framework})`);
      const lines = [
        `## API Endpoints Reference`,
        ``,
        ...(routeLines.length > 0
          ? routeLines
          : ['- No HTTP route definitions detected via static inspection [Unverified / Needs Review].']),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'API Endpoints Reference',
        markdown: lines.join('\n'),
        verifiedFactCount: routeLines.length,
        unverifiedNotesCount: routeLines.length === 0 ? 1 : 0,
        sourceFiles: Array.from(new Set(mapReport.apiRoutes.map((r) => r.filePath))).slice(0, 15),
      });
    } else if (key === 'database_schema') {
      const modelLines = mapReport.databaseModels.slice(0, 40).map(
        (m) => `- **${m.name}** (\`${m.kind}\`, \`${m.filePath}:${m.line}\`) — fields: ${m.fields.slice(0, 12).join(', ') || 'see DDL'}`,
      );
      const relLines = mapReport.databaseRelations
        .slice(0, 30)
        .map((r) => `- \`${r.fromTable}\` -> \`${r.toTable}\` (${r.kind}, \`${r.filePath}:${r.line}\`)`);
      const lines = [
        `## Database Models & Relations`,
        ``,
        ...(modelLines.length > 0
          ? modelLines
          : ['- No SQL tables or ORM models detected in workspace source files.']),
        ...(relLines.length > 0 ? ['', `### Relations`, ...relLines] : []),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Database Models & Relations',
        markdown: lines.join('\n'),
        verifiedFactCount: modelLines.length + relLines.length,
        unverifiedNotesCount: 0,
        sourceFiles: Array.from(new Set(mapReport.databaseModels.map((m) => m.filePath))).slice(0, 10),
      });
    } else if (key === 'exports_reference') {
      const exported = mapReport.symbols.filter((s) => s.exported).slice(0, 60);
      const symLines = exported.map(
        (s) => `- \`${s.kind}\` **${s.name}** (\`${s.filePath}:${s.line}\`)`,
      );
      const lines = [
        `## Exported Functions, Classes & Types`,
        ``,
        ...(symLines.length > 0
          ? symLines
          : ['- No exported symbols detected [Unverified / Needs Review].']),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Exported Functions, Classes & Types',
        markdown: lines.join('\n'),
        verifiedFactCount: symLines.length,
        unverifiedNotesCount: symLines.length === 0 ? 1 : 0,
        sourceFiles: Array.from(new Set(exported.map((s) => s.filePath))).slice(0, 20),
      });
    } else if (key === 'dependencies_guide') {
      const direct = depReport.items.filter((i) => i.scope === 'dependencies').slice(0, 40);
      const dev = depReport.items.filter((i) => i.scope === 'devDependencies').slice(0, 30);
      const lines = [
        `## Dependencies Inventory`,
        ``,
        `- **Manifests:** ${depReport.manifestsInspected.map((m) => `\`${m}\``).join(', ') || 'None'}`,
        `- **Direct:** ${depReport.totalDirect} | **Dev:** ${depReport.totalDev} | **Transitive (Lockfile):** ${depReport.totalTransitive}`,
        `- **Unused:** ${depReport.unusedCount} | **Missing:** ${depReport.missingCount} | **Duplicates:** ${depReport.duplicateCount}`,
        ``,
        `### Production Dependencies`,
        ...(direct.length > 0
          ? direct.map((d) => `- \`${d.name}@${d.version}\`${d.resolvedVersion ? ` (resolved \`${d.resolvedVersion}\`)` : ''} — used in ${d.usageCount} file(s)`)
          : ['- None declared.']),
        ``,
        `### Development Dependencies`,
        ...(dev.length > 0 ? dev.map((d) => `- \`${d.name}@${d.version}\``) : ['- None declared.']),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Dependencies Inventory',
        markdown: lines.join('\n'),
        verifiedFactCount: direct.length + dev.length + 2,
        unverifiedNotesCount: 0,
        sourceFiles: depReport.manifestsInspected,
      });
    } else if (key === 'setup_testing_security') {
      const scriptLines = Object.entries(pkgScripts)
        .slice(0, 20)
        .map(([k, v]) => `- \`npm run ${k}\`: \`${v}\``);
      const wfLines = mapReport.testWorkflows.map((w) => `- **${w.label}** (${w.category}): \`${w.command}\``);
      const secSummary = latestSecurity
        ? `Latest local security audit score: **${latestSecurity.score}/100** (${latestSecurity.countsBySeverity.critical} critical, ${latestSecurity.countsBySeverity.high} high, scanned ${latestSecurity.filesScanned} file(s)).`
        : 'No local security audit snapshot recorded yet [Unverified / Needs Review].';
      const lines = [
        `## Installation, Testing & Security Notes`,
        ``,
        `### Available Scripts`,
        ...(scriptLines.length > 0 ? scriptLines : ['- No npm scripts found in root package.json [Unverified / Needs Review].']),
        ``,
        `### Verification & Test Commands`,
        ...(wfLines.length > 0 ? wfLines : ['- No automated verification workflow detected [Unverified / Needs Review].']),
        ``,
        `### Security Posture`,
        `- ${secSummary}`,
        `- Sensitive secret files skipped from indexing/export: ${mapReport.incrementalMeta.skippedSecretFiles}`,
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Installation, Testing & Security Notes',
        markdown: lines.join('\n'),
        verifiedFactCount: scriptLines.length + wfLines.length + (latestSecurity ? 1 : 0),
        unverifiedNotesCount: (scriptLines.length === 0 ? 1 : 0) + (wfLines.length === 0 ? 1 : 0) + (latestSecurity ? 0 : 1),
        sourceFiles: ['package.json'],
      });
    } else if (key === 'recent_changes') {
      const commitLines = gitStatus.isGitRepo
        ? gitStatus.commits.slice(0, 10).map((c) => `- \`${c.hash}\` (${c.date.slice(0, 10)}) — ${c.message}`)
        : ['- Workspace is not initialized as a Git repository [Unverified / Needs Review].'];
      const workingLines = gitStatus.changedFiles
        .slice(0, 15)
        .map((f) => `- \`${f.status}\` \`${f.path}\``);
      const lines = [
        `## Recent Changes & Working Tree Summary`,
        ``,
        ...(gitStatus.isGitRepo ? [`- **Active Branch:** \`${gitStatus.branch || 'unknown'}\``] : []),
        ``,
        `### Recent Commits`,
        ...(commitLines.length > 0 ? commitLines : ['- No commits recorded yet.']),
        ...(workingLines.length > 0 ? ['', `### Uncommitted Changes`, ...workingLines] : []),
      ];
      sectionsByKey.set(key, {
        key,
        title: 'Recent Changes & Working Tree Summary',
        markdown: lines.join('\n'),
        verifiedFactCount: gitStatus.commits.slice(0, 10).length,
        unverifiedNotesCount: gitStatus.isGitRepo ? 0 : 1,
        sourceFiles: gitStatus.changedFiles.map((f) => f.path).slice(0, 15),
      });
    }
  }

  const orderedSections = ALL_DOCUMENTATION_SECTIONS
    .map((k) => sectionsByKey.get(k))
    .filter((s): s is DocumentationSection => Boolean(s));

  const docTitle = `${project.name} — Verified Local Documentation`;
  const fullMarkdown = [
    `# ${docTitle}`,
    ``,
    `> Generated locally from verified workspace analysis (${new Date().toISOString()}). Items marked \`[Unverified / Needs Review]\` require developer confirmation.`,
    ``,
    ...orderedSections.map((s) => s.markdown),
    ``,
  ].join('\n');

  const rawTarget = (options.targetPath || 'docs/SMARTCODE_DOCS.md').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rawTarget || rawTarget.startsWith('.git/') || isSensitiveSecretFile(rawTarget)) {
    throw new Error('Blocked unsafe documentation output path.');
  }
  const absTarget = resolveSafeWorkspacePath(project.rootPath, rawTarget);

  const artifact = saveDocumentationArtifact({
    projectId: project.id,
    targetPath: rawTarget,
    title: docTitle,
    sectionsIncluded: orderedSections.map((s) => s.key),
    markdown: fullMarkdown,
    sections: orderedSections,
    stagedChangeId: null,
    requiresApproval: true,
  });

  if (options.stageChange) {
    const existingContent = fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()
      ? fs.readFileSync(absTarget, 'utf8')
      : null;
    const diff = computeLineDiff(existingContent ?? '', fullMarkdown);
    const staged = createStagedChange({
      projectId: project.id,
      sessionId: null,
      runId: null,
      action: 'write',
      path: rawTarget,
      proposedContent: fullMarkdown,
      baseHash: existingContent !== null ? sha256Hex(existingContent) : null,
      reason: `[Phase 11 Documentation] ${existingContent === null ? 'Create' : 'Update'} ${rawTarget} (explicit user approval required)`,
      diff,
    });
    return updateDocumentationArtifactStagedId(artifact.id, staged.id);
  }

  return artifact;
}
