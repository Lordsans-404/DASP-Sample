import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../db.js';
import { LiveMarketFeed } from '../engine/marketFeed.js';
import { MatchingEngine } from '../engine/matchingEngine.js';

test('Live Integration (network): fetches real ECB USD/IDR FX, Binance Vision tickers, klines & depth', async () => {
  const db = initDatabase(':memory:');
  const feed = new LiveMarketFeed(true);
  const engine = new MatchingEngine(db, feed);

  const fx = await feed.syncFxRate();
  assert.ok(fx > 10_000 && fx < 30_000, `Expected realistic USD/IDR FX, got ${fx}`);

  const tickers = await feed.syncAllTickers();
  assert.ok(tickers.length >= 40, `Expected >= 40 Binance Vision symbols, got ${tickers.length}`);

  engine.applyLiveTickerBatch(tickers, fx);
  const status = feed.getStatus();
  assert.equal(status.mode, 'live');
  assert.equal(status.cryptoSource, 'data-api.binance.vision');
  assert.equal(status.fxSource, 'api.frankfurter.dev (ECB)');

  const candles = await engine.ensureLiveCandles('btc_idr', '15m', 40);
  assert.equal(candles.length, 40);

  const book = await engine.ensureLiveDepth('btc_idr', 15);
  assert.ok(book && book.bids.length >= 5 && book.asks.length >= 5);
  assert.ok(book.bids[0].price < book.asks[0].price);
});
