import { MARKETS, resolveMarket } from '../data/markets.js';
import { CandleInterval, CandleRecord, MarketConfig, OrderSide, TradeRecord } from '../types.js';

const BINANCE_VISION_BASE = 'https://data-api.binance.vision';
const FRANKFURTER_FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR';

const MAX_TICKER_CLOSE_AGE_MS = 5 * 60_000; // 5 minutes: symbols with older closeTime are frozen/stale
const MAX_FX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours since last successful Frankfurter fetch (R2-7b)
const FX_SUCCESS_INTERVAL_MS = 10 * 60_000; // 10 minutes
const FX_RETRY_BASE_MS = 15_000; // 15 seconds on failure
const FX_RETRY_MAX_MS = 60_000; // cap retry backoff at 60 seconds
const CANDLE_CACHE_FETCH_LIMIT = 300;

const INTERVAL_MS: Record<CandleInterval, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

export interface LiveTickerData {
  baseAsset: string;
  lastUsd: number;
  openUsd: number;
  highUsd: number;
  lowUsd: number;
  bidUsd: number;
  askUsd: number;
  volBase: number;
  volQuoteUsd: number;
  closeTime?: number;
  isStale?: boolean;
}

export interface LiveDepthData {
  bids: { price: number; amount: number }[];
  asks: { price: number; amount: number }[];
  fetchedAt: number;
}

export type FxStatusKind = 'live' | 'stale' | 'fallback' | 'error' | 'disabled';

export interface LiveFeedStatus {
  enabled: boolean;
  mode: 'live' | 'fallback' | 'disabled';
  fxStatus: FxStatusKind;
  cryptoSource: string;
  fxSource: string;
  usdIdrRate: number;
  fxDate: string | null;
  syncedSymbols: number;
  staleSymbols: number;
  totalMappedSymbols: number;
  lastTickerSyncAt: number | null;
  lastFxSyncAt: number | null;
  fxError: string | null;
  tickerError: string | null;
  lastError: string | null;
}

// Assets priced natively in IDR or without a direct Binance Vision USDT ticker
const NON_BINANCE_BASES = new Set(['USDT', 'IDRT', 'TEN']);

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function snapToTick(price: number, config: MarketConfig): number {
  const snapped = Math.round(price / config.tickSize) * config.tickSize;
  return Math.max(config.tickSize, roundTo(snapped, config.priceDecimals));
}

function candleCacheTtlMs(interval: CandleInterval): number {
  if (interval === '1m') return 12_000;
  if (interval === '5m' || interval === '15m') return 25_000;
  return 60_000;
}

export class LiveMarketFeed {
  private enabled: boolean;
  private usdIdrRate = 16050;
  private fxDate: string | null = null;
  private lastFxSyncAt: number | null = null;
  private lastTickerSyncAt: number | null = null;
  private fxError: string | null = null;
  private tickerError: string | null = null;
  private fxFailureCount = 0;
  private syncedSymbols = 0;
  private staleBaseAssets = new Set<string>();

  private mappedSymbols: string[];
  private symbolToBase = new Map<string, string>();
  private candleCache = new Map<string, { data: CandleRecord[]; fetchedAt: number }>();
  private depthCache = new Map<string, LiveDepthData>();
  private tradesCache = new Map<string, { data: TradeRecord[]; fetchedAt: number }>();

  private fxTimer: NodeJS.Timeout | null = null;
  private tickerTimer: NodeJS.Timeout | null = null;
  private started = false;
  private onTickerBatch: ((tickers: LiveTickerData[], usdIdr: number) => void) | null = null;
  private onStatusChange: ((status: LiveFeedStatus) => void) | null = null;

  constructor(enabled: boolean = process.env.INDORAXX_LIVE_FEED !== 'false') {
    this.enabled = enabled;
    const uniqueBases = new Set<string>();
    for (const m of MARKETS) {
      if (!NON_BINANCE_BASES.has(m.baseAsset)) {
        uniqueBases.add(m.baseAsset);
      }
    }
    this.mappedSymbols = [...uniqueBases].map((base) => {
      const sym = `${base}USDT`;
      this.symbolToBase.set(sym, base);
      return sym;
    });
  }

  public setOnStatusChange(cb: ((status: LiveFeedStatus) => void) | null): void {
    this.onStatusChange = cb;
  }

  public hasLiveFx(now: number = Date.now()): boolean {
    return this.lastFxSyncAt !== null && now - this.lastFxSyncAt < MAX_FX_AGE_MS;
  }

  public isSymbolStale(baseAsset: string): boolean {
    return this.staleBaseAssets.has(baseAsset.toUpperCase());
  }

  public getFxRetryDelayMs(): number {
    if (this.fxFailureCount <= 0) return FX_SUCCESS_INTERVAL_MS;
    return Math.min(FX_RETRY_MAX_MS, FX_RETRY_BASE_MS * 2 ** Math.min(2, this.fxFailureCount - 1));
  }

  public getStatus(): LiveFeedStatus {
    const now = Date.now();
    const tickersLive =
      this.enabled &&
      this.lastTickerSyncAt !== null &&
      now - this.lastTickerSyncAt < 30_000 &&
      this.syncedSymbols > 0;

    const fxLive = this.enabled && this.hasLiveFx(now);
    const fxExpired = this.lastFxSyncAt !== null && !fxLive;
    const fxStatus: FxStatusKind = !this.enabled
      ? 'disabled'
      : fxLive
      ? 'live'
      : fxExpired
      ? 'stale'
      : this.fxError
      ? 'error'
      : 'fallback';

    // IDR reference prices are only truly 'live' when BOTH crypto tickers AND fresh ECB FX are live
    const isLive = tickersLive && fxLive;
    const combinedError =
      this.tickerError && this.fxError
        ? `${this.tickerError}; ${this.fxError}`
        : this.tickerError ?? this.fxError;

    return {
      enabled: this.enabled,
      mode: !this.enabled ? 'disabled' : isLive ? 'live' : 'fallback',
      fxStatus,
      cryptoSource: 'data-api.binance.vision',
      fxSource: fxLive
        ? 'api.frankfurter.dev (ECB)'
        : fxExpired
        ? 'stale-fx (ECB FX expired)'
        : 'static-fallback (FX unavailable)',
      usdIdrRate: this.usdIdrRate,
      fxDate: this.fxDate,
      syncedSymbols: this.syncedSymbols,
      staleSymbols: this.staleBaseAssets.size,
      totalMappedSymbols: this.mappedSymbols.length,
      lastTickerSyncAt: this.lastTickerSyncAt,
      lastFxSyncAt: this.lastFxSyncAt,
      fxError: this.fxError,
      tickerError: this.tickerError,
      lastError: combinedError,
    };
  }

  public getUsdIdrRate(): number {
    return this.usdIdrRate;
  }

  public getBinanceSymbol(pairParam: string): { config: MarketConfig; binanceSymbol: string } | null {
    const config = resolveMarket(pairParam);
    if (!config || NON_BINANCE_BASES.has(config.baseAsset)) return null;
    return { config, binanceSymbol: `${config.baseAsset}USDT` };
  }

  private scheduleNextFxSync(): void {
    if (!this.started || !this.enabled) return;
    if (this.fxTimer) {
      clearTimeout(this.fxTimer);
      this.fxTimer = null;
    }
    const delay = this.getFxRetryDelayMs();
    this.fxTimer = setTimeout(() => {
      void this.syncFxRate().finally(() => {
        this.scheduleNextFxSync();
      });
    }, delay);
  }

  public async start(onTickerBatch: (tickers: LiveTickerData[], usdIdr: number) => void): Promise<void> {
    this.onTickerBatch = onTickerBatch;
    if (!this.enabled) return;
    this.started = true;

    // Initial sync: FX first so IDR conversion is exact from tick 0
    await this.syncFxRate();
    await this.syncAllTickers();

    this.scheduleNextFxSync();

    this.tickerTimer = setInterval(() => {
      void this.syncAllTickers();
    }, 3_000);
  }

  public stop(): void {
    this.started = false;
    if (this.fxTimer) {
      clearTimeout(this.fxTimer);
      this.fxTimer = null;
    }
    if (this.tickerTimer) {
      clearInterval(this.tickerTimer);
      this.tickerTimer = null;
    }
  }

  public async syncFxRate(): Promise<number> {
    if (!this.enabled) return this.usdIdrRate;
    try {
      const res = await fetch(FRANKFURTER_FX_URL, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`Frankfurter HTTP ${res.status}`);
      const json = (await res.json()) as { date?: string; rates?: { IDR?: number } };
      const rate = Number(json.rates?.IDR);
      if (Number.isFinite(rate) && rate > 1000) {
        this.usdIdrRate = Math.round(rate);
        this.fxDate = json.date ?? null;
        this.lastFxSyncAt = Date.now();
        this.fxError = null;
        this.fxFailureCount = 0;
        this.onStatusChange?.(this.getStatus());
      } else {
        throw new Error('Frankfurter returned invalid IDR rate');
      }
    } catch (err) {
      this.fxFailureCount++;
      this.fxError = `FX sync: ${err instanceof Error ? err.message : String(err)}`;
      this.onStatusChange?.(this.getStatus());
    }
    return this.usdIdrRate;
  }

  public async syncAllTickers(): Promise<LiveTickerData[]> {
    if (!this.enabled) return [];
    try {
      const encoded = encodeURIComponent(JSON.stringify(this.mappedSymbols));
      const url = `${BINANCE_VISION_BASE}/api/v3/ticker/24hr?symbols=${encoded}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (!res.ok) throw new Error(`Binance Vision HTTP ${res.status}`);

      const raw = (await res.json()) as {
        symbol: string;
        lastPrice: string;
        openPrice: string;
        highPrice: string;
        lowPrice: string;
        bidPrice: string;
        askPrice: string;
        volume: string;
        quoteVolume: string;
        closeTime?: number;
        count?: number;
      }[];

      const now = Date.now();
      const parsed: LiveTickerData[] = [];
      let freshCount = 0;

      for (const item of raw) {
        const baseAsset = this.symbolToBase.get(item.symbol);
        if (!baseAsset) continue;
        const lastUsd = Number(item.lastPrice);
        if (!Number.isFinite(lastUsd) || lastUsd <= 0) continue;

        const closeTime = item.closeTime !== undefined ? Number(item.closeTime) : undefined;
        const isFrozen =
          closeTime !== undefined && (!Number.isFinite(closeTime) || closeTime <= 0 || now - closeTime > MAX_TICKER_CLOSE_AGE_MS);

        if (isFrozen) {
          this.staleBaseAssets.add(baseAsset);
          parsed.push({
            baseAsset,
            lastUsd,
            openUsd: Number(item.openPrice) || lastUsd,
            highUsd: Number(item.highPrice) || lastUsd,
            lowUsd: Number(item.lowPrice) || lastUsd,
            bidUsd: Number(item.bidPrice) || lastUsd,
            askUsd: Number(item.askPrice) || lastUsd,
            volBase: 0,
            volQuoteUsd: 0,
            closeTime,
            isStale: true,
          });
          continue;
        }

        this.staleBaseAssets.delete(baseAsset);
        freshCount++;
        parsed.push({
          baseAsset,
          lastUsd,
          openUsd: Number(item.openPrice) || lastUsd,
          highUsd: Number(item.highPrice) || lastUsd,
          lowUsd: Number(item.lowPrice) || lastUsd,
          bidUsd: Number(item.bidPrice) || lastUsd,
          askUsd: Number(item.askPrice) || lastUsd,
          volBase: Number(item.volume) || 0,
          volQuoteUsd: Number(item.quoteVolume) || 0,
          closeTime,
          isStale: false,
        });
      }

      if (freshCount > 0) {
        this.syncedSymbols = freshCount;
        this.lastTickerSyncAt = now;
        this.tickerError = null;
        this.onTickerBatch?.(parsed, this.usdIdrRate);
        this.onStatusChange?.(this.getStatus());
      } else {
        this.syncedSymbols = 0;
        this.tickerError = 'Ticker sync: no fresh symbols returned';
        this.onStatusChange?.(this.getStatus());
      }
      return parsed;
    } catch (err) {
      this.tickerError = `Ticker sync: ${err instanceof Error ? err.message : String(err)}`;
      this.onStatusChange?.(this.getStatus());
      return [];
    }
  }

  public async fetchCandles(
    pairParam: string,
    interval: CandleInterval,
    limit = 180
  ): Promise<CandleRecord[] | null> {
    if (!this.enabled) return null;
    const mapped = this.getBinanceSymbol(pairParam);
    if (!mapped) return null;

    const { config, binanceSymbol } = mapped;
    if (this.staleBaseAssets.has(config.baseAsset)) return null;
    // Never return IDR-converted Binance candles when FX rate failed or expired
    if (config.quoteAsset === 'IDR' && !this.hasLiveFx() && (this.lastFxSyncAt !== null || this.fxError !== null)) {
      return null;
    }

    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const cacheKey = `${config.tickerId}:${interval}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < candleCacheTtlMs(interval)) {
      return cached.data.slice(-safeLimit).map((c) => ({ ...c }));
    }

    try {
      const fetchLimit = Math.max(CANDLE_CACHE_FETCH_LIMIT, safeLimit);
      const url = `${BINANCE_VISION_BASE}/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=${fetchLimit}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;

      const rows = (await res.json()) as unknown[][];
      if (!Array.isArray(rows) || rows.length === 0) return null;

      // Reject frozen symbol klines whose latest candle closeTime is stale
      const lastRow = rows[rows.length - 1];
      const lastCloseTimeMs = Number(lastRow?.[6]);
      if (Number.isFinite(lastCloseTimeMs) && lastCloseTimeMs > 0) {
        const maxAllowedAge = INTERVAL_MS[interval] + MAX_TICKER_CLOSE_AGE_MS;
        if (Date.now() - lastCloseTimeMs > maxAllowedAge) {
          this.staleBaseAssets.add(config.baseAsset);
          return null;
        }
      }

      const mult = config.quoteAsset === 'IDR' ? this.usdIdrRate : 1;

      const candles: CandleRecord[] = [];
      let prevTime = -1;
      for (const r of rows) {
        const time = Math.floor(Number(r[0]) / 1000);
        if (!Number.isFinite(time) || time <= prevTime) continue;
        prevTime = time;
        const open = snapToTick(Number(r[1]) * mult, config);
        const high = snapToTick(Number(r[2]) * mult, config);
        const low = snapToTick(Number(r[3]) * mult, config);
        const close = snapToTick(Number(r[4]) * mult, config);
        const volume = roundTo(Number(r[5]) || 0, Math.max(config.amountDecimals, 4));
        candles.push({
          time,
          open,
          high: Math.max(high, open, close),
          low: Math.min(low, open, close),
          close,
          volume,
        });
      }

      if (candles.length > 0) {
        this.candleCache.set(cacheKey, { data: candles.map((c) => ({ ...c })), fetchedAt: Date.now() });
        return candles.slice(-safeLimit).map((c) => ({ ...c }));
      }
      return null;
    } catch {
      return null;
    }
  }

  public async fetchDepth(pairParam: string, limit = 20): Promise<LiveDepthData | null> {
    if (!this.enabled) return null;
    const mapped = this.getBinanceSymbol(pairParam);
    if (!mapped) return null;

    const { config, binanceSymbol } = mapped;
    if (this.staleBaseAssets.has(config.baseAsset)) return null;
    if (config.quoteAsset === 'IDR' && !this.hasLiveFx() && (this.lastFxSyncAt !== null || this.fxError !== null)) {
      return null;
    }

    const cached = this.depthCache.get(config.tickerId);
    if (cached && Date.now() - cached.fetchedAt < 2000) {
      return cached;
    }

    try {
      const url = `${BINANCE_VISION_BASE}/api/v3/depth?symbol=${binanceSymbol}&limit=${limit}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;

      const json = (await res.json()) as { bids: [string, string][]; asks: [string, string][] };
      const mult = config.quoteAsset === 'IDR' ? this.usdIdrRate : 1;

      const aggregate = (levels: [string, string][], sortDesc: boolean) => {
        const map = new Map<number, number>();
        for (const [pStr, aStr] of levels) {
          const raw = Number(pStr) * mult;
          const snapped = sortDesc
            ? Math.floor(raw / config.tickSize) * config.tickSize
            : Math.ceil(raw / config.tickSize) * config.tickSize;
          const price = Math.max(config.tickSize, roundTo(snapped, config.priceDecimals));
          const amt = roundTo(Number(aStr), Math.max(config.amountDecimals, 5));
          if (amt <= 0) continue;
          map.set(price, roundTo((map.get(price) ?? 0) + amt, Math.max(config.amountDecimals, 5)));
        }
        return [...map.entries()]
          .sort((a, b) => (sortDesc ? b[0] - a[0] : a[0] - b[0]))
          .map(([price, amount]) => ({ price, amount }));
      };

      const bids = aggregate(json.bids ?? [], true);
      const asks = aggregate(json.asks ?? [], false);
      // Ensure best ask is strictly above best bid after IDR tick snapping
      if (bids.length > 0 && asks.length > 0 && asks[0].price <= bids[0].price) {
        const shift = roundTo(bids[0].price - asks[0].price + config.tickSize, config.priceDecimals);
        for (const a of asks) {
          a.price = roundTo(a.price + shift, config.priceDecimals);
        }
      }

      const data: LiveDepthData = {
        bids,
        asks,
        fetchedAt: Date.now(),
      };

      if (data.bids.length > 0 && data.asks.length > 0) {
        this.depthCache.set(config.tickerId, data);
        return data;
      }
      return null;
    } catch {
      return null;
    }
  }

  public async fetchRecentTrades(pairParam: string, limit = 30): Promise<TradeRecord[] | null> {
    if (!this.enabled) return null;
    const mapped = this.getBinanceSymbol(pairParam);
    if (!mapped) return null;

    const { config, binanceSymbol } = mapped;
    if (this.staleBaseAssets.has(config.baseAsset)) return null;
    if (config.quoteAsset === 'IDR' && !this.hasLiveFx() && (this.lastFxSyncAt !== null || this.fxError !== null)) {
      return null;
    }

    const cached = this.tradesCache.get(config.tickerId);
    if (cached && Date.now() - cached.fetchedAt < 2500) {
      return cached.data;
    }

    try {
      const url = `${BINANCE_VISION_BASE}/api/v3/trades?symbol=${binanceSymbol}&limit=${limit}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;

      const rows = (await res.json()) as {
        id: number;
        price: string;
        qty: string;
        time: number;
        isBuyerMaker: boolean;
      }[];
      const mult = config.quoteAsset === 'IDR' ? this.usdIdrRate : 1;

      const trades: TradeRecord[] = rows
        .map((r) => {
          const price = snapToTick(Number(r.price) * mult, config);
          const amount = roundTo(Number(r.qty), Math.max(config.amountDecimals, 5));
          const side: OrderSide = r.isBuyerMaker ? 'sell' : 'buy';
          return {
            id: `trd_bv_${config.id}_${r.id}`,
            pairId: config.tickerId,
            price,
            amount,
            quoteVolume: roundTo(price * amount, config.priceDecimals),
            side,
            buyerOrderId: null,
            sellerOrderId: null,
            buyerUserId: null,
            sellerUserId: null,
            fee: 0,
            buyerFee: 0,
            sellerFee: 0,
            createdAt: Number(r.time) || Date.now(),
          };
        })
        .reverse();

      if (trades.length > 0) {
        this.tradesCache.set(config.tickerId, { data: trades, fetchedAt: Date.now() });
        return trades;
      }
      return null;
    } catch {
      return null;
    }
  }
}
