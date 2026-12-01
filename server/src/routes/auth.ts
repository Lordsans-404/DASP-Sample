import crypto from 'node:crypto';
import { Router, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, runInTransaction, seedStarterBalances, verifyPassword } from '../db.js';
import { AuthedRequest } from '../middleware/auth.js';
import { UserPublic } from '../types.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function createSession(db: DatabaseSync, userId: string, res: Response): string {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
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
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void
): Router {
  const router = Router();

  router.post('/auth/register', (req, res) => {
    const { email, username, password, fullName, phone } = req.body as {
      email?: string;
      username?: string;
      password?: string;
      fullName?: string;
      phone?: string;
    };

    const cleanEmail = (email ?? '').trim().toLowerCase();
    const cleanUsername = (username ?? '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Valid email is required' });
      return;
    }
    if (!cleanUsername || cleanUsername.length < 3) {
      res.status(400).json({ error: 'Username must be at least 3 alphanumeric characters' });
      return;
    }
    if (!password || password.length < 8) {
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
    const cleanPhone = (phone ?? '').trim();

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, username, password_hash, salt, full_name, phone, kyc_level, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(userId, cleanEmail, cleanUsername, hash, salt, displayName, cleanPhone, now);

      seedStarterBalances(db, userId);
      db.prepare(
        `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
         VALUES (?, ?, 'deposit', 'IDR', 250000000, 0, 250000000, 'VA_BCA', 'WELCOME-BONUS', ?, 'completed', ?)`
      ).run(
        `tx_${crypto.randomBytes(6).toString('hex')}`,
        userId,
        `DEP-WELCOME-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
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
        phone: cleanPhone,
        kycLevel: 1,
        createdAt: now,
      },
    });
  });

  router.post('/auth/login', (req, res) => {
    const { email, password } = req.body as { email?: string; password?: string };
    const identifier = (email ?? '').trim().toLowerCase();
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

  // One-click Demo Operator Login
  router.post('/auth/demo', (_req, res) => {
    const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get('demo@indoraxx.com') as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(500).json({ error: 'Demo account unavailable' });
      return;
    }
    const user = mapUser(row);
    const token = createSession(db, user.id, res);
    res.json({ token, user });
  });

  router.post('/auth/logout', (req: AuthedRequest, res) => {
    if (req.sessionToken) {
      db.prepare(`DELETE FROM sessions WHERE token = ?`).run(req.sessionToken);
    }
    res.clearCookie('indoraxx_session', { path: '/' });
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  router.post('/auth/kyc', requireAuth, (req: AuthedRequest, res) => {
    const { fullName, phone, nik } = req.body as { fullName?: string; phone?: string; nik?: string };
    if (!nik || nik.trim().length < 12) {
      res.status(400).json({ error: 'Valid Indonesian NIK / ID number (min 12 digits) required' });
      return;
    }
    const updatedName = (fullName ?? req.user!.fullName).trim();
    const updatedPhone = (phone ?? req.user!.phone).trim();
    db.prepare(`UPDATE users SET full_name = ?, phone = ?, kyc_level = 2 WHERE id = ?`).run(
      updatedName,
      updatedPhone,
      req.user!.id
    );
    res.json({
      user: { ...req.user!, fullName: updatedName, phone: updatedPhone, kycLevel: 2 },
    });
  });

  // Indodax-style Trade API Keys management
  router.get('/keys', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`SELECT id, label, api_key, secret_preview, permissions, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC`)
      .all(req.user!.id) as Record<string, unknown>[];
    res.json({
      keys: rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
        apiKey: String(r.api_key),
        secretPreview: String(r.secret_preview),
        permissions: String(r.permissions).split(','),
        createdAt: Number(r.created_at),
      })),
    });
  });

  router.post('/keys', requireAuth, (req: AuthedRequest, res) => {
    const { label, permissions } = req.body as { label?: string; permissions?: string[] };
    const cleanLabel = (label ?? '').trim();
    if (!cleanLabel) {
      res.status(400).json({ error: 'API key label is required' });
      return;
    }
    const allowed = ['view', 'trade', 'withdraw'];
    const perms = (permissions ?? ['view', 'trade']).filter((p) => allowed.includes(p));
    if (perms.length === 0) perms.push('view');

    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const apiKey = `INDX-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    const secret = crypto.randomBytes(24).toString('hex');
    const secretPreview = `${secret.slice(0, 6)}••••••••${secret.slice(-4)}`;
    const now = Date.now();

    db.prepare(
      `INSERT INTO api_keys (id, user_id, label, api_key, secret_preview, permissions, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.user!.id, cleanLabel, apiKey, secretPreview, perms.join(','), now);

    res.status(201).json({
      key: { id, label: cleanLabel, apiKey, secret, secretPreview, permissions: perms, createdAt: now },
    });
  });

  router.delete('/keys/:id', requireAuth, (req: AuthedRequest, res) => {
    const info = db.prepare(`DELETE FROM api_keys WHERE id = ? AND user_id = ?`).run(String(req.params.id), req.user!.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'API key not found' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
