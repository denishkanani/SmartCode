import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, getDb, nowIso } from './db.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export const REQUIRED_GITHUB_SCOPES = ['repo', 'read:user'];

interface PendingStateEntry {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

export interface SessionEntry {
  accessToken: string;
  accountLogin?: string;
  accountName?: string | null;
  grantedScopes: string[];
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __smartcodeOAuthPendingStates?: Map<string, PendingStateEntry>;
  __smartcodeGitHubSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__smartcodeOAuthPendingStates ??= new Map());
const sessions = (globalStore.__smartcodeGitHubSessions ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
  protocol?: string;
}

function getHeaderString(
  headers: Record<string, string | string[] | undefined> | undefined,
  key: string,
): string | undefined {
  const val = headers?.[key];
  if (typeof val === 'string') return val.split(',')[0]?.trim();
  if (Array.isArray(val) && val[0]) return String(val[0]).split(',')[0]?.trim();
  return undefined;
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  req?: RequestLike,
): boolean {
  if (!originHeader) return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  const expected = getExpectedOrigin();
  if (originHeader === expected) return true;
  if (
    expected === 'http://localhost:3000' &&
    (originHeader === 'http://127.0.0.1:3000' || originHeader === 'http://localhost:3000')
  ) {
    return true;
  }

  if (req && !process.env['APP_URL']?.trim()) {
    const reqHost =
      getHeaderString(req.headers, 'x-forwarded-host') ||
      getHeaderString(req.headers, 'host');
    if (reqHost && parsedOrigin.host === reqHost) {
      const reqProto =
        getHeaderString(req.headers, 'x-forwarded-proto') ||
        req.protocol ||
        'http';
      if (parsedOrigin.protocol === `${reqProto}:` || parsedOrigin.protocol === 'https:') {
        return true;
      }
    }
  }
  return false;
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function getRequestRedirectUri(
  req: RequestLike | undefined,
  callbackPath = '/auth/callback',
): string {
  if (process.env['APP_URL']?.trim() || !req) {
    return getRedirectUri(callbackPath);
  }
  const reqHost =
    getHeaderString(req.headers, 'x-forwarded-host') ||
    getHeaderString(req.headers, 'host');
  if (reqHost && /^[A-Za-z0-9.:-]+$/.test(reqHost)) {
    const reqProto =
      getHeaderString(req.headers, 'x-forwarded-proto') ||
      req.protocol ||
      'http';
    const safeProto = reqProto === 'https' ? 'https' : 'http';
    return `${safeProto}://${reqHost}${callbackPath}`;
  }
  return getRedirectUri(callbackPath);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function toBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Generates an ephemeral PKCE code_verifier & S256 code_challenge + single-use CSRF state & cookie nonce.
 */
export function createOAuthState(): { state: string; nonce: string; codeChallenge: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier, 'utf8').digest());
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce, codeChallenge };
}

export function consumeOAuthStateWithPkce(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; codeVerifier?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const valid =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!valid) return { valid: false };
  return { valid: true, codeVerifier: entry.codeVerifier };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  return consumeOAuthStateWithPkce(incomingState, cookieNonce).valid;
}

/**
 * Loads or initializes the local server-only AES-256-GCM key inside SmartCode's isolated data directory
 * (strictly outside user workspace directories, 0600 mode).
 */
function getTokenVaultKey(): Buffer {
  const envSecret = process.env['SMARTCODE_SESSION_SECRET']?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
  }
  const keyFile = path.join(getDataDir(), '.oauth-vault.key');
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[a-fA-F0-9]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function encryptToken(plainToken: string): string {
  const key = getTokenVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainToken, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptToken(cipherPayload: string): string | null {
  const parts = cipherPayload.split(':');
  if (parts.length !== 3) return null;
  try {
    const key = getTokenVaultKey();
    const iv = Buffer.from(parts[0]!, 'hex');
    const tag = Buffer.from(parts[1]!, 'hex');
    const encrypted = Buffer.from(parts[2]!, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    return plain || null;
  } catch {
    return null;
  }
}

export function saveGitHubSession(
  sessionId: string,
  accessToken: string,
  accountLogin?: string,
  opts?: { accountName?: string | null; grantedScopes?: string[] },
): void {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const grantedScopes = Array.isArray(opts?.grantedScopes) ? opts.grantedScopes : [];
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    accessToken,
    accountLogin,
    accountName: opts?.accountName ?? null,
    grantedScopes,
    expiresAt,
  });

  try {
    const db = getDb();
    const ts = nowIso();
    const enc = encryptToken(accessToken);
    db.prepare(
      `INSERT INTO oauth_github_sessions
        (session_id, encrypted_token, account_login, account_name, granted_scopes_json, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
        encrypted_token = excluded.encrypted_token,
        account_login = excluded.account_login,
        account_name = excluded.account_name,
        granted_scopes_json = excluded.granted_scopes_json,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at`,
    ).run(
      sessionId,
      enc,
      accountLogin ?? null,
      opts?.accountName ?? null,
      JSON.stringify(grantedScopes),
      expiresAt,
      ts,
      ts,
    );
  } catch {
    // Non-fatal if called without initialized DB
  }
}

export function getGitHubSession(sessionId: string | undefined): SessionEntry | null {
  if (!sessionId) return null;
  const now = Date.now();
  const cached = sessions.get(sessionId);
  if (cached) {
    if (cached.expiresAt <= now) {
      deleteGitHubSession(sessionId);
      return null;
    }
    return cached;
  }

  try {
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM oauth_github_sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const expiresAt = Number(row['expires_at'] ?? 0);
    if (expiresAt <= now) {
      deleteGitHubSession(sessionId);
      return null;
    }
    const decrypted = decryptToken(String(row['encrypted_token'] || ''));
    if (!decrypted) {
      deleteGitHubSession(sessionId);
      return null;
    }
    let scopes: string[] = [];
    try {
      const parsed = JSON.parse(String(row['granted_scopes_json'] || '[]'));
      if (Array.isArray(parsed)) scopes = parsed.map((s) => String(s));
    } catch {
      scopes = [];
    }
    const entry: SessionEntry = {
      accessToken: decrypted,
      accountLogin: row['account_login'] ? String(row['account_login']) : undefined,
      accountName: row['account_name'] ? String(row['account_name']) : null,
      grantedScopes: scopes,
      expiresAt,
    };
    sessions.set(sessionId, entry);
    return entry;
  } catch {
    return null;
  }
}

export function updateGitHubSessionMetadata(
  sessionId: string,
  patch: { accountLogin?: string; accountName?: string | null; grantedScopes?: string[] },
): void {
  const existing = getGitHubSession(sessionId);
  if (!existing) return;
  saveGitHubSession(sessionId, existing.accessToken, patch.accountLogin ?? existing.accountLogin, {
    accountName: patch.accountName !== undefined ? patch.accountName : existing.accountName,
    grantedScopes: patch.grantedScopes ?? existing.grantedScopes,
  });
}

export function deleteGitHubSession(sessionId: string | undefined): void {
  if (!sessionId) return;
  sessions.delete(sessionId);
  try {
    getDb().prepare('DELETE FROM oauth_github_sessions WHERE session_id = ?').run(sessionId);
  } catch {
    // Non-fatal
  }
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub authentication successful. This window will close automatically.'
    : 'GitHub authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>SmartCode OAuth Callback</title></head>
  <body style="font-family:sans-serif;background:#0b0f17;color:#e6edf7;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
