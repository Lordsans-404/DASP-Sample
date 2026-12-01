import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../db.js';
import { MatchingEngine, TAKER_FEE_RATE } from '../engine/matchingEngine.js';

function setup() {
  const db = initDatabase(':memory:');
  const engine = new MatchingEngine(db);
  return { db, engine, userId: 'usr_demo_operator' };
}

function getBal(db: ReturnType<typeof initDatabase>, userId: string, asset: string) {
  const row = db
    .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = ?`)
    .get(userId, asset) as { available: number; locked: number } | undefined;
  return row ?? { available: 0, locked: 0 };
}

test('MatchingEngine: seeds 59 markets and valid ascending candles', () => {
  const { engine } = setup();
  const tickers = engine.getAllTickers();
  assert.ok(tickers.length >= 55, `Expected >= 55 pairs, got ${tickers.length}`);

  const btc = engine.getTicker('btc_idr');
  assert.ok(btc && btc.last > 100_000_000);

  const candles = engine.getCandles('btc_idr', '15m', 120);
  assert.ok(candles.length >= 100);
  for (let i = 1; i < candles.length; i++) {
    assert.ok(candles[i].time > candles[i - 1].time, 'Candle times must be strictly ascending');
  }
});

test('MatchingEngine: limit buy rests in book, locks IDR, and cancel refunds 100%', () => {
  const { db, engine, userId } = setup();
  const beforeIdr = getBal(db, userId, 'IDR');
  const ticker = engine.getTicker('btc_idr')!;
  const restingPrice = Math.floor((ticker.last * 0.85) / 1000) * 1000;
  const amount = 0.005;

  const { order, trades } = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'limit',
    price: restingPrice,
    amount,
  });

  assert.equal(order.status, 'open');
  assert.equal(trades.length, 0);

  const afterPlace = getBal(db, userId, 'IDR');
  const expectedLock = restingPrice * amount;
  assert.ok(Math.abs(beforeIdr.available - afterPlace.available - expectedLock) < 1);
  assert.ok(Math.abs(afterPlace.locked - beforeIdr.locked - expectedLock) < 1);

  const book = engine.getOrderBook('btc_idr', 50, userId)!;
  assert.ok(book.bids.some((b) => b.price === restingPrice && b.hasUserOrder));

  const cancelled = engine.cancelOrder(userId, order.id);
  assert.equal(cancelled.status, 'cancelled');

  const afterCancel = getBal(db, userId, 'IDR');
  assert.ok(Math.abs(afterCancel.available - beforeIdr.available) < 1);
  assert.ok(Math.abs(afterCancel.locked - beforeIdr.locked) < 1);
});

test('MatchingEngine: market buy by quoteAmount (IDR) sweeps asks and settles balances accurately', () => {
  const { db, engine, userId } = setup();
  const beforeIdr = getBal(db, userId, 'IDR');
  const beforeBtc = getBal(db, userId, 'BTC');
  const quoteAmount = 5_000_000; // Rp 5.000.000

  const { order, trades } = engine.placeOrder({
    userId,
    pair: 'btc_idr',
    side: 'buy',
    type: 'market',
    quoteAmount,
  });

  assert.equal(order.status, 'filled');
  assert.ok(trades.length >= 1);
  assert.ok(Math.abs(order.quoteSpent - quoteAmount) < 5000);

  const afterIdr = getBal(db, userId, 'IDR');
  const afterBtc = getBal(db, userId, 'BTC');

  assert.ok(Math.abs(beforeIdr.available - afterIdr.available - order.quoteSpent) < 500);
  const expectedNetBtc = order.filled * (1 - TAKER_FEE_RATE);
  assert.ok(Math.abs(afterBtc.available - beforeBtc.available - expectedNetBtc) < 1e-6);
});

test('MatchingEngine: market sell sweeps bids and credits net IDR', () => {
  const { db, engine, userId } = setup();
  const beforeIdr = getBal(db, userId, 'IDR');
  const beforeSol = getBal(db, userId, 'SOL');

  const { order, trades } = engine.placeOrder({
    userId,
    pair: 'sol_idr',
    side: 'sell',
    type: 'market',
    amount: 2,
  });

  assert.equal(order.status, 'filled');
  assert.ok(trades.length >= 1);

  const afterIdr = getBal(db, userId, 'IDR');
  const afterSol = getBal(db, userId, 'SOL');
  assert.ok(Math.abs(beforeSol.available - afterSol.available - 2) < 1e-6);
  const expectedNetIdr = order.quoteSpent * (1 - TAKER_FEE_RATE);
  assert.ok(Math.abs(afterIdr.available - beforeIdr.available - expectedNetIdr) < 100);
});

test('MatchingEngine: stop-limit locks funds and stays dormant until triggered', () => {
  const { db, engine, userId } = setup();
  const ticker = engine.getTicker('eth_idr')!;
  const stopPrice = Math.floor((ticker.last * 0.9) / 1000) * 1000;
  const limitPrice = Math.floor((ticker.last * 0.89) / 1000) * 1000;

  const beforeEth = getBal(db, userId, 'ETH');
  const { order } = engine.placeOrder({
    userId,
    pair: 'eth_idr',
    side: 'sell',
    type: 'stop_limit',
    stopPrice,
    price: limitPrice,
    amount: 0.2,
  });

  assert.equal(order.status, 'open');
  assert.equal(order.stopTriggered, 0);
  const afterEth = getBal(db, userId, 'ETH');
  assert.ok(Math.abs(afterEth.locked - beforeEth.locked - 0.2) < 1e-8);
});
