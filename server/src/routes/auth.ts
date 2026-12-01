import crypto from 'node:crypto';
import { Router, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, purgeExpiredSessions, runInTransaction, seedStarterBalances, verifyPassword } from '../db.js';
import { AuthedRequest } from '../middleware/auth.js';
import { UserPublic } from '../types.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// C3 & P3-5: Sliding-window rate limiter for login/register/demo
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 20;

function asBodyObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function createRateLimiter() {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < AUTH_RATE_WINDOW_MS);
    if (list.length >= AUTH_RATE_MAX_ATTEMPTS) {
      hits.set(key, list);
      return false;
    }
    list.push(now);
    hits.set(key, list);
    return true;
  };
}

function createSession(db: DatabaseSync, userId: string, res: Response): string {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  // P3-5: Opportunistically purge expired sessions
  purgeExpiredSessions(db, now);
  db.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`).run(
    token,
    userId,
    now + SESSION_TTL_MS,
    now
  );
  res.cookie('indoraxx_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
  return token;
}

function mapUser(row: Record<string, unknown>): UserPublic {
  return {
    id: String(row.id),
    email: String(row.email),
    username: String(row.username),
    fullName: String(row.full_name),
    phone: String(row.phone),
    kycLevel: Number(row.kyc_level),
    createdAt: Number(row.created_at),
  };
}

export function createAuthRouter(
  db: DatabaseSync,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void,
  onLogoutToken?: (token: string) => void
): Router {
  const router = Router();
  const allowAuthRequest = createRateLimiter();

  router.post('/auth/register', (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!allowAuthRequest(`reg:${ip}`)) {
      res.status(429).json({ error: 'Too many registration attempts. Please try again in a minute.' });
      return;
    }

    const body = asBodyObject(req.body);
    const { email, username, password, fullName } = body;

    if (typeof email !== 'string' || typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'email, username, and password must be strings' });
      return;
    }
    if (fullName !== undefined && typeof fullName !== 'string') {
      res.status(400).json({ error: 'fullName must be a string' });
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Valid email is required' });
      return;
    }
    if (!cleanUsername || cleanUsername.length < 3) {
      res.status(400).json({ error: 'Username must be at least 3 alphanumeric characters' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM users WHERE email = ? OR username = ?`)
      .get(cleanEmail, cleanUsername);
    if (existing) {
      res.status(409).json({ error: 'Email or username is already registered' });
      return;
    }

    const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
    const { hash, salt } = hashPassword(password);
    const now = Date.now();
    const displayName = (fullName ?? '').trim() || cleanUsername;

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, username, password_hash, salt, full_name, phone, kyc_level, created_at)
         VALUES (?, ?, ?, ?, ?, ?, '', 1, ?)`
      ).run(userId, cleanEmail, cleanUsername, hash, salt, displayName, now);

      seedStarterBalances(db, userId);
      db.prepare(
        `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
         VALUES (?, ?, 'deposit', 'IDR', 250000000, 0, 250000000, 'DEMO_STARTER', 'DEMO-NO-REAL-DESTINATION', ?, 'simulated', ?)`
      ).run(
        `tx_${crypto.randomBytes(6).toString('hex')}`,
        userId,
        `DEMO-INIT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        now
      );
    });

    const token = createSession(db, userId, res);
    res.status(201).json({
      token,
      user: {
        id: userId,
        email: cleanEmail,
        username: cleanUsername,
        fullName: displayName,
        phone: '',
        kycLevel: 1,
        createdAt: now,
      },
    });
  });

  router.post('/auth/login', (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!allowAuthRequest(`login:${ip}`)) {
      res.status(429).json({ error: 'Too many login attempts. Please try again in a minute.' });
      return;
    }

    const body = asBodyObject(req.body);
    const { email, password } = body;
    if (typeof email !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Email/username and password must be strings' });
      return;
    }
    const identifier = email.trim().toLowerCase();
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email/username and password are required' });
      return;
    }

    const row = db
      .prepare(`SELECT * FROM users WHERE email = ? OR username = ?`)
      .get(identifier, identifier) as Record<string, unknown> | undefined;

    if (!row || !verifyPassword(password, String(row.password_hash), String(row.salt))) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const user = mapUser(row);
    const token = createSession(db, user.id, res);
    res.json({ token, user });
  });

  // Public shared demo account login (P3-5: rate-limited)
  router.post('/auth/demo', (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!allowAuthRequest(`demo:${ip}`)) {
      res.status(429).json({ error: 'Too many demo login attempts. Please try again in a minute.' });
      return;
    }
    const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get('demo@indoraxx.com') as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(500).json({ error: 'Shared demo account unavailable' });
      return;
    }
    const user = mapUser(row);
    const token = createSession(db, user.id, res);
    res.json({ token, user });
  });

  router.post('/auth/logout', (req: AuthedRequest, res) => {
    if (req.sessionToken) {
      db.prepare(`DELETE FROM sessions WHERE token = ?`).run(req.sessionToken);
      onLogoutToken?.(req.sessionToken);
    }
    res.clearCookie('indoraxx_session', { path: '/' });
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  // A5: Simulated demo verification — never require or accept real NIK / identity documents
  router.post('/auth/kyc', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if ('nik' in body && body.nik !== undefined && String(body.nik).trim() !== '') {
      res.status(400).json({
        error: 'Do not send real identity numbers (NIK). This endpoint only toggles a simulated demo level.',
      });
      return;
    }

    db.prepare(`UPDATE users SET kyc_level = 2 WHERE id = ?`).run(req.user!.id);
    res.json({
      simulated: true,
      note: 'Demo level 2 (not a real identity check)',
      user: { ...req.user!, kycLevel: 2 },
    });
  });

  // A6: API keys disabled honestly in demo
  router.get('/keys', requireAuth, (_req: AuthedRequest, res) => {
    res.json({
      implemented: false,
      message: 'API keys are not implemented in this demo',
      keys: [],
    });
  });

  router.post('/keys', requireAuth, (_req: AuthedRequest, res) => {
    res.status(501).json({
      error: 'API keys are not implemented in this demo',
    });
  });

  router.delete('/keys/:id', requireAuth, (_req: AuthedRequest, res) => {
    res.status(501).json({
      error: 'API keys are not implemented in this demo',
    });
  });

  return router;
}
