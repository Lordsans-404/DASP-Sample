import { NextFunction, Request, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { UserPublic } from '../types.js';

export interface AuthedRequest extends Request {
  user?: UserPublic;
  sessionToken?: string;
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const parts = cookieHeader.split(';');
    for (const part of parts) {
      const [k, ...v] = part.trim().split('=');
      if (k === 'indoraxx_session') {
        return decodeURIComponent(v.join('='));
      }
    }
  }
  return null;
}

export function createAuthMiddleware(db: DatabaseSync) {
  const lookupUser = (token: string | null): UserPublic | null => {
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT u.id, u.email, u.username, u.full_name, u.phone, u.kyc_level, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at > ?`
      )
      .get(token, Date.now()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      username: String(row.username),
      fullName: String(row.full_name),
      phone: String(row.phone),
      kycLevel: Number(row.kyc_level),
      createdAt: Number(row.created_at),
    };
  };

  const optionalAuth = (req: AuthedRequest, _res: Response, next: NextFunction): void => {
    const token = extractToken(req);
    if (token) {
      const user = lookupUser(token);
      if (user) {
        req.user = user;
        req.sessionToken = token;
      }
    }
    next();
  };

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const token = extractToken(req);
    const user = lookupUser(token);
    if (!user || !token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = user;
    req.sessionToken = token;
    next();
  };

  return { optionalAuth, requireAuth };
}
