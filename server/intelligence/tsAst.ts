export type TsTokenKind =
  | 'identifier'
  | 'number'
  | 'string'
  | 'template'
  | 'regex'
  | 'punct'
  | 'comment'
  | 'whitespace';

export interface TsToken {
  kind: TsTokenKind;
  value: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

export interface AstImportBinding {
  importedName: string;
  localName: string;
  isTypeOnly: boolean;
}

export interface AstImportDecl {
  specifier: string;
  isTypeOnly: boolean;
  isSideEffectOnly: boolean;
  defaultName: string | null;
  namespaceName: string | null;
  namedBindings: AstImportBinding[];
  category: 'builtin' | 'external' | 'internal';
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  rawText: string;
}

export interface AstFunctionDecl {
  name: string;
  kind: 'function' | 'arrow' | 'method' | 'class';
  exported: boolean;
  defaultExported: boolean;
  params: string[];
  signature: string;
  startLine: number;
  endLine: number;
  startOffset: number;
  endOffset: number;
  bodyStartOffset: number | null;
  bodyEndOffset: number | null;
  cyclomaticComplexity: number;
  maxNestingDepth: number;
  nestedLoopLines: number[];
  syncIoCalls: Array<{ name: string; line: number }>;
  timerOrListenerCalls: Array<{ name: string; line: number; hasCleanupNearby: boolean }>;
  dbCallsInLoops: Array<{ call: string; line: number }>;
  repeatedWorkInLoops: Array<{ pattern: string; line: number }>;
}

export interface AstUnusedItem {
  kind: 'import' | 'declaration';
  name: string;
  line: number;
  startOffset: number;
  endOffset: number;
  detail: string;
}

export interface TsModuleAst {
  filePath: string;
  lineCount: number;
  tokens: TsToken[];
  imports: AstImportDecl[];
  functions: AstFunctionDecl[];
  exports: Array<{ name: string; kind: string; line: number; signature: string }>;
  unusedItems: AstUnusedItem[];
  maxComplexity: number;
  maxNestingDepth: number;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'in',
  'of',
  'instanceof',
  'else',
  'do',
  'new',
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '=>',
  '!',
  '&',
  '&&',
  '|',
  '||',
  '??',
  '==',
  '===',
  '!=',
  '!==',
  '<',
  '<=',
  '>',
  '>=',
  '+',
  '-',
  '*',
  '%',
  '~',
  '^',
]);

const NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'sqlite',
  'stream',
  'string_decoder',
  'test',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]);

const KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

export function tokenizeTs(source: string): TsToken[] {
  const tokens: TsToken[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let col = 1;
  let lastSigToken: TsToken | null = null;

  // Stack tracks template interpolation brace depth: when > 0 inside template expression,
  // hitting closing `}` returns to scanning template string continuation.
  const templateBraceStack: number[] = [];

  const advance = (ch: string) => {
    if (ch === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
  };

  const pushToken = (kind: TsTokenKind, value: string, start: number, startLine: number, startCol: number) => {
    const tok: TsToken = { kind, value, start, end: i, line: startLine, column: startCol };
    tokens.push(tok);
    if (kind !== 'whitespace' && kind !== 'comment') {
      lastSigToken = tok;
    }
  };

  const scanTemplateSegment = (startOffset: number, startLine: number, startCol: number) => {
    let val = '`';
    if (startOffset < i) {
      val = '}';
    }
    while (i < len) {
      const ch = source[i]!;
      if (ch === '\\' && i + 1 < len) {
        val += ch + source[i + 1]!;
        advance(ch);
        i++;
        advance(source[i]!);
        i++;
        continue;
      }
      if (ch === '`') {
        val += ch;
        advance(ch);
        i++;
        pushToken('template', val, startOffset, startLine, startCol);
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        val += '${';
        advance('$');
        i++;
        advance('{');
        i++;
        pushToken('template', val, startOffset, startLine, startCol);
        templateBraceStack.push(1);
        return;
      }
      val += ch;
      advance(ch);
      i++;
    }
    pushToken('template', val, startOffset, startLine, startCol);
  };

  while (i < len) {
    const start = i;
    const startLine = line;
    const startCol = col;
    const ch = source[i]!;
    const next = source[i + 1] ?? '';

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      while (i < len && (source[i] === ' ' || source[i] === '\t' || source[i] === '\r' || source[i] === '\n')) {
        advance(source[i]!);
        i++;
      }
      pushToken('whitespace', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        advance(source[i]!);
        i++;
      }
      pushToken('comment', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      advance('/');
      advance('*');
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        advance(source[i]!);
        i++;
      }
      if (i < len) {
        advance('*');
        advance('/');
        i += 2;
      }
      pushToken('comment', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance(ch);
      i++;
      while (i < len) {
        const cur = source[i]!;
        if (cur === '\\' && i + 1 < len) {
          advance(cur);
          i++;
          advance(source[i]!);
          i++;
          continue;
        }
        advance(cur);
        i++;
        if (cur === quote || cur === '\n') break;
      }
      pushToken('string', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // Template literal start
    if (ch === '`') {
      advance('`');
      i++;
      scanTemplateSegment(start, startLine, startCol);
      continue;
    }

    // Regex literal vs division
    if (ch === '/') {
      const prevSig = lastSigToken as TsToken | null;
      const canBeRegex =
        !prevSig ||
        (prevSig.kind === 'punct' && REGEX_PRECEDING_PUNCTS.has(prevSig.value)) ||
        (prevSig.kind === 'identifier' && REGEX_PRECEDING_KEYWORDS.has(prevSig.value));
      if (canBeRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== '\n') {
          const rch = source[j]!;
          if (rch === '\\' && j + 1 < len) {
            j += 2;
            continue;
          }
          if (rch === '[') inClass = true;
          else if (rch === ']') inClass = false;
          else if (rch === '/' && !inClass) {
            closed = true;
            j++;
            while (j < len && /[a-z]/i.test(source[j]!)) j++;
            break;
          }
          j++;
        }
        if (closed) {
          while (i < j) {
            advance(source[i]!);
            i++;
          }
          pushToken('regex', source.slice(start, i), start, startLine, startCol);
          continue;
        }
      }
    }

    // Template interpolation brace tracking
    if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]! += 1;
    } else if (ch === '}' && templateBraceStack.length > 0) {
      const top = templateBraceStack[templateBraceStack.length - 1]! - 1;
      if (top === 0) {
        templateBraceStack.pop();
        advance('}');
        i++;
        scanTemplateSegment(start, startLine, startCol);
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = top;
    }

    // Identifier
    if (/[A-Za-z_$]/.test(ch)) {
      while (i < len && /[A-Za-z0-9_$]/.test(source[i]!)) {
        advance(source[i]!);
        i++;
      }
      pushToken('identifier', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      while (i < len && /[0-9A-Fa-fxobn._eE+-]/.test(source[i]!)) {
        if ((source[i] === '+' || source[i] === '-') && source[i - 1] !== 'e' && source[i - 1] !== 'E') {
          break;
        }
        advance(source[i]!);
        i++;
      }
      pushToken('number', source.slice(start, i), start, startLine, startCol);
      continue;
    }

    // Multi-char punctuators
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    let pLen = 1;
    if (three === '===' || three === '!==' || three === '...' || three === '??=') {
      pLen = 3;
    } else if (
      two === '=>' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||' ||
      two === '??' ||
      two === '?.' ||
      two === '++' ||
      two === '--' ||
      two === '+=' ||
      two === '-=' ||
      two === '*=' ||
      two === '/=' ||
      two === '%='
    ) {
      pLen = 2;
    }

    for (let k = 0; k < pLen; k++) {
      advance(source[i]!);
      i++;
    }
    pushToken('punct', source.slice(start, i), start, startLine, startCol);
  }

  return tokens;
}

export function isBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  const base = specifier.split('/')[0] || specifier;
  return NODE_BUILTINS.has(base);
}

export function classifyImportSpecifier(specifier: string): 'builtin' | 'external' | 'internal' {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'internal';
  if (isBuiltinSpecifier(specifier)) return 'builtin';
  return 'external';
}

function unquote(str: string): string {
  if (str.length >= 2 && ((str[0] === "'" && str[str.length - 1] === "'") || (str[0] === '"' && str[str.length - 1] === '"'))) {
    return str.slice(1, -1);
  }
  return str;
}

function getSigTokens(tokens: TsToken[]): TsToken[] {
  return tokens.filter((t) => t.kind !== 'whitespace' && t.kind !== 'comment');
}

function findMatchingToken(sig: TsToken[], openIdx: number, openChar: string, closeChar: string): number {
  let depth = 0;
  for (let i = openIdx; i < sig.length; i++) {
    const val = sig[i]!.value;
    if (val === openChar) depth++;
    else if (val === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseImportStatement(sig: TsToken[], startIdx: number, source: string): { decl: AstImportDecl; nextIdx: number } | null {
  const startTok = sig[startIdx]!;
  if (startTok.value !== 'import') return null;
  // Ignore dynamic import(...) and import.meta
  const nextTok = sig[startIdx + 1];
  if (!nextTok || nextTok.value === '(' || nextTok.value === '.') return null;

  // Scan until semicolon or top-level newline transition on string specifier
  let endIdx = startIdx + 1;
  let braceDepth = 0;
  let seenStringSpec = false;
  while (endIdx < sig.length) {
    const t = sig[endIdx]!;
    if (t.value === '{') braceDepth++;
    else if (t.value === '}') braceDepth = Math.max(0, braceDepth - 1);
    if (braceDepth === 0 && t.value === ';') {
      break;
    }
    if (braceDepth === 0 && t.kind === 'string') {
      seenStringSpec = true;
      const after = sig[endIdx + 1];
      if (!after || after.value === ';' || after.line > t.line) {
        if (after?.value === ';') endIdx++;
        break;
      }
    }
    if (braceDepth === 0 && seenStringSpec) break;
    endIdx++;
  }
  if (endIdx >= sig.length) endIdx = sig.length - 1;
  const slice = sig.slice(startIdx, endIdx + 1);
  const specTok = [...slice].reverse().find((t) => t.kind === 'string');
  if (!specTok) return null;

  const specifier = unquote(specTok.value);
  const endTok = sig[endIdx]!;
  const rawText = source.slice(startTok.start, endTok.end);

  let cursor = 1;
  let isTypeOnly = false;
  if (slice[cursor]?.value === 'type' && slice[cursor + 1]?.value !== 'from' && slice[cursor + 1]?.value !== ',') {
    isTypeOnly = true;
    cursor++;
  }

  let isSideEffectOnly = false;
  let defaultName: string | null = null;
  let namespaceName: string | null = null;
  const namedBindings: AstImportBinding[] = [];

  if (slice[cursor]?.kind === 'string') {
    isSideEffectOnly = true;
  } else {
    // Before 'from'
    const fromPos = slice.findIndex((t, idx) => idx >= cursor && t.value === 'from');
    const head = fromPos >= 0 ? slice.slice(cursor, fromPos) : slice.slice(cursor);
    let h = 0;
    if (head[h]?.kind === 'identifier' && head[h]!.value !== '*') {
      defaultName = head[h]!.value;
      h++;
      if (head[h]?.value === ',') h++;
    }
    if (head[h]?.value === '*' && head[h + 1]?.value === 'as' && head[h + 2]?.kind === 'identifier') {
      namespaceName = head[h + 2]!.value;
      h += 3;
    }
    if (head[h]?.value === '{') {
      h++;
      while (h < head.length && head[h]!.value !== '}') {
        if (head[h]!.value === ',') {
          h++;
          continue;
        }
        let itemTypeOnly = false;
        if (head[h]!.value === 'type' && head[h + 1]?.kind === 'identifier' && head[h + 1]!.value !== 'as') {
          itemTypeOnly = true;
          h++;
        }
        if (head[h]?.kind === 'identifier') {
          const importedName = head[h]!.value;
          let localName = importedName;
          h++;
          if (head[h]?.value === 'as' && head[h + 1]?.kind === 'identifier') {
            localName = head[h + 1]!.value;
            h += 2;
          }
          namedBindings.push({ importedName, localName, isTypeOnly: itemTypeOnly });
        } else {
          h++;
        }
      }
    }
  }

  return {
    decl: {
      specifier,
      isTypeOnly,
      isSideEffectOnly,
      defaultName,
      namespaceName,
      namedBindings,
      category: classifyImportSpecifier(specifier),
      startOffset: startTok.start,
      endOffset: endTok.end,
      startLine: startTok.line,
      endLine: endTok.line,
      rawText,
    },
    nextIdx: endIdx + 1,
  };
}

function extractParamNames(paramTokens: TsToken[]): { params: string[]; signature: string } {
  const sigText = paramTokens
    .map((t, i) => {
      const prev = paramTokens[i - 1];
      if (!prev) return t.value;
      if (prev.kind === 'identifier' && t.kind === 'identifier') return ` ${t.value}`;
      if (prev.value === ':' || prev.value === ',') return ` ${t.value}`;
      return t.value;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

  const params: string[] = [];
  let depth = 0;
  let expectName = true;
  for (let i = 0; i < paramTokens.length; i++) {
    const t = paramTokens[i]!;
    if (t.value === '(' || t.value === '[' || t.value === '{' || t.value === '<') {
      depth++;
      continue;
    }
    if (t.value === ')' || t.value === ']' || t.value === '}' || t.value === '>') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && t.value === ',') {
      expectName = true;
      continue;
    }
    if (depth === 0 && expectName && t.kind === 'identifier' && !KEYWORDS.has(t.value)) {
      params.push(t.value);
      expectName = false;
    }
  }
  return { params, signature: `(${sigText})` };
}

function computeBodyMetrics(
  sig: TsToken[],
  bodyStartIdx: number,
  bodyEndIdx: number,
  isServerOrRuntimeFile: boolean,
): {
  complexity: number;
  maxNesting: number;
  nestedLoopLines: number[];
  syncIoCalls: Array<{ name: string; line: number }>;
  timerOrListenerCalls: Array<{ name: string; line: number; hasCleanupNearby: boolean }>;
  dbCallsInLoops: Array<{ call: string; line: number }>;
  repeatedWorkInLoops: Array<{ pattern: string; line: number }>;
} {
  let complexity = 1;
  let maxNesting = 0;
  let braceDepth = 0;
  let loopBraceStack: Array<{ startDepth: number; line: number }> = [];
  const nestedLoopLines: number[] = [];
  const syncIoCalls: Array<{ name: string; line: number }> = [];
  const timerOrListenerCalls: Array<{ name: string; line: number; hasCleanupNearby: boolean }> = [];
  const dbCallsInLoops: Array<{ call: string; line: number }> = [];
  const repeatedWorkInLoops: Array<{ pattern: string; line: number }> = [];

  const bodyText = sig
    .slice(bodyStartIdx, bodyEndIdx + 1)
    .map((t) => t.value)
    .join(' ');
  const hasCleanup = /\b(?:clearInterval|clearTimeout|removeEventListener|off|removeListener|abort)\b/.test(bodyText);

  for (let i = bodyStartIdx; i <= bodyEndIdx; i++) {
    const t = sig[i]!;
    const prev = sig[i - 1];
    const next = sig[i + 1];

    if (t.value === '{') {
      braceDepth++;
      if (braceDepth - 1 > maxNesting) maxNesting = braceDepth - 1;
    } else if (t.value === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      loopBraceStack = loopBraceStack.filter((l) => l.startDepth <= braceDepth);
    }

    if (
      t.value === 'if' ||
      t.value === 'else' && next?.value === 'if' ||
      t.value === 'case' ||
      t.value === 'catch' ||
      t.value === '&&' ||
      t.value === '||' ||
      t.value === '??' ||
      t.value === '?'
    ) {
      complexity++;
    }

    if (
      t.value === 'for' ||
      t.value === 'while' ||
      (t.value === 'do' && next?.value === '{') ||
      (prev?.value === '.' && (t.value === 'forEach' || t.value === 'map' || t.value === 'filter' || t.value === 'reduce' || t.value === 'some' || t.value === 'every'))
    ) {
      complexity++;
      if (loopBraceStack.length > 0 && !nestedLoopLines.includes(t.line)) {
        nestedLoopLines.push(t.line);
      }
      loopBraceStack.push({ startDepth: braceDepth + 1, line: t.line });
    }

    if (isServerOrRuntimeFile && t.kind === 'identifier' && /Sync$/.test(t.value) && next?.value === '(') {
      if (/^(?:readFileSync|writeFileSync|readdirSync|statSync|existsSync|execSync|execFileSync|spawnSync)$/.test(t.value)) {
        syncIoCalls.push({ name: t.value, line: t.line });
      }
    }

    if (t.kind === 'identifier' && /^(?:setInterval|addEventListener|on)$/.test(t.value) && next?.value === '(') {
      if (t.value !== 'on' || (prev?.value === '.' && sig[i - 2]?.kind === 'identifier')) {
        timerOrListenerCalls.push({ name: t.value, line: t.line, hasCleanupNearby: hasCleanup });
      }
    }

    if (loopBraceStack.length > 0) {
      if (
        prev?.value === '.' &&
        t.kind === 'identifier' &&
        /^(?:prepare|exec|query|run|get|all|execute|findOne|findMany|fetch)$/.test(t.value) &&
        next?.value === '('
      ) {
        dbCallsInLoops.push({ call: `${sig[i - 2]?.value || 'db'}.${t.value}()`, line: t.line });
      }
      if (
        (t.value === 'new' && next?.value === 'RegExp') ||
        (prev?.value === '.' && t.value === 'parse' && sig[i - 2]?.value === 'JSON')
      ) {
        repeatedWorkInLoops.push({
          pattern: t.value === 'new' ? 'new RegExp() inside loop' : 'JSON.parse() inside loop',
          line: t.line,
        });
      }
    }
  }

  return {
    complexity,
    maxNesting,
    nestedLoopLines,
    syncIoCalls,
    timerOrListenerCalls,
    dbCallsInLoops,
    repeatedWorkInLoops,
  };
}

export function analyzeTsModule(filePath: string, source: string): TsModuleAst {
  const tokens = tokenizeTs(source);
  const sig = getSigTokens(tokens);
  const lines = source.split(/\r?\n/);
  const imports: AstImportDecl[] = [];
  const functions: AstFunctionDecl[] = [];
  const exports: Array<{ name: string; kind: string; line: number; signature: string }> = [];
  const declaredLocals: Array<{ name: string; line: number; startOffset: number; endOffset: number; exported: boolean }> = [];

  const isServerRuntime =
    !/\.(?:test|spec)\.|^(?:tests?|scripts)\//i.test(filePath) &&
    (filePath.startsWith('server') ||
      filePath.includes('/routes/') ||
      filePath.includes('/api/') ||
      filePath.includes('/controllers/') ||
      filePath.includes('/services/') ||
      /from\s+['"](?:node:)?(?:fs|child_process)['"]/.test(source));

  let i = 0;
  let depth = 0;
  while (i < sig.length) {
    const t = sig[i]!;
    if (t.value === '{') {
      depth++;
      i++;
      continue;
    }
    if (t.value === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }

    if (depth === 0 && t.value === 'import') {
      const parsed = parseImportStatement(sig, i, source);
      if (parsed) {
        imports.push(parsed.decl);
        i = parsed.nextIdx;
        continue;
      }
    }

    if (depth === 0) {
      let exported = false;
      let defaultExported = false;
      let cursor = i;

      if (sig[cursor]?.value === 'export') {
        exported = true;
        cursor++;
        if (sig[cursor]?.value === 'default') {
          defaultExported = true;
          cursor++;
        }
      }

      if (sig[cursor]?.value === 'async' && sig[cursor + 1]?.value === 'function') {
        cursor++;
      }

      // function declaration
      if (sig[cursor]?.value === 'function' && sig[cursor + 1]?.kind === 'identifier') {
        const nameTok = sig[cursor + 1]!;
        let parenIdx = cursor + 2;
        if (sig[parenIdx]?.value === '<') {
          const closeAngle = findMatchingToken(sig, parenIdx, '<', '>');
          if (closeAngle !== -1) parenIdx = closeAngle + 1;
        }
        if (sig[parenIdx]?.value === '(') {
          const closeParen = findMatchingToken(sig, parenIdx, '(', ')');
          if (closeParen !== -1) {
            const { params, signature } = extractParamNames(sig.slice(parenIdx + 1, closeParen));
            let bodyOpen = closeParen + 1;
            while (bodyOpen < sig.length && sig[bodyOpen]!.value !== '{' && sig[bodyOpen]!.value !== ';') {
              bodyOpen++;
            }
            if (sig[bodyOpen]?.value === '{') {
              const bodyClose = findMatchingToken(sig, bodyOpen, '{', '}');
              if (bodyClose !== -1) {
                const metrics = computeBodyMetrics(sig, bodyOpen, bodyClose, isServerRuntime);
                const endTok = sig[bodyClose]!;
                functions.push({
                  name: nameTok.value,
                  kind: 'function',
                  exported,
                  defaultExported,
                  params,
                  signature,
                  startLine: sig[i]!.line,
                  endLine: endTok.line,
                  startOffset: sig[i]!.start,
                  endOffset: endTok.end,
                  bodyStartOffset: sig[bodyOpen]!.start,
                  bodyEndOffset: endTok.end,
                  cyclomaticComplexity: metrics.complexity,
                  maxNestingDepth: metrics.maxNesting,
                  nestedLoopLines: metrics.nestedLoopLines,
                  syncIoCalls: metrics.syncIoCalls,
                  timerOrListenerCalls: metrics.timerOrListenerCalls,
                  dbCallsInLoops: metrics.dbCallsInLoops,
                  repeatedWorkInLoops: metrics.repeatedWorkInLoops,
                });
                if (exported) {
                  exports.push({ name: nameTok.value, kind: 'function', line: nameTok.line, signature });
                } else {
                  declaredLocals.push({
                    name: nameTok.value,
                    line: nameTok.line,
                    startOffset: sig[i]!.start,
                    endOffset: endTok.end,
                    exported: false,
                  });
                }
                i = bodyClose + 1;
                continue;
              }
            }
          }
        }
      }

      // class declaration
      if (sig[cursor]?.value === 'abstract') cursor++;
      if (sig[cursor]?.value === 'class' && sig[cursor + 1]?.kind === 'identifier') {
        const nameTok = sig[cursor + 1]!;
        let braceIdx = cursor + 2;
        while (braceIdx < sig.length && sig[braceIdx]!.value !== '{') braceIdx++;
        if (sig[braceIdx]?.value === '{') {
          const closeBrace = findMatchingToken(sig, braceIdx, '{', '}');
          if (closeBrace !== -1) {
            const endTok = sig[closeBrace]!;
            const metrics = computeBodyMetrics(sig, braceIdx, closeBrace, isServerRuntime);
            functions.push({
              name: nameTok.value,
              kind: 'class',
              exported,
              defaultExported,
              params: [],
              signature: `class ${nameTok.value}`,
              startLine: sig[i]!.line,
              endLine: endTok.line,
              startOffset: sig[i]!.start,
              endOffset: endTok.end,
              bodyStartOffset: sig[braceIdx]!.start,
              bodyEndOffset: endTok.end,
              cyclomaticComplexity: metrics.complexity,
              maxNestingDepth: metrics.maxNesting,
              nestedLoopLines: metrics.nestedLoopLines,
              syncIoCalls: metrics.syncIoCalls,
              timerOrListenerCalls: metrics.timerOrListenerCalls,
              dbCallsInLoops: metrics.dbCallsInLoops,
              repeatedWorkInLoops: metrics.repeatedWorkInLoops,
            });
            if (exported) {
              exports.push({ name: nameTok.value, kind: 'class', line: nameTok.line, signature: `class ${nameTok.value}` });
            }
            i = closeBrace + 1;
            continue;
          }
        }
      }

      // const/let/var declaration (including arrow functions & exported constants)
      if (sig[cursor]?.value === 'const' || sig[cursor]?.value === 'let' || sig[cursor]?.value === 'var') {
        const nameTok = sig[cursor + 1];
        if (nameTok?.kind === 'identifier') {
          let eqIdx = cursor + 2;
          if (sig[eqIdx]?.value === ':') {
            while (eqIdx < sig.length && sig[eqIdx]!.value !== '=' && sig[eqIdx]!.value !== ';') eqIdx++;
          }
          if (sig[eqIdx]?.value === '=') {
            let rhs = eqIdx + 1;
            if (sig[rhs]?.value === 'async') rhs++;
            if (sig[rhs]?.value === '(') {
              const closeParen = findMatchingToken(sig, rhs, '(', ')');
              if (closeParen !== -1) {
                let arrowIdx = closeParen + 1;
                while (arrowIdx < sig.length && sig[arrowIdx]!.value !== '=>' && sig[arrowIdx]!.value !== ';' && sig[arrowIdx]!.value !== '{') {
                  arrowIdx++;
                }
                if (sig[arrowIdx]?.value === '=>' && sig[arrowIdx + 1]?.value === '{') {
                  const bodyOpen = arrowIdx + 1;
                  const bodyClose = findMatchingToken(sig, bodyOpen, '{', '}');
                  if (bodyClose !== -1) {
                    const { params, signature } = extractParamNames(sig.slice(rhs + 1, closeParen));
                    const metrics = computeBodyMetrics(sig, bodyOpen, bodyClose, isServerRuntime);
                    const endTok = sig[bodyClose + 1]?.value === ';' ? sig[bodyClose + 1]! : sig[bodyClose]!;
                    functions.push({
                      name: nameTok.value,
                      kind: 'arrow',
                      exported,
                      defaultExported,
                      params,
                      signature,
                      startLine: sig[i]!.line,
                      endLine: endTok.line,
                      startOffset: sig[i]!.start,
                      endOffset: endTok.end,
                      bodyStartOffset: sig[bodyOpen]!.start,
                      bodyEndOffset: sig[bodyClose]!.end,
                      cyclomaticComplexity: metrics.complexity,
                      maxNestingDepth: metrics.maxNesting,
                      nestedLoopLines: metrics.nestedLoopLines,
                      syncIoCalls: metrics.syncIoCalls,
                      timerOrListenerCalls: metrics.timerOrListenerCalls,
                      dbCallsInLoops: metrics.dbCallsInLoops,
                      repeatedWorkInLoops: metrics.repeatedWorkInLoops,
                    });
                    if (exported) {
                      exports.push({ name: nameTok.value, kind: 'arrow', line: nameTok.line, signature });
                    } else {
                      declaredLocals.push({
                        name: nameTok.value,
                        line: nameTok.line,
                        startOffset: sig[i]!.start,
                        endOffset: endTok.end,
                        exported: false,
                      });
                    }
                    i = (sig[bodyClose + 1]?.value === ';' ? bodyClose + 2 : bodyClose + 1);
                    continue;
                  }
                }
              }
            }
          }
          if (exported) {
            exports.push({ name: nameTok.value, kind: sig[cursor]!.value, line: nameTok.line, signature: nameTok.value });
          }
        }
      }

      // exported interface/type
      if (exported && (sig[cursor]?.value === 'interface' || sig[cursor]?.value === 'type') && sig[cursor + 1]?.kind === 'identifier') {
        exports.push({
          name: sig[cursor + 1]!.value,
          kind: sig[cursor]!.value,
          line: sig[cursor + 1]!.line,
          signature: `${sig[cursor]!.value} ${sig[cursor + 1]!.value}`,
        });
      }
    }

    i++;
  }

  // Count identifier occurrences outside import headers and non-property accesses to detect unused imports/locals
  const importSpanRanges = imports.map((imp) => ({ start: imp.startOffset, end: imp.endOffset }));
  const identOffsets = new Map<string, number[]>();
  for (let idx = 0; idx < sig.length; idx++) {
    const t = sig[idx]!;
    if (t.kind !== 'identifier') continue;
    const prev = sig[idx - 1];
    if (prev?.value === '.') continue;
    const inImport = importSpanRanges.some((r) => t.start >= r.start && t.end <= r.end);
    if (inImport) continue;
    const list = identOffsets.get(t.value) || [];
    list.push(t.start);
    identOffsets.set(t.value, list);
  }

  const unusedItems: AstUnusedItem[] = [];
  for (const imp of imports) {
    if (imp.isSideEffectOnly) continue;
    const localNames: string[] = [];
    if (imp.defaultName) localNames.push(imp.defaultName);
    if (imp.namespaceName) localNames.push(imp.namespaceName);
    for (const b of imp.namedBindings) localNames.push(b.localName);
    for (const localName of localNames) {
      if (localName === 'React' && filePath.endsWith('.tsx')) continue;
      if ((identOffsets.get(localName) || []).length === 0) {
        unusedItems.push({
          kind: 'import',
          name: localName,
          line: imp.startLine,
          startOffset: imp.startOffset,
          endOffset: imp.endOffset,
          detail: `Imported symbol "${localName}" from "${imp.specifier}" has 0 references.`,
        });
      }
    }
  }

  for (const decl of declaredLocals) {
    const refs = (identOffsets.get(decl.name) || []).filter(
      (off) => off < decl.startOffset || off > decl.endOffset,
    );
    if (refs.length === 0) {
      unusedItems.push({
        kind: 'declaration',
        name: decl.name,
        line: decl.line,
        startOffset: decl.startOffset,
        endOffset: decl.endOffset,
        detail: `Unexported ${decl.name} declared on line ${decl.line} has 0 references in module.`,
      });
    }
  }

  const maxComplexity = functions.reduce((max, fn) => Math.max(max, fn.cyclomaticComplexity), 1);
  const maxNestingDepth = functions.reduce((max, fn) => Math.max(max, fn.maxNestingDepth), 0);

  return {
    filePath,
    lineCount: lines.length,
    tokens,
    imports,
    functions,
    exports,
    unusedItems,
    maxComplexity,
    maxNestingDepth,
  };
}

export function renameIdentifierInSource(
  source: string,
  oldName: string,
  newName: string,
): { updated: string; replacements: number } {
  if (!oldName || !newName || oldName === newName) {
    return { updated: source, replacements: 0 };
  }
  const tokens = tokenizeTs(source);
  const sig = getSigTokens(tokens);
  const edits: Array<{ start: number; end: number; text: string }> = [];

  for (let idx = 0; idx < sig.length; idx++) {
    const t = sig[idx]!;
    if (t.kind !== 'identifier' || t.value !== oldName) continue;
    const prev = sig[idx - 1];
    const next = sig[idx + 1];

    // Never rename member properties like foo.oldName
    if (prev?.value === '.') continue;

    // Never rename object literal key `oldName: expr` unless it's shorthand inside `{ oldName }`
    if (next?.value === ':' && prev?.value !== '?') {
      // Check if we're in a type annotation (`param: Type`) or object property (`{ key: val }`)
      if (prev?.value === '{' || prev?.value === ',') continue;
    }

    // Handle object shorthand `{ oldName }` -> preserve external property name `{ oldName: newName }`
    // EXCEPT inside import/export braces `{ oldName }` or destructuring? Actually `{ oldName as newName }` vs `{ oldName }`:
    // For deterministic refactor across imports/functions/calls, direct identifier replacement works best for declarations/calls/imports.
    edits.push({ start: t.start, end: t.end, text: newName });
  }

  if (edits.length === 0) return { updated: source, replacements: 0 };

  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i]!;
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return { updated: out, replacements: edits.length };
}

export function organizeImportsInSource(source: string): { updated: string; changed: boolean } {
  const ast = analyzeTsModule('file.ts', source);
  if (ast.imports.length === 0) {
    return { updated: source, changed: false };
  }

  const firstImport = ast.imports[0]!;
  const lastImport = ast.imports[ast.imports.length - 1]!;
  // Ensure imports are in a contiguous header block (only comments/whitespace between them)
  const betweenText = source.slice(firstImport.startOffset, lastImport.endOffset);
  if (!betweenText) return { updated: source, changed: false };

  type GroupKey = 'builtin' | 'external' | 'internal';
  const merged = new Map<
    string,
    {
      specifier: string;
      category: GroupKey;
      isSideEffectOnly: boolean;
      defaultName: string | null;
      namespaceName: string | null;
      named: Map<string, AstImportBinding>;
      typeNamed: Map<string, AstImportBinding>;
    }
  >();

  for (const imp of ast.imports) {
    const key = `${imp.category}::${imp.specifier}`;
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        specifier: imp.specifier,
        category: imp.category,
        isSideEffectOnly: imp.isSideEffectOnly,
        defaultName: imp.defaultName,
        namespaceName: imp.namespaceName,
        named: new Map(),
        typeNamed: new Map(),
      };
      merged.set(key, entry);
    }
    if (!imp.isSideEffectOnly) entry.isSideEffectOnly = false;
    if (imp.defaultName && !entry.defaultName) entry.defaultName = imp.defaultName;
    if (imp.namespaceName && !entry.namespaceName) entry.namespaceName = imp.namespaceName;
    for (const b of imp.namedBindings) {
      const bKey = `${b.importedName}=>${b.localName}`;
      if (imp.isTypeOnly || b.isTypeOnly) {
        entry.typeNamed.set(bKey, { ...b, isTypeOnly: true });
      } else {
        entry.named.set(bKey, b);
      }
    }
  }

  const formatEntry = (e: NonNullable<ReturnType<typeof merged.get>>): string[] => {
    const lines: string[] = [];
    if (e.isSideEffectOnly && !e.defaultName && !e.namespaceName && e.named.size === 0 && e.typeNamed.size === 0) {
      return [`import '${e.specifier}';`];
    }
    const parts: string[] = [];
    if (e.defaultName) parts.push(e.defaultName);
    if (e.namespaceName) parts.push(`* as ${e.namespaceName}`);
    if (e.named.size > 0) {
      const sorted = Array.from(e.named.values())
        .sort((a, b) => a.importedName.localeCompare(b.importedName))
        .map((b) => (b.importedName === b.localName ? b.importedName : `${b.importedName} as ${b.localName}`));
      parts.push(`{ ${sorted.join(', ')} }`);
    }
    if (parts.length > 0) {
      lines.push(`import ${parts.join(', ')} from '${e.specifier}';`);
    }
    if (e.typeNamed.size > 0) {
      const sortedTypes = Array.from(e.typeNamed.values())
        .sort((a, b) => a.importedName.localeCompare(b.importedName))
        .map((b) => (b.importedName === b.localName ? b.importedName : `${b.importedName} as ${b.localName}`));
      lines.push(`import type { ${sortedTypes.join(', ')} } from '${e.specifier}';`);
    }
    return lines;
  };

  const groups: Record<GroupKey, string[]> = { builtin: [], external: [], internal: [] };
  const sortedEntries = Array.from(merged.values()).sort((a, b) => a.specifier.localeCompare(b.specifier));
  for (const e of sortedEntries) {
    groups[e.category].push(...formatEntry(e));
  }

  const block = [groups.builtin, groups.external, groups.internal]
    .filter((g) => g.length > 0)
    .map((g) => g.join('\n'))
    .join('\n');

  const updated = source.slice(0, firstImport.startOffset) + block + source.slice(lastImport.endOffset);
  return { updated, changed: updated !== source };
}

export function extractFunctionInSource(
  source: string,
  startLine: number,
  endLine: number,
  newFunctionName: string,
): { updated: string; warnings: string[] } {
  const lines = source.split(/\r?\n/);
  const clampedStart = Math.max(1, Math.min(lines.length, startLine));
  const clampedEnd = Math.max(clampedStart, Math.min(lines.length, endLine));
  const selectedLines = lines.slice(clampedStart - 1, clampedEnd);
  const selectedCode = selectedLines.join('\n');
  const warnings: string[] = [];

  if (!selectedCode.trim()) {
    throw new Error('Selected line range is empty.');
  }

  const ast = analyzeTsModule('file.ts', source);
  const enclosing = ast.functions.find(
    (fn) => fn.startLine <= clampedStart && fn.endLine >= clampedEnd,
  );

  // Detect identifiers referenced in selectedCode that are defined earlier inside enclosing scope or params
  const selectedTokens = getSigTokens(tokenizeTs(selectedCode));
  const needsAsync = selectedTokens.some((t) => t.value === 'await');
  if (selectedTokens.some((t) => t.value === 'return')) {
    warnings.push('Selected block contains a `return` statement; verify caller control flow before applying.');
  }

  const declaredInSelection = new Set<string>();
  const usedInSelection = new Set<string>();
  for (let i = 0; i < selectedTokens.length; i++) {
    const t = selectedTokens[i]!;
    const prev = selectedTokens[i - 1];
    if (
      (prev?.value === 'const' || prev?.value === 'let' || prev?.value === 'var') &&
      t.kind === 'identifier'
    ) {
      declaredInSelection.add(t.value);
    } else if (t.kind === 'identifier' && prev?.value !== '.' && !KEYWORDS.has(t.value)) {
      usedInSelection.add(t.value);
    }
  }

  const topLevelNames = new Set([
    ...ast.functions.map((f) => f.name),
    ...ast.imports.flatMap((imp) => [
      ...(imp.defaultName ? [imp.defaultName] : []),
      ...(imp.namespaceName ? [imp.namespaceName] : []),
      ...imp.namedBindings.map((b) => b.localName),
    ]),
    'console',
    'Math',
    'JSON',
    'Promise',
    'Array',
    'Object',
    'String',
    'Number',
    'Boolean',
    'Error',
  ]);

  const paramCandidates: string[] = [];
  if (enclosing) {
    for (const p of enclosing.params) {
      if (usedInSelection.has(p) && !declaredInSelection.has(p) && !paramCandidates.includes(p)) {
        paramCandidates.push(p);
      }
    }
    const beforeSelection = lines.slice(enclosing.startLine - 1, clampedStart - 1).join('\n');
    const beforeTokens = getSigTokens(tokenizeTs(beforeSelection));
    for (let i = 0; i < beforeTokens.length; i++) {
      const prev = beforeTokens[i - 1];
      const cur = beforeTokens[i]!;
      if (
        (prev?.value === 'const' || prev?.value === 'let' || prev?.value === 'var') &&
        cur.kind === 'identifier' &&
        usedInSelection.has(cur.value) &&
        !declaredInSelection.has(cur.value) &&
        !topLevelNames.has(cur.value) &&
        !paramCandidates.includes(cur.value)
      ) {
        paramCandidates.push(cur.value);
      }
    }
  }

  const indentMatch = selectedLines[0]?.match(/^(\s*)/);
  const indent = indentMatch ? indentMatch[1]! : '';
  const bodyNormalized = selectedLines
    .map((l) => (l.startsWith(indent) ? `  ${l.slice(indent.length)}` : `  ${l.trimStart()}`))
    .join('\n');

  const paramsSig = paramCandidates.map((p) => `${p}: unknown`).join(', ');
  const callArgs = paramCandidates.join(', ');
  const asyncKw = needsAsync ? 'async ' : '';
  const awaitPrefix = needsAsync ? 'await ' : '';

  const extractedFnBlock = [
    `${asyncKw}function ${newFunctionName}(${paramsSig}) {`,
    bodyNormalized,
    '}',
    '',
  ];

  const insertAtLine = enclosing ? Math.max(0, enclosing.startLine - 1) : Math.max(0, clampedStart - 1);
  const nextLines = [...lines];
  nextLines.splice(clampedStart - 1, clampedEnd - clampedStart + 1, `${indent}${awaitPrefix}${newFunctionName}(${callArgs});`);
  nextLines.splice(insertAtLine, 0, ...extractedFnBlock);

  return { updated: nextLines.join('\n'), warnings };
}

export function simplifyComplexFunctionInSource(
  source: string,
  targetFunctionName?: string,
): { updated: string; changed: boolean; functionName: string | null; note: string } {
  const ast = analyzeTsModule('file.ts', source);
  const candidates = ast.functions
    .filter((f) => f.kind !== 'class' && (!targetFunctionName || f.name === targetFunctionName))
    .sort((a, b) => b.cyclomaticComplexity - a.cyclomaticComplexity || b.maxNestingDepth - a.maxNestingDepth);

  const target = candidates[0];
  if (!target) {
    return { updated: source, changed: false, functionName: null, note: 'No matching function found.' };
  }

  const lines = source.split(/\r?\n/);
  const fnLines = lines.slice(target.startLine - 1, target.endLine);
  // Pattern 1: Single top-level guard wrapper `if (<cond>) {\n ... \n}` immediately inside function body
  const openIdx = fnLines.findIndex((l) => /\{\s*$/.test(l));
  if (openIdx >= 0 && openIdx + 1 < fnLines.length) {
    const firstStmt = fnLines[openIdx + 1]!;
    const guardMatch = firstStmt.match(/^(\s*)if\s*\((.+)\)\s*\{\s*$/);
    // Check if the matching closing brace is right before the function closing brace
    const secondLast = fnLines[fnLines.length - 2];
    if (guardMatch && secondLast && secondLast.trim() === '}') {
      const indent = guardMatch[1]!;
      const cond = guardMatch[2]!;
      const inner = fnLines.slice(openIdx + 2, fnLines.length - 2).map((l) =>
        l.startsWith(`${indent}  `) ? `${indent}${l.slice(indent.length + 2)}` : l,
      );
      const inverted = cond.startsWith('!') ? cond.slice(1).trim() : `!(${cond.trim()})`;
      const replacedFn = [
        ...fnLines.slice(0, openIdx + 1),
        `${indent}if (${inverted}) return;`,
        ...inner,
        fnLines[fnLines.length - 1]!,
      ];
      const nextLines = [
        ...lines.slice(0, target.startLine - 1),
        ...replacedFn,
        ...lines.slice(target.endLine),
      ];
      return {
        updated: nextLines.join('\n'),
        changed: true,
        functionName: target.name,
        note: `Converted nested guard block in ${target.name} into an early return guard clause.`,
      };
    }
  }

  return {
    updated: source,
    changed: false,
    functionName: target.name,
    note: `Function ${target.name} (complexity ${target.cyclomaticComplexity}, depth ${target.maxNestingDepth}) does not match automatic single-guard flattening; extract helper function recommended.`,
  };
}

export function extractClassInSource(
  source: string,
  startLine: number,
  endLine: number,
  newClassName: string,
): { updated: string; extractedMethods: string[] } {
  const ast = analyzeTsModule('file.ts', source);
  const selectedFns = ast.functions.filter(
    (f) => f.kind === 'function' && f.startLine >= startLine && f.endLine <= endLine,
  );
  if (selectedFns.length === 0) {
    throw new Error('No top-level functions found inside the selected line range to group into a class.');
  }
  const lines = source.split(/\r?\n/);
  const methodBlocks: string[] = [];
  const extractedMethods: string[] = [];

  for (const fn of selectedFns) {
    extractedMethods.push(fn.name);
    const fnText = lines.slice(fn.startLine - 1, fn.endLine).join('\n');
    const converted = fnText.replace(
      /^\s*(?:export\s+(?:default\s+)?)?(async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      (_m, asyncKw, name) => `  ${asyncKw || ''}${name}`,
    );
    methodBlocks.push(converted);
  }

  const classBlock = `export class ${newClassName} {\n${methodBlocks.join('\n\n')}\n}`;
  const minLine = Math.min(...selectedFns.map((f) => f.startLine));
  const maxLine = Math.max(...selectedFns.map((f) => f.endLine));
  const nextLines = [
    ...lines.slice(0, minLine - 1),
    classBlock,
    ...lines.slice(maxLine),
  ];

  return { updated: nextLines.join('\n'), extractedMethods };
}

export function removeUnusedCodeInSource(source: string, filePath = 'file.ts'): {
  updated: string;
  removedCount: number;
  removedNames: string[];
} {
  const ast = analyzeTsModule(filePath, source);
  const unusedImportsByLine = new Set(
    ast.unusedItems.filter((u) => u.kind === 'import').map((u) => u.startOffset),
  );
  const unusedDecls = ast.unusedItems.filter((u) => u.kind === 'declaration');

  const edits: Array<{ start: number; end: number; name: string }> = [];
  for (const imp of ast.imports) {
    if (!unusedImportsByLine.has(imp.startOffset)) continue;
    // Remove whole import statement only if ALL bindings on that line are unused
    const bindings: string[] = [];
    if (imp.defaultName) bindings.push(imp.defaultName);
    if (imp.namespaceName) bindings.push(imp.namespaceName);
    for (const b of imp.namedBindings) bindings.push(b.localName);
    const unusedHere = ast.unusedItems.filter(
      (u) => u.kind === 'import' && u.startOffset === imp.startOffset,
    );
    if (bindings.length > 0 && unusedHere.length === bindings.length) {
      edits.push({ start: imp.startOffset, end: imp.endOffset, name: bindings.join(', ') });
    }
  }
  for (const d of unusedDecls) {
    edits.push({ start: d.startOffset, end: d.endOffset, name: d.name });
  }

  if (edits.length === 0) {
    return { updated: source, removedCount: 0, removedNames: [] };
  }

  edits.sort((a, b) => a.start - b.start);
  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i]!;
    let end = e.end;
    if (out[end] === '\r') end++;
    if (out[end] === '\n') end++;
    out = out.slice(0, e.start) + out.slice(end);
  }

  return {
    updated: out,
    removedCount: edits.length,
    removedNames: edits.map((e) => e.name),
  };
}
