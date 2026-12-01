import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { LiveMarketFeed } from '../engine/marketFeed.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import {
  applyTaggedLiveCandle,
  isAlignedToInterval,
  reconcileCandleHistory,
  TaggedCandleSet,
} from '../../../client/src/lib/candleSeries.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { buildDefaultAllowedOrigins, createCorsMiddleware } from '../middleware/cors.js';
import { createAuthRouter } from '../routes/auth.js';
import { createPublicRouter } from '../routes/public.js';
import { createTradingRouter } from '../routes/trading.js';
import { createWalletRouter } from '../routes/wallet.js';
import { attachWebSocketServer, WebSocketHub } from '../ws.js';

function createTestApp() {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const { optionalAuth, requireAuth } = createAuthMiddleware(db);

  const app = express();
  app.use(express.json());
  app.use(optionalAuth);

  let wsHub: WebSocketHub | null = null;
  app.use('/api', createAuthRouter(db, requireAuth, (t) => wsHub?.revokeSessionToken(t)));
  app.use('/api', createTradingRouter(db, engine, requireAuth));
  app.use('/api', createWalletRouter(db, engine, requireAuth));
  app.use('/api', createPublicRouter(engine));

  const server = http.createServer(app);
  wsHub = attachWebSocketServer(server, engine, db);

  return { db, engine, server, wsHub };
}

async function listen(server: http.Server): Promise<{ base: string; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { base: `http://127.0.0.1:${port}`, port };
}

test('B1: staking lock period is enforced early, flexible redeems immediately, locked redeems after unlocks_at', async () => {
  const { db, server } = createTestApp();
  const { base } = await listen(server);
  try {
    const { token } = await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json();
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 1. Stake locked 60-day BTC position -> early redeem must fail with HTTP 400 + unlock date
    const lockedStake = await (
      await fetch(`${base}/api/earn/stake`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ productId: 'earn-btc-60', amount: 0.001 }),
      })
    ).json();
    assert.equal(lockedStake.position.status, 'active');

    const earlyRes = await fetch(`${base}/api/earn/redeem/${lockedStake.position.id}`, {
      method: 'POST',
      headers,
    });
    assert.equal(earlyRes.status, 400);
    const earlyBody = (await earlyRes.json()) as { error: string };
    assert.match(earlyBody.error, /locked until/i);

    // 2. Flexible USDT position -> redeems immediately with HTTP 200
    const flexStake = await (
      await fetch(`${base}/api/earn/stake`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ productId: 'earn-usdt-flex', amount: 50 }),
      })
    ).json();
    const flexRes = await fetch(`${base}/api/earn/redeem/${flexStake.position.id}`, {
      method: 'POST',
      headers,
    });
    assert.equal(flexRes.status, 200);

    // 3. Fast-forward unlocks_at into the past -> locked BTC position now redeems with HTTP 200
    db.prepare(`UPDATE staking_positions SET unlocks_at = ? WHERE id = ?`).run(
      Date.now() - 1000,
      lockedStake.position.id
    );
    const unlockedRes = await fetch(`${base}/api/earn/redeem/${lockedStake.position.id}`, {
      method: 'POST',
      headers,
    });
    assert.equal(unlockedRes.status, 200);
  } finally {
    server.close();
  }
});

test('B2: oversized market sell and buy reject with Insufficient liquidity and leave all state unchanged', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';

  // Give huge test balances
  db.prepare(`UPDATE wallets SET available = 10000 WHERE user_id = ? AND asset = 'BTC'`).run(userId);
  db.prepare(`UPDATE wallets SET available = 1e14 WHERE user_id = ? AND asset = 'IDR'`).run(userId);

  const snapBook = () => {
    const b = engine.getOrderBook('btc_idr', 20)!;
    return JSON.stringify({ bids: b.bids, asks: b.asks, spread: b.spread });
  };
  const bookBefore = snapBook();
  const btcBefore = (db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'BTC'`).get(userId) as { available: number }).available;
  const idrBefore = (db.prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(userId) as { available: number }).available;
  const ordersBefore = (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c;
  const tradesBefore = (db.prepare(`SELECT COUNT(*) AS c FROM trades`).get() as { c: number }).c;

  let eventsFired = 0;
  engine.on('user_event', () => {
    eventsFired++;
  });

  // 1. Market sell 5000 BTC -> rejected
  assert.throws(
    () => engine.placeOrder({ userId, pair: 'btc_idr', side: 'sell', type: 'market', amount: 5000 }),
    /Insufficient liquidity/i
  );

  // 2. Market buy 1e13 IDR -> rejected
  assert.throws(
    () => engine.placeOrder({ userId, pair: 'btc_idr', side: 'buy', type: 'market', quoteAmount: 1e13 }),
    /Insufficient liquidity/i
  );

  // 3. Market sell below minQuoteOrder -> rejected
  // Use a cheap pair where minBaseOrder * price < minQuoteOrder, or tiny BTC sell below minQuoteOrder
  assert.throws(
    () => engine.placeOrder({ userId, pair: 'doge_idr', side: 'sell', type: 'market', amount: 1 }),
    /Minimum market sell/i
  );

  // Assert zero state mutation and zero events fired
  assert.equal(snapBook(), bookBefore);
  assert.equal((db.prepare(`SELECT available FROM wallets WHERE user_id = ? AND asset = 'BTC'`).get(userId) as { available: number }).available, btcBefore);
  assert.equal((db.prepare(`SELECT available FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(userId) as { available: number }).available, idrBefore);
  assert.equal((db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c, ordersBefore);
  assert.equal((db.prepare(`SELECT COUNT(*) AS c FROM trades`).get() as { c: number }).c, tradesBefore);
  assert.equal(eventsFired, 0);
});

test('B4 & B9: live ticker batch does not interpolate sparklines or inject random candle volume', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);

  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 58500,
        bidUsd: 59990,
        askUsd: 60010,
        volBase: 1000,
        volQuoteUsd: 60_000_000,
      },
    ],
    18000
  );

  const btc = engine.getTicker('btc_idr')!;
  const usdt = engine.getTicker('usdt_idr')!;
  const ten = engine.getTicker('ten_idr')!;

  assert.equal(btc.dataSource, 'binance');
  assert.equal(usdt.dataSource, 'fx_derived');
  assert.equal(ten.dataSource, 'simulated');
  assert.equal(btc.sparkline.length, 0, 'Must not fabricate interpolated sparkline points');
  assert.equal(usdt.sparkline.length, 0, 'Must not fabricate flat sparkline points');

  const beforeCandles = engine.getCandles('btc_idr', '1m', 5);
  const volBefore = beforeCandles[beforeCandles.length - 1].volume;

  // Price ticks AND rolling 24h volBase increases (1000 -> 1750) -> candle volume must STILL stay unchanged (add 0)
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60100,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 58500,
        bidUsd: 60090,
        askUsd: 60110,
        volBase: 1750,
        volQuoteUsd: 105_175_000,
      },
    ],
    18000
  );

  const afterCandles = engine.getCandles('btc_idr', '1m', 5);
  assert.equal(afterCandles[afterCandles.length - 1].volume, volBefore);
});

test('B5: Stop-Limit rejects already-triggered buy (<= last) and sell (>= last) prices', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';
  const last = engine.getTicker('eth_idr')!.last;

  // Buy stop at 50% below market -> rejected
  assert.throws(
    () =>
      engine.placeOrder({
        userId,
        pair: 'eth_idr',
        side: 'buy',
        type: 'stop_limit',
        stopPrice: Math.floor((last * 0.5) / 1000) * 1000,
        price: Math.floor((last * 0.51) / 1000) * 1000,
        amount: 0.05,
      }),
    /above current price/i
  );

  // Sell stop at 110% above market -> rejected
  assert.throws(
    () =>
      engine.placeOrder({
        userId,
        pair: 'eth_idr',
        side: 'sell',
        type: 'stop_limit',
        stopPrice: Math.floor((last * 1.1) / 1000) * 1000,
        price: Math.floor((last * 1.09) / 1000) * 1000,
        amount: 0.05,
      }),
    /below current price/i
  );

  // Valid Buy stop above market -> accepted
  const buyStop = engine.placeOrder({
    userId,
    pair: 'eth_idr',
    side: 'buy',
    type: 'stop_limit',
    stopPrice: Math.ceil((last * 1.05) / 1000) * 1000,
    price: Math.ceil((last * 1.06) / 1000) * 1000,
    amount: 0.05,
  });
  assert.equal(buyStop.order.status, 'open');
  assert.equal(buyStop.order.stopTriggered, 0);
});

test('B7: resting Limit order only fills up to crossing book depth and remains partial', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';

  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 60000,
        highUsd: 60000,
        lowUsd: 60000,
        bidUsd: 59990,
        askUsd: 60010,
        volBase: 100,
        volQuoteUsd: 6_000_000,
      },
    ],
    18000
  );

  // Give huge virtual IDR balance and place huge resting 10,000 BTC buy below market
  db.prepare(`UPDATE wallets SET available = 2e13 WHERE user_id = ? AND asset = 'IDR'`).run(userId);
  const limitPrice = 1_050_000_000;
  const { order } = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: limitPrice,
    amount: 10000,
  });
  assert.equal(order.status, 'open');

  // Drop price below limit -> must fill only available crossing asks, NOT all 10,000 BTC
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 58000,
        openUsd: 60000,
        highUsd: 60000,
        lowUsd: 58000,
        bidUsd: 57990,
        askUsd: 58010,
        volBase: 105,
        volQuoteUsd: 6_290_000,
      },
    ],
    18000
  );

  const updated = db.prepare(`SELECT status, filled, remaining FROM orders WHERE id = ?`).get(order.id) as {
    status: string;
    filled: number;
    remaining: number;
  };
  assert.equal(updated.status, 'partial');
  assert.ok(updated.filled > 0 && updated.filled < 1000, `Expected partial fill < 1000 BTC, got ${updated.filled}`);
  assert.ok(Math.abs(updated.filled + updated.remaining - 10000) < 1e-4);

  // Cancel remaining partial order -> locked IDR must drop back to 0
  engine.cancelOrder(userId, order.id);
  const walletAfter = db.prepare(`SELECT locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`).get(userId) as {
    locked: number;
  };
  assert.ok(walletAfter.locked < 1, `Expected ~0 locked IDR after cancel, got ${walletAfter.locked}`);
});

test('B8: WebSocket is de-authenticated immediately on HTTP logout and receives no subsequent user_events', async () => {
  const { server } = createTestApp();
  const { base, port } = await listen(server);
  try {
    // Login #1 and authenticate WS #1
    const login1 = await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const receivedUserEventsAfterLogout: unknown[] = [];
    let authRevokedReceived = false;

    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('WS auth timeout')), 4000);
      ws.on('open', () => {
        ws.send(JSON.stringify({ action: 'auth', token: login1.token }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; authenticated?: boolean };
        if (msg.type === 'auth_ack' && msg.authenticated === true) {
          clearTimeout(to);
          resolve();
        }
      });
      ws.on('error', reject);
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; authenticated?: boolean };
      if (msg.type === 'auth_ack' && msg.authenticated === false) {
        authRevokedReceived = true;
      }
      if (msg.type === 'user_event') {
        receivedUserEventsAfterLogout.push(msg);
      }
    });

    // Logout session #1 over HTTP
    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${login1.token}` },
    });
    assert.equal(logoutRes.status, 200);

    // Login #2 separately as same user and place a market buy that emits user_event
    const login2 = await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json();
    const orderRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login2.token}` },
      body: JSON.stringify({ pair: 'btc_idr', side: 'buy', type: 'market', quoteAmount: 1000000 }),
    });
    assert.equal(orderRes.status, 201);

    await new Promise((r) => setTimeout(r, 150));
    ws.close();

    assert.equal(authRevokedReceived, true, 'Old socket must receive auth_ack: false on logout');
    assert.equal(receivedUserEventsAfterLogout.length, 0, 'Old logged-out socket must NOT receive user_event');
  } finally {
    server.close();
  }
});

test('A1/A3/A4/A5/A6/C1: health demo mode, safe deposit/cap, invalid withdraw network 400, KYC rejects NIK, API keys 501', async () => {
  const { server } = createTestApp();
  const { base } = await listen(server);
  try {
    // A1.6: /api/health reports mode: demo
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.mode, 'demo');

    const { token } = await (await fetch(`${base}/api/auth/demo`, { method: 'POST' })).json();
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // A3 & A4: normal deposit records safe destination & status simulated; 1,000,000 BTC rejected
    const depOk = await fetch(`${base}/api/wallets/deposit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ asset: 'IDR', amount: 5000000, channel: 'DEMO_BANK_A' }),
    });
    assert.equal(depOk.status, 201);
    const depBody = await depOk.json();
    assert.equal(depBody.transaction.destination, 'DEMO-NO-REAL-DESTINATION');
    assert.equal(depBody.transaction.status, 'simulated');

    const depHuge = await fetch(`${base}/api/wallets/deposit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ asset: 'BTC', amount: 1_000_000, channel: 'BTC' }),
    });
    assert.equal(depHuge.status, 400);

    // C1: invalid withdrawal network returns HTTP 400 (never silently falls back to BTC)
    const badNet = await fetch(`${base}/api/wallets/withdraw`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ asset: 'BTC', amount: 0.001, channel: 'FAKE_NET', destination: 'DEMO-NO-REAL-DESTINATION' }),
    });
    assert.equal(badNet.status, 400);

    // A5: KYC rejects NIK, accepts empty simulated trigger
    const kycNik = await fetch(`${base}/api/auth/kyc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ nik: '3171234567890001' }),
    });
    assert.equal(kycNik.status, 400);

    const kycSim = await fetch(`${base}/api/auth/kyc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(kycSim.status, 200);

    // A6: API keys disabled with 501
    const keyPost = await fetch(`${base}/api/keys`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ label: 'test' }),
    });
    assert.equal(keyPost.status, 501);
  } finally {
    server.close();
  }
});

test('C3: auth login rate limiter returns HTTP 429 after excessive attempts', async () => {
  const { server } = createTestApp();
  const { base } = await listen(server);
  try {
    let lastStatus = 0;
    for (let i = 0; i < 22; i++) {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@test.local', password: 'wrongpassword' }),
      });
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
  } finally {
    server.close();
  }
});

test('B3: applyLiveTrades + knownIds dedup emits zero duplicate trade IDs across overlapping batches', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const now = Date.now();

  const makeTrade = (id: string, offsetMs: number) => ({
    id,
    pairId: 'btc_idr',
    price: 1_100_000_000,
    amount: 0.01,
    quoteVolume: 11_000_000,
    side: 'buy' as const,
    buyerOrderId: null,
    sellerOrderId: null,
    buyerUserId: null,
    sellerUserId: null,
    fee: 0,
    createdAt: now - offsetMs,
  });

  const batch1 = [makeTrade('t1', 3000), makeTrade('t2', 2000), makeTrade('t3', 1000)];
  engine.applyLiveTrades('btc_idr', batch1);

  const knownBefore = new Set(engine.getRecentTrades('btc_idr', 80).map((t) => t.id));
  const batch2 = [makeTrade('t2', 2000), makeTrade('t3', 1000), makeTrade('t4', 500)];
  engine.applyLiveTrades('btc_idr', batch2);
  const fresh = batch2.filter((t) => !knownBefore.has(t.id));

  assert.deepEqual(
    fresh.map((t) => t.id),
    ['t4'],
    'Only genuinely unseen trade IDs should be emitted'
  );

  const stored = engine.getRecentTrades('btc_idr', 80);
  const uniqueIds = new Set(stored.map((t) => t.id));
  assert.equal(stored.length, uniqueIds.size, 'Stored recent trades must have no duplicate IDs');
});

test('Re-review #1: resting buy and sell limit orders execute at ord.price while preserving liquidity cap and partial fills', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';

  // Anchor BTC at $60,000 * Rp 18,000 = Rp 1,080,000,000
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 60000,
        highUsd: 60000,
        lowUsd: 60000,
        bidUsd: 59990,
        askUsd: 60010,
        volBase: 100,
        volQuoteUsd: 6_000_000,
      },
    ],
    18000
  );

  db.prepare(`UPDATE wallets SET available = 2e13 WHERE user_id = ? AND asset = 'IDR'`).run(userId);
  db.prepare(`UPDATE wallets SET available = 20000 WHERE user_id = ? AND asset = 'BTC'`).run(userId);

  // 1. Exact repro: resting BUY at 1,050,000,000, then BTC drops to $55,000 at FX 18,000 (990,000,000)
  const buyLimitPrice = 1_050_000_000;
  const buyOrd = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: buyLimitPrice,
    amount: 5000,
  }).order;
  assert.equal(buyOrd.status, 'open');

  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 55000,
        openUsd: 60000,
        highUsd: 60000,
        lowUsd: 55000,
        bidUsd: 54990,
        askUsd: 55010,
        volBase: 120,
        volQuoteUsd: 6_600_000,
      },
    ],
    18000
  );

  const buyRow = db.prepare(`SELECT status, filled, remaining, quote_spent FROM orders WHERE id = ?`).get(buyOrd.id) as {
    status: string;
    filled: number;
    remaining: number;
    quote_spent: number;
  };
  assert.equal(buyRow.status, 'partial', 'Huge resting buy must still be capped by crossing liquidity');
  assert.ok(buyRow.filled > 0 && buyRow.filled < 5000);
  const buyAvgPrice = buyRow.quote_spent / buyRow.filled;
  assert.ok(Math.abs(buyAvgPrice - buyLimitPrice) < 1, `Buy avg fill must equal ord.price (${buyLimitPrice}), got ${buyAvgPrice}`);

  const buyTrades = db.prepare(`SELECT price FROM trades WHERE buyer_order_id = ?`).all(buyOrd.id) as { price: number }[];
  assert.ok(buyTrades.length > 0);
  for (const t of buyTrades) {
    assert.equal(t.price, buyLimitPrice, 'Every resting buy trade record must execute at ord.price');
  }
  engine.cancelOrder(userId, buyOrd.id);

  // 2. Resting SELL at 1,050,000,000 (above current 990,000,000), then BTC rallies to $65,000 at FX 18,000 (1,170,000,000)
  const sellLimitPrice = 1_050_000_000;
  const sellOrd = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'sell',
    type: 'limit',
    price: sellLimitPrice,
    amount: 5000,
  }).order;
  assert.equal(sellOrd.status, 'open');

  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 65000,
        openUsd: 60000,
        highUsd: 65000,
        lowUsd: 55000,
        bidUsd: 64990,
        askUsd: 65010,
        volBase: 140,
        volQuoteUsd: 9_100_000,
      },
    ],
    18000
  );

  const sellRow = db.prepare(`SELECT status, filled, remaining, quote_spent FROM orders WHERE id = ?`).get(sellOrd.id) as {
    status: string;
    filled: number;
    remaining: number;
    quote_spent: number;
  };
  assert.equal(sellRow.status, 'partial', 'Huge resting sell must still be capped by crossing liquidity');
  assert.ok(sellRow.filled > 0 && sellRow.filled < 5000);
  const sellAvgPrice = sellRow.quote_spent / sellRow.filled;
  assert.ok(Math.abs(sellAvgPrice - sellLimitPrice) < 1, `Sell avg fill must equal ord.price (${sellLimitPrice}), got ${sellAvgPrice}`);

  const sellTrades = db.prepare(`SELECT price FROM trades WHERE seller_order_id = ?`).all(sellOrd.id) as { price: number }[];
  assert.ok(sellTrades.length > 0);
  for (const t of sellTrades) {
    assert.equal(t.price, sellLimitPrice, 'Every resting sell trade record must execute at ord.price');
  }
});

test('Re-review #2: candleSources flips to simulated when fallback ticks run and emits candleSources on pair_tick', async () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const nowSec = Math.floor(Date.now() / 1000);

  // Load fresh binance candles + fresh live ticker
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 60000,
        highUsd: 60000,
        lowUsd: 60000,
        bidUsd: 59990,
        askUsd: 60010,
        volBase: 100,
        volQuoteUsd: 6_000_000,
      },
    ],
    18000
  );
  engine.applyLiveCandles('btc_idr', '15m', [
    { time: nowSec - 900, open: 1_079_000_000, high: 1_081_000_000, low: 1_078_000_000, close: 1_080_000_000, volume: 12 },
  ]);
  assert.equal(engine.getCandleSources('btc_idr')['15m'], 'binance');

  // Force stale feed (>30s old) and run a fallback simulation tick
  const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
  pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;

  let emittedCandleSource: string | undefined;
  engine.on('pair_tick', (payload: { pairId: string; candleSources?: Record<string, string> }) => {
    if (payload.pairId === 'btc_idr') {
      emittedCandleSource = payload.candleSources?.['15m'];
    }
  });

  engine.runSimulationTick();

  assert.equal(engine.getCandleSources('btc_idr')['15m'], 'simulated');
  assert.equal(emittedCandleSource, 'simulated', 'pair_tick must emit simulated candleSources for live WS UI update');
  const res = await engine.ensureLiveCandlesWithSource('btc_idr', '15m', 20);
  assert.equal(res.dataSource, 'simulated', 'ensureLiveCandlesWithSource must not claim binance after fallback ticks');
});

test('Re-review #3: CORS returns clean 403 without stack trace on disallowed origin, allows genuine same-origin and allowlist', async () => {
  const app = express();
  app.use(createCorsMiddleware(buildDefaultAllowedOrigins(4000, '127.0.0.1')));
  app.get('/api/ping', (_req, res) => res.json({ ok: true }));

  const server = http.createServer(app);
  const { base } = await listen(server);
  try {
    // 1. Disallowed origin -> HTTP 403 JSON, no ACAO header, no stack trace or file paths
    const badRes = await fetch(`${base}/api/ping`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(badRes.status, 403);
    assert.equal(badRes.headers.get('access-control-allow-origin'), null);
    const badText = await badRes.text();
    assert.ok(!badText.includes('at ') && !badText.includes('/home/') && !badText.includes('server/src'), `Leaked internals: ${badText}`);
    const badJson = JSON.parse(badText) as { error: string };
    assert.match(badJson.error, /CORS/i);

    // 2. Allowlisted Vite dev origin -> HTTP 200 + ACAO
    const goodRes = await fetch(`${base}/api/ping`, { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(goodRes.status, 200);
    assert.equal(goodRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    // 3. Genuine same-origin on configured LAN host -> allowed; mismatched LAN origin -> 403
    const lanRes = await new Promise<{ status: number; acao: string | undefined }>((resolve, reject) => {
      const url = new URL(`${base}/api/ping`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'GET',
          headers: {
            Host: '192.168.1.55:4000',
            Origin: 'http://192.168.1.55:4000',
          },
        },
        (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, acao: res.headers['access-control-allow-origin'] });
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(lanRes.status, 200);
    assert.equal(lanRes.acao, 'http://192.168.1.55:4000');

    const spoofRes = await new Promise<{ status: number; acao: string | undefined }>((resolve, reject) => {
      const url = new URL(`${base}/api/ping`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'GET',
          headers: {
            Host: '192.168.1.55:4000',
            Origin: 'http://192.168.1.99:4000',
          },
        },
        (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0, acao: res.headers['access-control-allow-origin'] });
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.acao, undefined);
  } finally {
    server.close();
  }
});

test('Fix #1 (behavioral): tagged candle merge never mixes intervals/pairs, rejects late responses, preserves live bars on same tag', () => {
  // Base aligned UTC hour: 1700017200 (divisible by 3600)
  const h0 = 1700013600;
  const h1 = 1700017200; // 03:00
  const m15AfterH1 = h1 + 900; // 03:15 (15m boundary, NOT 1h boundary)
  const day0 = Math.floor(h1 / 86400) * 86400;

  const set15m: TaggedCandleSet = {
    pairId: 'btc_idr',
    interval: '15m',
    dataSource: 'binance',
    candles: [
      { time: h1 - 900, open: 100, high: 105, low: 99, close: 102, volume: 10 },
      { time: h1, open: 102, high: 106, low: 101, close: 104, volume: 12 },
      { time: m15AfterH1, open: 104, high: 108, low: 103, close: 107, volume: 8 },
    ],
  };

  // Start on btc_idr:15m
  let active = reconcileCandleHistory(null, set15m, 'btc_idr', '15m');
  assert.ok(active && active.candles.length === 3);

  // Switch interval to 1h BEFORE 1h response arrives (incoming is still old 15m or null)
  const whileLoading = reconcileCandleHistory(active, set15m, 'btc_idr', '1h');
  assert.equal(whileLoading, null, 'Mismatched 15m data must clear series while 1h is loading');

  // 1h response arrives ending at h1 (03:00)
  const set1h: TaggedCandleSet = {
    pairId: 'btc_idr',
    interval: '1h',
    dataSource: 'binance',
    candles: [
      { time: h0, open: 95, high: 103, low: 94, close: 102, volume: 40 },
      { time: h1, open: 102, high: 108, low: 101, close: 107, volume: 20 },
    ],
  };
  active = reconcileCandleHistory(whileLoading, set1h, 'btc_idr', '1h');
  assert.ok(active && active.candles.length === 2);
  assert.ok(active.candles.every((c) => isAlignedToInterval(c.time, '1h')), 'No 03:15 bar may leak into 1h');

  // Live 1h update at h1 (03:00) must apply cleanly (not blocked by a leftover 03:15 bar!)
  const live1h = applyTaggedLiveCandle(
    active,
    { pairId: 'btc_idr', interval: '1h', candle: { time: h1, open: 102, high: 110, low: 101, close: 109, volume: 22 } },
    'btc_idr',
    '1h'
  );
  assert.ok(live1h.applied && live1h.next);
  assert.equal(live1h.next.candles[live1h.next.candles.length - 1].close, 109);
  active = live1h.next;

  // Live tick from wrong interval or wrong pair must be rejected
  const wrongIntervalTick = applyTaggedLiveCandle(
    active,
    { pairId: 'btc_idr', interval: '15m', candle: { time: m15AfterH1, open: 109, high: 111, low: 108, close: 110, volume: 5 } },
    'btc_idr',
    '1h'
  );
  assert.equal(wrongIntervalTick.applied, null);
  const wrongPairTick = applyTaggedLiveCandle(
    active,
    { pairId: 'eth_idr', interval: '1h', candle: { time: h1 + 3600, open: 50, high: 55, low: 49, close: 54, volume: 5 } },
    'btc_idr',
    '1h'
  );
  assert.equal(wrongPairTick.applied, null);

  // Rapid chain 15m -> 1h -> 15m -> 1d: late 15m response rejected while on 1d, 1d has zero 15m leftovers
  const late15mOn1d = reconcileCandleHistory(active, set15m, 'btc_idr', '1d');
  assert.equal(late15mOn1d, null);

  const set1d: TaggedCandleSet = {
    pairId: 'btc_idr',
    interval: '1d',
    dataSource: 'binance',
    candles: [
      { time: day0 - 86400, open: 90, high: 100, low: 88, close: 95, volume: 400 },
      { time: day0, open: 95, high: 110, low: 94, close: 109, volume: 210 },
    ],
  };
  const daily = reconcileCandleHistory(late15mOn1d, set1d, 'btc_idr', '1d');
  assert.ok(daily && daily.candles.length === 2);
  assert.ok(daily.candles.every((c) => isAlignedToInterval(c.time, '1d')), 'Daily series must have zero 15m leftovers');

  // Same-tag reconcile preserves newer live bar (e.g. toggling views / MA)
  const newerDaily = applyTaggedLiveCandle(
    daily,
    { pairId: 'btc_idr', interval: '1d', candle: { time: day0 + 86400, open: 109, high: 115, low: 108, close: 114, volume: 30 } },
    'btc_idr',
    '1d'
  ).next!;
  const afterViewToggle = reconcileCandleHistory(newerDaily, set1d, 'btc_idr', '1d')!;
  assert.equal(afterViewToggle.candles.length, 3, 'Newer live daily bar must be preserved on same-tag reconcile');
  assert.equal(afterViewToggle.candles[2].time, day0 + 86400);
});

test('Fix #2: cached Binance 1h candles are never mutated by subsequent stale simulation ticks', async () => {
  const origFetch = globalThis.fetch;
  const now = Date.now();
  const baseMs = Math.floor(now / 3_600_000) * 3_600_000 - 299 * 3_600_000;
  const rows = Array.from({ length: 300 }, (_, i) => [
    baseMs + i * 3_600_000,
    String(60000 + i * 5),
    String(60150 + i * 5),
    String(59850 + i * 5),
    String(60050 + i * 5),
    '42.5',
    baseMs + (i + 1) * 3_600_000 - 1,
  ]);
  globalThis.fetch = (async () => new Response(JSON.stringify(rows), { status: 200 })) as typeof fetch;

  try {
    const db = initDatabase(':memory:');
    const feed = new LiveMarketFeed(true);
    const engine = new MatchingEngine(db, feed);

    // Fetch 1h candles (populates feed cache)
    const first = await engine.ensureLiveCandlesWithSource('btc_idr', '1h', 24);
    assert.equal(first.dataSource, 'binance');
    assert.equal(first.candles.length, 24);
    const snapshotBefore = JSON.stringify(first.candles);

    // Make feed stale and run simulation ticks
    const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
    pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
    for (let i = 0; i < 5; i++) {
      engine.runSimulationTick();
    }

    // Fetch 1h again within cache TTL -> must return the exact untouched Binance bars
    const second = await engine.ensureLiveCandlesWithSource('btc_idr', '1h', 24);
    assert.equal(second.dataSource, 'binance');
    assert.equal(
      JSON.stringify(second.candles),
      snapshotBefore,
      'Cached Binance candles must not be mutated by simulation ticks'
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Fix #3: simulated sparkline points are cleared when ticker recovers to binance until real 1h reloads', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const nowHour = Math.floor(Date.now() / 3600_000) * 3600;

  // 1. Live sync + load real 1h klines
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 58500,
        bidUsd: 59990,
        askUsd: 60010,
        volBase: 1000,
        volQuoteUsd: 60_000_000,
      },
    ],
    18000
  );
  engine.applyLiveCandles('btc_idr', '1h', [
    { time: nowHour - 7200, open: 1_070_000_000, high: 1_075_000_000, low: 1_068_000_000, close: 1_074_000_000, volume: 10 },
    { time: nowHour - 3600, open: 1_074_000_000, high: 1_082_000_000, low: 1_073_000_000, close: 1_080_000_000, volume: 12 },
  ]);
  assert.equal(engine.getTicker('btc_idr')!.sparkline.length, 2);

  // 2. Feed goes stale -> simulation ticks append simulated points (every 8th tick)
  const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
  pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
  for (let i = 0; i < 8; i++) {
    engine.runSimulationTick();
  }
  const simTicker = engine.getTicker('btc_idr')!;
  assert.equal(simTicker.dataSource, 'simulated');
  assert.ok(simTicker.sparkline.length > 0);

  // 3. Live feed recovers -> dataSource returns to 'binance', simulated sparkline points MUST be cleared!
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60200,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 58500,
        bidUsd: 60190,
        askUsd: 60210,
        volBase: 1050,
        volQuoteUsd: 63_210_000,
      },
    ],
    18000
  );
  const recovered = engine.getTicker('btc_idr')!;
  assert.equal(recovered.dataSource, 'binance');
  assert.deepEqual(recovered.sparkline, [], 'Simulated sparkline points must be cleared upon recovery to binance');

  // 4. Real 1h klines reload -> sparkline repopulates with real closes
  engine.applyLiveCandles('btc_idr', '1h', [
    { time: nowHour - 3600, open: 1_078_000_000, high: 1_085_000_000, low: 1_077_000_000, close: 1_083_600_000, volume: 15 },
    { time: nowHour, open: 1_083_600_000, high: 1_086_000_000, low: 1_081_000_000, close: 1_084_000_000, volume: 9 },
  ]);
  assert.deepEqual(engine.getTicker('btc_idr')!.sparkline, [1_083_600_000, 1_084_000_000]);
});
