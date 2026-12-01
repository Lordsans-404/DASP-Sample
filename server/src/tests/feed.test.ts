import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../db.js';
import { LiveMarketFeed } from '../engine/marketFeed.js';
import { MatchingEngine } from '../engine/matchingEngine.js';

test('Hybrid Engine: live ticker batch converts USD -> IDR and fills crossed user limit order', () => {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  const userId = 'usr_demo_operator';

  // Seed initial live price: BTC = $60,000, FX = Rp 18,000 -> Rp 1,080,000,000
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 60000,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 58500,
        bidUsd: 59995,
        askUsd: 60005,
        volBase: 12000,
        volQuoteUsd: 720_000_000,
      },
    ],
    18000
  );

  const btcIdr = engine.getTicker('btc_idr')!;
  const btcUsdt = engine.getTicker('btc_usdt')!;
  const usdtIdr = engine.getTicker('usdt_idr')!;
  assert.equal(btcIdr.last, 1_080_000_000);
  assert.equal(btcUsdt.last, 60000);
  assert.equal(usdtIdr.last, 18000);

  // Place resting Limit Buy below market at Rp 1,050,000,000
  const { order } = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: 1_050_000_000,
    amount: 0.01,
  });
  assert.equal(order.status, 'open');

  // External live feed drops BTC to $58,000 (Rp 1,044,000,000) -> must auto-fill user limit buy!
  engine.applyLiveTickerBatch(
    [
      {
        baseAsset: 'BTC',
        lastUsd: 58000,
        openUsd: 59000,
        highUsd: 61000,
        lowUsd: 57500,
        bidUsd: 57995,
        askUsd: 58005,
        volBase: 12500,
        volQuoteUsd: 750_000_000,
      },
    ],
    18000
  );

  const row = db.prepare(`SELECT status, filled FROM orders WHERE id = ?`).get(order.id) as {
    status: string;
    filled: number;
  };
  assert.equal(row.status, 'filled');
  assert.equal(row.filled, 0.01);
});

import { MARKETS } from '../data/markets.js';

test('LiveMarketFeed (Option A): parses ECB USD/IDR FX, Binance Vision tickers, klines & depth deterministically offline', async () => {
  const origFetch = globalThis.fetch;
  const now = Date.now();
  const nonBinance = new Set(['USDT', 'IDRT', 'TEN']);
  const uniqueBases = [...new Set(MARKETS.map((m) => m.baseAsset).filter((b) => !nonBinance.has(b)))];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('frankfurter')) {
      return new Response(JSON.stringify({ date: '2026-11-30', rates: { IDR: 18395 } }), { status: 200 });
    }
    if (url.includes('/api/v3/ticker/24hr')) {
      const payload = uniqueBases.map((base, idx) => {
        const px = base === 'BTC' ? 60518 : 10 + idx;
        return {
          symbol: `${base}USDT`,
          lastPrice: String(px),
          openPrice: String(px * 0.99),
          highPrice: String(px * 1.02),
          lowPrice: String(px * 0.98),
          bidPrice: String(px * 0.9995),
          askPrice: String(px * 1.0005),
          volume: '12500',
          quoteVolume: String(px * 12500),
          closeTime: now - 1000,
          count: 50000,
        };
      });
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    if (url.includes('/api/v3/klines')) {
      const baseMs = Math.floor(now / 900_000) * 900_000 - 299 * 900_000;
      const rows = Array.from({ length: 300 }, (_, i) => [
        baseMs + i * 900_000,
        String(60000 + i),
        String(60200 + i),
        String(59800 + i),
        String(60100 + i),
        '15.25',
        baseMs + (i + 1) * 900_000 - 1,
      ]);
      return new Response(JSON.stringify(rows), { status: 200 });
    }
    if (url.includes('/api/v3/depth')) {
      return new Response(
        JSON.stringify({
          bids: Array.from({ length: 15 }, (_, i) => [String(60510 - i * 5), '1.2']),
          asks: Array.from({ length: 15 }, (_, i) => [String(60520 + i * 5), '1.1']),
        }),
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
    assert.ok(fx > 10_000 && fx < 30_000, `Expected realistic USD/IDR FX, got ${fx}`);

    const tickers = await feed.syncAllTickers();
    assert.ok(tickers.length >= 45, `Expected >= 45 live Binance Vision symbols, got ${tickers.length}`);

    engine.applyLiveTickerBatch(tickers, fx);
    const status = feed.getStatus();
    assert.equal(status.mode, 'live');
    assert.equal(status.cryptoSource, 'data-api.binance.vision');
    assert.equal(status.fxSource, 'api.frankfurter.dev (ECB)');

    const btcUsd = tickers.find((t) => t.baseAsset === 'BTC')!;
    const btcIdr = engine.getTicker('btc_idr')!;
    assert.ok(Math.abs(btcIdr.last - btcUsd.lastUsd * fx) <= 2000, 'BTC/IDR must match live BTCUSDT * ECB USD/IDR');

    const candles = await engine.ensureLiveCandles('btc_idr', '15m', 40);
    assert.equal(candles.length, 40);
    for (let i = 1; i < candles.length; i++) {
      assert.ok(candles[i].time > candles[i - 1].time, 'Live klines timestamps must be strictly ascending');
    }

    const book = await engine.ensureLiveDepth('btc_idr', 15);
    assert.ok(book && book.bids.length >= 5 && book.asks.length >= 5);
    assert.ok(book.bids[0].price < book.asks[0].price, 'Live bid must be strictly < live ask (non-crossed IDR spread)');
  } finally {
    globalThis.fetch = origFetch;
  }
});
