import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeDisplayedVolume24hIdr,
  computeOrderAvgPrice,
  createOrderToastTracker,
  formatMarketVolume,
  formatOrderHistoryPrices,
  formatWithdrawalToastDetail,
  getLedgerAmountBreakdown,
  resolveLiteInputOnPairChange,
} from '../lib/uiLogic.ts';
import * as uiLogic from '../lib/uiLogic.ts';
import { applyTaggedLiveCandle, isAlignedToInterval, reconcileCandleHistory } from '../lib/candleSeries.ts';
import type { TickerSnapshot } from '../types.ts';

function mockTicker(overrides: Partial<TickerSnapshot>): TickerSnapshot {
  return {
    pairId: 'btcidr',
    tickerId: 'btc_idr',
    symbol: 'BTCIDR',
    baseAsset: 'BTC',
    quoteAsset: 'IDR',
    name: 'Bitcoin',
    category: 'Layer 1',
    accentColor: '#F7931A',
    last: 1_100_000_000,
    open24h: 1_090_000_000,
    high24h: 1_120_000_000,
    low24h: 1_080_000_000,
    buy: 1_099_000_000,
    sell: 1_101_000_000,
    change24h: 10_000_000,
    changePercent24h: 0.92,
    volBase: 100,
    volQuote: 110_000_000_000,
    sparkline: [],
    dataSource: 'binance',
    serverTime: 1700000000,
    ...overrides,
  };
}

test('P2-6: Binance total volume excludes fx_derived, simulated, and stale pairs while sourceless volumes display dash', () => {
  const markets: TickerSnapshot[] = [
    mockTicker({ tickerId: 'btc_idr', baseAsset: 'BTC', dataSource: 'binance', volQuote: 100_000_000_000 }),
    mockTicker({ tickerId: 'usdt_idr', baseAsset: 'USDT', dataSource: 'fx_derived', volQuote: 77_842_500_000 }),
    mockTicker({ tickerId: 'idrt_idr', baseAsset: 'IDRT', dataSource: 'simulated', volQuote: 42_000_000_000 }),
    mockTicker({ tickerId: 'mkr_idr', baseAsset: 'MKR', dataSource: 'stale', volQuote: 5_000_000_000 }),
  ];

  const liveSum = computeDisplayedVolume24hIdr(markets, true);
  assert.equal(liveSum, 100_000_000_000, 'Live Binance total volume must sum ONLY fresh binance pairs');

  assert.equal(formatMarketVolume(markets[1]), '—', 'fx_derived pair must display dash for volume');
  assert.equal(formatMarketVolume(markets[3]), '—', 'stale pair must display dash for volume');
  assert.notEqual(formatMarketVolume(markets[0]), '—', 'fresh binance pair must display formatted volume');
});

test('P2-7: withdrawal toast and ledger breakdown show gross deducted, fee, and net separately', () => {
  const tx = {
    asset: 'IDR',
    amount: 1_000_000,
    fee: 12_500,
    netAmount: 987_500,
    referenceCode: 'DEMO-WD-IDR-ABC123',
  };

  const detail = formatWithdrawalToastDetail(tx);
  assert.match(detail, /Deducted\s+Rp\s*1\.000\.000/i, `Toast must show gross deducted Rp 1.000.000, got: ${detail}`);
  assert.match(detail, /12\.500/, `Toast must show fee 12.500, got: ${detail}`);
  assert.match(detail, /987\.500/, `Toast must show net 987.500, got: ${detail}`);

  const ledger = getLedgerAmountBreakdown(tx);
  assert.equal(ledger.gross, 1_000_000);
  assert.equal(ledger.fee, 12_500);
  assert.equal(ledger.net, 987_500);
});

test('P2-8: order history Avg Price computes quoteSpent / filled, separates limit price, and shows dash when unfilled', () => {
  const filledOrder = {
    type: 'limit' as const,
    price: 1_200_000_000,
    filled: 0.01,
    quoteSpent: 10_807_560, // avg = 1,080,756,000
  };
  const avg = computeOrderAvgPrice(filledOrder);
  assert.ok(avg !== null && Math.abs(avg - 1_080_756_000) < 1, `Expected avg 1,080,756,000, got ${avg}`);

  const labels = formatOrderHistoryPrices(filledOrder, 'IDR');
  assert.notEqual(labels.avgPriceLabel, labels.limitPriceLabel, 'Avg Price must not just mirror limit price');
  assert.match(labels.avgPriceLabel, /1\.080\.756\.000/);
  assert.match(labels.limitPriceLabel, /1\.200\.000\.000/);

  const cancelledUnfilled = {
    type: 'limit' as const,
    price: 1_200_000_000,
    filled: 0,
    quoteSpent: 0,
  };
  assert.equal(computeOrderAvgPrice(cancelledUnfilled), null);
  assert.equal(formatOrderHistoryPrices(cancelledUnfilled, 'IDR').avgPriceLabel, '—');
});

test('P3-7: Lite Sell resets or recalculates quantity when switching to a different asset', () => {
  // User was selling 0.011224 BTC, switches to DOGE (available 8500)
  const nextDogeQty = resolveLiteInputOnPairChange('sell', '0.011224', 8500);
  assert.notEqual(nextDogeQty, '0.011224', 'Must not carry over BTC quantity to DOGE');
  assert.equal(nextDogeQty, '2125', 'Should recalculate 25% of DOGE balance (2125)');

  // Switching to an asset with 0 balance clears the input
  const nextZeroQty = resolveLiteInputOnPairChange('sell', '0.011224', 0);
  assert.equal(nextZeroQty, '', 'Should clear input when newly selected asset has 0 balance');

  // Buy mode keeps IDR spend amount
  assert.equal(resolveLiteInputOnPairChange('buy', '1000000', 8500), '1000000');
});

test('P3-8: order toast tracker suppresses duplicate WS toast for locally placed market order but shows server-side fills', () => {
  const tracker = createOrderToastTracker();
  tracker.markLocalOrder('ord_local_123', 1000);

  assert.equal(
    tracker.shouldShowWsOrderToast('ord_local_123', 1200),
    false,
    'WS order_filled for recently locally submitted order must be suppressed'
  );
  assert.equal(
    tracker.shouldShowWsOrderToast('ord_resting_999', 1200),
    true,
    'WS order_filled for an earlier resting order must still show toast'
  );
});

test('Client candleSeries: interval alignment and reconcile preserve live bars cleanly', () => {
  const h1 = 1700017200;
  assert.equal(isAlignedToInterval(h1, '1h'), true);
  assert.equal(isAlignedToInterval(h1 + 900, '1h'), false);
  const set = reconcileCandleHistory(
    null,
    {
      pairId: 'btc_idr',
      interval: '1h',
      dataSource: 'binance',
      candles: [{ time: h1, open: 100, high: 110, low: 95, close: 105, volume: 20 }],
    },
    'btc_idr',
    '1h'
  );
  assert.ok(set && set.candles.length === 1);
  const res = applyTaggedLiveCandle(
    set,
    { pairId: 'btc_idr', interval: '1h', candle: { time: h1, open: 100, high: 112, low: 95, close: 111, volume: 22 } },
    'btc_idr',
    '1h'
  );
  assert.equal(res.next?.candles[0].close, 111);
});

test('R2-3: toast deduplication works when WS arrives BEFORE HTTP response, HTTP before WS, and still notifies resting fills', () => {
  const tracker = createOrderToastTracker() as unknown as {
    markLocalOrder: (id: string, now?: number) => void;
    shouldShowWsOrderToast: (input: string | { orderId?: string; clientOrderId?: string } | undefined, now?: number) => boolean;
  };

  // Scenario 1 (WS arrives BEFORE HTTP response!): client registers clientOrderId before POST
  tracker.markLocalOrder('cid_ws_first', 1000);
  const showWsFirst = tracker.shouldShowWsOrderToast({ orderId: 'ord_server_1', clientOrderId: 'cid_ws_first' }, 1010);
  assert.equal(showWsFirst, false, 'WS event arriving BEFORE HTTP response must be suppressed via clientOrderId');

  // Scenario 2 (HTTP arrives BEFORE WS): client registers clientOrderId and order.id
  tracker.markLocalOrder('cid_http_first', 2000);
  tracker.markLocalOrder('ord_server_2', 2005);
  const showHttpFirst = tracker.shouldShowWsOrderToast({ orderId: 'ord_server_2', clientOrderId: 'cid_http_first' }, 2020);
  assert.equal(showHttpFirst, false, 'WS event arriving AFTER HTTP response must also be suppressed');

  // Scenario 3 (earlier resting order filled later by another user): server omits clientOrderId -> MUST notify!
  tracker.markLocalOrder('cid_resting_submit', 3000);
  const showRestingFill = tracker.shouldShowWsOrderToast({ orderId: 'ord_resting_fill' }, 5000);
  assert.equal(showRestingFill, true, 'Resting order filled later without clientOrderId must still show WS toast');
});

test('R2-5: UI feed state separates live, stale, and simulated modes and omits simulated-only market volume during outage', () => {
  const getUiFeedState = (uiLogic as Record<string, unknown>).getUiFeedState as
    | ((status: { enabled: boolean; mode: 'live' | 'fallback' | 'disabled' } | null) => string)
    | undefined;
  assert.equal(typeof getUiFeedState, 'function', 'uiLogic must export getUiFeedState');

  assert.equal(getUiFeedState!({ enabled: true, mode: 'live' }), 'live');
  assert.equal(getUiFeedState!({ enabled: true, mode: 'fallback' }), 'stale');
  assert.equal(getUiFeedState!({ enabled: false, mode: 'disabled' }), 'simulated');

  const outageMarkets: TickerSnapshot[] = [
    mockTicker({ tickerId: 'btc_idr', baseAsset: 'BTC', dataSource: 'stale', volQuote: 0 }),
    mockTicker({ tickerId: 'idrt_idr', baseAsset: 'IDRT', dataSource: 'simulated', volQuote: 42_000_000_000 }),
    mockTicker({ tickerId: 'ten_idr', baseAsset: 'TEN', dataSource: 'simulated', volQuote: 3_730_000_000 }),
  ];

  // During a live-feed outage ('stale'), must NOT return the Rp 45.73B simulated-only sum!
  const outageVol = (computeDisplayedVolume24hIdr as unknown as (m: TickerSnapshot[], state: string) => number | null)(
    outageMarkets,
    'stale'
  );
  assert.equal(outageVol, null, 'Outage state must return null volume (display dash) instead of tiny simulated-only sum');

  // In pure simulation mode ('simulated'), summing simulated markets is expected
  const simVol = (computeDisplayedVolume24hIdr as unknown as (m: TickerSnapshot[], state: string) => number | null)(
    outageMarkets,
    'simulated'
  );
  assert.equal(simVol, 45_730_000_000);
});

test('R2-6: compact demo warning wraps without truncation clipping and expanded details include affiliation sentence in both languages', () => {
  const bannerSrc = fs.readFileSync(new URL('../components/DemoBanner.tsx', import.meta.url), 'utf8');
  assert.equal(/\btruncate\b/.test(bannerSrc), false, 'DemoBanner must not use truncate class that clips mobile warning text');
  assert.match(bannerSrc, /Not affiliated with any bank, payment provider or exchange/i, 'Expanded English text must include affiliation sentence');
  assert.match(bannerSrc, /tidak berafiliasi dengan bank, penyedia pembayaran, atau bursa mana pun/i, 'Expanded Indonesian text must include affiliation sentence');
});

test('R3-3: resting fills notify even 1s after placement, partial-then-filled notifies, and immediate orders show one toast in WS-first & HTTP-first orderings', () => {
  // Verify OrderForm, LitePage, and HomePage no longer mark order.id (which swallowed maker fills for 15s)
  for (const relPath of ['../components/OrderForm.tsx', '../pages/LitePage.tsx', '../pages/HomePage.tsx']) {
    const src = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.equal(
      /markLocalOrderToast\s*\(/.test(src),
      false,
      `${relPath} must not call markLocalOrderToast(res.order.id)`
    );
  }

  const tracker = createOrderToastTracker();

  // 1. Resting limit sell placed at t=1000, filled by another user at t=2000 (1s), t=3000 (2s), t=11000 (10s), t=15000 (14s)
  // Even if orderId were ever present, a WS fill without clientOrderId MUST notify
  for (const delayMs of [1_000, 2_000, 10_000, 14_000]) {
    const cid = `cid_rest_${delayMs}`;
    const oid = `ord_rest_${delayMs}`;
    tracker.markLocalOrder(cid, 1000);
    // Simulate WS order_placed echo (no toast) and later maker fill without clientOrderId
    assert.equal(
      tracker.shouldShowWsOrderToast({ orderId: oid }, 1000 + delayMs),
      true,
      `Resting fill at +${delayMs}ms without clientOrderId must show fill notification`
    );
  }

  // Also ensure even if markLocalOrder was called with an orderId, an object payload without clientOrderId is NOT swallowed
  tracker.markLocalOrder('ord_never_swallow', 1000);
  assert.equal(
    tracker.shouldShowWsOrderToast({ orderId: 'ord_never_swallow' }, 2000),
    true,
    'Maker fill object payload omitting clientOrderId must never be swallowed by orderId'
  );

  // 2. Limit order that fills immediately: WS-first and HTTP-first -> 1 toast each (WS suppressed via clientOrderId)
  tracker.markLocalOrder('cid_lim_imm_ws_first', 5000);
  assert.equal(
    tracker.shouldShowWsOrderToast({ orderId: 'ord_lim_1', clientOrderId: 'cid_lim_imm_ws_first' }, 5005),
    false,
    'Immediate limit fill WS-first must be suppressed via clientOrderId'
  );
  tracker.markLocalOrder('cid_lim_imm_http_first', 6000);
  assert.equal(
    tracker.shouldShowWsOrderToast({ orderId: 'ord_lim_2', clientOrderId: 'cid_lim_imm_http_first' }, 6050),
    false,
    'Immediate limit fill HTTP-first must be suppressed via clientOrderId'
  );

  // 3. Partial-then-filled: immediate partial suppressed (HTTP shows it), then later completion fill 1s later MUST notify
  tracker.markLocalOrder('cid_partial_imm', 7000);
  assert.equal(
    tracker.shouldShowWsOrderToast({ orderId: 'ord_part_1', clientOrderId: 'cid_partial_imm' }, 7010),
    false,
    'Immediate partial fill echo must be suppressed via clientOrderId'
  );
  assert.equal(
    tracker.shouldShowWsOrderToast({ orderId: 'ord_part_1' }, 8000),
    true,
    'Subsequent resting completion fill 1s later must notify'
  );

  // 4. Resting order partially filled at +1s, then completely filled at +2s -> both MUST notify
  tracker.markLocalOrder('cid_rest_two_step', 9000);
  assert.equal(tracker.shouldShowWsOrderToast({ orderId: 'ord_two_step' }, 10_000), true);
  assert.equal(tracker.shouldShowWsOrderToast({ orderId: 'ord_two_step' }, 11_000), true);
});

test('R3-4: unavailable pairs show dash or No data instead of Rp 0 / +0.00% / stuck loading, and disable submission for unavailable & stale pairs', () => {
  const fn = uiLogic as Record<string, unknown>;
  assert.equal(typeof fn.isPairUnavailable, 'function', 'uiLogic must export isPairUnavailable');
  assert.equal(typeof fn.isOrderSubmissionBlocked, 'function', 'uiLogic must export isOrderSubmissionBlocked');
  assert.equal(typeof fn.getOrderBlockedReason, 'function', 'uiLogic must export getOrderBlockedReason');
  assert.equal(typeof fn.formatLiteOptionLabel, 'function', 'uiLogic must export formatLiteOptionLabel');
  assert.equal(typeof fn.formatUnavailableAwareChangePct, 'function', 'uiLogic must export formatUnavailableAwareChangePct');
  assert.equal(typeof fn.formatOrderBookHeader, 'function', 'uiLogic must export formatOrderBookHeader');
  assert.equal(typeof fn.getChartEmptyOverlayText, 'function', 'uiLogic must export getChartEmptyOverlayText');

  const isPairUnavailable = fn.isPairUnavailable as (t: TickerSnapshot | null) => boolean;
  const isOrderSubmissionBlocked = fn.isOrderSubmissionBlocked as (t: TickerSnapshot | null) => boolean;
  const getOrderBlockedReason = fn.getOrderBlockedReason as (t: TickerSnapshot | null) => string | null;
  const formatLiteOptionLabel = fn.formatLiteOptionLabel as (t: TickerSnapshot) => string;
  const formatUnavailableAwareChangePct = fn.formatUnavailableAwareChangePct as (t: TickerSnapshot) => string;
  const formatOrderBookHeader = fn.formatOrderBookHeader as (
    t: TickerSnapshot,
    b: { bids: unknown[]; asks: unknown[]; spreadPercent: number } | null
  ) => { midPriceLabel: string; spreadLabel: string };
  const getChartEmptyOverlayText = fn.getChartEmptyOverlayText as (
    source: string,
    isLoading: boolean,
    pairId: string,
    interval: string,
    barCount: number
  ) => { stripText: string; overlayText: string | null };

  const unavailableBtc = mockTicker({ dataSource: 'unavailable', last: 0, buy: 0, sell: 0, changePercent24h: 0 });
  const staleBtc = mockTicker({ dataSource: 'stale', last: 1_100_000_000, changePercent24h: 0 });
  const liveBtc = mockTicker({ dataSource: 'binance', last: 1_100_000_000, changePercent24h: 2.34 });

  assert.equal(isPairUnavailable(unavailableBtc), true);
  assert.equal(isPairUnavailable(staleBtc), false);
  assert.equal(isPairUnavailable(liveBtc), false);

  // Submission disabled for BOTH unavailable and stale pairs
  assert.equal(isOrderSubmissionBlocked(unavailableBtc), true);
  assert.equal(isOrderSubmissionBlocked(staleBtc), true);
  assert.equal(isOrderSubmissionBlocked(liveBtc), false);
  assert.ok(getOrderBlockedReason(unavailableBtc));
  assert.ok(getOrderBlockedReason(staleBtc));
  assert.equal(getOrderBlockedReason(liveBtc), null);

  // Lite option label must NEVER show (Rp 0)
  const liteOpt = formatLiteOptionLabel(unavailableBtc);
  assert.equal(/Rp\s*0\b/.test(liteOpt), false, `Lite option must not show Rp 0, got: ${liteOpt}`);
  assert.match(liteOpt, /No data/i);

  // Change percent must NEVER show +0.00% when unavailable or stale
  assert.equal(formatUnavailableAwareChangePct(unavailableBtc), '—');
  assert.equal(formatUnavailableAwareChangePct(staleBtc), '—');
  assert.equal(formatUnavailableAwareChangePct(liveBtc), '+2.34%');

  // OrderBook mid price & spread must NEVER show Rp 0 or Spread 0.00% when unavailable
  const obUnavail = formatOrderBookHeader(unavailableBtc, { bids: [], asks: [], spreadPercent: 0 });
  assert.equal(obUnavail.midPriceLabel, '—');
  assert.equal(/0\.00%/.test(obUnavail.spreadLabel), false, `Spread must not show 0.00%, got: ${obUnavail.spreadLabel}`);
  assert.match(obUnavail.spreadLabel, /No data|—/i);

  // PriceChart must NOT stay stuck on "Loading 15m candles..." when candleSource is unavailable
  const chartUnavail = getChartEmptyOverlayText('unavailable', false, 'btc_idr', '15m', 0);
  assert.equal(/Loading/i.test(chartUnavail.stripText), false, `Chart strip must not stay on Loading, got: ${chartUnavail.stripText}`);
  assert.match(chartUnavail.stripText, /No data|unavailable/i);
  assert.ok(chartUnavail.overlayText && !/Loading/i.test(chartUnavail.overlayText));

  // Verify UI components wire up these unavailable/stale guards
  const liteSrc = fs.readFileSync(new URL('../pages/LitePage.tsx', import.meta.url), 'utf8');
  const homeSrc = fs.readFileSync(new URL('../pages/HomePage.tsx', import.meta.url), 'utf8');
  const obSrc = fs.readFileSync(new URL('../components/OrderBook.tsx', import.meta.url), 'utf8');
  const chartSrc = fs.readFileSync(new URL('../components/PriceChart.tsx', import.meta.url), 'utf8');
  const formSrc = fs.readFileSync(new URL('../components/OrderForm.tsx', import.meta.url), 'utf8');

  assert.match(liteSrc, /formatLiteOptionLabel/);
  assert.match(liteSrc, /isOrderSubmissionBlocked/);
  assert.match(homeSrc, /isOrderSubmissionBlocked/);
  assert.match(homeSrc, /isPairUnavailable/);
  assert.match(obSrc, /formatOrderBookHeader/);
  assert.match(chartSrc, /getChartEmptyOverlayText/);
  assert.match(formSrc, /isOrderSubmissionBlocked/);
});
