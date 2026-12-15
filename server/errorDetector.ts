import { newId } from './db.ts';
import { redactSecrets } from './security.ts';
import type {
  DetectedErrorCategory,
  DetectedErrorItem,
  DetectedErrorSeverity,
  ErrorDetectionReport,
} from '../src/types/smartcode.ts';

export interface ErrorDetectionInput {
  command?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  taskId?: string | null;
}

const BENIGN_WARNING_LINE =
  /^\s*(?:\(node:\d+\)\s*(?:ExperimentalWarning|DeprecationWarning|Warning):|npm\s+warn\b|DeprecationWarning:|ExperimentalWarning:|warning\s+TS\d+:|\S+\(\d+,\d+\):\s*warning\s+TS\d+:)/i;

function normalizeExtractedPath(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().replace(/^file:\/\/\/?/, '');
  // On POSIX file:///app/... lost leading slash if stripped with file:///
  if (raw.startsWith('file:///') && !cleaned.startsWith('/') && !/^[a-zA-Z]:/.test(cleaned)) {
    cleaned = '/' + cleaned;
  }
  cleaned = cleaned.replace(/^['"]|['"]$/g, '');
  return cleaned || null;
}

function makeItem(partial: {
  category: DetectedErrorCategory;
  code?: string | null;
  message: string;
  filePath?: string | null;
  line?: number | null;
  column?: number | null;
  stackTrace?: string | null;
  command: string;
  taskId: string | null;
  severity?: DetectedErrorSeverity;
  suggestedNextStep: string;
}): DetectedErrorItem {
  return {
    id: newId('err'),
    category: partial.category,
    code: partial.code ?? null,
    message: redactSecrets(partial.message.trim()).slice(0, 600),
    filePath: normalizeExtractedPath(partial.filePath),
    line: partial.line ?? null,
    column: partial.column ?? null,
    stackTrace: partial.stackTrace ? redactSecrets(partial.stackTrace).slice(0, 2000) : null,
    command: redactSecrets(partial.command),
    taskId: partial.taskId,
    severity: partial.severity ?? 'error',
    suggestedNextStep: partial.suggestedNextStep,
  };
}

function extractStackSlice(lines: string[], startIndex: number, maxLines = 8): string | null {
  const slice: string[] = [];
  for (let i = startIndex; i < Math.min(lines.length, startIndex + maxLines); i++) {
    const line = lines[i]!;
    if (i > startIndex && !line.trim()) break;
    slice.push(line);
  }
  return slice.length > 0 ? slice.join('\n') : null;
}

function deduplicateItems(items: DetectedErrorItem[]): DetectedErrorItem[] {
  const seen = new Set<string>();
  const out: DetectedErrorItem[] = [];
  for (const item of items) {
    const key = `${item.category}|${item.code ?? ''}|${item.filePath ?? ''}|${item.line ?? ''}|${item.message.slice(0, 120)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out.slice(0, 25);
}

/**
 * Parses command stdout/stderr + exit code into structured errors and benign warnings.
 * Never confuses ordinary warnings (ExperimentalWarning, DeprecationWarning, npm warn)
 * with fatal errors when exitCode === 0.
 */
export function detectErrorsFromOutput(input: ErrorDetectionInput): ErrorDetectionReport {
  const command = (input.command || '').trim();
  const taskId = input.taskId ?? null;
  const combined = [input.stderr || '', input.stdout || ''].filter(Boolean).join('\n');
  const lines = combined.split(/\r?\n/);

  const warnings: DetectedErrorItem[] = [];
  const errors: DetectedErrorItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;

    // Filter benign warnings first
    if (BENIGN_WARNING_LINE.test(line)) {
      warnings.push(
        makeItem({
          category: 'unknown_error',
          message: line,
          command,
          taskId,
          severity: 'warning',
          suggestedNextStep: 'Warning only; inspect if relevant.',
        }),
      );
      continue;
    }

    // 1. TypeScript compiler errors:
    //    src/foo.ts(12,5): error TS2304: Cannot find name 'bar'.
    //    src/foo.ts:12:5 - error TS2345: Argument of type ...
    const tsMatch =
      line.match(/^(.+?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/) ||
      line.match(/^(.+?):(\d+):(\d+)\s*-\s*error\s+(TS\d+):\s*(.+)$/) ||
      line.match(/^(?:error\s+)?(TS\d+):\s*(.+)$/);
    if (tsMatch) {
      if (tsMatch.length >= 6) {
        errors.push(
          makeItem({
            category: 'typescript_error',
            code: tsMatch[4]!,
            message: tsMatch[5]!,
            filePath: tsMatch[1]!,
            line: Number(tsMatch[2]),
            column: Number(tsMatch[3]),
            stackTrace: extractStackSlice(lines, i, 4),
            command,
            taskId,
            severity: 'error',
            suggestedNextStep: `Inspect ${tsMatch[1]} around line ${tsMatch[2]} to resolve TypeScript ${tsMatch[4]}.`,
          }),
        );
      } else {
        errors.push(
          makeItem({
            category: 'typescript_error',
            code: tsMatch[1]!,
            message: tsMatch[2]!,
            command,
            taskId,
            severity: 'error',
            suggestedNextStep: `Fix TypeScript compiler error ${tsMatch[1]}.`,
          }),
        );
      }
      continue;
    }

    // 2. Port conflict (EADDRINUSE)
    if (/\bEADDRINUSE\b|address already in use/i.test(line)) {
      const portMatch = line.match(/:(\d{2,5})\b/);
      errors.push(
        makeItem({
          category: 'port_conflict',
          code: 'EADDRINUSE',
          message: line,
          command,
          taskId,
          severity: 'fatal',
          suggestedNextStep: portMatch
            ? `Port ${portMatch[1]} is already in use. Stop the existing process or configure a different port.`
            : 'Stop the conflicting process or change the configured listen port.',
        }),
      );
      continue;
    }

    // 3. Permission errors
    if (/\b(?:EACCES|EPERM|PermissionError)\b|permission denied|Access is denied/i.test(line)) {
      const pathMatch = line.match(/(?:open|stat|scandir|mkdir|unlink|rmdir)\s+'([^']+)'/i);
      errors.push(
        makeItem({
          category: 'permission_error',
          code: line.match(/\b(EACCES|EPERM|PermissionError)\b/)?.[1] || 'PERMISSION_DENIED',
          message: line,
          filePath: pathMatch?.[1] || null,
          command,
          taskId,
          severity: 'fatal',
          suggestedNextStep: 'Verify filesystem permissions or ensure no process holds an exclusive lock on the target path.',
        }),
      );
      continue;
    }

    // 4. Missing environment configuration
    if (
      /missing\s+(?:required\s+)?env(?:ironment)?\s+var|environment\s+variable\s+\S+\s+(?:is\s+not\s+set|missing|required)|ERR_ENV_MISSING/i.test(
        line,
      )
    ) {
      errors.push(
        makeItem({
          category: 'missing_env_config',
          code: 'MISSING_ENV',
          message: line,
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Configure the required environment variable in your local .env or shell before retrying.',
        }),
      );
      continue;
    }

    // 5. Database errors
    if (
      /\b(?:SQLITE_[A-Z0-9_]+|SqliteError|Sequelize\w*|PrismaClient\w*|MongoServerError|ECONNREFUSED\s+(?:127\.0\.0\.1|localhost):(?:5432|3306|27017))\b|no such table:|database is locked|unable to open database file/i.test(
        line,
      )
    ) {
      errors.push(
        makeItem({
          category: 'database_error',
          code: line.match(/\b(SQLITE_[A-Z0-9_]+|SqliteError)\b/)?.[1] || 'DB_ERROR',
          message: line,
          command,
          taskId,
          severity: 'fatal',
          suggestedNextStep: 'Verify database migrations, table schema, or active write locks before re-running.',
        }),
      );
      continue;
    }

    // 6. Python import errors & tracebacks
    const pyImportMatch = line.match(
      /^(ModuleNotFoundError|ImportError):\s*(.+)$/,
    );
    if (pyImportMatch) {
      let filePath: string | null = null;
      let lineNum: number | null = null;
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
        const frame = lines[j]!.match(/^\s*File\s+"([^"]+)",\s+line\s+(\d+)/);
        if (frame) {
          filePath = frame[1]!;
          lineNum = Number(frame[2]);
          break;
        }
      }
      errors.push(
        makeItem({
          category: 'python_import_error',
          code: pyImportMatch[1]!,
          message: line,
          filePath,
          line: lineNum,
          stackTrace: extractStackSlice(lines, Math.max(0, i - 6), 8),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep:
            'Install the missing Python dependency inside your virtual environment or fix the relative import path.',
        }),
      );
      continue;
    }

    const pyExcMatch = line.match(
      /^([A-Z][A-Za-z0-9]*(?:Error|Exception|Fault|Interrupt)):\s*(.+)$/,
    );
    if (
      pyExcMatch &&
      lines.slice(Math.max(0, i - 12), i).some((l) => /Traceback \(most recent call last\)|^\s*File "/.test(l))
    ) {
      let filePath: string | null = null;
      let lineNum: number | null = null;
      for (let j = i - 1; j >= Math.max(0, i - 12); j--) {
        const frame = lines[j]!.match(/^\s*File\s+"([^"]+)",\s+line\s+(\d+)/);
        if (frame) {
          filePath = frame[1]!;
          lineNum = Number(frame[2]);
          break;
        }
      }
      errors.push(
        makeItem({
          category: 'python_exception',
          code: pyExcMatch[1]!,
          message: line,
          filePath,
          line: lineNum,
          stackTrace: extractStackSlice(lines, Math.max(0, i - 8), 10),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: filePath
            ? `Inspect ${filePath}:${lineNum ?? '?'} where ${pyExcMatch[1]} was raised.`
            : `Inspect Python traceback for ${pyExcMatch[1]}.`,
        }),
      );
      continue;
    }

    // 7. Missing dependency / module not found (Node, JS, CLI binary)
    const missingModMatch =
      line.match(/Cannot find (?:module|package)\s+['"]([^'"]+)['"]/i) ||
      line.match(/(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND).*?['"]([^'"]+)['"]/i) ||
      line.match(/^(.+?):\s*command not found$/i) ||
      line.match(/'([^']+)' is not recognized as an internal or external command/i);
    if (missingModMatch) {
      let filePath: string | null = null;
      let lineNum: number | null = null;
      let colNum: number | null = null;
      for (let j = Math.max(0, i - 3); j < Math.min(lines.length, i + 6); j++) {
        const loc =
          lines[j]!.match(/\(([^():]+):(\d+):(\d+)\)/) ||
          lines[j]!.match(/^\s*at\s+([^():\s]+):(\d+):(\d+)/) ||
          lines[j]!.match(/imported from\s+([^\s]+)/i);
        if (loc) {
          filePath = loc[1] || null;
          lineNum = loc[2] ? Number(loc[2]) : null;
          colNum = loc[3] ? Number(loc[3]) : null;
          break;
        }
      }
      const target = missingModMatch[1]!;
      const isRelative = target.startsWith('.') || target.startsWith('/');
      errors.push(
        makeItem({
          category: 'missing_dependency',
          code: line.includes('ERR_MODULE_NOT_FOUND') ? 'ERR_MODULE_NOT_FOUND' : 'MISSING_DEP',
          message: line,
          filePath,
          line: lineNum,
          column: colNum,
          stackTrace: extractStackSlice(lines, i, 6),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: isRelative
            ? `Verify the relative import path "${target}" and file extension exist.`
            : `Install or verify availability of dependency "${target}" before running again.`,
        }),
      );
      continue;
    }

    // 8. npm errors
    if (/^\s*npm\s+(?:ERR!|error)\b|\bERESOLVE\b|\bETARGET\b|\bENOTFOUND\b.*npmjs/i.test(line)) {
      const npmCode = line.match(/\b(E[A-Z0-9]{3,})\b/)?.[1] || 'NPM_ERR';
      errors.push(
        makeItem({
          category: 'npm_error',
          code: npmCode,
          message: line,
          stackTrace: extractStackSlice(lines, i, 6),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Review package.json dependency ranges, npm cache, or network connectivity.',
        }),
      );
      continue;
    }

    // 9. VS Code extension / vsce errors
    if (
      /\b(?:vsce|vscode-test|Extension host)\b.*(?:error|failed)|Cannot find module 'vscode'/i.test(
        line,
      )
    ) {
      errors.push(
        makeItem({
          category: 'vscode_extension_error',
          code: 'VSCODE_EXT_ERROR',
          message: line,
          stackTrace: extractStackSlice(lines, i, 5),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Inspect vscode-extension build/packaging output and extension host manifest.',
        }),
      );
      continue;
    }

    // 10. Git errors
    if (
      /^(?:fatal:|error: failed to push|CONFLICT \(content\):)/i.test(line) ||
      (/\bgit\b/i.test(command) && /^(?:fatal|error):/i.test(line))
    ) {
      errors.push(
        makeItem({
          category: 'git_error',
          code: 'GIT_ERROR',
          message: line,
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Check Git status, branch state, merge conflicts, or remote configuration.',
        }),
      );
      continue;
    }

    // 11. JavaScript runtime errors & Node stack traces
    const jsErrMatch = line.match(
      /^(?:Uncaught\s+)?(TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|Error):\s*(.+)$/,
    );
    if (jsErrMatch) {
      let filePath: string | null = null;
      let lineNum: number | null = null;
      let colNum: number | null = null;
      // Look forward in stack trace OR backward (Node prints `file:line\n...\nSyntaxError`)
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const frame =
          lines[j]!.match(/\(([^():]+):(\d+):(\d+)\)/) ||
          lines[j]!.match(/^\s*at\s+(?:.+?\s+\()?([^():\s]+):(\d+):(\d+)\)?/);
        if (frame && !frame[1]!.startsWith('node:')) {
          filePath = frame[1]!;
          lineNum = Number(frame[2]);
          colNum = Number(frame[3]);
          break;
        }
      }
      if (!filePath) {
        for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
          const prevLoc = lines[j]!.match(/^([^\s:()]+\.[cm]?[jt]sx?):(\d+)(?::(\d+))?/);
          if (prevLoc) {
            filePath = prevLoc[1]!;
            lineNum = Number(prevLoc[2]);
            colNum = prevLoc[3] ? Number(prevLoc[3]) : null;
            break;
          }
        }
      }
      errors.push(
        makeItem({
          category: 'javascript_runtime_error',
          code: jsErrMatch[1]!,
          message: line,
          filePath,
          line: lineNum,
          column: colNum,
          stackTrace: extractStackSlice(lines, i, 8),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: filePath
            ? `Inspect ${filePath}:${lineNum ?? '?'} to fix ${jsErrMatch[1]}.`
            : `Inspect stack trace for ${jsErrMatch[1]}.`,
        }),
      );
      continue;
    }

    // 12. Test failures (node:test, vitest, jest, pytest, unittest)
    const testFailMatch =
      line.match(/^(?:not ok\s+\d+\s*-\s*(.+)|FAILED\s+([^\s]+)::([^\s]+)|FAIL\s+([^\s]+))$/) ||
      (line.includes('AssertionError') ? [line, line] : null);
    if (testFailMatch) {
      errors.push(
        makeItem({
          category: 'test_failure',
          code: 'TEST_FAILED',
          message: line,
          filePath: testFailMatch[2] || testFailMatch[4] || null,
          stackTrace: extractStackSlice(lines, i, 6),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Inspect the failing test assertion and the target implementation file.',
        }),
      );
      continue;
    }

    // 13. Lint failures
    const lintSummary = line.match(/(\d+)\s+problems?\s+\((\d+)\s+errors?,/i);
    if ((lintSummary && Number(lintSummary[2]) > 0) || /\beslint\b.*error\b|\bruff\b.*error\b/i.test(line)) {
      errors.push(
        makeItem({
          category: 'lint_failure',
          code: 'LINT_FAILED',
          message: line,
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Fix the reported lint rule violations or run the formatter/linter.',
        }),
      );
      continue;
    }

    // 14. Build failures (Vite / esbuild / Rollup / Webpack)
    if (
      /Build failed with \d+ errors?|✘\s*\[ERROR\]|RollupError:|Could not resolve\s+"[^"]+"/i.test(
        line,
      )
    ) {
      const locMatch = lines[i + 1]?.match(/^\s*([^\s:]+):(\d+):(\d+):/) || line.match(/([^\s:]+):(\d+):(\d+)/);
      errors.push(
        makeItem({
          category: 'build_failure',
          code: 'BUILD_FAILED',
          message: line,
          filePath: locMatch?.[1] || null,
          line: locMatch?.[2] ? Number(locMatch[2]) : null,
          column: locMatch?.[3] ? Number(locMatch[3]) : null,
          stackTrace: extractStackSlice(lines, i, 6),
          command,
          taskId,
          severity: 'error',
          suggestedNextStep: 'Fix the bundler resolution or syntax issue and re-run the build.',
        }),
      );
    }
  }

  // Fallback if command exited non-zero and no specific pattern matched
  const exitFailed = input.exitCode !== null && input.exitCode !== undefined && input.exitCode !== 0;
  if (errors.length === 0 && exitFailed) {
    const nonWarningLines = lines.filter((l) => l.trim() && !BENIGN_WARNING_LINE.test(l));
    const fallbackLine =
      nonWarningLines[0] || `Command exited with non-zero code ${input.exitCode}`;
    const cmdLower = command.toLowerCase();
    const category: DetectedErrorCategory = cmdLower.includes('test') || cmdLower.includes('pytest')
      ? 'test_failure'
      : cmdLower.includes('lint')
        ? 'lint_failure'
        : cmdLower.includes('build')
          ? 'build_failure'
          : cmdLower.includes('git')
            ? 'git_error'
            : 'unknown_error';
    errors.push(
      makeItem({
        category,
        code: `EXIT_${input.exitCode}`,
        message: fallbackLine,
        stackTrace: nonWarningLines.slice(0, 8).join('\n') || null,
        command,
        taskId,
        severity: 'error',
        suggestedNextStep: 'Inspect stderr/stdout output and recent changes before re-running.',
      }),
    );
  }

  const dedupErrors = deduplicateItems(errors);
  const dedupWarnings = deduplicateItems(warnings);
  const primaryCategory = dedupErrors[0]?.category ?? null;
  const hasErrors = dedupErrors.length > 0;

  const summary = hasErrors
    ? `Detected ${dedupErrors.length} error(s) (primary: ${primaryCategory})${dedupWarnings.length ? ` and ${dedupWarnings.length} warning(s)` : ''}.`
    : dedupWarnings.length > 0
      ? `No fatal errors detected (${dedupWarnings.length} benign warning(s)).`
      : 'No errors detected.';

  return {
    hasErrors,
    primaryCategory,
    errors: dedupErrors,
    warnings: dedupWarnings,
    summary,
  };
}
