import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPathInsideBoundary, normalizeWorkspaceRelativePath } from './windowsCompat.ts';

import type { CommandClassification, TerminalApprovalPolicy } from '../src/types/smartcode.ts';

export interface CommandRiskAssessment {
  riskLevel: 'low' | 'medium' | 'high';
  classification: CommandClassification;
  requiresApproval: boolean;
  reasons: string[];
  blockedReason?: string;
  detectedCategories: string[];
}

export interface CommandClassificationOptions {
  workspaceRoot?: string;
  cwd?: string;
  approvalPolicy?: TerminalApprovalPolicy;
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'PRIVATE_KEY_BLOCK',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { label: 'OPENAI_KEY', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g },
  { label: 'GITHUB_TOKEN', regex: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}\b/g },
  { label: 'GOOGLE_KEY', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g },
  { label: 'AWS_KEY', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'BEARER_TOKEN', regex: /(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s"']+/gi },
  { label: 'GIT_ACCESS_TOKEN', regex: /(x-access-token:)[^\s@"']+/gi },
  {
    label: 'ENV_SECRET',
    regex: /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|PASSCODE|CREDENTIAL)\s*=\s*)(["']?)([^"'\s\r\n]+)\2/gi,
  },
];

const HARD_BLOCKED_COMMAND_RULES: Array<{
  pattern: RegExp;
  category: string;
  reason: string;
}> = [
  {
    pattern: /\b(?:format(?:\.com)?\s+[a-z]:|diskpart\b|bcdedit\b|mkfs(?:\.[a-z0-9]+)?\b|shutdown\b|restart-computer\b|stop-computer\b)/i,
    category: 'system_destructive',
    reason: 'Blocked dangerous system administration or disk formatting command.',
  },
  {
    pattern: /\bdd\s+if=.*of=\/dev\/(?:sd|nvme|hd|vd|disk|mmcblk)/i,
    category: 'disk_wipe',
    reason: 'Blocked raw block-device disk overwrite command.',
  },
  {
    pattern: /\breg(?:\.exe)?\s+(?:delete|add|import|save|restore)\b/i,
    category: 'registry_modification',
    reason: 'Blocked Windows Registry modification command.',
  },
  {
    pattern: /\b(?:Remove-ItemProperty|Set-ItemProperty|New-ItemProperty)\b.*(?:HKLM:|HKCU:|Registry::)/i,
    category: 'registry_modification',
    reason: 'Blocked PowerShell Windows Registry modification command.',
  },
  {
    pattern: /(?:\/etc\/shadow|\/etc\/gshadow|\/root\/\.ssh|\.ssh\/id_(?:rsa|ed25519|ecdsa)|\.aws\/credentials|mimikatz|sekurlsa|lsass\.dmp)/i,
    category: 'credential_extraction',
    reason: 'Blocked credential or private key extraction attempt.',
  },
  {
    pattern: /^\s*(?:env(?:\s+-[0iu]+)*|printenv(?:\s+\S*)?|Get-ChildItem\s+Env:|dir\s+env:|ls\s+env:|set)\s*$/i,
    category: 'credential_extraction',
    reason: 'Blocked broad environment variable dump that could expose host credentials.',
  },
  {
    pattern: /(?:\$env:|process\.env\[?['"]?)(?:OPENAI_API_KEY|GEMINI_API_KEY|GITHUB_CLIENT_SECRET|SMARTCODE_SESSION_SECRET|AWS_SECRET)/i,
    category: 'credential_extraction',
    reason: 'Blocked direct access to protected API or session secret environment variables.',
  },
  {
    pattern: /\brm\s+-[a-z]*[rf][a-z]*\s+(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\/etc\b|\/usr\b|\/var\b|\/bin\b|\/sbin\b|\/boot\b|\/root\b)/i,
    category: 'recursive_root_deletion',
    reason: 'Blocked recursive deletion targeting root or OS system directories.',
  },
  {
    pattern: /\b(?:del|erase|rmdir|rd|Remove-Item)\b.*(?:c:\\windows|c:\\program files|\\system32|c:\\\*\s*$)/i,
    category: 'recursive_root_deletion',
    reason: 'Blocked recursive deletion targeting Windows OS system directories.',
  },
  {
    pattern: /\b(?:curl|wget|Invoke-WebRequest|iwr)\b[^|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex)\b/i,
    category: 'remote_code_execution',
    reason: 'Blocked remote script piped directly into shell execution.',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+(?:reset\s+--hard|clean\s+-[a-z]*f)/i,
    category: 'destructive_git',
    reason: 'Blocked destructive Git operation (reset --hard / clean -f) that permanently discards workspace work.',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+push\b.*(?:--force|-f\b|--force-with-lease)/i,
    category: 'destructive_git',
    reason: 'Blocked force push to remote Git repository.',
  },
];

const DANGEROUS_COMMAND_RULES: Array<{
  pattern: RegExp;
  risk: 'medium' | 'high';
  category: string;
  reason: string;
}> = [
  {
    pattern: /\brm\s+-[a-z]*[rf][a-z]*\b/i,
    risk: 'high',
    category: 'recursive_deletion',
    reason: 'Recursive or forced file deletion (rm -r / rm -f)',
  },
  {
    pattern: /\b(?:del|erase|rmdir|rd)\s+(?:\/[sqf]\b)+/i,
    risk: 'high',
    category: 'recursive_deletion',
    reason: 'Windows recursive or forced directory/file deletion',
  },
  {
    pattern: /\bRemove-Item\b.*(?:-Recurse|-Force)/i,
    risk: 'high',
    category: 'recursive_deletion',
    reason: 'PowerShell recursive or forced Remove-Item',
  },
  {
    pattern: /\b(?:sudo|su|runas|chmod\s+(?:777|-R)|chown\s+-R|icacls|takeown|Set-ExecutionPolicy)\b/i,
    risk: 'high',
    category: 'permission_change',
    reason: 'Privilege escalation, execution policy change, or broad permission change',
  },
  {
    pattern: /\b(?:dd\s+if=|Stop-Process\b|Clear-Content\b|Invoke-Expression\b|iex\b)/i,
    risk: 'high',
    category: 'destructive_or_eval',
    reason: 'Destructive process/file operation or dynamic shell evaluation',
  },
  {
    pattern: /\b(?:npm|pnpm|yarn)\s+publish\b/i,
    risk: 'high',
    category: 'package_publish',
    reason: 'Publishing package to an external registry',
  },
  {
    pattern: /\b(?:drop\s+table|drop\s+database|truncate\s+table)\b/i,
    risk: 'high',
    category: 'destructive_database',
    reason: 'Destructive database DDL statement',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+push\b/i,
    risk: 'medium',
    category: 'git_remote_write',
    reason: 'Pushing commits to a remote repository requires approval',
  },
];

const REVIEW_REQUIRED_RULES: Array<{
  pattern: RegExp;
  category: string;
  reason: string;
}> = [
  {
    pattern: /\b(?:npm|pnpm|yarn)\s+(?:install|i|ci|add|remove|uninstall|update|upgrade)\b/i,
    category: 'package_installation',
    reason: 'Node package installation or dependency modification requires review',
  },
  {
    pattern: /\b(?:pip3?|uv\s+pip|python(?:3)?\s+-m\s+pip)\s+(?:install|uninstall)\b/i,
    category: 'package_installation',
    reason: 'Python package installation or dependency modification requires review',
  },
  {
    pattern: /\b(?:cargo\s+(?:add|install|remove)|go\s+(?:get|install))\b/i,
    category: 'package_installation',
    reason: 'Package installation requires review',
  },
  {
    pattern: /\b(?:npm\s+init|npm\s+pkg\s+set|npx\s+create-)/i,
    category: 'project_configuration',
    reason: 'Project scaffolding or package manifest modification requires review',
  },
  {
    pattern: /\b(?:touch|mkdir|cp|mv|ren|rename|New-Item|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|sed\s+-i)\b/i,
    category: 'file_mutation',
    reason: 'File creation or workspace mutation command requires review',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+(?:commit|checkout|switch|merge|rebase|pull|cherry-pick|stash\s+pop|branch\s+-[dD])\b/i,
    category: 'git_mutation',
    reason: 'Git state-changing command requires review',
  },
  {
    pattern: /\b(?:node\s+-e|python(?:3)?\s+-c)\b[\s\S]*(?:writeFile|rmSync|unlink|mkdirSync|execSync|spawn|open\([^)]*['"]w|os\.remove|shutil\.rmtree)/i,
    category: 'inline_script_mutation',
    reason: 'Inline script performs filesystem writes or process spawning and requires review',
  },
];

const SAFE_COMMAND_PATTERNS: RegExp[] = [
  /^(?:pwd|Get-Location|whoami|hostname|date|uname(?:\s+-[a-z]+)*)$/i,
  /^(?:ls|dir|Get-ChildItem)(?:\s+.*)?$/i,
  /^cd(?:\s+.*)?$/i,
  /^echo(?:\s+.*)?$/i,
  /^sleep\s+\d+(?:\.\d+)?$/i,
  /^(?:which|where(?:\.exe)?|Get-Command)\s+[a-zA-Z0-9_.-]+$/i,
  /^(?:node|npm|npx|python|python3|py|pytest|git|tsc|pwsh|powershell|bash|sh)\s+(?:-v|--version|-V)$/i,
  /^git\s+(?:status|log|branch|diff|show|rev-parse)(?:\s+.*)?$/i,
  /^(?:npm|pnpm|yarn)\s+(?:test|run\s+(?:test|lint|build|typecheck|check|format:check))(?:\s+.*)?$/i,
  /^(?:npx\s+)?tsc\s+--noEmit(?:\s+.*)?$/i,
  /^node\s+--test(?:\s+.*)?$/i,
  /^node\s+-e\s+[\s\S]+$/i,
  /^(?:pytest|python(?:3)?\s+-m\s+(?:pytest|unittest|py_compile))(?:\s+.*)?$/i,
  /^(?:cat|head|tail|type|Get-Content|grep|rg|findstr|Select-String)\s+[\s\S]+$/i,
];

export function redactSecrets(input: string): string {
  if (!input) return input;
  let output = input;
  for (const rule of SECRET_PATTERNS) {
    if (rule.label === 'BEARER_TOKEN') {
      output = output.replace(rule.regex, '$1[REDACTED]');
    } else if (rule.label === 'ENV_SECRET') {
      output = output.replace(rule.regex, '$1$2[REDACTED]$2');
    } else {
      output = output.replace(rule.regex, `[REDACTED_${rule.label}]`);
    }
  }
  return output;
}

export function containsSensitiveSecret(input: string): boolean {
  if (!input) return false;
  return redactSecrets(input) !== input;
}

/**
 * Splits a shell command into segments at unquoted separators (`&&`, `||`, `;`, `|`, `\n`)
 * so chained commands cannot bypass classification.
 */
export function splitCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1] || '';

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        if (current.trim()) segments.push(current.trim());
        current = '';
        i++;
        continue;
      }
      if (ch === ';' || ch === '|' || ch === '\n') {
        if (current.trim()) segments.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function hasUnquotedRedirection(segment: string): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === '>') {
      // Ignore harmless fd duplication (2>&1, 1>&2) or /dev/null / NUL redirects
      const slice = segment.slice(Math.max(0, i - 1), i + 15);
      if (/^(?:2>&1|1>&2|>\s*\/dev\/null|>\s*NUL\b)/i.test(slice.replace(/^\d/, ''))) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function detectWorkspaceEscapeInCommand(
  command: string,
  workspaceRoot: string,
  cwd?: string,
): string | null {
  const baseCwd = cwd ? path.resolve(cwd) : path.resolve(workspaceRoot);
  const normRoot = path.resolve(workspaceRoot);

  // Extract unquoted/quoted path-like tokens without breaking inline node -e / python -c code
  if (/^(?:node\s+-e|python(?:3)?\s+-c)\b/i.test(command.trim())) {
    if (/(?:\.\.[/\\]){2,}|\/etc\/|\/root\/|C:\\Windows/i.test(command)) {
      return 'Inline script references paths outside the authorized workspace boundary.';
    }
    return null;
  }

  const tokens = command.match(/(?:"[^"]+"|'[^']+'|\S+)/g) || [];
  for (const rawTok of tokens.slice(1)) {
    const tok = rawTok.replace(/^['"]|['"]$/g, '');
    if (!tok || tok.startsWith('-') || /^https?:\/\//i.test(tok)) continue;
    if (tok === '/dev/null' || tok.toUpperCase() === 'NUL') continue;

    // Check UNC paths, parent traversal, absolute POSIX/Windows paths
    const looksLikePath =
      tok.startsWith('\\\\') ||
      /^[a-zA-Z]:[/\\]/.test(tok) ||
      tok.startsWith('/') ||
      tok.includes('../') ||
      tok.includes('..\\') ||
      tok === '..' ||
      tok.startsWith('~/');

    if (!looksLikePath) continue;

    if (tok.startsWith('~/') || tok === '~') {
      return `Command path "${tok}" targets home directory outside workspace.`;
    }
    if (tok.startsWith('\\\\')) {
      return `Command path "${tok}" targets a network UNC share outside workspace.`;
    }
    if (/^[a-zA-Z]:[/\\]/.test(tok)) {
      if (!isPathInsideBoundary(normRoot, tok, 'win32')) {
        return `Command path "${tok}" escapes authorized workspace boundary.`;
      }
      continue;
    }

    const candidate = path.resolve(baseCwd, tok);
    if (!isPathInsideBoundary(normRoot, candidate)) {
      return `Command path "${tok}" escapes authorized workspace boundary.`;
    }
  }

  return null;
}

export function classifyCommandRisk(
  command: string,
  options?: CommandClassificationOptions,
): CommandRiskAssessment {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return {
      riskLevel: 'high',
      classification: 'high_risk',
      requiresApproval: true,
      reasons: ['Command is empty or contains invalid characters'],
      blockedReason: 'Command cannot be empty.',
      detectedCategories: ['invalid_command'],
    };
  }

  const reasons: string[] = [];
  const categories = new Set<string>();
  let blockedReason: string | undefined;
  let maxRisk: 'low' | 'medium' | 'high' = 'low';

  const segments = splitCommandSegments(trimmed);

  // Layer 1: Hard-blocked system/credential/destructive rules
  for (const seg of segments) {
    for (const rule of HARD_BLOCKED_COMMAND_RULES) {
      if (rule.pattern.test(seg)) {
        maxRisk = 'high';
        categories.add(rule.category);
        reasons.push(rule.reason);
        if (!blockedReason) blockedReason = rule.reason;
      }
    }

    // Check subshell command substitution containing risky verbs
    if (/\$\([^)]*(?:rm|del|curl|wget|env|printenv|cat\s+\/etc)[^)]*\)/i.test(seg)) {
      maxRisk = 'high';
      categories.add('subshell_injection');
      const reason = 'Blocked potentially dangerous command substitution $(...)';
      reasons.push(reason);
      if (!blockedReason) blockedReason = reason;
    }

    // Workspace path confinement check when workspace context is supplied
    if (options?.workspaceRoot) {
      const escapeReason = detectWorkspaceEscapeInCommand(seg, options.workspaceRoot, options.cwd);
      if (escapeReason) {
        maxRisk = 'high';
        categories.add('workspace_escape');
        reasons.push(escapeReason);
        if (!blockedReason) blockedReason = escapeReason;
      }
    }
  }

  // Layer 2: Approval-gated high/medium risk rules
  for (const seg of segments) {
    for (const rule of DANGEROUS_COMMAND_RULES) {
      if (rule.pattern.test(seg)) {
        categories.add(rule.category);
        if (!reasons.includes(rule.reason)) reasons.push(rule.reason);
        if (rule.risk === 'high') {
          maxRisk = 'high';
        } else if (maxRisk === 'low') {
          maxRisk = 'medium';
        }
      }
    }
  }

  // Layer 3: Review-required rules (package install, file generation, project config)
  for (const seg of segments) {
    for (const rule of REVIEW_REQUIRED_RULES) {
      if (rule.pattern.test(seg)) {
        categories.add(rule.category);
        if (!reasons.includes(rule.reason)) reasons.push(rule.reason);
        if (maxRisk === 'low') maxRisk = 'medium';
      }
    }
    if (hasUnquotedRedirection(seg)) {
      categories.add('shell_redirection');
      const reason = 'Shell output redirection (> / >>) modifies files and requires review';
      if (!reasons.includes(reason)) reasons.push(reason);
      if (maxRisk === 'low') maxRisk = 'medium';
    }
  }

  // Layer 4: Safe command allowlist verification for remaining unclassified segments
  if (maxRisk === 'low' && reasons.length === 0) {
    const allSafe = segments.every((seg) => SAFE_COMMAND_PATTERNS.some((p) => p.test(seg)));
    if (!allSafe) {
      maxRisk = 'medium';
      categories.add('unclassified_command');
      reasons.push('Unrecognized or custom command requires explicit review before execution');
    } else {
      categories.add('safe_read_or_verify');
    }
  }

  const classification: CommandClassification =
    maxRisk === 'high' ? 'high_risk' : maxRisk === 'medium' ? 'review_required' : 'safe';

  let requiresApproval = reasons.length > 0;
  if (
    options?.approvalPolicy === 'strict_review_all' &&
    classification === 'safe' &&
    !blockedReason
  ) {
    requiresApproval = true;
    reasons.push('Workspace terminal policy requires explicit approval for all commands');
  }

  return {
    riskLevel: maxRisk,
    classification,
    requiresApproval,
    reasons,
    blockedReason,
    detectedCategories: Array.from(categories),
  };
}

/**
 * Resolves a relative path strictly inside workspaceRoot, blocking path traversal
 * and multi-level symlink escapes outside the authorized workspace boundary.
 */
export function resolveSafeWorkspacePath(
  workspaceRoot: string,
  targetRelativePath: string,
): string {
  const normalizedRoot = path.resolve(workspaceRoot);
  if (!targetRelativePath || targetRelativePath === '.' || targetRelativePath === '/') {
    return normalizedRoot;
  }

  const cleaned = normalizeWorkspaceRelativePath(targetRelativePath);
  if (!cleaned) {
    return normalizedRoot;
  }
  const resolved = path.resolve(normalizedRoot, cleaned);

  if (!isPathInsideBoundary(normalizedRoot, resolved)) {
    throw new Error('Access denied: path escapes authorized workspace root');
  }

  // Check realpath on the deepest existing ancestor (or target itself) to block nested symlink escapes
  const realRoot = fs.existsSync(normalizedRoot)
    ? fs.realpathSync(normalizedRoot)
    : normalizedRoot;

  let probe = resolved;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (!isPathInsideBoundary(realRoot, realProbe)) {
      throw new Error('Access denied: symbolic link escapes authorized workspace root');
    }
  }

  return resolved;
}

/**
 * Ensures internal SmartCode files (database, chat transcripts, logs) are never
 * placed inside a user project workspace directory.
 */
export function assertNotInsideWorkspace(dataDir: string, workspaceRoot: string): void {
  const resolvedData = path.resolve(dataDir);
  const resolvedWorkspace = path.resolve(workspaceRoot);
  if (
    isPathInsideBoundary(resolvedWorkspace, resolvedData) ||
    isPathInsideBoundary(resolvedData, resolvedWorkspace)
  ) {
    throw new Error(
      'Security invariant violation: SmartCode internal application data directory cannot reside inside a user project workspace or overlap with it',
    );
  }
}

const FORBIDDEN_SYSTEM_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/bin',
  '/sbin',
  '/usr',
  '/boot',
  '/root',
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
];

/**
 * Validates an existing local directory path before attaching it as a SmartCode workspace.
 */
export function validateExistingWorkspacePath(rawPath: string, dataDir: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Invalid workspace directory path.');
  }
  const resolved = path.resolve(trimmed);
  const lower = resolved.toLowerCase();
  if (
    resolved === path.parse(resolved).root ||
    FORBIDDEN_SYSTEM_PREFIXES.some(
      (prefix) => lower === prefix || lower.startsWith(prefix + path.sep) || lower.startsWith(prefix + '/'),
    )
  ) {
    throw new Error('Access denied: OS system directories cannot be attached as a SmartCode workspace.');
  }

  assertNotInsideWorkspace(dataDir, resolved);

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error('Selected local workspace path does not exist or is not a directory.');
  }

  const realResolved = fs.realpathSync(resolved);
  assertNotInsideWorkspace(dataDir, realResolved);
  return realResolved;
}

/**
 * Strictly validates a GitHub repository identifier or HTTPS clone URL.
 * Rejects file://, ssh://, arbitrary hosts, embedded credentials, and option injection.
 */
export function validateGitHubCloneUrl(rawInput: string): {
  ownerRepo: string;
  cloneUrl: string;
  repoName: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('Invalid GitHub repository URL or owner/repo identifier.');
  }

  // Allow shorthand owner/repo
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    const cleanRepo = trimmed.replace(/\.git$/i, '');
    const parts = cleanRepo.split('/');
    if (parts.some((p) => p === '.' || p === '..')) {
      throw new Error('Invalid GitHub repository name.');
    }
    return {
      ownerRepo: cleanRepo,
      cloneUrl: `https://github.com/${cleanRepo}.git`,
      repoName: parts[1],
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Only official https://github.com/<owner>/<repo> URLs are permitted.');
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error('Only official https://github.com/<owner>/<repo> URLs are permitted.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('GitHub clone URL must not contain embedded credentials, queries, or fragments.');
  }

  const segments = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (segments.length !== 2) {
    throw new Error('GitHub URL must point directly to https://github.com/<owner>/<repo>.');
  }
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (
    !/^[A-Za-z0-9_.-]+$/.test(owner) ||
    !/^[A-Za-z0-9_.-]+$/.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new Error('Invalid GitHub owner or repository name.');
  }

  return {
    ownerRepo: `${owner}/${repo}`,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    repoName: repo,
  };
}

export function sanitizeProjectSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `project-${crypto.randomBytes(3).toString('hex')}`;
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function validateGitRefName(rawRef: string, label = 'Git reference'): string {
  const clean = rawRef.trim();
  if (
    !clean ||
    clean.startsWith('-') ||
    clean.includes('..') ||
    clean.includes('@{') ||
    clean.endsWith('.') ||
    clean.endsWith('/') ||
    clean.endsWith('.lock') ||
    !/^[a-zA-Z0-9._/-]+$/.test(clean)
  ) {
    throw new Error(`Invalid ${label} name.`);
  }
  return clean;
}

export function validateGitRevisionSpec(rawRev: string, label = 'Git revision'): string {
  const clean = rawRev.trim();
  if (!clean) {
    throw new Error(`Invalid ${label} name.`);
  }
  const match = clean.match(/^([a-zA-Z0-9._/-]+)((?:~[0-9]+|\^[0-9]*)*)$/);
  if (!match) {
    throw new Error(`Invalid ${label} name.`);
  }
  validateGitRefName(match[1]!, label);
  return clean;
}

export function validateGitCommitHash(rawHash: string): string {
  const clean = rawHash.trim();
  if (!/^[a-fA-F0-9]{4,64}$/.test(clean)) {
    throw new Error('Invalid Git commit hash.');
  }
  return clean;
}

export function validateGitOwnerRepo(rawOwnerRepo: string): string {
  const clean = rawOwnerRepo.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean) || clean.includes('..')) {
    throw new Error('Repository must be formatted as owner/repo.');
  }
  return clean;
}
