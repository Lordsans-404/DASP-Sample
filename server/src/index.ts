import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { NextFunction, Request, Response } from 'express';
import { initDatabase } from './db.js';
import { LiveMarketFeed } from './engine/marketFeed.js';
import { MatchingEngine } from './engine/matchingEngine.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { buildDefaultAllowedOrigins, createCorsMiddleware } from './middleware/cors.js';
import { createAuthRouter } from './routes/auth.js';
import { createPublicRouter } from './routes/public.js';
import { createTradingRouter } from './routes/trading.js';
import { createWalletRouter } from './routes/wallet.js';
import { attachWebSocketServer, WebSocketHub } from './ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4000);
// Default to loopback 127.0.0.1; override via HOST env var
const HOST = process.env.HOST ?? '127.0.0.1';

const allowedOrigins = buildDefaultAllowedOrigins(PORT, HOST);

const db = initDatabase();
const liveFeed = new LiveMarketFeed(process.env.INDORAXX_LIVE_FEED !== 'false');
const engine = new MatchingEngine(db, liveFeed);
const { optionalAuth, requireAuth } = createAuthMiddleware(db);

const app = express();
app.use(createCorsMiddleware(allowedOrigins));
app.use(express.json({ limit: '1mb' }));
app.use(optionalAuth);

let wsHub: WebSocketHub | null = null;

// Mount API routes (specific routers first so /:pair wildcard in public router never shadows them)
app.use(
  '/api',
  createAuthRouter(db, requireAuth, (revokedToken) => {
    wsHub?.revokeSessionToken(revokedToken);
  })
);
app.use('/api', createTradingRouter(db, engine, requireAuth));
app.use('/api', createWalletRouter(db, engine, requireAuth));
app.use('/api', createPublicRouter(engine));
// P3-2: Unmatched /api paths must always return JSON 404 (never fall through to index.html)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Serve built React frontend in production
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Final error handler: never leak stack traces or local filesystem paths
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  const status = (err as { status?: number }).status ?? 500;
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
});

const server = http.createServer(app);
wsHub = attachWebSocketServer(server, engine, db);

engine.start(1500);
void liveFeed.start((tickers, usdIdr) => {
  engine.applyLiveTickerBatch(tickers, usdIdr);
});

server.listen(PORT, HOST, () => {
  console.log(
    `[INDORAXX DEMO SIMULATOR] Paper-trading simulator listening on http://${HOST}:${PORT} (no real funds or exchange services)`
  );
  console.log(
    `[INDORAXX DEMO SIMULATOR] Reference Market Feed: ${
      liveFeed.getStatus().enabled
        ? 'ENABLED (data-api.binance.vision + frankfurter.dev ECB FX, fallback to local simulation)'
        : 'DISABLED (local simulator only)'
    }`
  );
});

// P3-1: Close WebSocket clients + server, handle second signal, and enforce forced-exit timeout
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) {
    process.exit(1);
  }
  shuttingDown = true;
  const forceTimer = setTimeout(() => {
    process.exit(1);
  }, 3000);
  forceTimer.unref();

  engine.stop();
  wsHub?.close();
  server.closeAllConnections?.();
  server.close(() => {
    clearTimeout(forceTimer);
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
