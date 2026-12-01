import type {
  CandleSourceKind,
  LiveFeedStatus,
  OrderBookSnapshot,
  OrderRecord,
  TickerSnapshot,
  TransactionRecord,
} from '../types.ts';
import { formatCrypto, formatIdr, formatQuotePrice } from './format.ts';

export type UiFeedState = 'live' | 'stale' | 'simulated';

// R2-5: Separate three UI feed states: live, stale (enabled but down/fallback), and simulated (disabled)
export function getUiFeedState(feedStatus: Pick<LiveFeedStatus, 'enabled' | 'mode'> | null | undefined): UiFeedState {
  if (!feedStatus) return 'stale';
  if (!feedStatus.enabled || feedStatus.mode === 'disabled') return 'simulated';
  if (feedStatus.mode === 'live') return 'live';
  return 'stale';
}

// P2-6 & R2-5: Sum ONLY fresh binance pairs when live; return null during outage ('stale'); sum simulated pairs only when feed is disabled ('simulated')
export function computeDisplayedVolume24hIdr(
  idrMarkets: TickerSnapshot[],
  feedStateOrIsLive: UiFeedState | boolean
): number | null {
  const state: UiFeedState =
    typeof feedStateOrIsLive === 'boolean' ? (feedStateOrIsLive ? 'live' : 'simulated') : feedStateOrIsLive;
  if (state === 'stale') {
    return null;
  }
  if (state === 'live') {
    return idrMarkets
      .filter((m) => m.dataSource === 'binance' && Number.isFinite(m.volQuote) && m.volQuote > 0)
      .reduce((sum, m) => sum + m.volQuote, 0);
  }
  return idrMarkets
    .filter(
      (m) =>
        m.dataSource !== 'stale' &&
        m.dataSource !== 'unavailable' &&
        m.dataSource !== 'fx_derived' &&
        Number.isFinite(m.volQuote) &&
        m.volQuote > 0
    )
    .reduce((sum, m) => sum + m.volQuote, 0);
}

// P2-6 & R2-4: Show '—' for volumes that have no real source (fx_derived, stale, unavailable, or zero)
export function formatMarketVolume(m: Pick<TickerSnapshot, 'volQuote' | 'quoteAsset' | 'dataSource'>): string {
  if (
    m.dataSource === 'fx_derived' ||
    m.dataSource === 'stale' ||
    m.dataSource === 'unavailable' ||
    !Number.isFinite(m.volQuote) ||
    m.volQuote <= 0
  ) {
    return '—';
  }
  return m.quoteAsset === 'IDR'
    ? formatIdr(m.volQuote, { compact: true })
    : `$${m.volQuote.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function formatMarketBaseVolume(m: Pick<TickerSnapshot, 'volBase' | 'dataSource'>): string {
  if (
    m.dataSource === 'fx_derived' ||
    m.dataSource === 'stale' ||
    m.dataSource === 'unavailable' ||
    !Number.isFinite(m.volBase) ||
    m.volBase <= 0
  ) {
    return '—';
  }
  return formatCrypto(m.volBase, 2);
}

// P2-7: Show gross deducted amount, simulated fee, and net amount separately
export function formatWithdrawalToastDetail(
  tx: Pick<TransactionRecord, 'asset' | 'amount' | 'fee' | 'netAmount' | 'referenceCode'>
): string {
  const fmt = (val: number) =>
    tx.asset === 'IDR' ? formatIdr(val) : `${formatCrypto(val, 6)} ${tx.asset}`;
  return `Deducted ${fmt(tx.amount)} virtual balance (Sim Fee: ${fmt(tx.fee)}, Net: ${fmt(tx.netAmount)}); no funds were moved (${tx.referenceCode})`;
}

export function getLedgerAmountBreakdown(tx: Pick<TransactionRecord, 'amount' | 'fee' | 'netAmount'>): {
  gross: number;
  fee: number;
  net: number;
} {
  return {
    gross: tx.amount,
    fee: tx.fee,
    net: tx.netAmount,
  };
}

// P2-8: Compute true average execution price from quoteSpent / filled; null when unfilled
export function computeOrderAvgPrice(order: Pick<OrderRecord, 'price' | 'filled' | 'quoteSpent'>): number | null {
  if (!Number.isFinite(order.filled) || order.filled <= 0) {
    return null;
  }
  return order.quoteSpent / order.filled;
}

export function formatOrderHistoryPrices(
  order: Pick<OrderRecord, 'type' | 'price' | 'filled' | 'quoteSpent'>,
  quoteAsset: 'IDR' | 'USDT'
): { limitPriceLabel: string; avgPriceLabel: string } {
  const avg = computeOrderAvgPrice(order);
  return {
    limitPriceLabel: order.type === 'market' ? 'Market' : formatQuotePrice(order.price, quoteAsset),
    avgPriceLabel: avg === null ? '—' : formatQuotePrice(avg, quoteAsset),
  };
}

// P3-7: Recalculate or reset Lite Sell input whenever the selected asset changes
export function resolveLiteInputOnPairChange(
  side: 'buy' | 'sell',
  currentInputValue: string,
  nextCoinAvailable: number
): string {
  if (side === 'buy') return currentInputValue;
  if (Number.isFinite(nextCoinAvailable) && nextCoinAvailable > 0) {
    return String(Number((nextCoinAvailable * 0.25).toFixed(6)));
  }
  return '';
}

// P3-8, R2-3 & R3-3: Suppress ONLY the requester's own immediate WS echo (identified by clientOrderId) in both WS-first and HTTP-first orderings, while ALWAYS notifying later resting/maker fills (which omit clientOrderId)
export function createOrderToastTracker(ttlMs = 15_000) {
  const recentLocalKeys = new Map<string, number>();

  const prune = (now: number) => {
    for (const [id, ts] of recentLocalKeys.entries()) {
      if (now - ts > ttlMs) recentLocalKeys.delete(id);
    }
  };

  return {
    markLocalOrder(key: string, now: number = Date.now()) {
      if (!key) return;
      prune(now);
      recentLocalKeys.set(key, now);
    },
    shouldShowWsOrderToast(
      input: string | { orderId?: string; clientOrderId?: string } | undefined,
      now: number = Date.now()
    ): boolean {
      prune(now);
      if (!input) return true;
      if (typeof input === 'string') {
        if (recentLocalKeys.has(input)) {
          recentLocalKeys.delete(input);
          return false;
        }
        return true;
      }

      const clientOrderId = input.clientOrderId;
      if (clientOrderId && recentLocalKeys.has(clientOrderId)) {
        recentLocalKeys.delete(clientOrderId);
        return false;
      }
      return true;
    },
  };
}

// R3-4: Unavailable & stale market display and order submission guards
export function isPairUnavailable(
  ticker: Pick<TickerSnapshot, 'dataSource' | 'last'> | null | undefined
): boolean {
  return !ticker || ticker.dataSource === 'unavailable' || !Number.isFinite(ticker.last) || ticker.last <= 0;
}

export function isOrderSubmissionBlocked(
  ticker: Pick<TickerSnapshot, 'dataSource' | 'last'> | null | undefined
): boolean {
  return isPairUnavailable(ticker) || ticker!.dataSource === 'stale';
}

export function getOrderBlockedReason(
  ticker: Pick<TickerSnapshot, 'dataSource' | 'last'> | null | undefined
): string | null {
  if (isPairUnavailable(ticker)) {
    return 'Reference price unavailable — order submission paused until live feed syncs';
  }
  if (ticker!.dataSource === 'stale') {
    return 'Reference price is stale — order submission paused until live feed recovers';
  }
  return null;
}

export function formatLiteOptionLabel(
  m: Pick<TickerSnapshot, 'baseAsset' | 'name' | 'last' | 'dataSource'>
): string {
  if (isPairUnavailable(m)) {
    return `${m.baseAsset}/IDR — ${m.name} (No data)`;
  }
  if (m.dataSource === 'stale') {
    return `${m.baseAsset}/IDR — ${m.name} (${formatIdr(m.last)} · Stale)`;
  }
  return `${m.baseAsset}/IDR — ${m.name} (${formatIdr(m.last)})`;
}

export function formatUnavailableAwareChangePct(
  m: Pick<TickerSnapshot, 'dataSource' | 'last' | 'changePercent24h'>
): string {
  if (isPairUnavailable(m) || m.dataSource === 'stale' || m.dataSource === 'fx_derived') {
    return '—';
  }
  return `${m.changePercent24h >= 0 ? '+' : ''}${m.changePercent24h.toFixed(2)}%`;
}

export function formatOrderBookHeader(
  ticker: Pick<TickerSnapshot, 'dataSource' | 'last' | 'quoteAsset'>,
  book: Pick<OrderBookSnapshot, 'bids' | 'asks' | 'spreadPercent'> | null
): { midPriceLabel: string; spreadLabel: string } {
  if (isPairUnavailable(ticker)) {
    return { midPriceLabel: '—', spreadLabel: 'No data' };
  }
  const midPriceLabel = formatQuotePrice(ticker.last, ticker.quoteAsset, ticker.quoteAsset === 'IDR');
  const hasLevels = Boolean(book && book.bids.length > 0 && book.asks.length > 0);
  const spreadLabel = hasLevels ? `Spread ${book!.spreadPercent.toFixed(2)}%` : 'Spread —';
  return { midPriceLabel, spreadLabel };
}

export function getChartEmptyOverlayText(
  candleSource: CandleSourceKind,
  isLoading: boolean,
  pairId: string,
  interval: string,
  barCount: number
): { stripText: string; overlayText: string | null } {
  if (candleSource === 'unavailable' && barCount === 0) {
    return {
      stripText: 'No data — waiting for live market feed',
      overlayText: 'No chart data available (waiting for first live sync)',
    };
  }
  if (isLoading) {
    return {
      stripText: `Loading ${interval} candles...`,
      overlayText: `Loading ${pairId.toUpperCase()} (${interval})...`,
    };
  }
  if (barCount === 0) {
    return {
      stripText: 'No data available',
      overlayText: 'No chart data available',
    };
  }
  return { stripText: '', overlayText: null };
}
