import { NextFunction, Request, Response } from 'express';

export function buildDefaultAllowedOrigins(port: number, host?: string): Set<string> {
  const defaults = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ];
  if (host && host !== '127.0.0.1' && host !== 'localhost' && host !== '0.0.0.0') {
    defaults.push(`http://${host}:${port}`, `http://${host}:5173`);
  }
  const raw = process.env.CORS_ORIGINS ?? defaults.join(',');
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

export function isGenuineSameOrigin(origin: string, req: Request): boolean {
  const reqHost = req.get('host');
  if (!reqHost) return false;
  try {
    const parsed = new URL(origin);
    const expectedProtocol = `${req.protocol}:`;
    return parsed.protocol === expectedProtocol && parsed.host.toLowerCase() === reqHost.toLowerCase();
  } catch {
    return false;
  }
}

export function createCorsMiddleware(allowedOrigins: Set<string>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (!origin) {
      next();
      return;
    }

    if (allowedOrigins.has(origin) || isGenuineSameOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    // Disallowed Origin: clean HTTP 403 JSON without stack trace or file paths
    res.status(403).json({ error: 'Origin not allowed by CORS' });
  };
}
