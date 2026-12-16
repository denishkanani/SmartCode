import fs from 'node:fs';
import path from 'node:path';
import { getProjectById, getProjectSettings } from './db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from './fileIndex.ts';
import { analyzeTsModule, tokenizeTs } from './intelligence/tsAst.ts';
import { resolveSafeWorkspacePath } from './security.ts';
import type {
  CodeNavigationResult,
  CodeReferenceMatch,
  FileImportLink,
  FileOutlineResponse,
  FileSymbolOutlineItem,
  SymbolKindExt,
} from '../src/types/smartcode.ts';

const TS_JS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const OUTLINE_SUPPORTED_EXTS = new Set([
  ...TS_JS_EXTS,
  '.py',
  '.json',
  '.md',
  '.markdown',
  '.css',
  '.scss',
]);

function detectLanguageLabel(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.ts':
    case '.mts':
    case '.cts':
      return 'TypeScript';
    case '.tsx':
      return 'TSX';
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'JavaScript';
    case '.jsx':
      return 'JSX';
    case '.py':
      return 'Python';
    case '.json':
      return 'JSON';
    case '.md':
    case '.markdown':
      return 'Markdown';
    case '.css':
    case '.scss':
      return 'CSS';
    case '.html':
    case '.htm':
      return 'HTML';
    default:
      return ext ? ext.slice(1).toUpperCase() : 'Plain Text';
  }
}

function resolveInternalImportPath(
  fromRelPath: string,
  specifier: string,
  indexedPaths: Set<string>,
): string | null {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
    return null;
  }
  const cleanSpec = specifier.startsWith('/')
    ? specifier.replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), specifier));

  const candidates = [
    cleanSpec,
    `${cleanSpec}.ts`,
    `${cleanSpec}.tsx`,
    `${cleanSpec}.mts`,
    `${cleanSpec}.js`,
    `${cleanSpec}.jsx`,
    `${cleanSpec}.mjs`,
    `${cleanSpec}/index.ts`,
    `${cleanSpec}/index.tsx`,
    `${cleanSpec}/index.js`,
  ];
  for (const c of candidates) {
    if (indexedPaths.has(c) && !isSensitiveSecretFile(c)) return c;
  }
  return null;
}

function extractTsJsOutline(
  relPath: string,
  content: string,
  indexedPaths: Set<string>,
): { symbols: FileSymbolOutlineItem[]; imports: FileImportLink[] } {
  const ast = analyzeTsModule(relPath, content);
  const lines = content.split(/\r?\n/);
  const symbols: FileSymbolOutlineItem[] = [];
  const seenKey = new Set<string>();

  const pushSym = (item: FileSymbolOutlineItem) => {
    const key = `${item.name}:${item.kind}:${item.line}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    symbols.push(item);
  };

  for (const fn of ast.functions) {
    const lineText = lines[fn.startLine - 1] ?? '';
    const col = Math.max(1, lineText.indexOf(fn.name) + 1);
    const mappedKind: SymbolKindExt =
      fn.kind === 'class' ? 'class' : fn.kind === 'method' ? 'method' : 'function';
    pushSym({
      name: fn.name,
      kind: mappedKind,
      filePath: relPath,
      line: fn.startLine,
      endLine: fn.endLine,
      column: col,
      exported: fn.exported,
    });
  }

  for (const exp of ast.exports) {
    const lineText = lines[exp.line - 1] ?? '';
    const col = Math.max(1, lineText.indexOf(exp.name) + 1);
    const mappedKind: SymbolKindExt =
      exp.kind === 'interface'
        ? 'interface'
        : exp.kind === 'type'
          ? 'type'
          : exp.kind === 'class'
            ? 'class'
            : exp.kind === 'const' || exp.kind === 'let' || exp.kind === 'var'
              ? 'const'
              : 'function';
    pushSym({
      name: exp.name,
      kind: mappedKind,
      filePath: relPath,
      line: exp.line,
      column: col,
      exported: true,
    });
  }

  // Also capture top-level unexported interfaces/types/const declarations so local Go-to-Def works
  const tokens = tokenizeTs(content).filter((t) => t.kind !== 'whitespace' && t.kind !== 'comment');
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.value === '{') {
      depth++;
      continue;
    }
    if (t.value === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      if ((t.value === 'interface' || t.value === 'type') && tokens[i + 1]?.kind === 'identifier') {
        const nameTok = tokens[i + 1]!;
        pushSym({
          name: nameTok.value,
          kind: t.value === 'interface' ? 'interface' : 'type',
          filePath: relPath,
          line: nameTok.line,
          column: nameTok.column,
          exported: tokens[i - 1]?.value === 'export',
        });
      } else if ((t.value === 'const' || t.value === 'let') && tokens[i + 1]?.kind === 'identifier') {
        const nameTok = tokens[i + 1]!;
        pushSym({
          name: nameTok.value,
          kind: 'const',
          filePath: relPath,
          line: nameTok.line,
          column: nameTok.column,
          exported: tokens[i - 1]?.value === 'export',
        });
      }
    }
  }

  const imports: FileImportLink[] = ast.imports.map((imp) => {
    const importedNames: string[] = [];
    if (imp.defaultName) importedNames.push(imp.defaultName);
    if (imp.namespaceName) importedNames.push(`* as ${imp.namespaceName}`);
    for (const b of imp.namedBindings) {
      importedNames.push(b.localName === b.importedName ? b.importedName : `${b.importedName} as ${b.localName}`);
    }
    const resolved =
      imp.category === 'internal'
        ? resolveInternalImportPath(relPath, imp.specifier, indexedPaths)
        : null;
    const kind: FileImportLink['kind'] =
      imp.category === 'internal' ? (resolved ? 'internal' : 'unresolved') : 'external';
    return {
      specifier: imp.specifier,
      line: imp.startLine,
      resolvedPath: resolved,
      kind,
      importedNames,
    };
  });

  symbols.sort((a, b) => a.line - b.line || a.column - b.column);
  return { symbols, imports };
}

function extractPythonOutline(relPath: string, content: string): {
  symbols: FileSymbolOutlineItem[];
  imports: FileImportLink[];
} {
  const lines = content.split(/\r?\n/);
  const symbols: FileSymbolOutlineItem[] = [];
  const imports: FileImportLink[] = [];
  let currentClass: string | undefined;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]!;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;

    const classMatch = raw.match(/^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (classMatch) {
      currentClass = classMatch[2]!;
      symbols.push({
        name: currentClass,
        kind: 'class',
        filePath: relPath,
        line: idx + 1,
        column: (classMatch[1]?.length ?? 0) + 1,
        exported: !currentClass.startsWith('_'),
      });
      continue;
    }

    const defMatch = raw.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (defMatch) {
      const fnName = defMatch[2]!;
      const isMethod = indent > 0 && Boolean(currentClass);
      if (indent === 0) currentClass = undefined;
      symbols.push({
        name: fnName,
        kind: isMethod ? 'method' : 'function',
        filePath: relPath,
        line: idx + 1,
        column: (defMatch[1]?.length ?? 0) + 1,
        exported: !fnName.startsWith('_'),
        containerName: isMethod ? currentClass : undefined,
      });
      continue;
    }

    const fromImp = trimmed.match(/^from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)$/);
    if (fromImp) {
      imports.push({
        specifier: fromImp[1]!,
        line: idx + 1,
        resolvedPath: null,
        kind: fromImp[1]!.startsWith('.') ? 'internal' : 'external',
        importedNames: fromImp[2]!.split(',').map((s) => s.trim()).filter(Boolean),
      });
      continue;
    }
    const directImp = trimmed.match(/^import\s+([A-Za-z0-9_.,\s]+)$/);
    if (directImp) {
      const specs = directImp[1]!.split(',').map((s) => s.trim()).filter(Boolean);
      for (const spec of specs) {
        imports.push({
          specifier: spec,
          line: idx + 1,
          resolvedPath: null,
          kind: 'external',
          importedNames: [spec],
        });
      }
    }
  }
  return { symbols, imports };
}

function extractSimpleOutline(
  relPath: string,
  ext: string,
  content: string,
): { symbols: FileSymbolOutlineItem[]; imports: FileImportLink[] } {
  const lines = content.split(/\r?\n/);
  const symbols: FileSymbolOutlineItem[] = [];

  if (ext === '.md' || ext === '.markdown') {
    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx]!.match(/^(#{1,4})\s+(.+?)\s*$/);
      if (m) {
        symbols.push({
          name: `${m[1]} ${m[2]}`,
          kind: 'section',
          filePath: relPath,
          line: idx + 1,
          column: 1,
          exported: true,
        });
      }
    }
  } else if (ext === '.json') {
    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx]!.match(/^\s{2}"([^"]+)"\s*:/);
      if (m) {
        symbols.push({
          name: m[1]!,
          kind: 'property',
          filePath: relPath,
          line: idx + 1,
          column: Math.max(1, lines[idx]!.indexOf('"') + 1),
          exported: true,
        });
      }
    }
  } else if (ext === '.css' || ext === '.scss') {
    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx]!.match(/^([.#@]?[A-Za-z0-9_-][^{};]{0,60})\s*\{/);
      if (m) {
        symbols.push({
          name: m[1]!.trim(),
          kind: 'section',
          filePath: relPath,
          line: idx + 1,
          column: 1,
          exported: true,
        });
      }
    }
  }

  return { symbols, imports: [] };
}

export function getFileOutline(projectId: string, relPath: string): FileOutlineResponse {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (isSensitiveSecretFile(cleanRel)) {
    throw new Error('Access denied: symbol outline is blocked for sensitive secret files.');
  }

  const abs = resolveSafeWorkspacePath(project.rootPath, cleanRel);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    throw new Error(`File not found: ${cleanRel}`);
  }

  const ext = path.extname(cleanRel).toLowerCase();
  const language = detectLanguageLabel(ext);

  if (!OUTLINE_SUPPORTED_EXTS.has(ext)) {
    return {
      filePath: cleanRel,
      language,
      supported: false,
      unsupportedReason: `Symbol outline and code navigation are not supported for ${language} files (${ext || 'unknown'}).`,
      symbols: [],
      imports: [],
    };
  }

  const content = fs.readFileSync(abs, 'utf8');
  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });
  const indexedPaths = new Set(index.files.keys());

  if (TS_JS_EXTS.has(ext)) {
    const res = extractTsJsOutline(cleanRel, content, indexedPaths);
    return {
      filePath: cleanRel,
      language,
      supported: true,
      unsupportedReason: null,
      symbols: res.symbols,
      imports: res.imports,
    };
  }

  if (ext === '.py') {
    const res = extractPythonOutline(cleanRel, content);
    return {
      filePath: cleanRel,
      language,
      supported: true,
      unsupportedReason: null,
      symbols: res.symbols,
      imports: res.imports,
    };
  }

  const simple = extractSimpleOutline(cleanRel, ext, content);
  return {
    filePath: cleanRel,
    language,
    supported: true,
    unsupportedReason: null,
    symbols: simple.symbols,
    imports: simple.imports,
  };
}

export function searchWorkspaceSymbols(
  projectId: string,
  query: string,
  limit = 80,
): FileSymbolOutlineItem[] {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });
  const indexedPaths = new Set(index.files.keys());
  const needle = query.trim().toLowerCase();

  const matches: FileSymbolOutlineItem[] = [];
  let filesScanned = 0;

  for (const entry of index.files.values()) {
    if (filesScanned >= 600 || matches.length >= limit * 2) break;
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
    if (!TS_JS_EXTS.has(entry.ext) && entry.ext !== '.py') continue;
    if (entry.size > 256 * 1024) continue;

    filesScanned++;
    let content = '';
    try {
      content = fs.readFileSync(resolveSafeWorkspacePath(project.rootPath, entry.path), 'utf8');
    } catch {
      continue;
    }

    const outline =
      entry.ext === '.py'
        ? extractPythonOutline(entry.path, content)
        : extractTsJsOutline(entry.path, content, indexedPaths);

    for (const sym of outline.symbols) {
      if (!needle || sym.name.toLowerCase().includes(needle)) {
        matches.push(sym);
      }
    }
  }

  return matches
    .sort((a, b) => {
      const aExact = needle && a.name.toLowerCase() === needle ? 0 : 1;
      const bExact = needle && b.name.toLowerCase() === needle ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aStart = needle && a.name.toLowerCase().startsWith(needle) ? 0 : 1;
      const bStart = needle && b.name.toLowerCase().startsWith(needle) ? 0 : 1;
      if (aStart !== bStart) return aStart - bStart;
      return a.name.localeCompare(b.name) || a.filePath.localeCompare(b.filePath);
    })
    .slice(0, limit);
}

export function findSymbolDefinition(
  projectId: string,
  relPath: string,
  symbolName: string,
): CodeNavigationResult {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const ext = path.extname(cleanRel).toLowerCase();
  const language = detectLanguageLabel(ext);

  if (!TS_JS_EXTS.has(ext) && ext !== '.py') {
    return {
      supported: false,
      language,
      unsupportedReason: `Go to Definition is not supported for ${language} files (${ext || 'unknown'}). Supported languages: TypeScript, JavaScript, Python.`,
      definitions: [],
      references: [],
    };
  }

  const cleanSym = symbolName.trim();
  if (!cleanSym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cleanSym)) {
    return {
      supported: true,
      language,
      unsupportedReason: null,
      definitions: [],
      references: [],
    };
  }

  const outline = getFileOutline(projectId, cleanRel);
  const definitions: FileSymbolOutlineItem[] = [];

  // 1. Definitions in the current file
  for (const s of outline.symbols) {
    if (s.name === cleanSym) definitions.push(s);
  }

  // 2. Definitions in files explicitly imported by the current file
  for (const imp of outline.imports) {
    if (!imp.resolvedPath) continue;
    try {
      const importedOutline = getFileOutline(projectId, imp.resolvedPath);
      for (const s of importedOutline.symbols) {
        if (s.name === cleanSym) definitions.push(s);
      }
    } catch {
      // ignore broken import target
    }
  }

  // 3. Workspace-wide exported definitions if not found locally/in direct imports
  if (definitions.length === 0) {
    const globalMatches = searchWorkspaceSymbols(projectId, cleanSym, 30);
    for (const sym of globalMatches) {
      if (sym.name === cleanSym) {
        definitions.push(sym);
      }
    }
  }

  return {
    supported: true,
    language,
    unsupportedReason: null,
    definitions: definitions.slice(0, 20),
    references: [],
  };
}

export function findSymbolReferences(
  projectId: string,
  relPath: string,
  symbolName: string,
  limit = 150,
): CodeNavigationResult {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Project not found.');

  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const ext = path.extname(cleanRel).toLowerCase();
  const language = detectLanguageLabel(ext);

  if (!TS_JS_EXTS.has(ext) && ext !== '.py') {
    return {
      supported: false,
      language,
      unsupportedReason: `Find References is not supported for ${language} files (${ext || 'unknown'}). Supported languages: TypeScript, JavaScript, Python.`,
      definitions: [],
      references: [],
    };
  }

  const cleanSym = symbolName.trim();
  if (!cleanSym || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cleanSym)) {
    return {
      supported: true,
      language,
      unsupportedReason: null,
      definitions: [],
      references: [],
    };
  }

  const defResult = findSymbolDefinition(projectId, cleanRel, cleanSym);
  const defKeys = new Set(defResult.definitions.map((d) => `${d.filePath}:${d.line}`));

  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
  });

  const wordRegex = new RegExp(`\\b${cleanSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
  const references: CodeReferenceMatch[] = [];
  let filesScanned = 0;

  for (const entry of index.files.values()) {
    if (filesScanned >= 700 || references.length >= limit) break;
    if (entry.excludedFromAi || isSensitiveSecretFile(entry.path)) continue;
    if (!TS_JS_EXTS.has(entry.ext) && entry.ext !== '.py') continue;
    if (entry.size > 256 * 1024) continue;

    filesScanned++;
    let content = '';
    try {
      content = fs.readFileSync(resolveSafeWorkspacePath(project.rootPath, entry.path), 'utf8');
    } catch {
      continue;
    }
    if (!content.includes(cleanSym)) continue;

    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx]!;
      wordRegex.lastIndex = 0;
      const m = wordRegex.exec(lineText);
      if (!m) continue;
      references.push({
        filePath: entry.path,
        line: idx + 1,
        column: m.index + 1,
        lineText: lineText.trim().slice(0, 220),
        isDefinition: defKeys.has(`${entry.path}:${idx + 1}`),
      });
      if (references.length >= limit) break;
    }
  }

  return {
    supported: true,
    language,
    unsupportedReason: null,
    definitions: defResult.definitions,
    references,
  };
}
