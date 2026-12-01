import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { MARKETS, MARKET_BY_TICKER, resolveMarket } from '../data/markets.js';
import { creditWallet, ensureWalletRow, runInTransaction } from '../db.js';
import { LiveDepthData, LiveFeedStatus, LiveMarketFeed, LiveTickerData } from './marketFeed.js';
import {
  CandleInterval,
  CandleRecord,
  DataSourceKind,
  MarketConfig,
  OrderBookLevel,
  OrderBookSnapshot,
  OrderRecord,
  OrderSide,
  OrderType,
  TickerSnapshot,
  TradeRecord,
} from '../types.js';

export const MAKER_FEE_RATE = 0.0015; // 0.15% simulated maker fee
export const TAKER_FEE_RATE = 0.0025; // 0.25% simulated taker fee

const INTERVAL_SECONDS: Record<CandleInterval, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

const ALL_INTERVALS: CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

interface MMLevel {
  price: number;
  amount: number;
}

interface PairState {
  config: MarketConfig;
  lastPrice: number;
  open24h: number;
  high24h: number;
  low24h: number;
  volBase24h: number;
  volQuote24h: number;
  mmBids: MMLevel[];
  mmAsks: MMLevel[];
  recentTrades: TradeRecord[];
  candles: Record<CandleInterval, CandleRecord[]>;
  candleSources: Record<CandleInterval, 'binance' | 'simulated'>;
  sparkline: number[];
  sparklineRealLoadedAt: number | null;
  liveSyncedAt: number | null;
  dataSource: DataSourceKind;
}

export interface PlaceOrderInput {
  userId: string;
  pair: string;
  side: OrderSide;
  type: OrderType;
  price?: number;
  stopPrice?: number;
  amount?: number;
  quoteAmount?: number;
}

export interface PlaceOrderResult {
  order: OrderRecord;
  trades: TradeRecord[];
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function snapToTick(price: number, config: MarketConfig): number {
  const snapped = Math.round(price / config.tickSize) * config.tickSize;
  return Math.max(config.tickSize, roundTo(snapped, config.priceDecimals));
}

function snapToStep(amount: number, config: MarketConfig): number {
  const floored = Math.floor((amount + 1e-12) / config.stepSize) * config.stepSize;
  return roundTo(Math.max(0, floored), config.amountDecimals);
}

// Deterministic pseudo-random seeded per market for realistic initial history
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class MatchingEngine extends EventEmitter {
  private db: DatabaseSync;
  private pairs = new Map<string, PairState>();
  private tickTimer: NodeJS.Timeout | null = null;
  private activeDepthTimer: NodeJS.Timeout | null = null;
  private sparklineTimer: NodeJS.Timeout | null = null;
  private sparklineCursor = 0;
  private activePairs = new Map<string, number>();
  private feed: LiveMarketFeed | null = null;
  private tickCount = 0;

  constructor(db: DatabaseSync, feed?: LiveMarketFeed) {
    super();
    this.db = db;
    this.feed = feed ?? null;
    this.initializeMarkets();
  }

  public getFeed(): LiveMarketFeed | null {
    return this.feed;
  }

  public getFeedStatus(): LiveFeedStatus {
    if (!this.feed) {
      return {
        enabled: false,
        mode: 'disabled',
        cryptoSource: 'local-simulator',
        fxSource: 'static',
        usdIdrRate: 16050,
        fxDate: null,
        syncedSymbols: 0,
        totalMappedSymbols: 0,
        lastTickerSyncAt: null,
        lastFxSyncAt: null,
        lastError: null,
      };
    }
    return this.feed.getStatus();
  }

  public trackActivePair(pairId: string): void {
    const norm = pairId.toLowerCase();
    this.activePairs.set(norm, (this.activePairs.get(norm) ?? 0) + 1);
  }

  public untrackActivePair(pairId: string): void {
    const norm = pairId.toLowerCase();
    const next = (this.activePairs.get(norm) ?? 1) - 1;
    if (next <= 0) this.activePairs.delete(norm);
    else this.activePairs.set(norm, next);
  }

  private initializeMarkets(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();

    for (const config of MARKETS) {
      const rand = mulberry32(hashString(config.tickerId) + 2026);
      const candles = {} as Record<CandleInterval, CandleRecord[]>;

      // Build 1h candles first so 24h open/high/low/sparkline are coherent
      const hourBars = this.generateHistoricalCandles(config, '1h', 180, nowSec, rand, config.initialPrice);
      const currentPrice = hourBars[hourBars.length - 1].close;

      for (const interval of ALL_INTERVALS) {
        if (interval === '1h') {
          candles[interval] = hourBars;
        } else {
          candles[interval] = this.generateHistoricalCandles(
            config,
            interval,
            interval === '1d' ? 120 : 180,
            nowSec,
            rand,
            currentPrice
          );
        }
      }

      const last24 = hourBars.slice(-24);
      const open24h = last24[0]?.open ?? currentPrice;
      let high24h = currentPrice;
      let low24h = currentPrice;
      for (const b of last24) {
        if (b.high > high24h) high24h = b.high;
        if (b.low < low24h) low24h = b.low;
      }

      const sparkline = last24.map((b) => b.close);
      const recentTrades: TradeRecord[] = [];
      let tradePrice = currentPrice;
      for (let i = 24; i >= 1; i--) {
        const delta = (rand() - 0.5) * config.volatility * 0.8;
        tradePrice = snapToTick(tradePrice * (1 + delta), config);
        const side: OrderSide = rand() > 0.48 ? 'buy' : 'sell';
        const baseAmt = this.randomTradeSize(config, rand);
        recentTrades.unshift({
          id: `trd_seed_${config.id}_${i}`,
          pairId: config.tickerId,
          price: tradePrice,
          amount: baseAmt,
          quoteVolume: roundTo(tradePrice * baseAmt, config.priceDecimals),
          side,
          buyerOrderId: null,
          sellerOrderId: null,
          buyerUserId: null,
          sellerUserId: null,
          fee: 0,
          createdAt: nowMs - i * (2500 + Math.floor(rand() * 4500)),
        });
      }

      const candleSources = Object.fromEntries(
        ALL_INTERVALS.map((iv) => [iv, 'simulated' as const])
      ) as Record<CandleInterval, 'binance' | 'simulated'>;

      const state: PairState = {
        config,
        lastPrice: currentPrice,
        open24h,
        high24h,
        low24h,
        volBase24h: config.baseVolume24h,
        volQuote24h: roundTo(config.baseVolume24h * currentPrice, 0),
        mmBids: [],
        mmAsks: [],
        recentTrades,
        candles,
        candleSources,
        sparkline: this.feed?.getStatus().enabled ? [] : sparkline,
        sparklineRealLoadedAt: null,
        liveSyncedAt: null,
        dataSource: 'simulated',
      };
      this.rebuildMMLiquidity(state, rand);
      this.pairs.set(config.tickerId, state);
    }
  }

  private generateHistoricalCandles(
    config: MarketConfig,
    interval: CandleInterval,
    count: number,
    nowSec: number,
    rand: () => number,
    anchorEndPrice: number
  ): CandleRecord[] {
    const stepSec = INTERVAL_SECONDS[interval];
    const latestBucket = Math.floor(nowSec / stepSec) * stepSec;
    const scale = Math.sqrt(stepSec / 300);
    const barVol = Math.min(0.045, config.volatility * scale * 1.4);

    // Random walk backwards from anchorEndPrice so all timeframes meet cleanly at currentPrice
    const closes = new Array<number>(count);
    closes[count - 1] = anchorEndPrice;
    for (let i = count - 2; i >= 0; i--) {
      const drift = (rand() - 0.495) * barVol;
      const prev = closes[i + 1] / (1 + drift);
      // Keep within reasonable band of initialPrice
      const clamped = Math.max(config.initialPrice * 0.65, Math.min(config.initialPrice * 1.45, prev));
      closes[i] = snapToTick(clamped, config);
    }

    const result: CandleRecord[] = [];
    for (let i = 0; i < count; i++) {
      const time = latestBucket - (count - 1 - i) * stepSec;
      const open = i === 0 ? closes[0] : closes[i - 1];
      const close = closes[i];
      const wickUp = Math.abs((rand() - 0.3) * barVol * 0.65);
      const wickDown = Math.abs((rand() - 0.3) * barVol * 0.65);
      const high = snapToTick(Math.max(open, close) * (1 + wickUp), config);
      const low = snapToTick(Math.min(open, close) * (1 - wickDown), config);
      const basePerBar = (config.baseVolume24h / (86400 / stepSec)) * (0.4 + rand() * 1.3);
      result.push({
        time,
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: roundTo(Math.max(config.stepSize, basePerBar), config.amountDecimals),
      });
    }
    return result;
  }

  private randomTradeSize(config: MarketConfig, rand: () => number = Math.random): number {
    const avgQuote = config.quoteAsset === 'IDR' ? 3_500_000 : 250;
    const multiplier = 0.08 + rand() ** 2 * 4.5;
    const raw = (avgQuote * multiplier) / Math.max(config.initialPrice, 0.0001);
    return Math.max(config.stepSize, roundTo(raw, config.amountDecimals));
  }

  private rebuildMMLiquidity(state: PairState, rand: () => number = Math.random): void {
    const { config, lastPrice } = state;
    const bids: MMLevel[] = [];
    const asks: MMLevel[] = [];
    const baseSpreadRatio = config.category === 'Stablecoin' ? 0.0004 : 0.0007;
    const halfSpread = Math.max(config.tickSize, snapToTick(lastPrice * baseSpreadRatio, config));

    for (let i = 0; i < 18; i++) {
      const stepFactor = 1 + i * 0.14;
      const offset = Math.max(config.tickSize * (i + 1), snapToTick(halfSpread * (i + 1) * stepFactor, config));
      const bidPrice = snapToTick(Math.max(config.tickSize, lastPrice - offset), config);
      const askPrice = snapToTick(lastPrice + offset, config);

      const depthQuote =
        (config.quoteAsset === 'IDR' ? 28_000_000 : 1800) * (0.45 + rand() * 1.9) * (1 + i * 0.25);
      const bidAmt = Math.max(config.stepSize, roundTo(depthQuote / bidPrice, config.amountDecimals));
      const askAmt = Math.max(config.stepSize, roundTo((depthQuote * (0.7 + rand() * 0.6)) / askPrice, config.amountDecimals));

      if (!bids.some((b) => b.price === bidPrice)) {
        bids.push({ price: bidPrice, amount: bidAmt });
      }
      if (!asks.some((a) => a.price === askPrice)) {
        asks.push({ price: askPrice, amount: askAmt });
      }
    }

    bids.sort((a, b) => b.price - a.price);
    asks.sort((a, b) => a.price - b.price);
    state.mmBids = bids;
    state.mmAsks = asks;
  }

  public start(intervalMs = 1500): void {
    if (!this.tickTimer) {
      this.tickTimer = setInterval(() => this.runSimulationTick(), intervalMs);
    }
    if (this.feed && !this.activeDepthTimer) {
      this.activeDepthTimer = setInterval(() => {
        void this.pollActivePairsLiveDepth();
      }, 2200);
    }
    if (this.feed && !this.sparklineTimer) {
      // Gently backfill real 1h sparklines (2 pairs every 2.5s, cached 5m) respecting Binance Vision limits
      void this.pollSparklineBatch();
      this.sparklineTimer = setInterval(() => {
        void this.pollSparklineBatch();
      }, 2500);
    }
  }

  public stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.activeDepthTimer) {
      clearInterval(this.activeDepthTimer);
      this.activeDepthTimer = null;
    }
    if (this.sparklineTimer) {
      clearInterval(this.sparklineTimer);
      this.sparklineTimer = null;
    }
    this.feed?.stop();
  }

  private async pollSparklineBatch(): Promise<void> {
    if (!this.feed || !this.feed.getStatus().enabled) return;
    const allPairs = [...this.pairs.values()].filter((s) => this.feed!.getBinanceSymbol(s.config.tickerId) !== null);
    if (allPairs.length === 0) return;

    const now = Date.now();
    let fetched = 0;
    for (let tried = 0; tried < allPairs.length && fetched < 2; tried++) {
      const idx = (this.sparklineCursor + tried) % allPairs.length;
      const st = allPairs[idx];
      if (st.sparklineRealLoadedAt !== null && now - st.sparklineRealLoadedAt < 5 * 60_000) {
        continue;
      }
      this.sparklineCursor = (idx + 1) % allPairs.length;
      const klines = await this.feed.fetchCandles(st.config.tickerId, '1h', 24);
      if (klines && klines.length > 0) {
        st.sparkline = klines.slice(-24).map((c) => c.close);
        st.sparklineRealLoadedAt = Date.now();
        fetched++;
      }
    }
    if (fetched > 0) {
      this.emit('summaries', this.getAllTickers());
    }
  }

  public applyLiveTickerBatch(tickers: LiveTickerData[], usdIdr: number): void {
    const now = Date.now();
    const byBase = new Map<string, LiveTickerData>();
    for (const t of tickers) byBase.set(t.baseAsset, t);

    for (const state of this.pairs.values()) {
      const { config } = state;

      // Live USDT/IDR derived directly from Frankfurter ECB USD/IDR FX rate
      if (config.tickerId === 'usdt_idr') {
        const fxPrice = snapToTick(usdIdr, config);
        if (state.liveSyncedAt === null) {
          state.open24h = fxPrice;
          state.high24h = fxPrice;
          state.low24h = fxPrice;
        }
        state.sparkline = [];
        state.lastPrice = fxPrice;
        if (fxPrice > state.high24h) state.high24h = fxPrice;
        if (fxPrice < state.low24h) state.low24h = fxPrice;
        state.liveSyncedAt = now;
        state.dataSource = 'fx_derived';
        this.rebuildMMLiquidity(state);
        this.recordCandleTick(state, fxPrice, 0, now);
        this.processStopAndRestingOrders(state, now);
        this.processPriceAlarms(state, now);
        continue;
      }

      const live = byBase.get(config.baseAsset);
      if (!live) continue;

      const mult = config.quoteAsset === 'IDR' ? usdIdr : 1;
      const lastPrice = snapToTick(live.lastUsd * mult, config);
      const open24h = snapToTick(live.openUsd * mult, config);
      const high24h = snapToTick(live.highUsd * mult, config);
      const low24h = snapToTick(live.lowUsd * mult, config);

      const firstSync = state.liveSyncedAt === null;
      const nextVolBase = roundTo(live.volBase, config.amountDecimals);

      state.lastPrice = lastPrice;
      state.open24h = open24h;
      state.high24h = Math.max(high24h, lastPrice);
      state.low24h = Math.min(low24h, lastPrice);
      state.volBase24h = nextVolBase;
      state.volQuote24h = roundTo(live.volQuoteUsd * mult, config.quoteAsset === 'IDR' ? 0 : 2);
      state.liveSyncedAt = now;
      state.dataSource = 'binance';

      // Never retain simulated sparkline points once dataSource is 'binance' — wait for real 1h klines
      if (state.sparklineRealLoadedAt === null) {
        state.sparkline = [];
      }

      if (firstSync) {
        this.rebuildMMLiquidity(state);
      } else if (!this.activePairs.has(config.tickerId)) {
        // Non-active pairs keep book anchored tightly to live reference price
        this.rebuildMMLiquidity(state);
      }

      // B9: Never derive candle volume from rolling 24h volume deltas; add 0 on ticker updates
      this.recordCandleTick(state, lastPrice, 0, now);

      // Process real-world price crossing user Stop-Limit / Limit orders & Price Alarms
      this.processStopAndRestingOrders(state, now);
      this.processPriceAlarms(state, now);

      if (this.activePairs.has(config.tickerId)) {
        this.emit('pair_tick', {
          pairId: config.tickerId,
          ticker: this.buildTickerSnapshot(state),
          book: this.getOrderBook(config.tickerId),
          candles: Object.fromEntries(
            ALL_INTERVALS.map((iv) => [iv, state.candles[iv][state.candles[iv].length - 1]])
          ),
          candleSources: { ...state.candleSources },
        });
      }
    }

    this.emit('summaries', this.getAllTickers());
    this.emit('feed_status', this.getFeedStatus());
  }

  public applyLiveDepth(pairParam: string, depth: LiveDepthData): void {
    const config = resolveMarket(pairParam);
    if (!config) return;
    const state = this.pairs.get(config.tickerId);
    if (!state) return;
    state.mmBids = depth.bids;
    state.mmAsks = depth.asks;
  }

  public applyLiveCandles(pairParam: string, interval: CandleInterval, candles: CandleRecord[]): void {
    const config = resolveMarket(pairParam);
    if (!config || candles.length === 0) return;
    const state = this.pairs.get(config.tickerId);
    if (!state) return;
    // Deep-copy candle objects so local simulation ticks never mutate cached upstream arrays
    const cloned = candles.map((c) => ({ ...c }));
    state.candles[interval] = cloned;
    state.candleSources[interval] = 'binance';
    if (interval === '1h') {
      state.sparkline = cloned.slice(-24).map((c) => c.close);
      state.sparklineRealLoadedAt = Date.now();
    }
  }

  public applyLiveTrades(pairParam: string, liveTrades: TradeRecord[]): void {
    const config = resolveMarket(pairParam);
    if (!config || liveTrades.length === 0) return;
    const state = this.pairs.get(config.tickerId);
    if (!state) return;
    // Keep local user fills + real live prints, deduplicated and sorted newest first
    const userTrades = state.recentTrades.filter((t) => t.buyerUserId !== null || t.sellerUserId !== null);
    const seen = new Set<string>();
    const merged: TradeRecord[] = [];
    for (const tr of [...userTrades, ...liveTrades]) {
      if (seen.has(tr.id)) continue;
      seen.add(tr.id);
      merged.push(tr);
    }
    merged.sort((a, b) => b.createdAt - a.createdAt);
    state.recentTrades = merged.slice(0, 80);
  }

  public getCandleSources(pairParam: string): Record<CandleInterval, 'binance' | 'simulated'> {
    const config = resolveMarket(pairParam);
    const fallback = Object.fromEntries(
      ALL_INTERVALS.map((iv) => [iv, 'simulated' as const])
    ) as Record<CandleInterval, 'binance' | 'simulated'>;
    if (!config) return fallback;
    const state = this.pairs.get(config.tickerId);
    if (!state) return fallback;
    const isFresh = state.liveSyncedAt !== null && Date.now() - state.liveSyncedAt < 30_000;
    if (!isFresh) return fallback;
    return { ...state.candleSources };
  }

  public async ensureLiveCandlesWithSource(
    pairParam: string,
    interval: CandleInterval,
    limit = 180
  ): Promise<{ candles: CandleRecord[]; dataSource: 'binance' | 'simulated' }> {
    const config = resolveMarket(pairParam);
    if (!config) return { candles: [], dataSource: 'simulated' };
    const safeInterval: CandleInterval = ALL_INTERVALS.includes(interval) ? interval : '15m';
    if (this.feed) {
      const live = await this.feed.fetchCandles(config.tickerId, safeInterval, limit);
      if (live && live.length > 0) {
        this.applyLiveCandles(config.tickerId, safeInterval, live);
        return { candles: live.slice(-limit), dataSource: 'binance' };
      }
    }
    const state = this.pairs.get(config.tickerId);
    // If live fetch failed or feed is stale, never report cached/mixed series as 'binance'
    if (state) {
      const isFresh = state.liveSyncedAt !== null && Date.now() - state.liveSyncedAt < 30_000;
      if (this.feed || !isFresh) {
        state.candleSources[safeInterval] = 'simulated';
      }
    }
    return {
      candles: this.getCandles(config.tickerId, safeInterval, limit),
      dataSource: state?.candleSources[safeInterval] ?? 'simulated',
    };
  }

  public async ensureLiveCandles(pairParam: string, interval: CandleInterval, limit = 180): Promise<CandleRecord[]> {
    const res = await this.ensureLiveCandlesWithSource(pairParam, interval, limit);
    return res.candles;
  }

  public async ensureLiveDepth(pairParam: string, depth = 18, userId?: string): Promise<OrderBookSnapshot | null> {
    const config = resolveMarket(pairParam);
    if (!config) return null;
    if (this.feed) {
      const live = await this.feed.fetchDepth(config.tickerId, Math.max(depth, 20));
      if (live) {
        this.applyLiveDepth(config.tickerId, live);
      }
    }
    return this.getOrderBook(config.tickerId, depth, userId);
  }

  public async ensureLiveTrades(pairParam: string, limit = 40): Promise<TradeRecord[]> {
    const config = resolveMarket(pairParam);
    if (!config) return [];
    if (this.feed) {
      const live = await this.feed.fetchRecentTrades(config.tickerId, Math.min(50, limit));
      if (live) {
        this.applyLiveTrades(config.tickerId, live);
      }
    }
    return this.getRecentTrades(config.tickerId, limit);
  }

  private async pollActivePairsLiveDepth(): Promise<void> {
    if (!this.feed || this.activePairs.size === 0) return;
    for (const pairId of this.activePairs.keys()) {
      const [depth, trades] = await Promise.all([
        this.feed.fetchDepth(pairId, 20),
        this.feed.fetchRecentTrades(pairId, 25),
      ]);
      const state = this.pairs.get(pairId);
      if (!state) continue;
      if (depth) {
        this.applyLiveDepth(pairId, depth);
        this.emit('depth', { pairId, book: this.getOrderBook(pairId) });
      }
      if (trades && trades.length > 0) {
        // B3: Track full set of already-known trade IDs before merging; emit only genuinely new IDs
        const knownIds = new Set(state.recentTrades.map((t) => t.id));
        this.applyLiveTrades(pairId, trades);
        const fresh = trades.filter((t) => !knownIds.has(t.id));
        if (fresh.length > 0) {
          this.emit('trades', { pairId, trades: fresh });
        }
      }
    }
  }

  private getOpenUserOrders(pairId: string, side?: OrderSide): OrderRecord[] {
    const sql = side
      ? `SELECT * FROM orders WHERE pair_id = ? AND side = ? AND status IN ('open', 'partial') AND (type = 'limit' OR (type = 'stop_limit' AND stop_triggered = 1)) ORDER BY ${
          side === 'buy' ? 'price DESC' : 'price ASC'
        }, created_at ASC`
      : `SELECT * FROM orders WHERE pair_id = ? AND status IN ('open', 'partial') AND (type = 'limit' OR (type = 'stop_limit' AND stop_triggered = 1)) ORDER BY created_at ASC`;

    const rows = (side ? this.db.prepare(sql).all(pairId, side) : this.db.prepare(sql).all(pairId)) as Record<
      string,
      unknown
    >[];
    return rows.map(this.mapOrderRow);
  }

  private mapOrderRow(r: Record<string, unknown>): OrderRecord {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      pairId: String(r.pair_id),
      side: r.side as OrderSide,
      type: r.type as OrderType,
      price: Number(r.price),
      stopPrice: r.stop_price === null ? null : Number(r.stop_price),
      stopTriggered: Number(r.stop_triggered ?? 0),
      amount: Number(r.amount),
      filled: Number(r.filled),
      remaining: Number(r.remaining),
      quoteSpent: Number(r.quote_spent),
      fee: Number(r.fee),
      status: r.status as OrderRecord['status'],
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  public getTicker(pairParam: string): TickerSnapshot | null {
    const config = resolveMarket(pairParam);
    if (!config) return null;
    const state = this.pairs.get(config.tickerId);
    if (!state) return null;
    return this.buildTickerSnapshot(state);
  }

  public getAllTickers(): TickerSnapshot[] {
    const list: TickerSnapshot[] = [];
    for (const state of this.pairs.values()) {
      list.push(this.buildTickerSnapshot(state));
    }
    return list;
  }

  public getAssetPriceInIdr(asset: string): number {
    const sym = asset.toUpperCase();
    if (sym === 'IDR') return 1;
    const direct = this.pairs.get(`${sym.toLowerCase()}_idr`);
    if (direct) return direct.lastPrice;
    const usdtIdr = this.pairs.get('usdt_idr')?.lastPrice ?? 16050;
    const viaUsdt = this.pairs.get(`${sym.toLowerCase()}_usdt`);
    if (viaUsdt) return viaUsdt.lastPrice * usdtIdr;
    return 0;
  }

  private buildTickerSnapshot(state: PairState): TickerSnapshot {
    const { config } = state;
    const book = this.getOrderBook(config.tickerId, 1);
    const bestBid = book?.bids[0]?.price ?? state.lastPrice;
    const bestAsk = book?.asks[0]?.price ?? state.lastPrice;
    const change24h = state.lastPrice - state.open24h;
    const changePercent24h = state.open24h > 0 ? (change24h / state.open24h) * 100 : 0;

    return {
      pairId: config.id,
      tickerId: config.tickerId,
      symbol: config.symbol,
      baseAsset: config.baseAsset,
      quoteAsset: config.quoteAsset,
      name: config.name,
      category: config.category,
      accentColor: config.accentColor,
      last: state.lastPrice,
      open24h: state.open24h,
      high24h: state.high24h,
      low24h: state.low24h,
      buy: bestBid,
      sell: bestAsk,
      change24h: roundTo(change24h, config.priceDecimals),
      changePercent24h: roundTo(changePercent24h, 2),
      volBase: roundTo(state.volBase24h, config.amountDecimals),
      volQuote: roundTo(state.volQuote24h, config.quoteAsset === 'IDR' ? 0 : 2),
      sparkline: state.sparkline,
      dataSource:
        state.liveSyncedAt !== null && Date.now() - state.liveSyncedAt < 30_000
          ? state.dataSource
          : 'simulated',
      featured: config.featured,
      isNew: config.isNew,
      serverTime: Math.floor(Date.now() / 1000),
    };
  }

  public getOrderBook(pairParam: string, depth = 18, currentUserId?: string): OrderBookSnapshot | null {
    const config = resolveMarket(pairParam);
    if (!config) return null;
    const state = this.pairs.get(config.tickerId);
    if (!state) return null;

    const userOrders = this.getOpenUserOrders(config.tickerId);
    const bidMap = new Map<number, { amount: number; hasUserOrder: boolean }>();
    const askMap = new Map<number, { amount: number; hasUserOrder: boolean }>();

    for (const lvl of state.mmBids) {
      bidMap.set(lvl.price, { amount: lvl.amount, hasUserOrder: false });
    }
    for (const lvl of state.mmAsks) {
      askMap.set(lvl.price, { amount: lvl.amount, hasUserOrder: false });
    }

    for (const ord of userOrders) {
      const target = ord.side === 'buy' ? bidMap : askMap;
      const existing = target.get(ord.price);
      const isMine = currentUserId ? ord.userId === currentUserId : false;
      if (existing) {
        existing.amount = roundTo(existing.amount + ord.remaining, config.amountDecimals);
        existing.hasUserOrder = existing.hasUserOrder || isMine;
      } else {
        target.set(ord.price, { amount: ord.remaining, hasUserOrder: isMine });
      }
    }

    const sortedBids = [...bidMap.entries()]
      .sort((a, b) => b[0] - a[0])
      .slice(0, depth);
    const sortedAsks = [...askMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .slice(0, depth);

    let cumBid = 0;
    const bids: OrderBookLevel[] = sortedBids.map(([price, info]) => {
      cumBid = roundTo(cumBid + info.amount, config.amountDecimals);
      return { price, amount: info.amount, total: cumBid, hasUserOrder: info.hasUserOrder };
    });

    let cumAsk = 0;
    const asks: OrderBookLevel[] = sortedAsks.map(([price, info]) => {
      cumAsk = roundTo(cumAsk + info.amount, config.amountDecimals);
      return { price, amount: info.amount, total: cumAsk, hasUserOrder: info.hasUserOrder };
    });

    const bestBid = bids[0]?.price ?? state.lastPrice;
    const bestAsk = asks[0]?.price ?? state.lastPrice;
    const spread = Math.max(0, roundTo(bestAsk - bestBid, config.priceDecimals));
    const spreadPercent = bestAsk > 0 ? roundTo((spread / bestAsk) * 100, 3) : 0;

    return {
      pairId: config.tickerId,
      bids,
      asks,
      spread,
      spreadPercent,
      timestamp: Date.now(),
    };
  }

  public getRecentTrades(pairParam: string, limit = 40): TradeRecord[] {
    const config = resolveMarket(pairParam);
    if (!config) return [];
    const state = this.pairs.get(config.tickerId);
    if (!state) return [];
    return state.recentTrades.slice(0, limit);
  }

  public getCandles(pairParam: string, interval: CandleInterval = '15m', limit = 180): CandleRecord[] {
    const config = resolveMarket(pairParam);
    if (!config) return [];
    const state = this.pairs.get(config.tickerId);
    if (!state) return [];
    const safeInterval: CandleInterval = ALL_INTERVALS.includes(interval) ? interval : '15m';
    const arr = state.candles[safeInterval];
    return arr.slice(-limit);
  }

  private recordCandleTick(state: PairState, price: number, volume: number, timestampMs: number): void {
    const tsSec = Math.floor(timestampMs / 1000);
    for (const interval of ALL_INTERVALS) {
      const step = INTERVAL_SECONDS[interval];
      const bucket = Math.floor(tsSec / step) * step;
      const list = state.candles[interval];
      const last = list[list.length - 1];
      if (last && last.time === bucket) {
        last.close = price;
        if (price > last.high) last.high = price;
        if (price < last.low) last.low = price;
        last.volume = roundTo(last.volume + volume, state.config.amountDecimals);
      } else if (!last || bucket > last.time) {
        const open = last ? last.close : price;
        list.push({
          time: bucket,
          open,
          high: Math.max(open, price),
          low: Math.min(open, price),
          close: price,
          volume: roundTo(volume, state.config.amountDecimals),
        });
        if (list.length > 300) {
          list.shift();
        }
      }
    }
  }

  public placeOrder(input: PlaceOrderInput): PlaceOrderResult {
    const config = resolveMarket(input.pair);
    if (!config) {
      throw new Error(`Unknown trading pair: ${input.pair}`);
    }
    const state = this.pairs.get(config.tickerId)!;

    if (input.side !== 'buy' && input.side !== 'sell') {
      throw new Error('Side must be "buy" or "sell"');
    }
    if (!['limit', 'market', 'stop_limit'].includes(input.type)) {
      throw new Error('Type must be "limit", "market", or "stop_limit"');
    }

    const now = Date.now();
    const orderId = `ord_${crypto.randomBytes(8).toString('hex')}`;
    const emittedTrades: TradeRecord[] = [];
    const pendingUserEvents: { userId: string; kind: string; order: OrderRecord; message: string }[] = [];

    const orderResult = runInTransaction(this.db, () => {
      ensureWalletRow(this.db, input.userId, config.baseAsset);
      ensureWalletRow(this.db, input.userId, config.quoteAsset);

      const getBalance = (asset: string): { available: number; locked: number } => {
        const row = this.db
          .prepare(`SELECT available, locked FROM wallets WHERE user_id = ? AND asset = ?`)
          .get(input.userId, asset) as { available: number; locked: number } | undefined;
        return row ?? { available: 0, locked: 0 };
      };

      if (input.type === 'market') {
        return this.executeMarketOrderInTx(
          input,
          config,
          state,
          orderId,
          now,
          getBalance,
          emittedTrades,
          pendingUserEvents
        );
      }

      // Limit or Stop-Limit
      if (!input.price || !Number.isFinite(input.price) || input.price <= 0) {
        throw new Error('Valid limit price is required');
      }
      if (!input.amount || !Number.isFinite(input.amount) || input.amount <= 0) {
        throw new Error('Valid order amount is required');
      }

      const limitPrice = snapToTick(input.price, config);
      const amount = snapToStep(input.amount, config);
      const totalQuote = limitPrice * amount;

      if (amount < config.minBaseOrder || totalQuote < config.minQuoteOrder) {
        throw new Error(
          `Minimum order is ${config.minQuoteOrder.toLocaleString('id-ID')} ${config.quoteAsset} (${config.minBaseOrder} ${config.baseAsset})`
        );
      }

      let stopPrice: number | null = null;
      let stopTriggered = 1;
      if (input.type === 'stop_limit') {
        if (!input.stopPrice || !Number.isFinite(input.stopPrice) || input.stopPrice <= 0) {
          throw new Error('Valid stop trigger price is required for stop-limit orders');
        }
        stopPrice = snapToTick(input.stopPrice, config);
        // B5: Reject already-triggered Stop-Limit prices
        if (input.side === 'buy' && stopPrice <= state.lastPrice) {
          throw new Error(
            `Buy Stop-Limit trigger price must be above current price (${state.lastPrice.toLocaleString('id-ID')} ${config.quoteAsset})`
          );
        }
        if (input.side === 'sell' && stopPrice >= state.lastPrice) {
          throw new Error(
            `Sell Stop-Limit trigger price must be below current price (${state.lastPrice.toLocaleString('id-ID')} ${config.quoteAsset})`
          );
        }
        stopTriggered = 0;
      }

      // Lock user funds
      if (input.side === 'buy') {
        const bal = getBalance(config.quoteAsset);
        if (bal.available + 1e-8 < totalQuote) {
          throw new Error(
            `Insufficient ${config.quoteAsset} balance. Need ${roundTo(totalQuote, config.priceDecimals).toLocaleString('id-ID')} ${config.quoteAsset}`
          );
        }
        this.db
          .prepare(`UPDATE wallets SET available = available - ?, locked = locked + ? WHERE user_id = ? AND asset = ?`)
          .run(totalQuote, totalQuote, input.userId, config.quoteAsset);
      } else {
        const bal = getBalance(config.baseAsset);
        if (bal.available + 1e-10 < amount) {
          throw new Error(`Insufficient ${config.baseAsset} balance. Need ${amount} ${config.baseAsset}`);
        }
        this.db
          .prepare(`UPDATE wallets SET available = available - ?, locked = locked + ? WHERE user_id = ? AND asset = ?`)
          .run(amount, amount, input.userId, config.baseAsset);
      }

      const order: OrderRecord = {
        id: orderId,
        userId: input.userId,
        pairId: config.tickerId,
        side: input.side,
        type: input.type,
        price: limitPrice,
        stopPrice,
        stopTriggered,
        amount,
        filled: 0,
        remaining: amount,
        quoteSpent: 0,
        fee: 0,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      };

      this.db
        .prepare(
          `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, quote_spent, fee, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          order.id,
          order.userId,
          order.pairId,
          order.side,
          order.type,
          order.price,
          order.stopPrice,
          order.stopTriggered,
          order.amount,
          order.filled,
          order.remaining,
          order.quoteSpent,
          order.fee,
          order.status,
          order.createdAt,
          order.updatedAt
        );

      // If regular limit order, immediately try to match against opposite book
      if (order.stopTriggered === 1) {
        this.matchRestingOrderInTx(order, config, state, emittedTrades, pendingUserEvents, now);
      }

      return order;
    });

    for (const ev of pendingUserEvents) {
      this.emit('user_event', ev);
    }
    this.broadcastAfterOrder(config, state, emittedTrades, orderResult);
    return { order: orderResult, trades: emittedTrades };
  }

  private executeMarketOrderInTx(
    input: PlaceOrderInput,
    config: MarketConfig,
    state: PairState,
    orderId: string,
    now: number,
    getBalance: (asset: string) => { available: number; locked: number },
    emittedTrades: TradeRecord[],
    pendingUserEvents: { userId: string; kind: string; order: OrderRecord; message: string }[]
  ): OrderRecord {
    const isBuy = input.side === 'buy';
    const oppSide: OrderSide = isBuy ? 'sell' : 'buy';
    const oppUserOrders = this.getOpenUserOrders(config.tickerId, oppSide).filter((o) => o.userId !== input.userId);
    const mmLevels = isBuy ? state.mmAsks : state.mmBids;

    // Combine liquidity sources in strict price priority
    type LiqSlice = { price: number; amount: number; userOrder?: OrderRecord; mmLevel?: MMLevel };
    const slices: LiqSlice[] = [
      ...oppUserOrders.map((o) => ({ price: o.price, amount: o.remaining, userOrder: o })),
      ...mmLevels.map((l) => ({ price: l.price, amount: l.amount, mmLevel: l })),
    ];
    slices.sort((a, b) => (isBuy ? a.price - b.price : b.price - a.price));

    if (slices.length === 0) {
      throw new Error('Insufficient liquidity: order book is empty');
    }

    let filledBase = 0;
    let totalQuote = 0;

    if (isBuy) {
      let quoteBudget: number;
      let targetBase: number | null = null;

      if (input.quoteAmount && input.quoteAmount > 0) {
        quoteBudget = input.quoteAmount;
        // B2: Verify total book liquidity BEFORE consuming any slice or mutating memory
        const totalAvailQuote = slices.reduce((sum, s) => sum + s.amount * s.price, 0);
        const tolQuote = Math.max(config.tickSize * config.stepSize, quoteBudget * 0.001);
        if (totalAvailQuote + tolQuote < quoteBudget) {
          throw new Error(
            `Insufficient liquidity to fill market buy (${roundTo(totalAvailQuote, config.priceDecimals).toLocaleString('id-ID')} ${config.quoteAsset} available)`
          );
        }
      } else if (input.amount && input.amount > 0) {
        targetBase = snapToStep(input.amount, config);
        if (targetBase < config.minBaseOrder) {
          throw new Error(`Minimum market buy is ${config.minBaseOrder} ${config.baseAsset}`);
        }
        // B2: Verify total base liquidity BEFORE consuming any slice
        const totalAvailBase = slices.reduce((sum, s) => sum + s.amount, 0);
        if (totalAvailBase + config.stepSize * 0.5 < targetBase) {
          throw new Error(
            `Insufficient liquidity to fill market buy (${roundTo(totalAvailBase, config.amountDecimals)} ${config.baseAsset} available)`
          );
        }
        let rem = targetBase;
        let est = 0;
        for (const s of slices) {
          if (rem <= 0) break;
          const take = Math.min(rem, s.amount);
          est += take * s.price;
          rem -= take;
        }
        quoteBudget = est * 1.001;
      } else {
        throw new Error('Provide either quoteAmount (IDR/USDT) or amount for market buy');
      }

      if (quoteBudget < config.minQuoteOrder) {
        throw new Error(`Minimum market buy is ${config.minQuoteOrder.toLocaleString('id-ID')} ${config.quoteAsset}`);
      }

      const bal = getBalance(config.quoteAsset);
      if (bal.available + 1e-6 < quoteBudget) {
        throw new Error(`Insufficient ${config.quoteAsset} balance`);
      }

      let remQuote = quoteBudget;
      let remBase = targetBase ?? Number.POSITIVE_INFINITY;

      for (const s of slices) {
        if (remQuote < config.minQuoteOrder * 0.0001 || remBase <= config.stepSize * 0.1) break;
        const maxBaseFromQuote = remQuote / s.price;
        const fillAmt = Math.min(s.amount, maxBaseFromQuote, remBase);
        if (fillAmt <= 0) continue;

        const fillQuote = fillAmt * s.price;
        filledBase += fillAmt;
        totalQuote += fillQuote;
        remQuote -= fillQuote;
        if (targetBase !== null) remBase -= fillAmt;

        this.consumeOppositeSliceInTx(
          s,
          fillAmt,
          config,
          orderId,
          input.userId,
          'buy',
          now,
          emittedTrades,
          pendingUserEvents
        );
      }

      if (filledBase <= 0) {
        throw new Error('Insufficient liquidity to fill market buy order');
      }

      const feeBase = filledBase * TAKER_FEE_RATE;
      const netBase = Math.max(0, filledBase - feeBase);
      const avgPrice = snapToTick(totalQuote / filledBase, config);

      // Settle buyer
      this.db
        .prepare(`UPDATE wallets SET available = available - ? WHERE user_id = ? AND asset = ?`)
        .run(totalQuote, input.userId, config.quoteAsset);
      creditWallet(this.db, input.userId, config.baseAsset, netBase);

      const order: OrderRecord = {
        id: orderId,
        userId: input.userId,
        pairId: config.tickerId,
        side: 'buy',
        type: 'market',
        price: avgPrice,
        stopPrice: null,
        stopTriggered: 1,
        amount: roundTo(filledBase, Math.max(config.amountDecimals, 6)),
        filled: roundTo(filledBase, Math.max(config.amountDecimals, 6)),
        remaining: 0,
        quoteSpent: roundTo(totalQuote, config.priceDecimals),
        fee: roundTo(feeBase * avgPrice, config.priceDecimals),
        status: 'filled',
        createdAt: now,
        updatedAt: now,
      };
      this.insertOrderRow(order);
      return order;
    } else {
      // Market Sell
      if (!input.amount || !Number.isFinite(input.amount) || input.amount <= 0) {
        throw new Error('Valid amount is required for market sell');
      }
      const sellAmt = snapToStep(input.amount, config);
      if (sellAmt < config.minBaseOrder) {
        throw new Error(`Minimum market sell is ${config.minBaseOrder} ${config.baseAsset}`);
      }
      const bal = getBalance(config.baseAsset);
      if (bal.available + 1e-10 < sellAmt) {
        throw new Error(`Insufficient ${config.baseAsset} balance`);
      }

      // B2: Check full liquidity & minQuoteOrder BEFORE consuming any slice or mutating memory
      const totalAvailBase = slices.reduce((sum, s) => sum + s.amount, 0);
      if (totalAvailBase + config.stepSize * 0.5 < sellAmt) {
        throw new Error(
          `Insufficient liquidity to fill market sell (${roundTo(totalAvailBase, config.amountDecimals)} ${config.baseAsset} available)`
        );
      }
      let estRem = sellAmt;
      let estQuote = 0;
      for (const s of slices) {
        if (estRem <= 0) break;
        const take = Math.min(estRem, s.amount);
        estQuote += take * s.price;
        estRem -= take;
      }
      if (estQuote < config.minQuoteOrder) {
        throw new Error(
          `Minimum market sell total is ${config.minQuoteOrder.toLocaleString('id-ID')} ${config.quoteAsset}`
        );
      }

      let remBase = sellAmt;
      for (const s of slices) {
        if (remBase <= 1e-10) break;
        const fillAmt = Math.min(s.amount, remBase);
        if (fillAmt <= 0) continue;
        const fillQuote = fillAmt * s.price;
        filledBase += fillAmt;
        totalQuote += fillQuote;
        remBase -= fillAmt;

        this.consumeOppositeSliceInTx(
          s,
          fillAmt,
          config,
          orderId,
          input.userId,
          'sell',
          now,
          emittedTrades,
          pendingUserEvents
        );
      }

      if (filledBase <= 0) {
        throw new Error('Insufficient liquidity to fill market sell order');
      }

      const feeQuote = totalQuote * TAKER_FEE_RATE;
      const netQuote = Math.max(0, totalQuote - feeQuote);
      const avgPrice = snapToTick(totalQuote / filledBase, config);

      this.db
        .prepare(`UPDATE wallets SET available = available - ? WHERE user_id = ? AND asset = ?`)
        .run(filledBase, input.userId, config.baseAsset);
      creditWallet(this.db, input.userId, config.quoteAsset, netQuote);

      const order: OrderRecord = {
        id: orderId,
        userId: input.userId,
        pairId: config.tickerId,
        side: 'sell',
        type: 'market',
        price: avgPrice,
        stopPrice: null,
        stopTriggered: 1,
        amount: filledBase,
        filled: filledBase,
        remaining: 0,
        quoteSpent: roundTo(totalQuote, config.priceDecimals),
        fee: roundTo(feeQuote, config.priceDecimals),
        status: 'filled',
        createdAt: now,
        updatedAt: now,
      };
      this.insertOrderRow(order);
      return order;
    }
  }

  private matchRestingOrderInTx(
    order: OrderRecord,
    config: MarketConfig,
    state: PairState,
    emittedTrades: TradeRecord[],
    pendingUserEvents: { userId: string; kind: string; order: OrderRecord; message: string }[],
    now: number
  ): void {
    const isBuy = order.side === 'buy';
    const oppSide: OrderSide = isBuy ? 'sell' : 'buy';
    const oppUserOrders = this.getOpenUserOrders(config.tickerId, oppSide).filter((o) => o.userId !== order.userId);
    const mmLevels = isBuy ? state.mmAsks : state.mmBids;

    type LiqSlice = { price: number; amount: number; userOrder?: OrderRecord; mmLevel?: MMLevel };
    const slices: LiqSlice[] = [
      ...oppUserOrders.map((o) => ({ price: o.price, amount: o.remaining, userOrder: o })),
      ...mmLevels.map((l) => ({ price: l.price, amount: l.amount, mmLevel: l })),
    ];
    slices.sort((a, b) => (isBuy ? a.price - b.price : b.price - a.price));

    for (const s of slices) {
      if (order.remaining <= 1e-10) break;
      const crosses = isBuy ? s.price <= order.price : s.price >= order.price;
      if (!crosses) break;

      const fillAmt = Math.min(order.remaining, s.amount);
      if (fillAmt <= 0) continue;

      const execPrice = s.price;
      const fillQuote = fillAmt * execPrice;
      const feeRate = TAKER_FEE_RATE; // Crossing immediately is taker

      this.consumeOppositeSliceInTx(
        s,
        fillAmt,
        config,
        order.id,
        order.userId,
        order.side,
        now,
        emittedTrades,
        pendingUserEvents
      );

      // Settle taker (this limit order)
      if (isBuy) {
        const lockedForThisFill = fillAmt * order.price;
        const priceImprovementRefund = Math.max(0, lockedForThisFill - fillQuote);
        const feeBase = fillAmt * feeRate;
        const netBase = fillAmt - feeBase;

        this.db
          .prepare(
            `UPDATE wallets SET locked = MAX(0, locked - ?), available = available + ? WHERE user_id = ? AND asset = ?`
          )
          .run(lockedForThisFill, priceImprovementRefund, order.userId, config.quoteAsset);
        creditWallet(this.db, order.userId, config.baseAsset, netBase);
        order.fee += feeBase * execPrice;
      } else {
        const feeQuote = fillQuote * feeRate;
        const netQuote = fillQuote - feeQuote;

        this.db
          .prepare(`UPDATE wallets SET locked = MAX(0, locked - ?) WHERE user_id = ? AND asset = ?`)
          .run(fillAmt, order.userId, config.baseAsset);
        creditWallet(this.db, order.userId, config.quoteAsset, netQuote);
        order.fee += feeQuote;
      }

      order.filled = roundTo(order.filled + fillAmt, Math.max(config.amountDecimals, 8));
      order.remaining = Math.max(0, roundTo(order.amount - order.filled, Math.max(config.amountDecimals, 8)));
      order.quoteSpent = roundTo(order.quoteSpent + fillQuote, config.priceDecimals);
      order.status = order.remaining <= config.stepSize * 0.05 ? 'filled' : 'partial';
      if (order.status === 'filled') order.remaining = 0;
      order.updatedAt = now;
    }

    this.db
      .prepare(
        `UPDATE orders SET filled = ?, remaining = ?, quote_spent = ?, fee = ?, status = ?, stop_triggered = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        order.filled,
        order.remaining,
        order.quoteSpent,
        order.fee,
        order.status,
        order.stopTriggered,
        order.updatedAt,
        order.id
      );
  }

  private consumeOppositeSliceInTx(
    slice: { price: number; amount: number; userOrder?: OrderRecord; mmLevel?: MMLevel },
    fillAmt: number,
    config: MarketConfig,
    takerOrderId: string,
    takerUserId: string,
    takerSide: OrderSide,
    now: number,
    emittedTrades: TradeRecord[],
    pendingUserEvents: { userId: string; kind: string; order: OrderRecord; message: string }[]
  ): void {
    const execPrice = slice.price;
    const fillQuote = fillAmt * execPrice;
    const tradeId = `trd_${crypto.randomBytes(7).toString('hex')}`;

    let buyerOrderId: string | null = takerSide === 'buy' ? takerOrderId : null;
    let sellerOrderId: string | null = takerSide === 'sell' ? takerOrderId : null;
    let buyerUserId: string | null = takerSide === 'buy' ? takerUserId : null;
    let sellerUserId: string | null = takerSide === 'sell' ? takerUserId : null;

    if (slice.userOrder) {
      const maker = slice.userOrder;
      maker.filled = roundTo(maker.filled + fillAmt, Math.max(config.amountDecimals, 8));
      maker.remaining = Math.max(0, roundTo(maker.amount - maker.filled, Math.max(config.amountDecimals, 8)));
      maker.quoteSpent = roundTo(maker.quoteSpent + fillQuote, config.priceDecimals);
      maker.status = maker.remaining <= config.stepSize * 0.05 ? 'filled' : 'partial';
      if (maker.status === 'filled') maker.remaining = 0;

      if (maker.side === 'buy') {
        buyerOrderId = maker.id;
        buyerUserId = maker.userId;
        const lockedUsed = fillAmt * maker.price;
        const refund = Math.max(0, lockedUsed - fillQuote);
        const makerFeeBase = fillAmt * MAKER_FEE_RATE;
        maker.fee += makerFeeBase * execPrice;
        this.db
          .prepare(
            `UPDATE wallets SET locked = MAX(0, locked - ?), available = available + ? WHERE user_id = ? AND asset = ?`
          )
          .run(lockedUsed, refund, maker.userId, config.quoteAsset);
        creditWallet(this.db, maker.userId, config.baseAsset, fillAmt - makerFeeBase);
      } else {
        sellerOrderId = maker.id;
        sellerUserId = maker.userId;
        const makerFeeQuote = fillQuote * MAKER_FEE_RATE;
        maker.fee += makerFeeQuote;
        this.db
          .prepare(`UPDATE wallets SET locked = MAX(0, locked - ?) WHERE user_id = ? AND asset = ?`)
          .run(fillAmt, maker.userId, config.baseAsset);
        creditWallet(this.db, maker.userId, config.quoteAsset, fillQuote - makerFeeQuote);
      }

      this.db
        .prepare(
          `UPDATE orders SET filled = ?, remaining = ?, quote_spent = ?, fee = ?, status = ?, updated_at = ? WHERE id = ?`
        )
        .run(maker.filled, maker.remaining, maker.quoteSpent, maker.fee, maker.status, now, maker.id);

      pendingUserEvents.push({
        userId: maker.userId,
        kind: 'order_filled',
        order: { ...maker },
        message: `${maker.side.toUpperCase()} ${fillAmt} ${config.baseAsset} filled @ ${execPrice.toLocaleString('id-ID')} ${config.quoteAsset}`,
      });
    } else if (slice.mmLevel) {
      slice.mmLevel.amount = Math.max(0, roundTo(slice.mmLevel.amount - fillAmt, config.amountDecimals));
    }

    const trade: TradeRecord = {
      id: tradeId,
      pairId: config.tickerId,
      price: execPrice,
      amount: roundTo(fillAmt, Math.max(config.amountDecimals, 6)),
      quoteVolume: roundTo(fillQuote, config.priceDecimals),
      side: takerSide,
      buyerOrderId,
      sellerOrderId,
      buyerUserId,
      sellerUserId,
      fee: roundTo(fillQuote * TAKER_FEE_RATE, config.priceDecimals),
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO trades (id, pair_id, price, amount, quote_volume, side, buyer_order_id, seller_order_id, buyer_user_id, seller_user_id, fee, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        trade.id,
        trade.pairId,
        trade.price,
        trade.amount,
        trade.quoteVolume,
        trade.side,
        trade.buyerOrderId,
        trade.sellerOrderId,
        trade.buyerUserId,
        trade.sellerUserId,
        trade.fee,
        trade.createdAt
      );

    emittedTrades.push(trade);
  }

  private insertOrderRow(order: OrderRecord): void {
    this.db
      .prepare(
        `INSERT INTO orders (id, user_id, pair_id, side, type, price, stop_price, stop_triggered, amount, filled, remaining, quote_spent, fee, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        order.id,
        order.userId,
        order.pairId,
        order.side,
        order.type,
        order.price,
        order.stopPrice,
        order.stopTriggered,
        order.amount,
        order.filled,
        order.remaining,
        order.quoteSpent,
        order.fee,
        order.status,
        order.createdAt,
        order.updatedAt
      );
  }

  public cancelOrder(userId: string, orderId: string): OrderRecord {
    const cancelled = runInTransaction(this.db, () => {
      const row = this.db.prepare(`SELECT * FROM orders WHERE id = ? AND user_id = ?`).get(orderId, userId) as
        | Record<string, unknown>
        | undefined;
      if (!row) {
        throw new Error('Order not found');
      }
      const order = this.mapOrderRow(row);
      if (order.status !== 'open' && order.status !== 'partial') {
        throw new Error(`Cannot cancel order in "${order.status}" status`);
      }

      const config = MARKET_BY_TICKER.get(order.pairId)!;
      if (order.side === 'buy') {
        const refundQuote = order.remaining * order.price;
        this.db
          .prepare(
            `UPDATE wallets SET locked = MAX(0, locked - ?), available = available + ? WHERE user_id = ? AND asset = ?`
          )
          .run(refundQuote, refundQuote, userId, config.quoteAsset);
      } else {
        const refundBase = order.remaining;
        this.db
          .prepare(
            `UPDATE wallets SET locked = MAX(0, locked - ?), available = available + ? WHERE user_id = ? AND asset = ?`
          )
          .run(refundBase, refundBase, userId, config.baseAsset);
      }

      const now = Date.now();
      order.status = 'cancelled';
      order.updatedAt = now;
      this.db
        .prepare(`UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`)
        .run(now, order.id);

      return order;
    });

    const state = this.pairs.get(cancelled.pairId);
    if (state) {
      this.emit('depth', { pairId: cancelled.pairId, book: this.getOrderBook(cancelled.pairId) });
    }
    return cancelled;
  }

  private broadcastAfterOrder(
    config: MarketConfig,
    state: PairState,
    trades: TradeRecord[],
    order: OrderRecord
  ): void {
    if (trades.length > 0) {
      const latest = trades[trades.length - 1];
      state.lastPrice = latest.price;
      if (latest.price > state.high24h) state.high24h = latest.price;
      if (latest.price < state.low24h) state.low24h = latest.price;
      for (const t of trades) {
        state.volBase24h += t.amount;
        state.volQuote24h += t.quoteVolume;
        state.recentTrades.unshift(t);
        this.recordCandleTick(state, t.price, t.amount, t.createdAt);
      }
      if (state.recentTrades.length > 80) state.recentTrades.length = 80;
      state.mmBids = state.mmBids.filter((l) => l.amount > 0);
      state.mmAsks = state.mmAsks.filter((l) => l.amount > 0);
      if (state.mmBids.length < 10 || state.mmAsks.length < 10) {
        this.rebuildMMLiquidity(state);
      }

      this.emit('trades', { pairId: config.tickerId, trades });
      this.emit('ticker', this.buildTickerSnapshot(state));
      this.emit('candle', {
        pairId: config.tickerId,
        candles: Object.fromEntries(
          ALL_INTERVALS.map((iv) => [iv, state.candles[iv][state.candles[iv].length - 1]])
        ),
        candleSources: this.getCandleSources(config.tickerId),
      });
    }

    this.emit('depth', { pairId: config.tickerId, book: this.getOrderBook(config.tickerId) });
    this.emit('user_event', {
      userId: order.userId,
      kind: order.status === 'filled' ? 'order_filled' : 'order_placed',
      order,
      message: `${order.side.toUpperCase()} ${order.type} order ${order.status} (${config.baseAsset}/${config.quoteAsset})`,
    });
  }

  public runSimulationTick(): void {
    this.tickCount++;
    const now = Date.now();
    const updatedTickers: TickerSnapshot[] = [];

    for (const state of this.pairs.values()) {
      const { config } = state;
      // Never overwrite freshly live-synced pairs with random walk simulation
      if (state.liveSyncedAt !== null && now - state.liveSyncedAt < 30_000) {
        continue;
      }
      // Featured pairs update every tick; long-tail pairs update ~45% of ticks
      if (!config.featured && Math.random() > 0.45) continue;

      // Mark pair + all candle series as simulated the moment any simulated point is added
      state.dataSource = 'simulated';
      state.sparklineRealLoadedAt = null;
      for (const iv of ALL_INTERVALS) {
        state.candleSources[iv] = 'simulated';
      }

      // Mean-reverting random walk around initialPrice so prices stay realistic
      const reversion = ((config.initialPrice - state.lastPrice) / config.initialPrice) * 0.015;
      const shock = (Math.random() - 0.498) * config.volatility * 1.15;
      const nextPrice = snapToTick(Math.max(config.tickSize, state.lastPrice * (1 + reversion + shock)), config);

      state.lastPrice = nextPrice;
      if (nextPrice > state.high24h) state.high24h = nextPrice;
      if (nextPrice < state.low24h) state.low24h = nextPrice;

      const side: OrderSide = shock >= 0 ? 'buy' : 'sell';
      const tradeAmt = this.randomTradeSize(config);
      const quoteVol = roundTo(nextPrice * tradeAmt, config.priceDecimals);

      const simTrade: TradeRecord = {
        id: `trd_mm_${config.id}_${now}_${this.tickCount}`,
        pairId: config.tickerId,
        price: nextPrice,
        amount: tradeAmt,
        quoteVolume: quoteVol,
        side,
        buyerOrderId: null,
        sellerOrderId: null,
        buyerUserId: null,
        sellerUserId: null,
        fee: 0,
        createdAt: now,
      };

      state.recentTrades.unshift(simTrade);
      if (state.recentTrades.length > 80) state.recentTrades.length = 80;
      state.volBase24h += tradeAmt;
      state.volQuote24h += quoteVol;

      if (this.tickCount % 8 === 0) {
        state.sparkline = [...state.sparkline.slice(-23), nextPrice];
      }

      this.recordCandleTick(state, nextPrice, tradeAmt, now);
      this.rebuildMMLiquidity(state);

      // Check Stop-Limit triggers & fill any resting user limit orders crossed by the new market price
      this.processStopAndRestingOrders(state, now);
      this.processPriceAlarms(state, now);

      const snap = this.buildTickerSnapshot(state);
      updatedTickers.push(snap);

      this.emit('pair_tick', {
        pairId: config.tickerId,
        ticker: snap,
        book: this.getOrderBook(config.tickerId),
        trade: simTrade,
        candles: Object.fromEntries(
          ALL_INTERVALS.map((iv) => [iv, state.candles[iv][state.candles[iv].length - 1]])
        ),
        candleSources: { ...state.candleSources },
      });
    }

    if (updatedTickers.length > 0) {
      this.emit('summaries', this.getAllTickers());
    }
  }

  private processStopAndRestingOrders(state: PairState, now: number): void {
    const pairId = state.config.tickerId;
    const last = state.lastPrice;

    // 1. Activate Stop-Limit orders whose trigger has been hit
    const stopRows = this.db
      .prepare(
        `SELECT * FROM orders WHERE pair_id = ? AND type = 'stop_limit' AND stop_triggered = 0 AND status = 'open'`
      )
      .all(pairId) as Record<string, unknown>[];

    for (const r of stopRows) {
      const ord = this.mapOrderRow(r);
      if (ord.stopPrice === null) continue;
      const shouldTrigger =
        (ord.side === 'buy' && last >= ord.stopPrice) || (ord.side === 'sell' && last <= ord.stopPrice);
      if (!shouldTrigger) continue;

      const emitted: TradeRecord[] = [];
      const pendingEvents: { userId: string; kind: string; order: OrderRecord; message: string }[] = [];
      runInTransaction(this.db, () => {
        ord.stopTriggered = 1;
        ord.updatedAt = now;
        this.db.prepare(`UPDATE orders SET stop_triggered = 1, updated_at = ? WHERE id = ?`).run(now, ord.id);
        this.matchRestingOrderInTx(ord, state.config, state, emitted, pendingEvents, now);
      });

      for (const ev of pendingEvents) {
        this.emit('user_event', ev);
      }
      this.emit('user_event', {
        userId: ord.userId,
        kind: 'stop_triggered',
        order: ord,
        message: `Stop-Limit triggered for ${state.config.baseAsset}/${state.config.quoteAsset} @ ${last.toLocaleString('id-ID')}`,
      });
    }

    // 2. B7: Fill resting user limit orders ONLY up to available liquidity at crossing prices (leaving remainder partial)
    const openOrders = this.getOpenUserOrders(pairId);
    for (const ord of openOrders) {
      const isBuy = ord.side === 'buy';
      const marketable = (isBuy && last <= ord.price) || (!isBuy && last >= ord.price);
      if (!marketable) continue;

      const crossingLevels = (isBuy ? state.mmAsks : state.mmBids).filter((lvl) =>
        lvl.amount > 0 && (isBuy ? lvl.price <= ord.price : lvl.price >= ord.price)
      );
      if (crossingLevels.length === 0) continue;

      let totalFilledThisTick = 0;
      runInTransaction(this.db, () => {
        for (const lvl of crossingLevels) {
          if (ord.remaining <= state.config.stepSize * 0.05) break;
          const fillAmt = Math.min(ord.remaining, lvl.amount);
          if (fillAmt <= 0) continue;

          // Resting maker limit orders MUST execute at ord.price (while capping volume by crossing depth)
          const execPrice = ord.price;
          const fillQuote = fillAmt * execPrice;
          const feeRate = MAKER_FEE_RATE;

          if (isBuy) {
            const feeBase = fillAmt * feeRate;
            this.db
              .prepare(`UPDATE wallets SET locked = MAX(0, locked - ?) WHERE user_id = ? AND asset = ?`)
              .run(fillQuote, ord.userId, state.config.quoteAsset);
            creditWallet(this.db, ord.userId, state.config.baseAsset, fillAmt - feeBase);
            ord.fee += feeBase * execPrice;
          } else {
            const feeQuote = fillQuote * feeRate;
            this.db
              .prepare(`UPDATE wallets SET locked = MAX(0, locked - ?) WHERE user_id = ? AND asset = ?`)
              .run(fillAmt, ord.userId, state.config.baseAsset);
            creditWallet(this.db, ord.userId, state.config.quoteAsset, fillQuote - feeQuote);
            ord.fee += feeQuote;
          }

          lvl.amount = Math.max(0, roundTo(lvl.amount - fillAmt, state.config.amountDecimals));
          ord.filled = roundTo(ord.filled + fillAmt, Math.max(state.config.amountDecimals, 8));
          ord.remaining = Math.max(0, roundTo(ord.amount - ord.filled, Math.max(state.config.amountDecimals, 8)));
          ord.quoteSpent = roundTo(ord.quoteSpent + fillQuote, state.config.priceDecimals);
          ord.status = ord.remaining <= state.config.stepSize * 0.05 ? 'filled' : 'partial';
          if (ord.status === 'filled') ord.remaining = 0;
          ord.updatedAt = now;
          totalFilledThisTick += fillAmt;

          const tradeId = `trd_fill_${crypto.randomBytes(6).toString('hex')}`;
          this.db
            .prepare(
              `INSERT INTO trades (id, pair_id, price, amount, quote_volume, side, buyer_order_id, seller_order_id, buyer_user_id, seller_user_id, fee, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              tradeId,
              pairId,
              execPrice,
              fillAmt,
              fillQuote,
              isBuy ? 'sell' : 'buy',
              isBuy ? ord.id : null,
              !isBuy ? ord.id : null,
              isBuy ? ord.userId : null,
              !isBuy ? ord.userId : null,
              roundTo(fillQuote * feeRate, state.config.priceDecimals),
              now
            );
        }

        if (totalFilledThisTick > 0) {
          this.db
            .prepare(
              `UPDATE orders SET filled = ?, remaining = ?, quote_spent = ?, fee = ?, status = ?, updated_at = ? WHERE id = ?`
            )
            .run(ord.filled, ord.remaining, ord.quoteSpent, ord.fee, ord.status, now, ord.id);
        }
      });

      if (totalFilledThisTick > 0) {
        state.mmBids = state.mmBids.filter((l) => l.amount > 0);
        state.mmAsks = state.mmAsks.filter((l) => l.amount > 0);
        this.emit('user_event', {
          userId: ord.userId,
          kind: 'order_filled',
          order: ord,
          message: `Limit ${ord.side.toUpperCase()} ${roundTo(totalFilledThisTick, Math.max(state.config.amountDecimals, 6))} ${state.config.baseAsset} ${ord.status} @ ${ord.price.toLocaleString('id-ID')} ${state.config.quoteAsset}`,
        });
      }
    }
  }

  private processPriceAlarms(state: PairState, now: number): void {
    const pairId = state.config.tickerId;
    const last = state.lastPrice;
    const rows = this.db
      .prepare(`SELECT * FROM price_alarms WHERE pair_id = ? AND triggered = 0`)
      .all(pairId) as Record<string, unknown>[];

    for (const r of rows) {
      const target = Number(r.target_price);
      const direction = String(r.direction);
      const hit = (direction === 'above' && last >= target) || (direction === 'below' && last <= target);
      if (!hit) continue;

      this.db
        .prepare(`UPDATE price_alarms SET triggered = 1, triggered_at = ? WHERE id = ?`)
        .run(now, String(r.id));

      this.emit('user_event', {
        userId: String(r.user_id),
        kind: 'alarm_triggered',
        alarm: {
          id: String(r.id),
          pairId,
          targetPrice: target,
          direction,
          currentPrice: last,
        },
        message: `Price Alarm: ${state.config.baseAsset}/${state.config.quoteAsset} hit ${last.toLocaleString('id-ID')} (${direction} ${target.toLocaleString('id-ID')})`,
      });
    }
  }
}
