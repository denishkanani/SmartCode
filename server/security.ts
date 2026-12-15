import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPathInsideBoundary, normalizeWorkspaceRelativePath } from './windowsCompat.ts';

export interface CommandRiskAssessment {
  riskLevel: 'low' | 'medium' | 'high';
  requiresApproval: boolean;
  reasons: string[];
  blockedReason?: string;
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
  { label: 'BEARER_TOKEN', regex: /(Authorization\s*:\s*Bearer\s+)[^\s"']+/gi },
  {
    label: 'ENV_SECRET',
    regex: /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|PASSCODE|CREDENTIAL)\s*=\s*)(["']?)([^"'\s\r\n]+)\2/gi,
  },
];

const DANGEROUS_COMMAND_RULES: Array<{
  pattern: RegExp;
  risk: 'medium' | 'high';
  reason: string;
}> = [
  {
    pattern: /\brm\s+-[a-z]*[rf][a-z]*\b/i,
    risk: 'high',
    reason: 'Recursive or forced file deletion (rm -r / rm -f)',
  },
  {
    pattern: /\b(?:del|erase|rmdir|rd)\s+(?:\/[sqf]\b)+/i,
    risk: 'high',
    reason: 'Windows recursive or forced directory/file deletion',
  },
  {
    pattern: /\bRemove-Item\b.*(?:-Recurse|-Force)/i,
    risk: 'high',
    reason: 'PowerShell recursive or forced Remove-Item',
  },
  {
    pattern: /\b(?:format|diskpart|bcdedit|shutdown|restart-computer|stop-computer|reg\s+delete)\b/i,
    risk: 'high',
    reason: 'System-level destructive administration command',
  },
  {
    pattern: /\b(?:sudo|su|runas|chmod\s+(?:777|-R)|chown\s+-R|icacls|takeown|Set-ExecutionPolicy)\b/i,
    risk: 'high',
    reason: 'Privilege escalation, execution policy change, or broad permission change',
  },
  {
    pattern: /\b(?:dd\s+if=|mkfs(?:\.[a-z0-9]+)?\b|Stop-Process\b|Clear-Content\b|Invoke-Expression\b|iex\b)/i,
    risk: 'high',
    reason: 'Destructive disk/process operation or dynamic shell evaluation',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+push\b.*(?:--force|-f\b|--force-with-lease)/i,
    risk: 'high',
    reason: 'Force pushing to a remote Git repository',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+push\b/i,
    risk: 'medium',
    reason: 'Pushing commits to a remote repository requires approval',
  },
  {
    pattern: /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s]+)?)*\s+(?:reset\s+--hard|clean\s+-[a-z]*f)/i,
    risk: 'high',
    reason: 'Destructive Git operation that discards uncommitted work',
  },
  {
    pattern: /\b(?:curl|wget|Invoke-WebRequest|iwr)\b.*\|\s*(?:sh|bash|pwsh|powershell|iex)\b/i,
    risk: 'high',
    reason: 'Remote script piped directly into shell execution',
  },
  {
    pattern: /\b(?:npm|pnpm|yarn)\s+publish\b/i,
    risk: 'high',
    reason: 'Publishing package to an external registry',
  },
  {
    pattern: /\b(?:drop\s+table|drop\s+database|truncate\s+table)\b/i,
    risk: 'high',
    reason: 'Destructive database DDL statement',
  },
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

export function classifyCommandRisk(command: string): CommandRiskAssessment {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      riskLevel: 'high',
      requiresApproval: true,
      reasons: ['Command is empty'],
      blockedReason: 'Command cannot be empty.',
    };
  }

  const reasons: string[] = [];
  let maxRisk: 'low' | 'medium' | 'high' = 'low';

  for (const rule of DANGEROUS_COMMAND_RULES) {
    if (rule.pattern.test(trimmed)) {
      reasons.push(rule.reason);
      if (rule.risk === 'high') {
        maxRisk = 'high';
      } else if (maxRisk === 'low') {
        maxRisk = 'medium';
      }
    }
  }

  return {
    riskLevel: maxRisk,
    requiresApproval: reasons.length > 0,
    reasons,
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
