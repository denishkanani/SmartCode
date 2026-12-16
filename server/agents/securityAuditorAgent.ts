import fs from 'node:fs';
import path from 'node:path';
import {
  createSecurityAuditReportRecord,
  getProjectById,
  getProjectSettings,
  logActivity,
} from '../db.ts';
import { buildOrGetWorkspaceIndex, isSensitiveSecretFile } from '../fileIndex.ts';
import { redactSecrets } from '../security.ts';
import type {
  SecurityAuditFinding,
  SecurityAuditReport,
  SecurityAuditSeverity,
} from '../../src/types/smartcode.ts';

interface SecurityRule {
  category: SecurityAuditFinding['category'];
  severity: SecurityAuditSeverity;
  pattern: RegExp;
  title: string;
  description: string;
  remediation: string;
  skipTests?: boolean;
}

const SECURITY_RULES: SecurityRule[] = [
  {
    category: 'exposed_secret',
    severity: 'critical',
    pattern: /\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{30,}|xox[baprs]-[0-9A-Za-z-]{10,}|sk_live_[0-9A-Za-z]{16,})\b/,
    title: 'Hardcoded API key or cloud token detected',
    description: 'Source/configuration file appears to contain a live credential or provider secret literal.',
    remediation: 'Remove the literal secret immediately, rotate the exposed token, and load it from environment configuration outside version control.',
  },
  {
    category: 'exposed_secret',
    severity: 'critical',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
    title: 'Embedded private cryptographic key',
    description: 'Private key material must never be checked into workspace source files.',
    remediation: 'Delete the key from source, rotate the certificate/keypair, and store keys securely outside the repository.',
  },
  {
    category: 'exposed_secret',
    severity: 'high',
    pattern: /\b(?:api_?key|secret_?key|db_?password|access_?token|client_?secret)\s*[:=]\s*['"][^'"\s]{12,}['"]/i,
    title: 'Hardcoded credential assignment',
    description: 'Credential-like variable is assigned a non-trivial literal string.',
    remediation: 'Replace hardcoded credentials with server-side environment lookup (and ensure `.env` is ignored in `.gitignore`).',
    skipTests: true,
  },
  {
    category: 'unsafe_sink',
    severity: 'high',
    pattern: /\b(?:eval\s*\(|new\s+Function\s*\(|vm\.runInNewContext\s*\()/,
    title: 'Dynamic code evaluation sink',
    description: 'eval() / new Function() enables arbitrary code execution if reached by untrusted input.',
    remediation: 'Replace dynamic evaluation with JSON.parse() or an explicit allowlisted dispatch map.',
    skipTests: true,
  },
  {
    category: 'command_injection_risk',
    severity: 'critical',
    pattern: /\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{/,
    title: 'Template-interpolated shell command execution',
    description: 'Passing template-interpolated strings to exec/execSync exposes shell command injection vulnerabilities.',
    remediation: 'Use execFile / spawn / execFileSync with explicit argument arrays and strict input validation.',
    skipTests: true,
  },
  {
    category: 'sql_injection_risk',
    severity: 'critical',
    pattern: /(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b[^;`\n]*\$\{[^}]+\}/i,
    title: 'Interpolated SQL statement',
    description: 'Direct template interpolation inside SQL strings risks SQL injection.',
    remediation: 'Use parameterized prepared statements with `?` or `$1` bindings.',
    skipTests: true,
  },
  {
    category: 'xss_risk',
    severity: 'high',
    pattern: /\bdangerouslySetInnerHTML\b|\.innerHTML\s*=|\bjavascript:\s*[^'"]/i,
    title: 'DOM XSS injection sink',
    description: 'Raw HTML injection or javascript: URI usage can execute attacker-controlled scripts in browsers.',
    remediation: 'Use declarative framework bindings or strictly sanitize HTML via a trusted sanitizer.',
    skipTests: true,
  },
  {
    category: 'insecure_config',
    severity: 'high',
    pattern: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]|rejectUnauthorized\s*:\s*false/,
    title: 'Disabled TLS certificate verification',
    description: 'Disabling TLS certificate checks exposes encrypted connections to man-in-the-middle interception.',
    remediation: 'Enable certificate verification by default and provide custom trusted CA bundles if required.',
    skipTests: true,
  },
  {
    category: 'insecure_config',
    severity: 'medium',
    pattern: /\bcors\s*\(\s*\{\s*origin\s*:\s*['"]\*['"]|Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*['"]/,
    title: 'Permissive wildcard CORS configuration',
    description: 'Wildcard cross-origin resource sharing may expose sensitive endpoints to untrusted web origins.',
    remediation: 'Restrict CORS origin allowlists explicitly to trusted application origins.',
    skipTests: true,
  },
  {
    category: 'filesystem_permission',
    severity: 'medium',
    pattern: /\bchmod(?:Sync)?\s*\([^,]+,\s*(?:0o?777|['"]777['"])\s*\)/,
    title: 'Overly permissive 0777 file permissions',
    description: 'World-writable permissions allow unauthorized local users/processes to modify files.',
    remediation: 'Use restrictive permissions such as 0o700 or 0o600.',
    skipTests: true,
  },
];

function isTestFile(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/')
  );
}

/**
 * Local-First AI Security Auditor Agent (Strictly Read-Only).
 * Audits codebase files without ever reading or exposing `.env` / secret file contents,
 * detects hardcoded credentials, unsafe sinks, injection vectors, insecure configs, and
 * dependency risks, and persists a redacted SecurityAuditReport in SQLite.
 */
export function runSecurityAuditorAgent(input: {
  projectId: string;
  forceRefresh?: boolean;
}): SecurityAuditReport {
  const project = getProjectById(input.projectId);
  if (!project) throw new Error('Project not found');

  const settings = getProjectSettings(project.id);
  const index = buildOrGetWorkspaceIndex(project.rootPath, {
    extraPatterns: settings.excludedPatterns,
    maxFiles: settings.maxIndexFiles,
    forceRefresh: input.forceRefresh ?? true,
  });

  const findings: SecurityAuditFinding[] = [];
  let filesScanned = 0;

  for (const entry of index.files.values()) {
    // NEVER read secret files into memory or output; report existence cleanly if relevant
    if (isSensitiveSecretFile(entry.path)) {
      const base = path.posix.basename(entry.path).toLowerCase();
      if (base === '.env' || base.endsWith('.pem') || base.endsWith('.key')) {
        findings.push({
          id: `sec-${findings.length + 1}`,
          severity: 'info',
          category: 'filesystem_permission',
          filePath: entry.path,
          line: null,
          title: `Sensitive file excluded from inspection (${base})`,
          description: `Secret file "${entry.path}" is present in the workspace and safely excluded from AI/prompt transmission. Ensure it remains in .gitignore.`,
          evidencePreview: '[content intentionally not read by Zero-API Security Auditor]',
          remediation: 'Confirm `.gitignore` ignores `.env`, `*.pem`, and `*.key` files.',
        });
      }
      continue;
    }

    if (entry.size > 384 * 1024) continue;
    const ext = entry.ext.toLowerCase();
    if (
      ![
        '.ts',
        '.tsx',
        '.js',
        '.jsx',
        '.mjs',
        '.cjs',
        '.py',
        '.go',
        '.json',
        '.yml',
        '.yaml',
        '.sql',
        '.sh',
      ].includes(ext)
    ) {
      continue;
    }

    const absPath = path.join(project.rootPath, entry.path);
    let raw = '';
    try {
      raw = fs.readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }
    filesScanned += 1;

    // Package.json unpinned wildcard dependencies check
    if (entry.path === 'package.json') {
      try {
        const pkg = JSON.parse(raw) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        for (const [dep, ver] of [
          ...Object.entries(pkg.dependencies || {}),
          ...Object.entries(pkg.devDependencies || {}),
        ]) {
          if (ver === '*' || ver === 'latest') {
            findings.push({
              id: `sec-${findings.length + 1}`,
              severity: 'medium',
              category: 'dependency_risk',
              filePath: entry.path,
              line: null,
              title: `Unpinned dependency version "${dep}": "${ver}"`,
              description: 'Using "*" or "latest" pulls unvetted breaking or malicious package updates.',
              evidencePreview: `"${dep}": "${ver}"`,
              remediation: 'Pin a specific semver range with a committed lockfile.',
            });
          }
        }
      } catch {
        // ignore invalid JSON
      }
    }

    const testFile = isTestFile(entry.path);
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      for (const rule of SECURITY_RULES) {
        if (rule.skipTests && testFile) continue;
        if (rule.pattern.test(line)) {
          findings.push({
            id: `sec-${findings.length + 1}`,
            severity: rule.severity,
            category: rule.category,
            filePath: entry.path,
            line: i + 1,
            title: rule.title,
            description: rule.description,
            evidencePreview: redactSecrets(line.trim()).slice(0, 140),
            remediation: rule.remediation,
          });
          break;
        }
      }
      if (findings.length >= 60) break;
    }
    if (findings.length >= 60) break;
  }

  const countsBySeverity: Record<SecurityAuditSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  let deduction = 0;
  for (const f of findings) {
    countsBySeverity[f.severity] += 1;
    if (f.severity === 'critical') deduction += 25;
    else if (f.severity === 'high') deduction += 14;
    else if (f.severity === 'medium') deduction += 7;
    else if (f.severity === 'low') deduction += 3;
  }

  const score = Math.max(5, Math.min(100, 100 - deduction));
  const summary = `Scanned ${filesScanned} workspace file(s) locally (Zero-API). Found ${countsBySeverity.critical} critical, ${countsBySeverity.high} high, ${countsBySeverity.medium} medium, and ${countsBySeverity.info} informational finding(s). Security score: ${score}/100.`;

  const report = createSecurityAuditReportRecord({
    projectId: project.id,
    filesScanned,
    score,
    summary,
    findings,
    countsBySeverity,
  });

  logActivity(
    project.id,
    'security',
    `AI Security Auditor scan complete (score ${score}/100, ${findings.length} finding(s)).`,
    countsBySeverity.critical > 0 || countsBySeverity.high > 0 ? 'warning' : 'success',
  );

  return report;
}
