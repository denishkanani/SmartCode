import type { NextFunction, Request, Response } from 'express';
import { getDb, getUserCount, logActivity, mapUserRow, newId, nowIso } from './db.ts';
import { generateSecureToken, hashPassword, sha256Hex, verifyPassword } from './security.ts';
import type { SmartCodeUser } from '../src/types/smartcode.ts';

const AUTH_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthenticatedRequest extends Request {
  smartcodeUser?: SmartCodeUser;
  authToken?: string;
}

export function registerSmartCodeUser(input: {
  name: string;
  email: string;
  password: string;
}): { user: SmartCodeUser; token: string } {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const password = input.password;

  if (name.length < 2) {
    throw new Error('Display name must be at least 2 characters.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please provide a valid email address.');
  }
  if (password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new Error('An account with this email already exists.');
  }

  const id = newId('usr');
  const { hash, salt } = hashPassword(password);
  const role = getUserCount() === 0 ? 'owner' : 'developer';
  const createdAt = nowIso();

  db.prepare(
    'INSERT INTO users (id, email, name, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, email, name, hash, salt, role, createdAt);

  const token = issueAuthSession(id);
  logActivity(null, 'auth', `Created SmartCode account for ${email}`, 'success');

  return {
    user: { id, email, name, role, createdAt },
    token,
  };
}

export function loginSmartCodeUser(input: {
  email: string;
  password: string;
}): { user: SmartCodeUser; token: string } {
  const email = input.email.trim().toLowerCase();
  const password = input.password;

  if (!email || !password) {
    throw new Error('Email and password are required.');
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('Invalid email or password.');
  }

  const valid = verifyPassword(password, String(row['password_hash']), String(row['salt']));
  if (!valid) {
    throw new Error('Invalid email or password.');
  }

  const user = mapUserRow(row);
  const token = issueAuthSession(user.id);
  logActivity(null, 'auth', `Signed in as ${user.email}`, 'info');
  return { user, token };
}

export function issueAuthSession(userId: string): string {
  const db = getDb();
  const token = generateSecureToken(32);
  const tokenHash = sha256Hex(token);
  const expiresAt = Date.now() + AUTH_SESSION_TTL_MS;
  db.prepare(
    'INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
  ).run(tokenHash, userId, expiresAt, nowIso());
  return token;
}

export function verifyAuthToken(token: string | undefined): SmartCodeUser | null {
  if (!token) return null;
  const db = getDb();
  const tokenHash = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (Number(row['expires_at']) <= Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return mapUserRow(row);
}

export function revokeAuthToken(token: string | undefined): void {
  if (!token) return;
  const db = getDb();
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256Hex(token));
}

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length).trim();
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in to SmartCode.' });
    return;
  }
  req.smartcodeUser = user;
  req.authToken = token;
  next();
}
