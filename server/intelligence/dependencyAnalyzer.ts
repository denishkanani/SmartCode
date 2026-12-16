import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, newId, nowIso, saveDependencyReport } from '../db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from '../fileIndex.ts';
import type {
  DependencyAnalysisReport,
  DependencyItem,
  DependencyRiskLevel,
} from '../../src/types/smartcode.ts';
import { runProjectMappingEngine } from './projectMapper.ts';
import { analyzeTsModule, isBuiltinSpecifier } from './tsAst.ts';

interface PackageManifestJson {
  name?: string;
  version?: string;
  license?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

function normalizePackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0] || specifier;
}

function safeReadJson<T>(absPath: string): T | null {
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    const raw = fs.readFileSync(absPath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function readInstalledPackageMeta(
  workspaceRoot: string,
  pkgName: string,
): { version: string | null; license: string | null } {
  const pkgJsonPath = path.join(workspaceRoot, 'node_modules', ...pkgName.split('/'), 'package.json');
  const data = safeReadJson<{ version?: string; license?: string }>(pkgJsonPath);
  if (!data) return { version: null, license: null };
  return {
    version: typeof data.version === 'string' ? data.version : null,
    license: typeof data.license === 'string' ? data.license : null,
  };
}

function parseLockfileLocal(workspaceRoot: string): {
  present: boolean;
  resolvedVersions: Map<string, Set<string>>;
  transitiveCount: number;
  transitiveSample: Array<{ name: string; version: string }>;
} {
  const lockPath = path.join(workspaceRoot, 'package-lock.json');
  const resolvedVersions = new Map<string, Set<string>>();
  const transitiveSample: Array<{ name: string; version: string }> = [];

  if (!fs.existsSync(lockPath)) {
    return { present: false, resolvedVersions, transitiveCount: 0, transitiveSample };
  }

  try {
    const stat = fs.statSync(lockPath);
    if (stat.size > 15 * 1024 * 1024) {
      return { present: true, resolvedVersions, transitiveCount: 0, transitiveSample };
    }
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      packages?: Record<string, { version?: string; dev?: boolean; license?: string }>;
      dependencies?: Record<string, { version?: string }>;
    };

    let transitiveCount = 0;
    if (parsed.packages && typeof parsed.packages === 'object') {
      for (const [pkgPath, meta] of Object.entries(parsed.packages)) {
        if (!pkgPath || !pkgPath.includes('node_modules/')) continue;
        const idx = pkgPath.lastIndexOf('node_modules/');
        const name = pkgPath.slice(idx + 'node_modules/'.length);
        if (!name || !meta?.version) continue;
        const set = resolvedVersions.get(name) || new Set<string>();
        set.add(meta.version);
        resolvedVersions.set(name, set);
        transitiveCount++;
        if (transitiveSample.length < 120) {
          transitiveSample.push({ name, version: meta.version });
        }
      }
    } else if (parsed.dependencies && typeof parsed.dependencies === 'object') {
      for (const [name, meta] of Object.entries(parsed.dependencies)) {
        if (!meta?.version) continue;
        const set = resolvedVersions.get(name) || new Set<string>();
        set.add(meta.version);
        resolvedVersions.set(name, set);
        transitiveCount++;
        if (transitiveSample.length < 120) {
          transitiveSample.push({ name, version: meta.version });
        }
      }
    }

    return { present: true, resolvedVersions, transitiveCount, transitiveSample };
  } catch {
    return { present: true, resolvedVersions, transitiveCount: 0, transitiveSample };
  }
}

function classifyVersionRisk(versionSpec: string): { risk: DependencyRiskLevel; reasons: string[] } {
  const reasons: string[] = [];
  let risk: DependencyRiskLevel = 'none';
  const trimmed = versionSpec.trim();

  if (trimmed === '*' || trimmed === 'latest') {
    risk = 'high';
    reasons.push(`Unpinned floating version "${trimmed}" risks breaking builds across environments.`);
  } else if (/^https?:\/\//i.test(trimmed) || /^git\+http:\/\//i.test(trimmed)) {
    risk = 'high';
    reasons.push(`Insecure or mutable remote URL dependency specifier "${trimmed}".`);
  } else if (/^(?:file:|link:)/i.test(trimmed)) {
    risk = 'medium';
    reasons.push(`Local filesystem dependency "${trimmed}" may fail on other machines.`);
  }

  return { risk, reasons };
}

export async function runDependencyAnalysis(options: {
  projectId: string;
  persist?: boolean;
}): Promise<DependencyAnalysisReport> {
  const project = getProjectById(options.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  const index = buildOrGetWorkspaceIndex(project.rootPath);
  const mapReport = await runProjectMappingEngine({ projectId: project.id, persist: false });
  const indexEntries = Array.from(index.files.values());

  const manifests = indexEntries
    .filter((f) => path.posix.basename(f.path) === 'package.json' && !isSensitiveSecretFile(f.path))
    .map((f) => f.path);

  const lockInfo = parseLockfileLocal(project.rootPath);
  const hasNodeModules = fs.existsSync(path.join(project.rootPath, 'node_modules'));

  // Track external imports & unresolved internal imports across TS/JS files
  const externalUsage = new Map<string, Set<string>>();
  const missingImports: Array<{ specifier: string; importedBy: string; line: number }> = [];
  const indexedPathSet = new Set(indexEntries.map((f) => f.path));

  const codeFiles = indexEntries.filter(
    (f) =>
      !f.excludedFromAi &&
      !isSensitiveSecretFile(f.path) &&
      /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(f.ext) &&
      f.size <= 384 * 1024,
  );

  for (const file of codeFiles) {
    const abs = path.join(project.rootPath, file.path);
    let content = '';
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const ast = analyzeTsModule(file.path, content);
    for (const imp of ast.imports) {
      if (imp.category === 'builtin' || isBuiltinSpecifier(imp.specifier)) continue;
      if (imp.category === 'external') {
        const pkgName = normalizePackageName(imp.specifier);
        const set = externalUsage.get(pkgName) || new Set<string>();
        set.add(file.path);
        externalUsage.set(pkgName, set);
      } else if (imp.category === 'internal') {
        const edge = mapReport.dependencies.find(
          (d) => d.fromFile === file.path && d.toTarget === imp.specifier && d.kind === 'internal',
        );
        if (!edge || !edge.resolvedFile || !indexedPathSet.has(edge.resolvedFile)) {
          // Allow virtual Vite/assets or check exact relative
          const base = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), imp.specifier));
          const candidates = [
            base,
            `${base}.ts`,
            `${base}.tsx`,
            `${base}.js`,
            `${base}.jsx`,
            `${base}/index.ts`,
            `${base}/index.tsx`,
            `${base}/index.js`,
          ];
          if (!candidates.some((c) => indexedPathSet.has(c))) {
            missingImports.push({ specifier: imp.specifier, importedBy: file.path, line: imp.startLine });
          }
        }
      }
    }
  }

  const declaredVersionsAcrossManifests = new Map<string, Map<string, string[]>>();
  const allDeclaredPackages = new Set<string>();
  const riskyScripts: DependencyAnalysisReport['riskyScripts'] = [];
  const items: DependencyItem[] = [];
  const scriptAndConfigText: string[] = [];

  for (const cfg of mapReport.configFiles) {
    if (cfg.kind === 'package_manifest') continue;
    try {
      const text = fs.readFileSync(path.join(project.rootPath, cfg.path), 'utf8');
      scriptAndConfigText.push(text);
    } catch {
      // ignore
    }
  }
  const combinedConfigText = scriptAndConfigText.join('\n');

  let totalDirect = 0;
  let totalDev = 0;
  let unusedCount = 0;
  let duplicateCount = 0;

  for (const manifestRel of manifests) {
    const manifest = safeReadJson<PackageManifestJson>(path.join(project.rootPath, manifestRel));
    if (!manifest) continue;
    const manifestScriptsText = Object.values(manifest.scripts || {}).join('\n');

    if (manifest.scripts && typeof manifest.scripts === 'object') {
      for (const [scriptName, cmd] of Object.entries(manifest.scripts)) {
        if (
          /^(?:preinstall|install|postinstall|preuninstall|postuninstall)$/i.test(scriptName) ||
          /\b(?:curl|wget|Invoke-WebRequest)\b.*\|\s*(?:sh|bash|pwsh)|eval\s*\(/i.test(cmd)
        ) {
          riskyScripts.push({
            manifestPath: manifestRel,
            scriptName,
            command: cmd,
            reason: /^(?:pre|post)?install/i.test(scriptName)
              ? 'Lifecycle install hook executes automatically during package installation.'
              : 'Script executes remote download or dynamic evaluation.',
            severity: /\b(?:curl|wget|eval)\b/i.test(cmd) ? 'high' : 'medium',
          });
        }
      }
    }

    const groups: Array<{
      scope: 'dependencies' | 'devDependencies' | 'peerDependencies';
      map: Record<string, string> | undefined;
    }> = [
      { scope: 'dependencies', map: manifest.dependencies },
      { scope: 'devDependencies', map: manifest.devDependencies },
      { scope: 'peerDependencies', map: manifest.peerDependencies },
    ];

    for (const grp of groups) {
      if (!grp.map || typeof grp.map !== 'object') continue;
      for (const [name, version] of Object.entries(grp.map)) {
        allDeclaredPackages.add(name);
        if (grp.scope === 'dependencies') totalDirect++;
        if (grp.scope === 'devDependencies') totalDev++;

        const byVer = declaredVersionsAcrossManifests.get(name) || new Map<string, string[]>();
        const mList = byVer.get(version) || [];
        mList.push(manifestRel);
        byVer.set(version, mList);
        declaredVersionsAcrossManifests.set(name, byVer);

        const usedFiles = Array.from(externalUsage.get(name) || []);
        const referencedInScripts =
          combinedConfigText.includes(name) ||
          manifestScriptsText.includes(name) ||
          (name.startsWith('@types/') && allDeclaredPackages.has(name.slice(7)));

        const lockVers = Array.from(lockInfo.resolvedVersions.get(name) || []);
        const installed = hasNodeModules ? readInstalledPackageMeta(project.rootPath, name) : { version: null, license: null };
        const resolvedVersion = installed.version || lockVers[0] || null;

        const riskCheck = classifyVersionRisk(version);
        const reasons = [...riskCheck.reasons];
        let risk: DependencyRiskLevel = riskCheck.risk;
        let kind: DependencyItem['kind'] = grp.scope === 'devDependencies' ? 'dev' : 'direct';

        if (usedFiles.length === 0 && !referencedInScripts) {
          kind = 'unused';
          unusedCount++;
          if (risk === 'none') risk = 'low';
          reasons.push(`Not imported in source files or referenced in ${manifestRel} scripts/configs.`);
        }

        if (lockVers.length > 1) {
          duplicateCount++;
          if (risk === 'none' || risk === 'low') risk = 'medium';
          reasons.push(`Multiple resolved versions in package-lock.json: ${lockVers.join(', ')}.`);
        }

        items.push({
          name,
          version,
          resolvedVersion,
          kind,
          scope: grp.scope,
          usageCount: usedFiles.length,
          usedInFiles: usedFiles.slice(0, 20),
          riskClassification: risk,
          riskReasons: reasons,
          evidence:
            usedFiles.length > 0
              ? `Declared in ${manifestRel} (${grp.scope}); imported in ${usedFiles.length} file(s).`
              : `Declared in ${manifestRel} (${grp.scope}); 0 direct source imports found.`,
          suggestedAction:
            kind === 'unused'
              ? `Verify whether "${name}" is still needed; if unused, stage removal from ${manifestRel}.`
              : risk === 'high'
                ? `Pin "${name}" to an explicit semver range instead of "${version}".`
                : 'No immediate action required.',
          license: installed.license,
        });
      }
    }
  }

  // Detect conflicting declarations across multiple package.json manifests
  for (const [name, verMap] of declaredVersionsAcrossManifests.entries()) {
    if (verMap.size > 1) {
      duplicateCount++;
      const details = Array.from(verMap.entries())
        .map(([ver, files]) => `${ver} (${files.join(', ')})`)
        .join(' vs ');
      items.push({
        name,
        version: Array.from(verMap.keys()).join(' | '),
        resolvedVersion: null,
        kind: 'conflict',
        scope: 'dependencies',
        usageCount: (externalUsage.get(name) || new Set()).size,
        usedInFiles: Array.from(externalUsage.get(name) || []).slice(0, 10),
        riskClassification: 'medium',
        riskReasons: [`Conflicting version specifications across manifests: ${details}`],
        evidence: details,
        suggestedAction: `Align "${name}" version specifiers across workspace package.json files.`,
        license: null,
      });
    }
  }

  // Missing external imports (imported in code, not in any package.json or local node_modules)
  let missingCount = 0;
  for (const [pkgName, filesSet] of externalUsage.entries()) {
    if (allDeclaredPackages.has(pkgName)) continue;
    const localInstalled = hasNodeModules ? readInstalledPackageMeta(project.rootPath, pkgName) : { version: null, license: null };
    if (localInstalled.version) continue; // Present in node_modules (e.g. hoisted)
    missingCount++;
    const fileList = Array.from(filesSet);
    items.push({
      name: pkgName,
      version: 'undeclared',
      resolvedVersion: null,
      kind: 'missing',
      scope: 'unresolved',
      usageCount: fileList.length,
      usedInFiles: fileList.slice(0, 20),
      riskClassification: 'high',
      riskReasons: [`Imported in ${fileList.length} file(s) but missing from package.json and node_modules.`],
      evidence: `Referenced in: ${fileList.slice(0, 5).join(', ')}`,
      suggestedAction: `Declare "${pkgName}" in package.json or verify the import specifier.`,
      license: null,
    });
  }

  // Local transitive packages (bounded sample from lockfile)
  let transitiveAdded = 0;
  for (const [name, verSet] of lockInfo.resolvedVersions.entries()) {
    if (allDeclaredPackages.has(name)) continue;
    if (verSet.size > 1) {
      duplicateCount++;
      items.push({
        name,
        version: Array.from(verSet).join(' | '),
        resolvedVersion: Array.from(verSet)[0] || null,
        kind: 'duplicate',
        scope: 'transitive',
        usageCount: 0,
        usedInFiles: [],
        riskClassification: 'low',
        riskReasons: [`Transitive dependency resolved to ${verSet.size} versions in package-lock.json.`],
        evidence: `Lockfile versions: ${Array.from(verSet).join(', ')}`,
        suggestedAction: 'Inspect lockfile deduplication if bundle size is impacted.',
        license: hasNodeModules ? readInstalledPackageMeta(project.rootPath, name).license : null,
      });
    } else if (transitiveAdded < 40) {
      transitiveAdded++;
      const ver = Array.from(verSet)[0] || 'unknown';
      items.push({
        name,
        version: ver,
        resolvedVersion: ver,
        kind: 'transitive',
        scope: 'transitive',
        usageCount: 0,
        usedInFiles: [],
        riskClassification: 'none',
        riskReasons: [],
        evidence: `Resolved locally from package-lock.json (${ver}).`,
        suggestedAction: 'Transitive dependency (managed via lockfile).',
        license: hasNodeModules ? readInstalledPackageMeta(project.rootPath, name).license : null,
      });
    }
  }

  missingCount += missingImports.length;
  const highRiskCount = items.filter(
    (i) => i.riskClassification === 'critical' || i.riskClassification === 'high',
  ).length + riskyScripts.filter((s) => s.severity === 'high').length;

  const report: DependencyAnalysisReport = {
    id: newId('deprep'),
    projectId: project.id,
    generatedAt: nowIso(),
    manifestsInspected: manifests,
    lockfilePresent: lockInfo.present,
    nodeModulesInspected: hasNodeModules,
    totalDirect,
    totalDev,
    totalTransitive: lockInfo.transitiveCount,
    unusedCount,
    missingCount,
    duplicateCount,
    circularImportCount: mapReport.circularDependencies.length,
    highRiskCount,
    items,
    circularDependencies: mapReport.circularDependencies,
    missingImports: missingImports.slice(0, 50),
    riskyScripts,
    summary: `Inspected ${manifests.length} manifest(s) locally (zero external network calls): ${totalDirect} direct, ${totalDev} dev, ${lockInfo.transitiveCount} transitive entries; ${unusedCount} unused, ${missingCount} missing/unresolved import(s), ${duplicateCount} duplicate/conflict(s), ${mapReport.circularDependencies.length} circular module cycle(s).`,
    usesExternalAiApi: false,
  };

  if (options.persist !== false) {
    saveDependencyReport(report);
  }

  return report;
}
