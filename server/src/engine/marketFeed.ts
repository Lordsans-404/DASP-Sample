import { MARKETS, resolveMarket } from '../data/markets.js';
import { CandleInterval, CandleRecord, MarketConfig, OrderSide, TradeRecord } from '../types.js';

const BINANCE_VISION_BASE = 'https://data-api.binance.vision';
const FRANKFURTER_FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR';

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
}

export interface LiveDepthData {
  bids: { price: number; amount: number }[];
  asks: { price: number; amount: number }[];
  fetchedAt: number;
}

export interface LiveFeedStatus {
  enabled: boolean;
  mode: 'live' | 'fallback' | 'disabled';
  cryptoSource: string;
  fxSource: string;
  usdIdrRate: number;
  fxDate: string | null;
  syncedSymbols: number;
  totalMappedSymbols: number;
  lastTickerSyncAt: number | null;
  lastFxSyncAt: number | null;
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
  private lastError: string | null = null;
  private syncedSymbols = 0;

  private mappedSymbols: string[];
  private symbolToBase = new Map<string, string>();
  private candleCache = new Map<string, { data: CandleRecord[]; fetchedAt: number }>();
  private depthCache = new Map<string, LiveDepthData>();
  private tradesCache = new Map<string, { data: TradeRecord[]; fetchedAt: number }>();

  private fxTimer: NodeJS.Timeout | null = null;
  private tickerTimer: NodeJS.Timeout | null = null;
  private onTickerBatch: ((tickers: LiveTickerData[], usdIdr: number) => void) | null = null;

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

  public getStatus(): LiveFeedStatus {
    const isLive =
      this.enabled &&
      this.lastTickerSyncAt !== null &&
      Date.now() - this.lastTickerSyncAt < 30_000 &&
      this.syncedSymbols > 0;

    return {
      enabled: this.enabled,
      mode: !this.enabled ? 'disabled' : isLive ? 'live' : 'fallback',
      cryptoSource: 'data-api.binance.vision',
      fxSource: 'api.frankfurter.dev (ECB)',
      usdIdrRate: this.usdIdrRate,
      fxDate: this.fxDate,
      syncedSymbols: this.syncedSymbols,
      totalMappedSymbols: this.mappedSymbols.length,
      lastTickerSyncAt: this.lastTickerSyncAt,
      lastFxSyncAt: this.lastFxSyncAt,
      lastError: this.lastError,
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

  public async start(onTickerBatch: (tickers: LiveTickerData[], usdIdr: number) => void): Promise<void> {
    this.onTickerBatch = onTickerBatch;
    if (!this.enabled) return;

    // Initial sync: FX first so IDR conversion is exact from tick 0
    await this.syncFxRate();
    await this.syncAllTickers();

    this.fxTimer = setInterval(() => {
      void this.syncFxRate();
    }, 10 * 60_000);

    this.tickerTimer = setInterval(() => {
      void this.syncAllTickers();
    }, 3_000);
  }

  public stop(): void {
    if (this.fxTimer) {
      clearInterval(this.fxTimer);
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
      }
    } catch (err) {
      this.lastError = `FX sync: ${err instanceof Error ? err.message : String(err)}`;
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
      }[];

      const parsed: LiveTickerData[] = [];
      for (const item of raw) {
        const baseAsset = this.symbolToBase.get(item.symbol);
        if (!baseAsset) continue;
        const lastUsd = Number(item.lastPrice);
        if (!Number.isFinite(lastUsd) || lastUsd <= 0) continue;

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
        });
      }

      if (parsed.length > 0) {
        this.syncedSymbols = parsed.length;
        this.lastTickerSyncAt = Date.now();
        this.lastError = null;
        this.onTickerBatch?.(parsed, this.usdIdrRate);
      }
      return parsed;
    } catch (err) {
      this.lastError = `Ticker sync: ${err instanceof Error ? err.message : String(err)}`;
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
    const cacheKey = `${config.tickerId}:${interval}:${limit}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < candleCacheTtlMs(interval)) {
      return cached.data.map((c) => ({ ...c }));
    }

    try {
      const url = `${BINANCE_VISION_BASE}/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=${limit}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;

      const rows = (await res.json()) as unknown[][];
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
        return candles.map((c) => ({ ...c }));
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
