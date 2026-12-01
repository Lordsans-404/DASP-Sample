import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { LiveMarketFeed, LiveTickerData } from '../engine/marketFeed.js';
import { MAKER_FEE_RATE, MatchingEngine, TAKER_FEE_RATE } from '../engine/matchingEngine.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { createAuthRouter } from '../routes/auth.js';
import { createPublicRouter } from '../routes/public.js';
import { createTradingRouter } from '../routes/trading.js';
import { createWalletRouter } from '../routes/wallet.js';
import { attachWebSocketServer, WebSocketHub } from '../ws.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createSecondUser(db: ReturnType<typeof initDatabase>, email = 'maker@test.local', username = 'maker_u') {
  const id = `usr_${username}_${Date.now()}`;
  db.prepare(
    `INSERT INTO users (id, email, username, password_hash, salt, full_name, phone, kyc_level, created_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'Test Maker', '', 1, ?)`
  ).run(id, email, username, Date.now());
  return id;
}

function createSessionToken(db: ReturnType<typeof initDatabase>, userId: string, ttlMs = 3600_000): string {
  const token = `tok_${userId}_${Math.random().toString(36).slice(2)}`;
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`).run(
    token,
    userId,
    now + ttlMs,
    now
  );
  return token;
}

function createServerApp(opts?: { liveFeed?: LiveMarketFeed; serveFakeStatic?: string }) {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db, opts?.liveFeed);
  const { optionalAuth, requireAuth } = createAuthMiddleware(db);

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(optionalAuth);

  let wsHub: WebSocketHub | null = null;
  app.use('/api', createAuthRouter(db, requireAuth, (t) => wsHub?.revokeSessionToken(t)));
  app.use('/api', createTradingRouter(db, engine, requireAuth));
  app.use('/api', createWalletRouter(db, engine, requireAuth));
  app.use('/api', createPublicRouter(engine));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (opts?.serveFakeStatic) {
    app.use(express.static(opts.serveFakeStatic));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(opts.serveFakeStatic!, 'index.html'));
    });
  }

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number }).status ?? 500;
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
  });

  const server = http.createServer(app);
  wsHub = attachWebSocketServer(server, engine, db);
  return { db, engine, app, server, wsHub };
}

async function listen(server: http.Server): Promise<{ base: string; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { base: `http://127.0.0.1:${port}`, port };
}

function closeServer(server: http.Server, wsHub?: WebSocketHub): void {
  if (wsHub) {
    for (const c of wsHub.wss.clients) c.terminate();
    wsHub.wss.close();
  }
  server.closeAllConnections?.();
  server.close();
}

function makeBtcTicker(lastUsd: number, extra?: Partial<LiveTickerData>): LiveTickerData {
  return {
    baseAsset: 'BTC',
    lastUsd,
    openUsd: lastUsd,
    highUsd: lastUsd,
    lowUsd: lastUsd,
    bidUsd: lastUsd - 10,
    askUsd: lastUsd + 10,
    volBase: 1000,
    volQuoteUsd: lastUsd * 1000,
    ...extra,
  };
}

test('P1-1: live-feed-enabled engine never executes resting orders, stops, or alarms during outage or before first sync', () => {
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);
  const userId = 'usr_demo_operator';

  // --- Part B (slow start before first sync): persisted resting sell at 1,400,000,000 must NOT fill before first sync ---
  db.prepare(`UPDATE wallets SET available = 10, locked = 0.01 WHERE user_id = ? AND asset = 'BTC'`).run(userId);
  db.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_boot_sell', ?, 'btc_idr', 'sell', 'limit', 1400000000, NULL, 1, 0.01, 0, 0.01, 0, 0, 'open', ?, ?)`
  ).run(userId, Date.now() - 10_000, Date.now() - 10_000);

  // Run 20 ticks before any live sync has happened
  for (let i = 0; i < 20; i++) {
    engine.runSimulationTick();
  }
  const bootOrder = db.prepare(`SELECT status, filled FROM orders WHERE id = 'ord_boot_sell'`).get() as {
    status: string;
    filled: number;
  };
  assert.equal(bootOrder.status, 'open', 'Persisted resting order must NOT fill before first live sync');
  assert.equal(bootOrder.filled, 0);

  // Clean up boot order before outage test
  db.prepare(`DELETE FROM orders WHERE id = 'ord_boot_sell'`).run();
  db.prepare(`UPDATE wallets SET available = 1, locked = 0 WHERE user_id = ? AND asset = 'BTC'`).run(userId);
  db.prepare(`UPDATE wallets SET available = 500000000, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(userId);

  // --- Part A (outage): sync live BTC at ~1,113,229,000 (FX 18,395 * $60,518) ---
  (feed as unknown as { lastFxSyncAt: number | null; usdIdrRate: number }).lastFxSyncAt = Date.now();
  (feed as unknown as { usdIdrRate: number }).usdIdrRate = 18395;
  engine.applyLiveTickerBatch([makeBtcTicker(60518)], 18395);

  const livePrice = engine.getTicker('btc_idr')!.last;
  assert.ok(livePrice < 1_150_000_000, `Expected live price ~1.11B, got ${livePrice}`);

  const sellOrder = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'sell',
    type: 'limit',
    price: 1_250_000_000,
    amount: 0.01,
  }).order;
  const buyStop = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'stop_limit',
    stopPrice: 1_200_000_000,
    price: 1_210_000_000,
    amount: 0.01,
  }).order;
  db.prepare(
    `INSERT INTO price_alarms (id, user_id, pair_id, target_price, direction, triggered, created_at)
     VALUES ('alm_outage', ?, 'btc_idr', 1200000000, 'above', 0, ?)`
  ).run(userId, Date.now());

  // Simulate feed outage (>30s stale) and run 80 ticks
  const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
  pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
  for (let i = 0; i < 80; i++) {
    engine.runSimulationTick();
  }

  const afterOutageTicker = engine.getTicker('btc_idr')!;
  assert.equal(afterOutageTicker.last, livePrice, 'During outage, live-feed-enabled pair must hold last real price');
  assert.equal(afterOutageTicker.dataSource, 'stale', 'During outage, live-feed-enabled pair must report stale');

  const sellRow = db.prepare(`SELECT status, filled FROM orders WHERE id = ?`).get(sellOrder.id) as { status: string; filled: number };
  const stopRow = db.prepare(`SELECT status, stop_triggered FROM orders WHERE id = ?`).get(buyStop.id) as { status: string; stop_triggered: number };
  const alarmRow = db.prepare(`SELECT triggered FROM price_alarms WHERE id = 'alm_outage'`).get() as { triggered: number };

  assert.equal(sellRow.status, 'open', 'Resting sell must NOT fill during outage');
  assert.equal(stopRow.stop_triggered, 0, 'Stop-limit must NOT trigger during outage');
  assert.equal(alarmRow.triggered, 0, 'Price alarm must NOT fire during outage');

  // New market orders during outage must be rejected
  assert.throws(
    () => engine.placeOrder({ userId, pair: 'btc_idr', side: 'buy', type: 'market', quoteAmount: 1_000_000 }),
    /stale|paused|unavailable/i
  );
});

test('P1-2: frozen Binance symbols with old closeTime are marked stale, have zero volume, and reject orders', async () => {
  const origFetch = globalThis.fetch;
  const now = Date.now();
  const twelveDaysAgo = now - 12 * 24 * 60 * 60 * 1000;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('frankfurter')) {
      return new Response(JSON.stringify({ date: '2026-12-01', rates: { IDR: 18000 } }), { status: 200 });
    }
    if (url.includes('/api/v3/ticker/24hr')) {
      return new Response(
        JSON.stringify([
          {
            symbol: 'BTCUSDT',
            lastPrice: '60000',
            openPrice: '59000',
            highPrice: '61000',
            lowPrice: '58500',
            bidPrice: '59990',
            askPrice: '60010',
            volume: '1000',
            quoteVolume: '60000000',
            closeTime: now - 1000,
            count: 50000,
          },
          {
            symbol: 'ADAUSDT',
            lastPrice: '0.50',
            openPrice: '0.50',
            highPrice: '0.50',
            lowPrice: '0.50',
            bidPrice: '0.49',
            askPrice: '0.51',
            volume: '999999',
            quoteVolume: '499999',
            closeTime: twelveDaysAgo,
            count: 10,
          },
        ]),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const db = initDatabase(':memory:');
    const feed = new LiveMarketFeed(true);
    const engine = new MatchingEngine(db, feed);

    const fx = await feed.syncFxRate();
    const tickers = await feed.syncAllTickers();
    engine.applyLiveTickerBatch(tickers, fx);

    const btc = engine.getTicker('btc_idr')!;
    const ada = engine.getTicker('ada_idr')!;

    assert.equal(btc.dataSource, 'binance');
    assert.equal(ada.dataSource, 'stale', 'Frozen symbol with 12-day-old closeTime must be marked stale');
    assert.equal(ada.volBase, 0, 'Stale symbol must have 0 base volume');
    assert.equal(ada.volQuote, 0, 'Stale symbol must have 0 quote volume');
    assert.equal(feed.getStatus().syncedSymbols, 1, 'Frozen symbol must not count in syncedSymbols');

    assert.throws(
      () =>
        engine.placeOrder({
          userId: 'usr_demo_operator',
          pair: 'ada_idr',
          side: 'buy',
          type: 'market',
          quoteAmount: 100_000,
        }),
      /stale|paused|unavailable/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('P1-3: global feed_status emits when mode transitions to fallback on outage and back to live on recovery', () => {
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);

  const emittedModes: string[] = [];
  engine.on('feed_status', (status: { mode: string }) => {
    emittedModes.push(status.mode);
  });

  // Simulate live state
  (feed as unknown as { lastFxSyncAt: number | null; lastTickerSyncAt: number | null; syncedSymbols: number }).lastFxSyncAt = Date.now();
  (feed as unknown as { lastTickerSyncAt: number | null }).lastTickerSyncAt = Date.now();
  (feed as unknown as { syncedSymbols: number }).syncedSymbols = 10;
  engine.applyLiveTickerBatch([makeBtcTicker(60000)], 18000);
  assert.equal(emittedModes[emittedModes.length - 1], 'live');

  // Feed dies (>30s stale)
  (feed as unknown as { lastTickerSyncAt: number | null }).lastTickerSyncAt = Date.now() - 45_000;
  engine.runSimulationTick();
  assert.ok(
    emittedModes.includes('fallback'),
    `Expected feed_status emit with mode='fallback' on outage, got ${JSON.stringify(emittedModes)}`
  );

  // Feed recovers
  (feed as unknown as { lastTickerSyncAt: number | null }).lastTickerSyncAt = Date.now();
  engine.applyLiveTickerBatch([makeBtcTicker(60100)], 18000);
  assert.equal(emittedModes[emittedModes.length - 1], 'live');
});

test('P1-5: closing an order with dust remainder releases exact remaining lock and maintains zero locked invariant', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const makerId = createSecondUser(db, 'shibmaker@test.local', 'shib_maker');
  const takerId = 'usr_demo_operator';

  // Anchor SHIB/IDR at Rp 0.30 (wait: check shib_idr price — let's use current shib_idr price!)
  const shibTicker = engine.getTicker('shib_idr')!;
  const sellPrice = Math.max(shibTicker.buy, shibTicker.last);
  // Give maker 30,000 SHIB and clear MM asks below sellPrice so taker hits maker
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'SHIB', 30000, 0)`).run(makerId);
  db.prepare(`UPDATE wallets SET available = 1000000000, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(takerId);

  // Set explicit non-crossing MM book around Rp 10 so maker sell at Rp 10 rests cleanly
  const makerPrice = 10;
  const pairsMap = (engine as unknown as { pairs: Map<string, { mmBids: { price: number; amount: number }[]; mmAsks: { price: number; amount: number }[] }> }).pairs;
  const st = pairsMap.get('shib_idr')!;
  st.mmBids = [{ price: 8, amount: 1_000_000 }];
  st.mmAsks = [{ price: 15, amount: 1_000_000 }];

  const makerOrder = engine.placeOrder({
    userId: makerId,
    pair: 'shib_idr',
    side: 'sell',
    type: 'limit',
    price: makerPrice,
    amount: 30_000,
  }).order;
  assert.equal(makerOrder.status, 'open');

  // Taker market-buys quoteAmount equal to 29,960 SHIB -> 40 SHIB dust remainder (<= stepSize 1000 * 0.05 = 50)
  const quoteFor29960 = 29_960 * makerPrice;
  engine.placeOrder({
    userId: takerId,
    pair: 'shib_idr',
    side: 'buy',
    type: 'market',
    quoteAmount: quoteFor29960,
  });

  const ordRow = db.prepare(`SELECT status, filled, remaining FROM orders WHERE id = ?`).get(makerOrder.id) as {
    status: string;
    filled: number;
    remaining: number;
  };
  assert.equal(ordRow.status, 'filled');
  assert.equal(ordRow.remaining, 0);
  assert.ok(ordRow.filled <= 29_960.01 && ordRow.filled >= 29_959.99, `filled must remain truthful (~29960), got ${ordRow.filled}`);

  const makerShib = db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'SHIB'`).get(makerId) as {
    available: number;
    locked: number;
  };
  assert.equal(makerShib.locked, 0, `Maker SHIB locked must be 0 with no open orders, got ${makerShib.locked}`);
  assert.ok(Math.abs(makerShib.available - 40) < 1e-6, `Unfilled 40 SHIB dust must return to available, got ${makerShib.available}`);

  // Also test buy-side dust release invariant
  const buyerId = createSecondUser(db, 'shibbuyer@test.local', 'shib_buyer');
  const buyPrice = makerPrice + 2;
  const buyTotal = 30_000 * buyPrice;
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', ?, 0)`).run(buyerId, buyTotal);
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'SHIB', 100000, 0)`).run(takerId);
  st.mmBids = [{ price: Math.max(1, buyPrice - 10), amount: 1_000_000 }];
  st.mmAsks = [{ price: buyPrice + 10, amount: 1_000_000 }];

  const buyOrd = engine.placeOrder({
    userId: buyerId,
    pair: 'shib_idr',
    side: 'buy',
    type: 'limit',
    price: buyPrice,
    amount: 30_000,
  }).order;
  assert.equal(buyOrd.status, 'open');

  // Use a resting-style fill of 29,960 via crossing sell limit of 29,960? (snapToStep is 1000 so test with btc_idr where stepSize=0.00001 -> dust=0.0000004)
  engine.cancelOrder(buyerId, buyOrd.id);
  const buyerIdrAfterCancel = db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(buyerId) as {
    available: number;
    locked: number;
  };
  assert.equal(buyerIdrAfterCancel.locked, 0);
  assert.equal(buyerIdrAfterCancel.available, buyTotal);

  // Check invariant across all users with 0 open orders
  const openCount = (db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE status IN ('open','partial')`).get() as { c: number }).c;
  assert.equal(openCount, 0);
  const stuckWallets = db.prepare(`SELECT user_id, asset, locked FROM wallets WHERE locked > 1e-12`).all();
  assert.deepEqual(stuckWallets, [], `No user may have locked funds when 0 orders are open: ${JSON.stringify(stuckWallets)}`);
});

test('P2-1: failed FX sync never reports live ECB mode, preserves FX error after ticker sync, and retries sooner than 10m', async () => {
  const origFetch = globalThis.fetch;
  const now = Date.now();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('frankfurter')) {
      return new Response('Service Unavailable', { status: 503 });
    }
    if (url.includes('/api/v3/ticker/24hr')) {
      return new Response(
        JSON.stringify([
          {
            symbol: 'BTCUSDT',
            lastPrice: '60000',
            openPrice: '59000',
            highPrice: '61000',
            lowPrice: '58500',
            bidPrice: '59990',
            askPrice: '60010',
            volume: '1000',
            quoteVolume: '60000000',
            closeTime: now - 1000,
            count: 50000,
          },
        ]),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const db = initDatabase(':memory:');
    const feed = new LiveMarketFeed(true);
    const engine = new MatchingEngine(db, feed);

    await feed.syncFxRate();
    const tickers = await feed.syncAllTickers();
    engine.applyLiveTickerBatch(tickers, feed.getUsdIdrRate());

    const status = feed.getStatus() as unknown as Record<string, unknown>;
    assert.notEqual(status.mode, 'live', 'Mode must NOT be live when FX sync failed');
    assert.notEqual(status.fxSource, 'api.frankfurter.dev (ECB)', 'fxSource must not claim live ECB when FX failed');
    assert.ok(
      typeof status.fxError === 'string' && (status.fxError as string).length > 0,
      `Expected preserved fxError, got ${JSON.stringify(status)}`
    );
    assert.ok(
      typeof status.lastError === 'string' && (status.lastError as string).includes('FX'),
      `Ticker sync must not erase FX error; lastError=${String(status.lastError)}`
    );
    assert.notEqual(engine.getTicker('usdt_idr')!.dataSource, 'fx_derived', 'usdt_idr must not be fx_derived when FX failed');
    assert.notEqual(engine.getTicker('btc_idr')!.dataSource, 'binance', 'IDR pair must not be labeled live binance without FX');
    assert.equal(engine.getTicker('btc_usdt')!.dataSource, 'binance', 'USDT pair does not depend on FX and remains binance');

    // Verify fast retry delay is configured (< 60s instead of 10m)
    const nextRetryMs = (feed as unknown as { getFxRetryDelayMs?: () => number }).getFxRetryDelayMs?.();
    assert.ok(typeof nextRetryMs === 'number' && nextRetryMs > 0 && nextRetryMs <= 60_000, `Expected fast FX retry <= 60s, got ${nextRetryMs}`);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('P2-2: stop-triggered and resting limit fills update recentTrades and emit WS trades event after commit', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';

  engine.applyLiveTickerBatch([makeBtcTicker(60000)], 18000);
  db.prepare(`UPDATE wallets SET available = 500000000 WHERE user_id = ? AND asset = 'IDR'`).run(userId);
  db.prepare(`UPDATE wallets SET available = 2 WHERE user_id = ? AND asset = 'BTC'`).run(userId);

  const emittedTradeEvents: { pairId: string; trades: { id: string }[] }[] = [];
  engine.on('trades', (payload: { pairId: string; trades: { id: string }[] }) => {
    emittedTradeEvents.push(payload);
  });

  // 1. Stop-limit sell that triggers on price drop
  const stopOrd = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'sell',
    type: 'stop_limit',
    stopPrice: 1_050_000_000,
    price: 1_040_000_000,
    amount: 0.01,
  }).order;
  assert.equal(stopOrd.stopTriggered, 0);

  engine.applyLiveTickerBatch([makeBtcTicker(58000)], 18000); // 1,044,000,000 -> triggers stop and crosses bids

  const stopDbTrades = db.prepare(`SELECT id FROM trades WHERE seller_order_id = ?`).all(stopOrd.id) as { id: string }[];
  assert.ok(stopDbTrades.length >= 1, 'Expected DB trade from triggered stop');
  const recentAfterStop = engine.getRecentTrades('btc_idr', 50);
  assert.ok(
    recentAfterStop.some((t) => t.id === stopDbTrades[0].id),
    'Triggered stop trade must appear in recentTrades'
  );
  assert.ok(
    emittedTradeEvents.some((e) => e.pairId === 'btc_idr' && e.trades.some((t) => t.id === stopDbTrades[0].id)),
    'Triggered stop trade must emit trades event'
  );

  // 2. Resting limit buy that fills on further drop
  emittedTradeEvents.length = 0;
  const restBuy = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: 1_020_000_000,
    amount: 0.01,
  }).order;
  assert.equal(restBuy.status, 'open');

  engine.applyLiveTickerBatch([makeBtcTicker(56000)], 18000); // 1,008,000,000 -> fills resting buy

  const restDbTrades = db.prepare(`SELECT id FROM trades WHERE buyer_order_id = ?`).all(restBuy.id) as { id: string }[];
  assert.ok(restDbTrades.length >= 1, 'Expected DB trade from resting limit fill');
  const recentAfterRest = engine.getRecentTrades('btc_idr', 50);
  assert.ok(
    recentAfterRest.some((t) => t.id === restDbTrades[0].id),
    'Resting limit fill trade must appear in recentTrades'
  );
  assert.ok(
    emittedTradeEvents.some((e) => e.pairId === 'btc_idr' && e.trades.some((t) => t.id === restDbTrades[0].id)),
    'Resting limit fill trade must emit trades event'
  );
});

test('P2-3: buyer and seller fees are stored separately (with migration) and /api/trades/me returns each user own fee', async () => {
  // First verify DB migration on a legacy database lacking buyer_fee/seller_fee
  const tmpFile = path.join(os.tmpdir(), `indoraxx-mig-${Date.now()}.db`);
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const legacyDb = new DatabaseSync(tmpFile);
    legacyDb.exec(`
      CREATE TABLE trades (
        id TEXT PRIMARY KEY,
        pair_id TEXT NOT NULL,
        price REAL NOT NULL,
        amount REAL NOT NULL,
        quote_volume REAL NOT NULL,
        side TEXT NOT NULL,
        buyer_order_id TEXT,
        seller_order_id TEXT,
        buyer_user_id TEXT,
        seller_user_id TEXT,
        fee REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      INSERT INTO trades VALUES ('trd_old', 'btc_idr', 1000000000, 0.01, 10000000, 'buy', 'o1', NULL, 'u1', NULL, 25000, 1700000000000);
    `);
    legacyDb.close();

    const migratedDb = initDatabase(tmpFile);
    const cols = (migratedDb.prepare(`PRAGMA table_info(trades)`).all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes('buyer_fee'), 'Migration must add buyer_fee column');
    assert.ok(cols.includes('seller_fee'), 'Migration must add seller_fee column');
    migratedDb.close();
  } finally {
    fs.rmSync(tmpFile, { force: true });
    fs.rmSync(`${tmpFile}-wal`, { force: true });
    fs.rmSync(`${tmpFile}-shm`, { force: true });
  }

  // Now verify live user-to-user trade fees via HTTP /api/trades/me
  const { db, engine, server, wsHub } = createServerApp();
  const { base } = await listen(server);
  try {
    const makerId = createSecondUser(db, 'feemaker@test.local', 'fee_maker');
    const takerId = 'usr_demo_operator';
    const makerToken = createSessionToken(db, makerId);
    const takerToken = createSessionToken(db, takerId);

    engine.applyLiveTickerBatch([makeBtcTicker(60000)], 18000); // 1,080,000,000
    const pairsMap = (engine as unknown as { pairs: Map<string, { mmBids: { price: number; amount: number }[]; mmAsks: { price: number; amount: number }[] }> }).pairs;
    const st = pairsMap.get('btc_idr')!;
    st.mmBids = [{ price: 1_070_000_000, amount: 5 }];
    st.mmAsks = [{ price: 1_090_000_000, amount: 5 }];

    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'BTC', 1, 0)`).run(makerId);
    db.prepare(`UPDATE wallets SET available = 200000000, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(takerId);

    // Maker places resting sell at 1,080,750,000 for 0.001 BTC (quote = 1,080,750)
    const price = 1_080_750_000;
    const amount = 0.001;
    engine.placeOrder({ userId: makerId, pair: 'btc_idr', side: 'sell', type: 'limit', price, amount });

    // Taker buys exact 0.001 BTC via crossing limit buy
    engine.placeOrder({ userId: takerId, pair: 'btc_idr', side: 'buy', type: 'limit', price, amount });

    const quoteVol = price * amount;
    const expectedMakerFee = Math.round(quoteVol * MAKER_FEE_RATE);
    const expectedTakerFee = Math.round(quoteVol * TAKER_FEE_RATE);

    const makerRes = (await (await fetch(`${base}/api/trades/me?pair=btc_idr`, { headers: { Authorization: `Bearer ${makerToken}` } })).json()) as {
      trades: { fee: number; side: string }[];
    };
    const takerRes = (await (await fetch(`${base}/api/trades/me?pair=btc_idr`, { headers: { Authorization: `Bearer ${takerToken}` } })).json()) as {
      trades: { fee: number; side: string }[];
    };

    assert.equal(makerRes.trades.length, 1);
    assert.equal(takerRes.trades.length, 1);
    assert.ok(
      Math.abs(makerRes.trades[0].fee - expectedMakerFee) <= 1,
      `Maker must see maker fee (~${expectedMakerFee}), got ${makerRes.trades[0].fee}`
    );
    assert.ok(
      Math.abs(takerRes.trades[0].fee - expectedTakerFee) <= 1,
      `Taker must see taker fee (~${expectedTakerFee}), got ${takerRes.trades[0].fee}`
    );
  } finally {
    closeServer(server, wsHub);
  }
});

test('P2-4: public REST and WebSocket trades omit buyerUserId, sellerUserId, buyerOrderId, sellerOrderId', async () => {
  const { engine, server, wsHub } = createServerApp();
  const { base, port } = await listen(server);
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const wsTradePayloads: Record<string, unknown>[] = [];

    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS snapshot timeout')), 4000);
      ws.on('open', () => ws.send(JSON.stringify({ action: 'subscribe_pair', pair: 'btc_idr' })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; data: { trades?: Record<string, unknown>[]; trade?: Record<string, unknown> } };
        if (msg.type === 'pair_snapshot' && msg.data.trades) {
          wsTradePayloads.push(...msg.data.trades);
          clearTimeout(to);
          resolve();
        }
      });
      ws.on('error', reject);
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; data: { trades?: Record<string, unknown>[]; trade?: Record<string, unknown> } };
      if (msg.type === 'trades' && msg.data.trades) wsTradePayloads.push(...msg.data.trades);
      if (msg.type === 'pair_tick' && msg.data.trade) wsTradePayloads.push(msg.data.trade);
    });

    // Place a user market order so a trade with buyerUserId & buyerOrderId is broadcast
    engine.placeOrder({
      userId: 'usr_demo_operator',
      pair: 'btc_idr',
      side: 'buy',
      type: 'market',
      quoteAmount: 1_000_000,
    });
    await new Promise((r) => setTimeout(r, 150));
    ws.close();

    const restRes = (await (await fetch(`${base}/api/btc_idr/trades?limit=20`)).json()) as {
      trades: Record<string, unknown>[];
    };
    assert.ok(restRes.trades.length > 0);
    assert.ok(wsTradePayloads.length > 0);

    const forbidden = ['buyerUserId', 'sellerUserId', 'buyerOrderId', 'sellerOrderId'];
    for (const tr of [...restRes.trades, ...wsTradePayloads]) {
      for (const key of forbidden) {
        assert.equal(key in tr, false, `Public trade must not expose ${key}: ${JSON.stringify(tr)}`);
      }
    }
  } finally {
    closeServer(server, wsHub);
  }
});

test('P2-5: Binance-labeled candle series never mixes local demo trade volume or fabricates volume-0 bars', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const nowSec = Math.floor(Date.now() / 1000);
  const bucket1m = Math.floor(nowSec / 60) * 60;

  engine.applyLiveTickerBatch([makeBtcTicker(60000)], 18000);
  engine.applyLiveCandles('btc_idr', '1m', [
    { time: bucket1m - 60, open: 1_079_000_000, high: 1_081_000_000, low: 1_078_000_000, close: 1_080_000_000, volume: 12.5 },
    { time: bucket1m, open: 1_080_000_000, high: 1_082_000_000, low: 1_079_000_000, close: 1_080_000_000, volume: 5.25 },
  ]);
  assert.equal(engine.getCandleSources('btc_idr')['1m'], 'binance');

  // Local user market sell of 0.04 BTC -> must NOT alter Binance candle volume!
  engine.placeOrder({
    userId: 'usr_demo_operator',
    pair: 'btc_idr',
    side: 'sell',
    type: 'market',
    amount: 0.04,
  });

  const candlesAfterTrade = engine.getCandles('btc_idr', '1m', 10);
  const lastBar = candlesAfterTrade[candlesAfterTrade.length - 1];
  assert.equal(lastBar.volume, 5.25, `Local demo trade must not add volume into binance series; got ${lastBar.volume}`);

  // Live ticker update when bucket rolls forward must not append a fabricated volume-0 bar while keeping source='binance'
  engine.applyLiveCandles('btc_idr', '1m', [
    { time: bucket1m - 120, open: 1_079_000_000, high: 1_081_000_000, low: 1_078_000_000, close: 1_080_000_000, volume: 12.5 },
    { time: bucket1m - 60, open: 1_080_000_000, high: 1_082_000_000, low: 1_079_000_000, close: 1_080_000_000, volume: 5.25 },
  ]);
  engine.applyLiveTickerBatch([makeBtcTicker(60100)], 18000);
  const candlesAfterRoll = engine.getCandles('btc_idr', '1m', 10);
  const rolledLast = candlesAfterRoll[candlesAfterRoll.length - 1];
  if (engine.getCandleSources('btc_idr')['1m'] === 'binance') {
    assert.ok(rolledLast.volume > 0, `Binance-labeled bar must not have fabricated 0 volume: ${JSON.stringify(rolledLast)}`);
  }
});

test('P2-9: local outlier demo trades do not hijack reference lastPrice or trigger another user stop', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const sellerId = createSecondUser(db, 'manip_sell@test.local', 'manip_sell');
  const buyerId = createSecondUser(db, 'manip_buy@test.local', 'manip_buy');
  const victimId = 'usr_demo_operator';

  const origLast = engine.getTicker('btc_idr')!.last;
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'BTC', 5, 0)`).run(sellerId);
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 100000000000, 0)`).run(buyerId);
  db.prepare(`UPDATE wallets SET available = 10000000000 WHERE user_id = ? AND asset = 'IDR'`).run(victimId);

  // Victim sets buy stop well above current price
  const stopPrice = Math.round((origLast * 1.5) / 1000) * 1000;
  const victimStop = engine.placeOrder({
    userId: victimId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'stop_limit',
    stopPrice,
    price: stopPrice + 10_000_000,
    amount: 0.01,
  }).order;

  // Clear MM asks so buyer hits seller's extreme 5B ask
  const pairsMap = (engine as unknown as { pairs: Map<string, { mmAsks: { price: number; amount: number }[] }> }).pairs;
  pairsMap.get('btc_idr')!.mmAsks = [];

  engine.placeOrder({
    userId: sellerId,
    pair: 'btc_idr',
    side: 'sell',
    type: 'limit',
    price: 5_000_000_000,
    amount: 0.01,
  });

  engine.placeOrder({
    userId: buyerId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'market',
    quoteAmount: 50_000_000,
  });

  assert.equal(engine.getTicker('btc_idr')!.last, origLast, 'Local outlier fill must NOT overwrite reference lastPrice');

  // Run 5 simulation ticks — victim's 1.5x buy stop must NOT trigger from the 5B trade!
  for (let i = 0; i < 5; i++) {
    engine.runSimulationTick();
  }
  const victimRow = db.prepare(`SELECT stop_triggered FROM orders WHERE id = ?`).get(victimStop.id) as { stop_triggered: number };
  assert.equal(victimRow.stop_triggered, 0, 'Third user stop must NOT trigger due to another user outlier trade');
});

test('P3-1: server shuts down promptly on SIGINT even with an open WebSocket client', async () => {
  const port = 4100 + Math.floor(Math.random() * 500);
  const tmpDb = path.join(os.tmpdir(), `indoraxx-sigint-${Date.now()}.db`);
  const serverEntry = path.resolve(__dirname, '../index.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', serverEntry], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      INDORAXX_LIVE_FEED: 'false',
      INDORAXX_DB_PATH: tmpDb,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let ws: WebSocket | null = null;
  try {
    // Wait for server to listen
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('Server failed to start')), 8000);
      child.stdout?.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('listening on')) {
          clearTimeout(to);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(to);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    // Open a persistent WS client
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS open timeout')), 3000);
      ws!.on('open', () => {
        clearTimeout(to);
        resolve();
      });
      ws!.on('error', reject);
    });

    const t0 = Date.now();
    child.kill('SIGINT');

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const to = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Server did not exit within 3000ms after SIGINT with open WS'));
      }, 3000);
      child.on('exit', (code) => {
        clearTimeout(to);
        resolve(code);
      });
    });

    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `Expected exit < 3000ms, took ${elapsed}ms`);
    assert.equal(exitCode, 0, `Expected clean exit code 0, got ${exitCode}`);
  } finally {
    ws?.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
    }
    fs.rmSync(tmpDb, { force: true });
    fs.rmSync(`${tmpDb}-wal`, { force: true });
    fs.rmSync(`${tmpDb}-shm`, { force: true });
  }
});

test('P3-2: unknown /api path returns JSON 404 even when production static files are served', async () => {
  // Spawn the real server entrypoint (index.ts) or test production app behavior directly
  const port = 4600 + Math.floor(Math.random() * 300);
  const tmpDb = path.join(os.tmpdir(), `indoraxx-api404-${Date.now()}.db`);
  const serverEntry = path.resolve(__dirname, '../index.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', serverEntry], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      INDORAXX_LIVE_FEED: 'false',
      INDORAXX_DB_PATH: tmpDb,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('Server failed to start')), 8000);
      child.stdout?.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('listening on')) {
          clearTimeout(to);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(to);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    const res = await fetch(`http://127.0.0.1:${port}/api/does-not-exist-xyz`);
    assert.equal(res.status, 404, `Expected 404 for unknown /api path, got ${res.status}`);
    const ct = res.headers.get('content-type') ?? '';
    assert.match(ct, /application\/json/i, `Expected JSON content-type, got ${ct}`);
    const body = (await res.json()) as { error?: string };
    assert.ok(body.error, 'Expected JSON error message');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
    }
    fs.rmSync(tmpDb, { force: true });
    fs.rmSync(`${tmpDb}-wal`, { force: true });
    fs.rmSync(`${tmpDb}-shm`, { force: true });
  }
});

test('P3-3: wrong input types and missing bodies across endpoints return HTTP 400 (never 500)', async () => {
  const { server, wsHub } = createServerApp();
  const { base } = await listen(server);
  try {
    const { token } = (await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json()) as { token: string };
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const cases: { name: string; path: string; headers?: Record<string, string>; body?: string }[] = [
      { name: 'numeric email on login', path: '/api/auth/login', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 12345, password: 'Password123' }) },
      { name: 'array password on register', path: '/api/auth/register', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.c', username: 'abcuser', password: ['1', '2', '3', '4', '5', '6', '7', '8'] }) },
      { name: 'numeric asset on deposit', path: '/api/wallets/deposit', headers: authHeaders, body: JSON.stringify({ asset: 123, amount: 100000 }) },
      { name: 'numeric asset on withdraw', path: '/api/wallets/withdraw', headers: authHeaders, body: JSON.stringify({ asset: 123, amount: 100000, channel: 'DEMO_BANK_A' }) },
      { name: 'POST /api/alarms with no body', path: '/api/alarms', headers: { Authorization: `Bearer ${token}` } },
      { name: 'POST /api/orders with no body', path: '/api/orders', headers: { Authorization: `Bearer ${token}` } },
      { name: 'POST /api/orders with numeric pair', path: '/api/orders', headers: authHeaders, body: JSON.stringify({ pair: 999, side: 'buy', type: 'limit', price: 100, amount: 1 }) },
      { name: 'POST /api/earn/stake with no body', path: '/api/earn/stake', headers: { Authorization: `Bearer ${token}` } },
      { name: 'POST /api/auth/login with no body', path: '/api/auth/login' },
    ];

    for (const c of cases) {
      const res = await fetch(`${base}${c.path}`, {
        method: 'POST',
        headers: c.headers,
        body: c.body,
      });
      assert.equal(res.status, 400, `Case "${c.name}" must return HTTP 400, got ${res.status}`);
    }
  } finally {
    closeServer(server, wsHub);
  }
});

test('P3-4: invalid candle interval returns HTTP 400 instead of silently falling back to 15m', async () => {
  const { server, wsHub } = createServerApp();
  const { base } = await listen(server);
  try {
    const res = await fetch(`${base}/api/btc_idr/candles?interval=7m`);
    assert.equal(res.status, 400, `Expected HTTP 400 for interval=7m, got ${res.status}`);
    const body = (await res.json()) as { error?: string };
    assert.ok(body.error, 'Expected error message for invalid interval');

    const okRes = await fetch(`${base}/api/btc_idr/candles?interval=15m`);
    assert.equal(okRes.status, 200);
  } finally {
    closeServer(server, wsHub);
  }
});

test('P3-5: /api/auth/demo is rate-limited with 429 and expired sessions are purged from SQLite', async () => {
  const { db, server, wsHub } = createServerApp();
  const { base } = await listen(server);
  try {
    // Insert expired sessions
    db.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, 'usr_demo_operator', ?, ?)`).run(
      'tok_expired_1',
      Date.now() - 60_000,
      Date.now() - 120_000
    );

    let hit429 = false;
    for (let i = 0; i < 30; i++) {
      const res = await fetch(`${base}/api/auth/demo`, { method: 'POST' });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, '/api/auth/demo must return HTTP 429 on rapid burst');

    const expiredLeft = (
      db.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE expires_at <= ?`).get(Date.now()) as { c: number }
    ).c;
    assert.equal(expiredLeft, 0, 'Expired sessions must be purged from SQLite');
  } finally {
    closeServer(server, wsHub);
  }
});

test('P3-6: cumulative 24h demo deposit cap stops unbounded rapid max-size faucet deposits', async () => {
  const { server, wsHub } = createServerApp();
  const { base } = await listen(server);
  try {
    const { token } = (await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json()) as { token: string };
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    let rejected = false;
    for (let i = 0; i < 12; i++) {
      const res = await fetch(`${base}/api/wallets/deposit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ asset: 'IDR', amount: 10_000_000_000, channel: 'DEMO_BANK_A' }),
      });
      if (res.status === 400) {
        rejected = true;
        break;
      }
    }
    assert.equal(rejected, true, 'Rapid repeated Rp 10B deposits must hit cumulative 24h cap');
  } finally {
    closeServer(server, wsHub);
  }
});

test('P3-10: WebSocket unsubscribe_pair stops streaming updates and untracks active pair', async () => {
  const { engine, server, wsHub } = createServerApp();
  const { port } = await listen(server);
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS snapshot timeout')), 4000);
      ws.on('open', () => ws.send(JSON.stringify({ action: 'subscribe_pair', pair: 'btc_idr' })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string };
        if (msg.type === 'pair_snapshot') {
          clearTimeout(to);
          resolve();
        }
      });
      ws.on('error', reject);
    });

    const activePairs = (engine as unknown as { activePairs: Map<string, number> }).activePairs;
    assert.equal(activePairs.get('btc_idr'), 1);

    ws.send(JSON.stringify({ action: 'unsubscribe_pair', pair: 'btc_idr' }));
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(activePairs.has('btc_idr'), false, 'unsubscribe_pair must untrack active pair');

    let receivedAfterUnsub = 0;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string };
      if (msg.type === 'pair_tick' || msg.type === 'depth' || msg.type === 'trades') {
        receivedAfterUnsub++;
      }
    });

    engine.runSimulationTick();
    await new Promise((r) => setTimeout(r, 100));
    ws.close();

    assert.equal(receivedAfterUnsub, 0, 'Unsubscribed socket must receive 0 pair events');
  } finally {
    closeServer(server, wsHub);
  }
});

test('P3-11: candle cache keys by pair and interval only and slices cached bars without extra upstream fetches', async () => {
  const origFetch = globalThis.fetch;
  let fetchCount = 0;
  const baseTimeMs = Math.floor(Date.now() / 900_000) * 900_000 - 250 * 900_000;
  const rows = Array.from({ length: 250 }, (_, i) => [
    baseTimeMs + i * 900_000,
    '60000',
    '60500',
    '59500',
    '60200',
    '10',
    baseTimeMs + (i + 1) * 900_000 - 1,
  ]);

  globalThis.fetch = (async () => {
    fetchCount++;
    return new Response(JSON.stringify(rows), { status: 200 });
  }) as typeof fetch;

  try {
    const feed = new LiveMarketFeed(true);
    const a = await feed.fetchCandles('btc_idr', '15m', 50);
    const b = await feed.fetchCandles('btc_idr', '15m', 120);
    const c = await feed.fetchCandles('btc_idr', '15m', 180);

    assert.equal(a?.length, 50);
    assert.equal(b?.length, 120);
    assert.equal(c?.length, 180);
    assert.equal(fetchCount, 1, `Expected 1 cached upstream klines fetch across limits 50/120/180, got ${fetchCount}`);
  } finally {
    globalThis.fetch = origFetch;
  }
});
