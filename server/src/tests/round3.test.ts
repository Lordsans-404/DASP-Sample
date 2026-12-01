import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { initDatabase } from '../db.js';
import { LiveMarketFeed, LiveTickerData } from '../engine/marketFeed.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { createPublicRouter } from '../routes/public.js';
import { createTradingRouter } from '../routes/trading.js';
import { createWalletRouter } from '../routes/wallet.js';

function createUser(db: ReturnType<typeof initDatabase>, email: string, username: string): string {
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

function shuffleInPlace<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

test('R3-1: mixed-size buy & sell churn (200 runs at Rp 40B and Rp 200B, 20 rounds each) + partial fills never throw or accumulate lock drift', () => {
  const rng = createSeededRng(2026120103);
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userA = 'usr_demo_operator';
  const userB = createUser(db, 'r3_counterparty@test.local', 'r3_cp');
  const last = engine.getTicker('btc_idr')!.last;

  // 1. Buy-side mixed-size churn: 200 runs at Rp 40B and 200 runs at Rp 200B, 20 rounds each
  for (const balanceIdr of [40_000_000_000, 200_000_000_000]) {
    for (let run = 0; run < 200; run++) {
      db.prepare(`DELETE FROM orders`).run();
      db.prepare(`DELETE FROM trades`).run();
      db.prepare(`UPDATE wallets SET available = ?, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(balanceIdr, userA);
      db.prepare(`UPDATE wallets SET available = 10, locked = 0 WHERE user_id = ? AND asset = 'BTC'`).run(userA);
      db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 50000000000, 0)`).run(userB);
      db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'BTC', 20, 0)`).run(userB);

      // Keep 3 small resting BTC buys open (0.0001 to 0.002 BTC)
      const smallOrderIds: string[] = [];
      let expectedSmallLocked = 0;
      for (let s = 0; s < 3; s++) {
        const price = Math.floor((last * (0.7 + rng() * 0.1)) / 1000) * 1000 + s * 1000;
        const amount = Number((0.0001 + rng() * 0.0019).toFixed(5));
        const { order } = engine.placeOrder({
          userId: userA,
          pair: 'btc_idr',
          side: 'buy',
          type: 'limit',
          price,
          amount,
        });
        smallOrderIds.push(order.id);
        expectedSmallLocked += order.lockedRemaining;
      }

      // 20 rounds: place 3 large resting buys (~25-30% of balance each) and cancel them in random order
      for (let round = 0; round < 20; round++) {
        const largeOrderIds: string[] = [];
        for (let l = 0; l < 3; l++) {
          const price = Math.floor((last * (0.55 + rng() * 0.12)) / 1000) * 1000 + l * 1000;
          const targetQuote = balanceIdr * (0.22 + rng() * 0.08);
          const amount = Number((targetQuote / price).toFixed(5));
          const { order } = engine.placeOrder({
            userId: userA,
            pair: 'btc_idr',
            side: 'buy',
            type: 'limit',
            price,
            amount,
          });
          largeOrderIds.push(order.id);
        }

        shuffleInPlace(largeOrderIds, rng);
        for (const id of largeOrderIds) {
          assert.doesNotThrow(
            () => engine.cancelOrder(userA, id),
            `Buy churn (${balanceIdr} run=${run} round=${round}): cancel large order must not throw`
          );
        }
      }

      // After 20 large churn rounds, wallets.locked MUST match sum of the 3 small orders with zero accumulated drift
      const midWallet = db
        .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`)
        .get(userA) as { available: number; locked: number };
      assert.ok(
        Math.abs(midWallet.locked - expectedSmallLocked) < 1e-8,
        `Buy churn (${balanceIdr} run=${run}): locked must not retain large-scale drift (${midWallet.locked} vs ${expectedSmallLocked})`
      );

      // On every 5th run, partially fill one of the small resting buys before cancelling all small orders
      let partialFilled = false;
      if (run % 5 === 0) {
        const topSmall = db
          .prepare(`SELECT id, price, amount FROM orders WHERE user_id = ? AND status = 'open' ORDER BY price DESC LIMIT 1`)
          .get(userA) as { id: string; price: number; amount: number };
        const fillAmt = Number((topSmall.amount * 0.4).toFixed(5));
        if (fillAmt >= 0.00001 && fillAmt < topSmall.amount && fillAmt * topSmall.price >= 10_000) {
          engine.placeOrder({
            userId: userB,
            pair: 'btc_idr',
            side: 'sell',
            type: 'limit',
            price: topSmall.price,
            amount: fillAmt,
          });
          partialFilled = true;
        }
      }

      shuffleInPlace(smallOrderIds, rng);
      for (const id of smallOrderIds) {
        const st = db.prepare(`SELECT status FROM orders WHERE id = ?`).get(id) as { status: string };
        if (st.status === 'open' || st.status === 'partial') {
          assert.doesNotThrow(
            () => engine.cancelOrder(userA, id),
            `Buy churn (${balanceIdr} run=${run}): cancel small order must never throw`
          );
        }
      }

      const endWallet = db
        .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`)
        .get(userA) as { available: number; locked: number };
      assert.equal(endWallet.locked, 0, `Buy churn (${balanceIdr} run=${run}): locked must be exact 0`);
      if (!partialFilled) {
        assert.ok(
          Math.abs(endWallet.available - balanceIdr) < 1e-2,
          `Buy churn (${balanceIdr} run=${run}): available must conserve starting balance (${endWallet.available} vs ${balanceIdr})`
        );
      }
    }
  }

  // 2. Sell-side mixed-size churn (large + small BTC sells) + partial fills
  for (let run = 0; run < 200; run++) {
    db.prepare(`DELETE FROM orders`).run();
    db.prepare(`DELETE FROM trades`).run();
    const startBtc = 5000; // Large BTC balance (~Rp 5T equivalent) to stress sell-side mixed-scale BTC locks
    db.prepare(`UPDATE wallets SET available = 1000000000, locked = 0 WHERE user_id = ? AND asset = 'IDR'`).run(userA);
    db.prepare(`UPDATE wallets SET available = ?, locked = 0 WHERE user_id = ? AND asset = 'BTC'`).run(startBtc, userA);
    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 50000000000, 0)`).run(userB);
    db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'BTC', 10, 0)`).run(userB);

    const smallSellIds: string[] = [];
    let expectedSmallBtcLocked = 0;
    for (let s = 0; s < 3; s++) {
      const price = Math.floor((last * (1.2 + rng() * 0.1)) / 1000) * 1000 + s * 1000;
      const amount = Number((0.0001 + rng() * 0.0019).toFixed(5));
      const { order } = engine.placeOrder({
        userId: userA,
        pair: 'btc_idr',
        side: 'sell',
        type: 'limit',
        price,
        amount,
      });
      smallSellIds.push(order.id);
      expectedSmallBtcLocked += order.lockedRemaining;
    }

    for (let round = 0; round < 20; round++) {
      const largeSellIds: string[] = [];
      for (let l = 0; l < 3; l++) {
        const price = Math.floor((last * (1.35 + rng() * 0.15)) / 1000) * 1000 + l * 1000;
        const amount = Number((1000 + rng() * 500.12345).toFixed(5));
        const { order } = engine.placeOrder({
          userId: userA,
          pair: 'btc_idr',
          side: 'sell',
          type: 'limit',
          price,
          amount,
        });
        largeSellIds.push(order.id);
      }

      shuffleInPlace(largeSellIds, rng);
      for (const id of largeSellIds) {
        assert.doesNotThrow(
          () => engine.cancelOrder(userA, id),
          `Sell churn (run=${run} round=${round}): cancel large sell must not throw`
        );
      }
    }

    const midBtc = db
      .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'BTC'`)
      .get(userA) as { available: number; locked: number };
    assert.ok(
      Math.abs(midBtc.locked - expectedSmallBtcLocked) < 1e-12,
      `Sell churn (run=${run}): BTC locked must match small orders without drift (${midBtc.locked} vs ${expectedSmallBtcLocked})`
    );

    let partialFilled = false;
    if (run % 5 === 0) {
      const lowSell = db
        .prepare(`SELECT id, price, amount FROM orders WHERE user_id = ? AND status = 'open' ORDER BY price ASC LIMIT 1`)
        .get(userA) as { id: string; price: number; amount: number };
      const fillAmt = Number((lowSell.amount * 0.45).toFixed(5));
      if (fillAmt >= 0.00001 && fillAmt < lowSell.amount && fillAmt * lowSell.price >= 10_000) {
        engine.placeOrder({
          userId: userB,
          pair: 'btc_idr',
          side: 'buy',
          type: 'limit',
          price: lowSell.price,
          amount: fillAmt,
        });
        partialFilled = true;
      }
    }

    shuffleInPlace(smallSellIds, rng);
    for (const id of smallSellIds) {
      const st = db.prepare(`SELECT status FROM orders WHERE id = ?`).get(id) as { status: string };
      if (st.status === 'open' || st.status === 'partial') {
        assert.doesNotThrow(
          () => engine.cancelOrder(userA, id),
          `Sell churn (run=${run}): cancel small sell must never throw`
        );
      }
    }

    const endBtc = db
      .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'BTC'`)
      .get(userA) as { available: number; locked: number };
    assert.equal(endBtc.locked, 0, `Sell churn (run=${run}): BTC locked must be exact 0`);
    if (!partialFilled) {
      assert.ok(
        Math.abs(endBtc.available - startBtc) < 1e-8,
        `Sell churn (run=${run}): BTC available must conserve starting balance (${endBtc.available} vs ${startBtc})`
      );
    }
  }

  db.close();
});

test('R3-1: existing drifted rows (including review example locked=102760.01999725332, unlock=102760.02) heal cleanly while severe corruption still throws', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const uid = 'usr_demo_operator';

  // Case A: Exact review-report drifted row cancelled directly at runtime
  db.prepare(`UPDATE wallets SET available = 50000, locked = 102760.01999725332 WHERE user_id = ? AND asset = 'IDR'`).run(uid);
  db.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, locked_remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_r3_drifted', ?, 'btc_idr', 'buy', 'limit', 1027600200, NULL, 1, 0.0001, 0, 0.0001, 102760.02, 0, 0, 'open', ?, ?)`
  ).run(uid, Date.now(), Date.now());

  const cancelled = engine.cancelOrder(uid, 'ord_r3_drifted');
  assert.equal(cancelled.status, 'cancelled');
  const wA = db
    .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`)
    .get(uid) as { available: number; locked: number };
  assert.equal(wA.locked, 0);
  assert.ok(
    Math.abs(wA.available - (50000 + 102760.01999725332)) < 1e-6,
    `Must conserve available + locked when healing drifted row: got ${wA.available}`
  );

  // Case B: Existing drifted row heals on engine startup (re-opening an existing DB)
  db.prepare(`UPDATE wallets SET available = 50000, locked = 102760.01999725332 WHERE user_id = ? AND asset = 'IDR'`).run(uid);
  db.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, locked_remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_r3_boot_heal', ?, 'btc_idr', 'buy', 'limit', 1027600200, NULL, 1, 0.0001, 0, 0.0001, 102760.02, 0, 0, 'open', ?, ?)`
  ).run(uid, Date.now(), Date.now());

  const engineRestarted = new MatchingEngine(db);
  const wHealed = db
    .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = 'IDR'`)
    .get(uid) as { available: number; locked: number };
  assert.equal(wHealed.locked, 102760.02, 'Startup healing must reconcile wallets.locked to exact orders.locked_remaining sum');
  assert.ok(
    Math.abs(wHealed.available + wHealed.locked - (50000 + 102760.01999725332)) < 1e-6,
    'Startup healing must conserve available + locked'
  );
  assert.doesNotThrow(() => engineRestarted.cancelOrder(uid, 'ord_r3_boot_heal'));

  // Case C: Severe corruption (locked=0, order locked_remaining=5B) MUST still throw
  const badUser = createUser(db, 'r3_corrupt@test.local', 'r3_corrupt');
  db.prepare(`INSERT OR REPLACE INTO wallets (user_id, asset, available, locked) VALUES (?, 'IDR', 0, 0)`).run(badUser);
  db.prepare(
    `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, locked_remaining, quote_spent, fee, status, created_at, updated_at)
     VALUES ('ord_r3_corrupt', ?, 'btc_idr', 'buy', 'limit', 1000000000, NULL, 1, 5, 0, 5, 5000000000, 0, 0, 'open', ?, ?)`
  ).run(badUser, Date.now(), Date.now());
  assert.throws(
    () => engineRestarted.cancelOrder(badUser, 'ord_r3_corrupt'),
    /Wallet lock accounting invariant violated/
  );

  db.close();
});

function closeServer(server: http.Server): void {
  server.closeAllConnections?.();
  server.close();
}

test('R3-2: alarm creation rejects unavailable and stale pairs with 4xx, never falsely triggers on first sync, and Earn endpoints return null for unavailable prices', async () => {
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);
  const { requireAuth } = createAuthMiddleware(db);
  const app = express();
  app.use(express.json());
  app.use('/api', createPublicRouter(engine));
  app.use('/api', createTradingRouter(db, engine, requireAuth));
  app.use('/api', createWalletRouter(db, engine, requireAuth));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const uid = 'usr_demo_operator';
  const token = createSessionToken(db, uid);

  try {
    // 1. Before first live sync, btc_idr is unavailable (last === 0)
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'unavailable');
    const unavailRes = await fetch(`${base}/api/alarms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ pair: 'btc_idr', targetPrice: 900_000_000 }),
    });
    assert.ok(
      unavailRes.status >= 400 && unavailRes.status < 500,
      `Expected 4xx when creating alarm on unavailable pair, got ${unavailRes.status}`
    );
    const alarmCount = (db.prepare(`SELECT COUNT(*) AS c FROM price_alarms WHERE user_id = ?`).get(uid) as { c: number }).c;
    assert.equal(alarmCount, 0, 'Rejected alarm must not be inserted into price_alarms');

    // Also verify Earn products & active positions return null (not 0) when BTC price is unavailable
    const stakeRes = await fetch(`${base}/api/earn/stake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ productId: 'earn-btc-60', amount: 0.01 }),
    });
    assert.equal(stakeRes.status, 201);

    const productsBody = (await (await fetch(`${base}/api/earn/products`)).json()) as {
      products: { asset: string; priceIdr: number | null }[];
    };
    const btcProd = productsBody.products.find((p) => p.asset === 'BTC')!;
    assert.equal(btcProd.priceIdr, null, 'Earn product priceIdr must be null (not 0) when unavailable');

    const posBody = (await (
      await fetch(`${base}/api/earn/positions`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as { positions: { asset: string; valueIdr: number | null; priceUnavailable?: boolean }[] };
    const btcPos = posBody.positions.find((p) => p.asset === 'BTC')!;
    assert.equal(btcPos.valueIdr, null, 'Earn position valueIdr must be null (not 0) when price is unavailable');
    assert.equal(btcPos.priceUnavailable, true);

    // 2. First live sync arrives at Rp 1,116,000,000 -> creating alarm at 900M must be 'below' and NOT triggered
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).fxLive = true;
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).lastFxSyncAt = Date.now();
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).usdIdrRate = 18000;
    engine.applyLiveTickerBatch([makeTicker('BTC', 62000)], 18000);

    const liveRes = await fetch(`${base}/api/alarms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ pair: 'btc_idr', targetPrice: 900_000_000 }),
    });
    assert.equal(liveRes.status, 201);
    const liveBody = (await liveRes.json()) as { alarm: { direction: string; triggered: boolean } };
    assert.equal(liveBody.alarm.direction, 'below');
    assert.equal(liveBody.alarm.triggered, false);

    // 3. Pair becomes stale -> alarm creation must also reject with 4xx
    const pairsMap = (engine as unknown as { pairs: Map<string, { liveSyncedAt: number | null }> }).pairs;
    pairsMap.get('btc_idr')!.liveSyncedAt = Date.now() - 60_000;
    engine.runSimulationTick();
    assert.equal(engine.getTicker('btc_idr')!.dataSource, 'stale');

    const staleRes = await fetch(`${base}/api/alarms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ pair: 'btc_idr', targetPrice: 950_000_000 }),
    });
    assert.ok(
      staleRes.status >= 400 && staleRes.status < 500,
      `Expected 4xx when creating alarm on stale pair, got ${staleRes.status}`
    );
  } finally {
    closeServer(server);
    db.close();
  }
});

test('R3-5: 24h demo faucet cap stores deposit IDR value and blocks cap bypass when earlier asset price becomes unavailable', async () => {
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);
  const { requireAuth } = createAuthMiddleware(db);
  const app = express();
  app.use(express.json());
  app.use('/api', createWalletRouter(db, engine, requireAuth));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  const user1 = createUser(db, 'faucet1@test.local', 'faucet1');
  const token1 = createSessionToken(db, user1);
  const user2 = createUser(db, 'faucet2@test.local', 'faucet2');
  const token2 = createSessionToken(db, user2);

  try {
    // Sync BTC @ Rp 1,000,000,000 ($62,500 * 16,000)
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).fxLive = true;
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).lastFxSyncAt = Date.now();
    (feed as unknown as { fxLive: boolean; lastFxSyncAt: number; usdIdrRate: number }).usdIdrRate = 16000;
    engine.applyLiveTickerBatch([makeTicker('BTC', 62500)], 16000);

    // Exhaust user1's Rp 50B 24h faucet cap via 5 x 10 BTC deposits (Rp 10B each)
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${base}/api/wallets/deposit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ asset: 'BTC', amount: 10 }),
      });
      assert.equal(res.status, 201, `BTC deposit ${i + 1} should succeed`);
    }

    // Now simulate feed restart / BTC price becoming unavailable (lastPrice = 0, dataSource = 'unavailable')
    const pairsMap = (
      engine as unknown as {
        pairs: Map<string, { lastPrice: number; dataSource: string; hasEverSyncedLive: boolean; liveSyncedAt: number | null }>;
      }
    ).pairs;
    const btcState = pairsMap.get('btc_idr')!;
    btcState.lastPrice = 0;
    btcState.dataSource = 'unavailable';
    btcState.hasEverSyncedLive = false;
    btcState.liveSyncedAt = null;
    assert.equal(engine.getAssetPriceInIdrOrNull('BTC'), null);

    // Part A: user1 tries to deposit Rp 10B IDR while BTC price is unavailable -> MUST be rejected (cannot count 50 BTC as Rp 50!)
    const bypassRes = await fetch(`${base}/api/wallets/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ asset: 'IDR', amount: 10_000_000_000, channel: 'DEMO_BANK_A' }),
    });
    assert.ok(
      bypassRes.status >= 400 && bypassRes.status < 500,
      `Expected 4xx when attempting 24h cap bypass via IDR deposit while BTC is unavailable, got ${bypassRes.status}`
    );

    // Part B: legacy deposit row with NULL value_idr for user2 (50 BTC) while BTC price is unavailable -> MUST pause/reject, NOT value at Rp 1
    db.prepare(
      `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
       VALUES ('tx_legacy_btc', ?, 'deposit', 'BTC', 50, 0, 50, 'BTC', 'DEMO-NO-REAL-DESTINATION', 'DEMO-LEGACY-1', 'simulated', ?)`
    ).run(user2, Date.now() - 60_000);

    const legacyBypassRes = await fetch(`${base}/api/wallets/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ asset: 'IDR', amount: 10_000_000_000, channel: 'DEMO_BANK_A' }),
    });
    assert.ok(
      legacyBypassRes.status >= 400 && legacyBypassRes.status < 500,
      `Expected 4xx when legacy BTC deposit cannot be valued for 24h cap, got ${legacyBypassRes.status}`
    );
  } finally {
    closeServer(server);
    db.close();
  }
});
