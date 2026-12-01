import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { LiveMarketFeed, LiveTickerData } from '../engine/marketFeed.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { createAuthRouter } from '../routes/auth.js';
import { createPublicRouter } from '../routes/public.js';
import { createTradingRouter } from '../routes/trading.js';
import { createWalletRouter } from '../routes/wallet.js';
import { CandleInterval } from '../types.js';
import { attachWebSocketServer, WebSocketHub } from '../ws.js';

function createSecondUser(db: ReturnType<typeof initDatabase>, email: string, username: string): string {
  const id = `usr_${username}_${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    `INSERT INTO users (id, email, username, password_hash, salt, full_name, phone, kyc_level, created_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'Test User', '', 1, ?)`
  ).run(id, email, username, Date.now());
  return id;
}

function createSessionToken(db: ReturnType<typeof initDatabase>, userId: string): string {
  const token = `tok_${userId}_${Math.random().toString(36).slice(2)}`;
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`).run(
    token,
    userId,
    now + 3_600_000,
    now
  );
  return token;
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTicker(baseAsset: string, lastUsd: number): LiveTickerData {
  return {
    baseAsset,
    lastUsd,
    openUsd: lastUsd,
    highUsd: lastUsd,
    lowUsd: lastUsd,
    bidUsd: lastUsd * 0.9995,
    askUsd: lastUsd * 1.0005,
    volBase: 1000,
    volQuoteUsd: lastUsd * 1000,
    closeTime: Date.now() - 1000,
    isStale: false,
  };
}

function closeServer(server: http.Server, wsHub?: WebSocketHub): void {
  if (wsHub) {
    wsHub.close();
  }
  server.closeAllConnections?.();
  server.close();
}

test('R2-1a: 200 randomized large-balance multi-order runs up to Rp 50B never throw, conserve funds, clear locked, and cancel stuck drifted rows', () => {
  const rng = createSeededRng(20261201);

  // Part 1: 200 randomized multi-order stress runs (15 orders, balances up to Rp 50B, two users with partial fills + random cancels)
  for (let run = 0; run < 200; run++) {
    const db = initDatabase(':memory:');
    const engine = new MatchingEngine(db);
    const userA = 'usr_demo_operator';
    const userB = createSecondUser(db, `u2_${run}@test.local`, `u2_${run}`);

    const startIdrA = 50_000_000_000; // Rp 50B
    const startBtcA = 50;
    const startIdrB = 50_000_000_000;
    const startBtcB = 50;

    db.prepare(`UPDATE wallets SET available = ?, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(startIdrA, userA);
    db.prepare(`UPDATE wallets SET available = ?, locked = 0 WHERE user_id = ? AND asset = 'BTC'`).run(startBtcA, userA);
    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', ?, 0)`).run(userB, startIdrB);
    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'BTC', ?, 0)`).run(userB, startBtcB);

    const last = engine.getTicker('btc_idr')!.last;
    const placedIds: { userId: string; id: string }[] = [];

    // Place 15 resting BTC buys with fractional amounts so totalQuote hits floating-point drift on Rp 50B
    for (let i = 0; i < 15; i++) {
      const priceOffset = 0.72 + rng() * 0.16; // safely below market so orders rest
      const price = Math.floor((last * priceOffset) / 1000) * 1000 + (i % 7) * 1000;
      // Fractional amounts like 0.73129 BTC (~1B+ IDR each) to exercise IEEE-754 rounding
      const amount = Number((0.4 + rng() * 1.1).toFixed(5));
      const { order } = engine.placeOrder({
        userId: userA,
        pair: 'btc_idr',
        side: 'buy',
        type: 'limit',
        price,
        amount,
      });
      placedIds.push({ userId: userA, id: order.id });
    }

    // Place 3 resting sells for userB and partially cross one of userA's highest buys
    const sortedBuys = db
      .prepare(`SELECT id, price, amount FROM orders WHERE user_id = ? AND status = 'open' ORDER BY price DESC`)
      .all(userA) as { id: string; price: number; amount: number }[];
    if (sortedBuys.length > 0 && run % 3 === 0) {
      const topBuy = sortedBuys[0];
      const partialAmt = Math.max(0.0001, Number((topBuy.amount * 0.37).toFixed(5)));
      const res = engine.placeOrder({
        userId: userB,
        pair: 'btc_idr',
        side: 'sell',
        type: 'limit',
        price: topBuy.price,
        amount: partialAmt,
      });
      if (res.order.status === 'open' || res.order.status === 'partial') {
        placedIds.push({ userId: userB, id: res.order.id });
      }
    }

    // Shuffle and cancel all remaining open/partial orders in random order
    for (let i = placedIds.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [placedIds[i], placedIds[j]] = [placedIds[j], placedIds[i]];
    }

    for (const item of placedIds) {
      const row = db.prepare(`SELECT status FROM orders WHERE id = ?`).get(item.id) as { status: string } | undefined;
      if (row && (row.status === 'open' || row.status === 'partial')) {
        assert.doesNotThrow(
          () => engine.cancelOrder(item.userId, item.id),
          `Run ${run}: cancelOrder must never throw on float drift`
        );
      }
    }

    // Invariant: with 0 open orders, locked === 0 for both users
    const openCount = (db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE status IN ('open','partial')`).get() as { c: number }).c;
    assert.equal(openCount, 0);

    for (const uid of [userA, userB]) {
      const idr = db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(uid) as {
        available: number;
        locked: number;
      };
      const btc = db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'BTC'`).get(uid) as {
        available: number;
        locked: number;
      };
      assert.equal(idr.locked, 0, `Run ${run}: ${uid} IDR locked must be 0, got ${idr.locked}`);
      assert.equal(btc.locked, 0, `Run ${run}: ${uid} BTC locked must be 0, got ${btc.locked}`);
      assert.ok(idr.available >= 0 && btc.available >= 0);
    }

    // When no trade occurred (run % 3 !== 0), total IDR for userA must be conserved within Rp 1
    if (run % 3 !== 0) {
      const idrA = db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(userA) as {
        available: number;
        locked: number;
      };
      assert.ok(
        Math.abs(idrA.available + idrA.locked - startIdrA) < 1e-2,
        `Run ${run}: available+locked drifted: ${idrA.available + idrA.locked} vs ${startIdrA}`
      );
    }
    db.close();
  }

  // Part 2: Exact existing stuck row from review report (locked=1137259547.139999, unlock=1137259547.14) must be cancellable
  const db2 = initDatabase(':memory:');
  const engine2 = new MatchingEngine(db2);
  const uid = 'usr_demo_operator';
  db2.prepare(`UPDATE wallets SET available = 1000, locked = 1137259547.139999 WHERE user_id = ? AND asset = 'IDR'`).run(uid);
  db2.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, locked_remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_stuck_drift', ?, 'btc_idr', 'buy', 'limit', 1137259547.14, NULL, 1, 1, 0, 1, 1137259547.14, 0, 0, 'open', ?, ?)`
  ).run(uid, Date.now(), Date.now());

  const cancelled = engine2.cancelOrder(uid, 'ord_stuck_drift');
  assert.equal(cancelled.status, 'cancelled');
  const wAfter = db2.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(uid) as {
    available: number;
    locked: number;
  };
  assert.equal(wAfter.locked, 0);
  assert.ok(Math.abs(wAfter.available - (1000 + 1137259547.139999)) < 1e-4, 'Must conserve available + locked when clamping');
  db2.close();
});

test('R2-1b: corrupted order invariant violation is isolated per order and never aborts ticker batches or crashes simulation ticks', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const badUser = createSecondUser(db, 'bad@test.local', 'bad_user');
  const goodUser = 'usr_demo_operator';

  engine.applyLiveTickerBatch([makeTicker('BTC', 60000), makeTicker('ETH', 1700)], 18000);
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 0, 0)`).run(badUser);
  db.prepare(`UPDATE wallets SET available = 5000000000, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(goodUser);

  // Inject a severely corrupted order (locked_remaining = 5B, actual wallet locked = 0) on btc_idr
  db.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, locked_remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_corrupt', ?, 'btc_idr', 'buy', 'limit', 1050000000, NULL, 1, 0.01, 0, 0.01, 5000000000, 0, 0, 'open', ?, ?)`
  ).run(badUser, Date.now(), Date.now());

  // Also place a valid resting buy for goodUser on btc_idr
  const goodOrd = engine.placeOrder({
    userId: goodUser,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: 1_050_000_000,
    amount: 0.01,
  }).order;

  let summariesCount = 0;
  engine.on('summaries', () => {
    summariesCount++;
  });

  // 3 batches drop BTC across both orders AND move ETH from $1,700 -> $2,500
  assert.doesNotThrow(() => {
    engine.applyLiveTickerBatch([makeTicker('BTC', 57000), makeTicker('ETH', 2000)], 18000);
    engine.applyLiveTickerBatch([makeTicker('BTC', 56500), makeTicker('ETH', 2300)], 18000);
    engine.applyLiveTickerBatch([makeTicker('BTC', 56000), makeTicker('ETH', 2500)], 18000);
  });

  assert.equal(summariesCount, 3, 'All 3 ticker batches must emit summaries despite corrupted order on btc_idr');
  assert.equal(engine.getTicker('eth_idr')!.last, 2500 * 18000, 'eth_idr must update to $2,500 * 18,000');

  const goodRow = db.prepare(`SELECT status FROM orders WHERE id = ?`).get(goodOrd.id) as { status: string };
  assert.equal(goodRow.status, 'filled', 'Valid user order on same pair must still fill');

  // Simulation tick with corrupted order present must also NOT throw
  const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
  pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
  assert.doesNotThrow(() => {
    for (let i = 0; i < 5; i++) engine.runSimulationTick();
  });

  db.close();
});

test('R2-2: all six Binance intervals (1m, 5m, 15m, 1h, 4h, 1d) stay current over 500+ minutes and multi-day spans without freezing', async () => {
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  let simNow = Date.UTC(2026, 11, 1, 0, 0, 0); // 2026-12-01T00:00:00Z
  Date.now = () => simNow;

  const intervalSecMap: Record<CandleInterval, number> = {
    '1m': 60,
    '5m': 300,
    '15m': 900,
    '1h': 3600,
    '4h': 14400,
    '1d': 86400,
  };

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('frankfurter')) {
      return new Response(JSON.stringify({ date: '2026-12-01', rates: { IDR: 18000 } }), { status: 200 });
    }
    if (url.includes('/api/v3/klines')) {
      const u = new URL(url);
      const iv = (u.searchParams.get('interval') ?? '15m') as CandleInterval;
      const limit = Number(u.searchParams.get('limit') ?? 180);
      const stepMs = intervalSecMap[iv] * 1000;
      const latestBucketMs = Math.floor(simNow / stepMs) * stepMs;
      const rows = Array.from({ length: limit }, (_, i) => {
        const openTime = latestBucketMs - (limit - 1 - i) * stepMs;
        const px = 60000 + (openTime / 60_000) * 0.1;
        return [
          openTime,
          String(px),
          String(px + 25),
          String(px - 25),
          String(px + 10),
          '12.5',
          openTime + stepMs - 1,
        ];
      });
      return new Response(JSON.stringify(rows), { status: 200 });
    }
    if (url.includes('/api/v3/depth')) {
      return new Response(
        JSON.stringify({ bids: [['59990', '2']], asks: [['60010', '2']] }),
        { status: 200 }
      );
    }
    if (url.includes('/api/v3/trades')) {
      return new Response(
        JSON.stringify([{ id: Math.floor(simNow / 1000), price: '60000', qty: '0.1', time: simNow, isBuyerMaker: false }]),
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
    engine.applyLiveTickerBatch([makeTicker('BTC', 60000)], 18000);
    engine.trackActivePair('btc_idr');

    // Load all 6 intervals initially
    const allIntervals: CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];
    for (const iv of allIntervals) {
      const res = await engine.ensureLiveCandlesWithSource('btc_idr', iv, 120);
      assert.equal(res.dataSource, 'binance');
    }

    const emittedMultiBars: Record<string, number> = {};
    engine.on('candle', (payload: { pairId: string; newBars?: Partial<Record<CandleInterval, unknown[]>> }) => {
      if (payload.pairId === 'btc_idr' && payload.newBars) {
        for (const [iv, bars] of Object.entries(payload.newBars)) {
          if (Array.isArray(bars) && bars.length > 1) {
            emittedMultiBars[iv] = Math.max(emittedMultiBars[iv] ?? 0, bars.length);
          }
        }
      }
    });

    // Advance 500 minutes in 20-minute steps (creating multi-bar jumps on 1m, 5m, 15m and crossing 1h & 4h boundaries)
    const refreshFn = (engine as unknown as { refreshActivePairCandles?: () => Promise<void> }).refreshActivePairCandles;
    assert.equal(typeof refreshFn, 'function', 'MatchingEngine must expose refreshActivePairCandles');

    for (let minute = 20; minute <= 500; minute += 20) {
      simNow += 20 * 60_000;
      engine.applyLiveTickerBatch([makeTicker('BTC', 60000 + minute)], 18000);
      await refreshFn!.call(engine);
    }

    // Check all 5 intraday intervals are current (0 bars behind!) after 500 minutes
    for (const iv of ['1m', '5m', '15m', '1h', '4h'] as CandleInterval[]) {
      const candles = engine.getCandles('btc_idr', iv, 120);
      const lastTime = candles[candles.length - 1].time;
      const expectedBucket = Math.floor(Math.floor(simNow / 1000) / intervalSecMap[iv]) * intervalSecMap[iv];
      assert.equal(
        lastTime,
        expectedBucket,
        `Interval ${iv} froze after 500m: lastTime=${lastTime}, expected=${expectedBucket}`
      );
      assert.equal(engine.getCandleSources('btc_idr')[iv], 'binance');
    }
    assert.ok(
      (emittedMultiBars['5m'] ?? 0) >= 2,
      `Expected multiple missed 5m bars pushed on 20m jump, got ${JSON.stringify(emittedMultiBars)}`
    );

    // Advance across a day boundary (+24 hours) and verify 1d also refreshes!
    simNow += 24 * 3600_000;
    await feed.syncFxRate(); // keep FX fresh across day jump
    engine.applyLiveTickerBatch([makeTicker('BTC', 61000)], 18000);
    await refreshFn!.call(engine);
    const daily = engine.getCandles('btc_idr', '1d', 120);
    const expectedDayBucket = Math.floor(Math.floor(simNow / 1000) / 86400) * 86400;
    assert.equal(daily[daily.length - 1].time, expectedDayBucket, '1d interval must update across day boundary');

    db.close();
  } finally {
    Date.now = origDateNow;
    globalThis.fetch = origFetch;
  }
});

test('R2-3: immediate order submit echoes clientOrderId on requester WS user_event while resting maker fills omit it', async () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const { optionalAuth, requireAuth } = createAuthMiddleware(db);

  const app = express();
  app.use(express.json());
  app.use(optionalAuth);
  let wsHub: WebSocketHub | null = null;
  app.use('/api', createAuthRouter(db, requireAuth, (t) => wsHub?.revokeSessionToken(t)));
  app.use('/api', createTradingRouter(db, engine, requireAuth));
  app.use('/api', createPublicRouter(engine));
  const server = http.createServer(app);
  wsHub = attachWebSocketServer(server, engine, db);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const userA = 'usr_demo_operator';
    const userB = createSecondUser(db, 'taker_r23@test.local', 'taker_r23');
    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 500000000, 0)`).run(userB);
    const tokenA = createSessionToken(db, userA);
    const tokenB = createSessionToken(db, userB);

    const wsA = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const wsEvents: { kind: string; clientOrderId?: string; order?: { id: string } }[] = [];

    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS auth timeout')), 3000);
      wsA.on('open', () => wsA.send(JSON.stringify({ action: 'auth', token: tokenA })));
      wsA.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; authenticated?: boolean; data?: { kind: string; clientOrderId?: string; order?: { id: string } } };
        if (msg.type === 'auth_ack' && msg.authenticated) {
          clearTimeout(to);
          resolve();
        } else if (msg.type === 'user_event' && msg.data) {
          wsEvents.push(msg.data);
        }
      });
      wsA.on('error', reject);
    });

    // 1. User A submits a market buy with clientOrderId -> WS user_event MUST echo clientOrderId
    const clientOrderId = 'cid_market_001';
    const mktRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        pair: 'btc_idr',
        side: 'buy',
        type: 'market',
        quoteAmount: 1_000_000,
        clientOrderId,
      }),
    });
    assert.equal(mktRes.status, 201);
    const mktJson = (await mktRes.json()) as { order: { id: string } };
    await new Promise((r) => setTimeout(r, 100));

    const mktEv = wsEvents.find((e) => e.order?.id === mktJson.order.id && e.kind === 'order_filled');
    assert.ok(mktEv, 'Expected WS order_filled event for market buy');
    assert.equal(mktEv!.clientOrderId, clientOrderId, 'Immediate requester WS user_event must echo clientOrderId');

    // 2. User A places a resting limit sell with a clientOrderId, then User B fills it -> User A's resting fill event must NOT have clientOrderId
    wsEvents.length = 0;
    const book = engine.getOrderBook('btc_idr', 5)!;
    const pairsMap = (engine as unknown as { pairs: Map<string, { mmBids: { price: number; amount: number }[]; mmAsks: { price: number; amount: number }[] }> }).pairs;
    const restPrice = Math.floor((book.bids[0].price + 50_000) / 1000) * 1000;
    pairsMap.get('btc_idr')!.mmAsks = [{ price: restPrice + 100_000, amount: 5 }];

    const restRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        pair: 'btc_idr',
        side: 'sell',
        type: 'limit',
        price: restPrice,
        amount: 0.001,
        clientOrderId: 'cid_resting_002',
      }),
    });
    assert.equal(restRes.status, 201);
    const restJson = (await restRes.json()) as { order: { id: string } };

    // User B fills User A's resting sell
    const crossRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({
        pair: 'btc_idr',
        side: 'buy',
        type: 'limit',
        price: restPrice,
        amount: 0.001,
        clientOrderId: 'cid_userb_taker',
      }),
    });
    assert.equal(crossRes.status, 201);
    await new Promise((r) => setTimeout(r, 100));

    const restingFillEv = wsEvents.find((e) => e.order?.id === restJson.order.id && e.kind === 'order_filled');
    assert.ok(restingFillEv, 'Maker User A must still receive WS order_filled when User B fills resting order');
    assert.equal(
      restingFillEv!.clientOrderId,
      undefined,
      'Resting maker fill event must NOT echo clientOrderId so maker receives notification'
    );

    wsA.close();
  } finally {
    closeServer(server, wsHub);
    db.close();
  }
});

test('R2-4: live-mapped pairs before first sync and IDR pairs on FX-only failure report unavailable with empty market data and excluded wallet valuation', async () => {
  const origFetch = globalThis.fetch;
  const now = Date.now();

  // Case A: Boot with feed enabled and unreachable (zero syncs)
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);
  const { optionalAuth, requireAuth } = createAuthMiddleware(db);
  const app = express();
  app.use(express.json());
  app.use(optionalAuth);
  app.use('/api', createWalletRouter(db, engine, requireAuth));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const btcBoot = engine.getTicker('btc_idr')!;
    assert.equal(btcBoot.dataSource, 'unavailable', 'Unsynced live-mapped pair must report unavailable, not stale');
    assert.equal(btcBoot.last, 0, 'Unsynced live-mapped pair must not expose hardcoded seed price');
    assert.equal(btcBoot.changePercent24h, 0);
    const bootBook = engine.getOrderBook('btc_idr', 10)!;
    assert.equal(bootBook.bids.length, 0, 'Unsynced live-mapped pair must not expose fake seed bids');
    assert.equal(bootBook.asks.length, 0, 'Unsynced live-mapped pair must not expose fake seed asks');
    assert.equal(engine.getRecentTrades('btc_idr', 20).length, 0, 'Unsynced live-mapped pair must not expose random seed trades');
    assert.equal(engine.getCandles('btc_idr', '15m', 20).length, 0, 'Unsynced live-mapped pair must not expose random seed candles');
    assert.equal(engine.getCandleSources('btc_idr')['15m'], 'unavailable');

    // Wallet must exclude unavailable crypto assets from totalIdr and not use hardcoded BTC price
    const tok = createSessionToken(db, 'usr_demo_operator');
    const walletRes = (await (await fetch(`${base}/api/wallets`, { headers: { Authorization: `Bearer ${tok}` } })).json()) as {
      summary: { totalIdr: number; totalBtc: number | null; availableIdr: number; hasUnavailablePrices?: boolean };
      assets: { asset: string; priceIdr: number | null; valueIdr: number | null; priceUnavailable?: boolean }[];
    };
    const btcAsset = walletRes.assets.find((a) => a.asset === 'BTC')!;
    assert.equal(btcAsset.priceUnavailable, true, 'BTC asset must report priceUnavailable before first sync');
    assert.equal(walletRes.summary.totalBtc, null, 'totalBtc must be null when BTC price is unavailable');
    assert.equal(walletRes.summary.hasUnavailablePrices, true);
    // Starter IDR is 250,000,000; only IDR (+ any natively simulated pairs if non-zero) should be summed, never seed BTC (~70M+)
    assert.equal(walletRes.summary.totalIdr, walletRes.summary.availableIdr, 'Wallet totalIdr must exclude unavailable crypto valuations');

    // Case B: FX fails from boot while Binance succeeds
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('frankfurter')) return new Response('down', { status: 503 });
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
              count: 10000,
            },
          ]),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await feed.syncFxRate();
    const tickers = await feed.syncAllTickers();
    engine.applyLiveTickerBatch(tickers, feed.getUsdIdrRate());

    assert.equal(engine.getTicker('btc_usdt')!.dataSource, 'binance');
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'unavailable', 'IDR pair must remain unavailable on FX-only boot failure');
    assert.equal(engine.getTicker('btc_idr')!.last, 0);
    assert.equal(engine.getTicker('usdt_idr')!.dataSource, 'unavailable');
    assert.equal(engine.getTicker('usdt_idr')!.last, 0);

    // Case C: Real sync succeeds, then later outage holds last real price as 'stale'
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('frankfurter')) {
        return new Response(JSON.stringify({ date: '2026-12-01', rates: { IDR: 18000 } }), { status: 200 });
      }
      return origFetch(input);
    }) as typeof fetch;

    await feed.syncFxRate();
    engine.applyLiveTickerBatch(tickers, feed.getUsdIdrRate());
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'binance');
    assert.equal(engine.getTicker('btc_idr')!.last, 60000 * 18000);

    // Outage after real sync -> holds real price and reports 'stale'
    const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
    pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
    engine.runSimulationTick();
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'stale');
    assert.equal(engine.getTicker('btc_idr')!.last, 60000 * 18000);
  } finally {
    globalThis.fetch = origFetch;
    closeServer(server);
    db.close();
  }
});

test('R2-7b: hasLiveFx expires after maximum age since last successful FX fetch and drops feed mode out of live', async () => {
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  let simNow = Date.UTC(2026, 11, 1, 10, 0, 0);
  Date.now = () => simNow;

  let fxAvailable = true;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('frankfurter')) {
      if (!fxAvailable) return new Response('down', { status: 503 });
      return new Response(JSON.stringify({ date: '2026-12-01', rates: { IDR: 18200 } }), { status: 200 });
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
            closeTime: simNow - 1000,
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
    let tickers = await feed.syncAllTickers();
    engine.applyLiveTickerBatch(tickers, feed.getUsdIdrRate());
    assert.equal(feed.hasLiveFx(), true);
    assert.equal(feed.getStatus().mode, 'live');
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'binance');

    // FX fails and 25 hours pass while Binance tickers keep succeeding
    fxAvailable = false;
    simNow += 25 * 60 * 60 * 1000;
    await feed.syncFxRate();
    tickers = await feed.syncAllTickers();
    engine.applyLiveTickerBatch(tickers, feed.getUsdIdrRate());

    assert.equal(feed.hasLiveFx(), false, 'hasLiveFx() must expire after >24h without successful FX sync');
    assert.notEqual(feed.getStatus().mode, 'live', 'Feed mode must not stay live when FX has expired');
    assert.notEqual(feed.getStatus().fxStatus, 'live', 'fxStatus must not stay live after FX expiry');
    assert.notEqual(engine.getTicker('btc_idr')!.dataSource, 'binance', 'IDR pair must not stay binance when FX expired');
    assert.equal(engine.getTicker('btc_usdt')!.dataSource, 'binance', 'USDT pair remains binance');

    db.close();
  } finally {
    Date.now = origDateNow;
    globalThis.fetch = origFetch;
  }
});
