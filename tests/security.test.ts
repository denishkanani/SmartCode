import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNotInsideWorkspace,
  classifyCommandRisk,
  hashPassword,
  redactSecrets,
  resolveSafeWorkspacePath,
  verifyPassword,
} from '../server/security';

test('resolveSafeWorkspacePath confines paths inside workspace root and blocks traversal', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-sec-'));
  try {
    const safeFile = resolveSafeWorkspacePath(tmpRoot, 'src/index.ts');
    assert.equal(safeFile, path.join(tmpRoot, 'src', 'index.ts'));

    assert.throws(
      () => resolveSafeWorkspacePath(tmpRoot, '../../etc/passwd'),
      /escapes authorized workspace root/i,
    );

    assert.throws(
      () => resolveSafeWorkspacePath(tmpRoot, 'src/../../../outside.txt'),
      /escapes authorized workspace root/i,
    );

    assert.throws(
      () => resolveSafeWorkspacePath(tmpRoot, 'bad\0file.txt'),
      /null byte/i,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveSafeWorkspacePath blocks symlinks pointing outside the workspace', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-sym-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcode-out-'));
  try {
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'confidential', 'utf8');
    const linkPath = path.join(tmpRoot, 'escaped-link.txt');
    fs.symlinkSync(outsideFile, linkPath);

    assert.throws(
      () => resolveSafeWorkspacePath(tmpRoot, 'escaped-link.txt'),
      /symbolic link escapes authorized workspace root/i,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('assertNotInsideWorkspace prevents SmartCode internal data from living in user projects', () => {
  const workspace = '/tmp/user-project';
  assert.throws(
    () => assertNotInsideWorkspace('/tmp/user-project/.smartcode', workspace),
    /cannot reside inside a user project workspace/i,
  );
  assert.doesNotThrow(() => assertNotInsideWorkspace('/tmp/smartcode-appdata', workspace));
});

test('redactSecrets strips API keys, GitHub tokens, Bearer headers, and env secrets', () => {
  const raw =
    'OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop Authorization: Bearer my-secret-jwt ghp_abcdefghijklmnopqrstuvwxyz123456 AIzaSyA123456789012345678901234';
  const redacted = redactSecrets(raw);
  assert.ok(!redacted.includes('sk-proj-'));
  assert.ok(!redacted.includes('my-secret-jwt'));
  assert.ok(!redacted.includes('ghp_abc'));
  assert.ok(!redacted.includes('AIzaSyA'));
  assert.ok(redacted.includes('[REDACTED'));
});

test('classifyCommandRisk flags destructive commands and git pushes for approval', () => {
  const safe = classifyCommandRisk('node --test tests/*.test.mjs');
  assert.equal(safe.requiresApproval, false);
  assert.equal(safe.riskLevel, 'low');

  const rmRf = classifyCommandRisk('rm -rf /tmp/foo');
  assert.equal(rmRf.requiresApproval, true);
  assert.equal(rmRf.riskLevel, 'high');

  const psDel = classifyCommandRisk('Remove-Item C:\\temp\\foo -Recurse -Force');
  assert.equal(psDel.requiresApproval, true);
  assert.equal(psDel.riskLevel, 'high');

  const push = classifyCommandRisk('git push origin main');
  assert.equal(push.requiresApproval, true);
  assert.equal(push.riskLevel, 'medium');
});

test('scrypt password hashing verifies correct passwords and rejects wrong ones', () => {
  const { hash, salt } = hashPassword('StrongPass!2026');
  assert.equal(verifyPassword('StrongPass!2026', hash, salt), true);
  assert.equal(verifyPassword('WrongPass!2026', hash, salt), false);
});
