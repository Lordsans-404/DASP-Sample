import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { initDatabase } from './db.js';
import { LiveMarketFeed } from './engine/marketFeed.js';
import { MatchingEngine } from './engine/matchingEngine.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createPublicRouter } from './routes/public.js';
import { createTradingRouter } from './routes/trading.js';
import { createWalletRouter } from './routes/wallet.js';
import { attachWebSocketServer } from './ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4000);

const db = initDatabase();
const liveFeed = new LiveMarketFeed(process.env.INDORAXX_LIVE_FEED !== 'false');
const engine = new MatchingEngine(db, liveFeed);
const { optionalAuth, requireAuth } = createAuthMiddleware(db);

const app = express();
app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(optionalAuth);

// Mount API routes (specific routers first so /:pair wildcard in public router never shadows them)
app.use('/api', createAuthRouter(db, requireAuth));
app.use('/api', createTradingRouter(db, engine, requireAuth));
app.use('/api', createWalletRouter(db, engine, requireAuth));
app.use('/api', createPublicRouter(engine));

// Serve built React frontend in production
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const server = http.createServer(app);
attachWebSocketServer(server, engine, db);

engine.start(1500);
void liveFeed.start((tickers, usdIdr) => {
  engine.applyLiveTickerBatch(tickers, usdIdr);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[INDORAXX] API + WebSocket Exchange listening on http://localhost:${PORT}`);
  console.log(`[INDORAXX] Live Market Feed: ${liveFeed.getStatus().enabled ? 'ENABLED (data-api.binance.vision + frankfurter.dev ECB FX)' : 'DISABLED (local simulator)'}`);
});

function shutdown() {
  engine.stop();
  server.close(() => {
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
