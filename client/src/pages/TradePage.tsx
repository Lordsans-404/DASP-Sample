import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bell, ChevronDown, Search, Star, Trash2, X, Zap } from 'lucide-react';
import { CoinBadge } from '../components/CoinBadge';
import { OrderBook } from '../components/OrderBook';
import { OrderForm } from '../components/OrderForm';
import { PriceChart } from '../components/PriceChart';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { TaggedCandleSet, TaggedLiveCandle } from '../lib/candleSeries';
import { formatCrypto, formatDateTime, formatIdr, formatQuotePrice, formatTimeHms } from '../lib/format';
import {
  formatMarketBaseVolume,
  formatMarketVolume,
  formatOrderHistoryPrices,
  formatUnavailableAwareChangePct,
  isOrderSubmissionBlocked,
  isPairUnavailable,
} from '../lib/uiLogic';
import {
  CandleInterval,
  CandleRecord,
  CandleSourceKind,
  OrderBookSnapshot,
  OrderRecord,
  PriceAlarm,
  TickerSnapshot,
  TradeRecord,
} from '../types';

// B3: Pure deduplicating trade merger scoped to the active pair
function mergeUniqueTrades(prev: TradeRecord[], incoming: TradeRecord[], pairId: string): TradeRecord[] {
  const map = new Map<string, TradeRecord>();
  for (const t of prev) {
    if (t.pairId === pairId) map.set(t.id, t);
  }
  for (const t of incoming) {
    if (t.pairId === pairId) map.set(t.id, t);
  }
  return [...map.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 45);
}

export const TradePage: React.FC = () => {
  const { pair } = useParams<{ pair: string }>();
  const navigate = useNavigate();
  const activePair = (pair ?? 'btc_idr').toLowerCase();

  const {
    user,
    markets,
    marketMap,
    feedStatus,
    wsReconnectSeq,
    favorites,
    toggleFavorite,
    wallet,
    subscribePair,
    subscribeUserEvent,
    pushToast,
    refreshWallet,
  } = useExchange();

  const [ticker, setTicker] = useState<TickerSnapshot | null>(() => marketMap.get(activePair) ?? null);
  const [book, setBook] = useState<OrderBookSnapshot | null>(null);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [interval, setInterval] = useState<CandleInterval>('15m');
  const [candleSet, setCandleSet] = useState<TaggedCandleSet | null>(null);
  const [candleSource, setCandleSource] = useState<CandleSourceKind>('simulated');
  const [liveCandle, setLiveCandle] = useState<TaggedLiveCandle | null>(null);
  const [selectedPrice, setSelectedPrice] = useState<number | null>(null);
  const [candleRefreshSeq, setCandleRefreshSeq] = useState(0);
  const prevFeedModeRef = useRef<string | null>(feedStatus?.mode ?? null);

  const [showPairMenu, setShowPairMenu] = useState(false);
  const [pairSearch, setPairSearch] = useState('');
  const [rightTab, setRightTab] = useState<'book' | 'trades'>('book');
  const [bottomTab, setBottomTab] = useState<'open' | 'history' | 'trades' | 'balances' | 'alarms'>('open');

  const [openOrders, setOpenOrders] = useState<OrderRecord[]>([]);
  const [orderHistory, setOrderHistory] = useState<OrderRecord[]>([]);
  const [myTrades, setMyTrades] = useState<TradeRecord[]>([]);
  const [alarms, setAlarms] = useState<PriceAlarm[]>([]);

  const [showAlarmModal, setShowAlarmModal] = useState(false);
  const [alarmPrice, setAlarmPrice] = useState('');

  const intervalRef = useRef<CandleInterval>(interval);
  const candleReqIdRef = useRef<number>(0);
  useEffect(() => {
    intervalRef.current = interval;
  }, [interval]);

  useEffect(() => {
    const found = marketMap.get(activePair);
    if (found && (!ticker || ticker.tickerId !== activePair)) setTicker(found);
  }, [marketMap, activePair, ticker]);

  // Fetch initial ticker, book, trades when activePair changes; clear stale trades immediately (B3)
  useEffect(() => {
    let cancelled = false;
    setSelectedPrice(null);
    setTrades([]);
    setBook(null);

    Promise.all([
      apiRequest<{ snapshot: TickerSnapshot }>(`/api/${activePair}/ticker`),
      apiRequest<{ book: OrderBookSnapshot }>(`/api/${activePair}/depth?limit=24`),
      apiRequest<{ trades: TradeRecord[] }>(`/api/${activePair}/trades?limit=45`),
    ])
      .then(([tRes, bRes, trRes]) => {
        if (cancelled) return;
        setTicker(tRes.snapshot);
        setBook(bRes.book);
        setTrades((prev) => mergeUniqueTrades(prev, trRes.trades, activePair));
      })
      .catch(() => {
        if (!cancelled) navigate('/trade/btc_idr', { replace: true });
      });

    return () => {
      cancelled = true;
    };
  }, [activePair, navigate]);

  // P2-5: Trigger candle refetch when feed recovers to live or pair transitions back to binance
  useEffect(() => {
    const mode = feedStatus?.mode ?? null;
    if (prevFeedModeRef.current && prevFeedModeRef.current !== 'live' && mode === 'live') {
      setCandleRefreshSeq((n) => n + 1);
    }
    prevFeedModeRef.current = mode;
  }, [feedStatus?.mode]);

  useEffect(() => {
    if (ticker?.dataSource === 'binance' && candleSource !== 'binance') {
      setCandleRefreshSeq((n) => n + 1);
    }
  }, [ticker?.dataSource, candleSource]);

  // Fetch candles with explicit (pairId, interval) tagging, clearing old series on pair/interval switch and refetching on recovery/reconnect
  const lastFetchedTagRef = useRef<string>('');
  useEffect(() => {
    const reqId = ++candleReqIdRef.current;
    const controller = new AbortController();
    const tag = `${activePair}:${interval}`;
    if (lastFetchedTagRef.current !== tag) {
      lastFetchedTagRef.current = tag;
      setCandleSet(null);
      setLiveCandle(null);
    }

    apiRequest<{ pairId: string; interval: CandleInterval; candles: CandleRecord[]; dataSource?: CandleSourceKind }>(
      `/api/${activePair}/candles?interval=${interval}&limit=180`,
      { signal: controller.signal }
    )
      .then((res) => {
        if (candleReqIdRef.current !== reqId) return;
        const src = res.dataSource ?? 'simulated';
        setCandleSource(src);
        setCandleSet({
          pairId: activePair,
          interval,
          dataSource: src,
          candles: res.candles,
        });
      })
      .catch(() => {
        // ignore aborted / stale requests
      });

    return () => {
      controller.abort();
    };
  }, [activePair, interval, wsReconnectSeq, candleRefreshSeq]);

  // Fetch user's orders, trade history & alarms
  const refreshUserTradingData = useCallback(async () => {
    if (!user) {
      setOpenOrders([]);
      setOrderHistory([]);
      setMyTrades([]);
      setAlarms([]);
      return;
    }
    try {
      const [openRes, histRes, trRes, almRes] = await Promise.all([
        apiRequest<{ orders: OrderRecord[] }>('/api/orders?scope=open'),
        apiRequest<{ orders: OrderRecord[] }>('/api/orders?scope=history'),
        apiRequest<{ trades: TradeRecord[] }>('/api/trades/me'),
        apiRequest<{ alarms: PriceAlarm[] }>('/api/alarms'),
      ]);
      setOpenOrders(openRes.orders);
      setOrderHistory(histRes.orders);
      setMyTrades(trRes.trades);
      setAlarms(almRes.alarms);
    } catch {
      // ignore
    }
  }, [user]);

  useEffect(() => {
    refreshUserTradingData();
  }, [refreshUserTradingData, activePair, wsReconnectSeq]);

  // P1-4: React immediately to server-side order fills, partial fills, stop triggers, and alarm triggers
  useEffect(() => {
    return subscribeUserEvent((ev) => {
      if (
        ev.kind === 'order_filled' ||
        ev.kind === 'order_partial' ||
        ev.kind === 'stop_triggered' ||
        ev.kind === 'alarm_triggered' ||
        ev.kind === 'order_cancelled'
      ) {
        refreshUserTradingData();
      }
    });
  }, [subscribeUserEvent, refreshUserTradingData]);

  // B3: Subscribe ONLY on activePair (NOT interval) and deduplicate incoming trades by ID
  useEffect(() => {
    return subscribePair(activePair, (ev) => {
      if (ev.pairId !== activePair) return;
      if (ev.ticker) setTicker(ev.ticker);
      if (ev.book) setBook(ev.book);
      if (ev.trade) {
        setTrades((prev) => mergeUniqueTrades(prev, [ev.trade!], activePair));
      } else if (ev.trades && ev.trades.length > 0) {
        setTrades((prev) => mergeUniqueTrades(prev, ev.trades!, activePair));
      }
      const curInterval = intervalRef.current;
      if (ev.candleSources && ev.candleSources[curInterval]) {
        setCandleSource(ev.candleSources[curInterval]);
      }
      if (ev.newBars && ev.newBars[curInterval] && ev.newBars[curInterval]!.length > 0) {
        const bars = ev.newBars[curInterval]!;
        if (bars.length > 1) {
          setCandleSet((prev) => {
            if (!prev || prev.pairId !== ev.pairId || prev.interval !== curInterval) return prev;
            const byTime = new Map<number, CandleRecord>();
            for (const c of prev.candles) byTime.set(c.time, c);
            for (const c of bars) byTime.set(c.time, c);
            const merged = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-300);
            return {
              ...prev,
              dataSource: ev.candleSources?.[curInterval] ?? prev.dataSource,
              candles: merged,
            };
          });
        }
        setLiveCandle({
          pairId: ev.pairId,
          interval: curInterval,
          candle: bars[bars.length - 1],
        });
      } else if (ev.candles && ev.candles[curInterval]) {
        setLiveCandle({
          pairId: ev.pairId,
          interval: curInterval,
          candle: ev.candles[curInterval],
        });
      }
    });
  }, [activePair, subscribePair]);

  const handleCancelOrder = async (orderId: string) => {
    try {
      await apiRequest(`/api/orders/${orderId}`, { method: 'DELETE' });
      pushToast('info', 'Order Cancelled', 'Locked virtual balance returned');
      await Promise.all([refreshUserTradingData(), refreshWallet()]);
    } catch (err) {
      pushToast('error', 'Cancel Failed', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleCreateAlarm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticker) return;
    try {
      await apiRequest('/api/alarms', {
        method: 'POST',
        body: JSON.stringify({ pair: ticker.tickerId, targetPrice: Number(alarmPrice) }),
      });
      pushToast(
        'success',
        'Price Alarm Set',
        `${ticker.baseAsset}/${ticker.quoteAsset} @ ${formatQuotePrice(
          Number(alarmPrice),
          ticker.quoteAsset,
          ticker.quoteAsset === 'IDR'
        )}`
      );
      setShowAlarmModal(false);
      setAlarmPrice('');
      refreshUserTradingData();
    } catch (err) {
      pushToast('error', 'Alarm Failed', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleDeleteAlarm = async (id: string) => {
    await apiRequest(`/api/alarms/${id}`, { method: 'DELETE' }).catch(() => {});
    refreshUserTradingData();
  };

  const filteredPairs = useMemo(() => {
    const q = pairSearch.trim().toLowerCase();
    return markets.filter(
      (m) =>
        !q ||
        m.baseAsset.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        m.symbol.toLowerCase().includes(q)
    );
  }, [markets, pairSearch]);

  if (!ticker) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center text-sm text-slate-400">
        Loading {activePair.toUpperCase()} demo market...
      </div>
    );
  }

  const isFav = favorites.has(ticker.tickerId);
  const pairSource = ticker.dataSource ?? (feedStatus?.mode === 'live' ? 'binance' : 'simulated');

  return (
    <div className="max-w-[1680px] mx-auto px-2.5 sm:px-4 py-2.5 space-y-2.5">
      {/* Pair Header Strip */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-4 relative">
        <div className="flex flex-wrap items-center gap-4 sm:gap-6">
          {/* Pair Selector Button */}
          <div className="relative">
            <button
              onClick={() => setShowPairMenu((v) => !v)}
              className="flex items-center gap-2.5 hover:bg-white/[0.04] px-2 py-1 rounded-lg transition-colors cursor-pointer"
            >
              <CoinBadge symbol={ticker.baseAsset} color={ticker.accentColor} size="sm" />
              <div className="text-left">
                <div className="font-display font-bold text-base text-white flex items-center gap-1">
                  {ticker.baseAsset}/{ticker.quoteAsset}
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                </div>
                <div className="text-[11px] text-slate-500">{ticker.name}</div>
              </div>
            </button>

            {showPairMenu && (
              <div className="absolute left-0 top-full mt-2 w-80 max-h-[420px] bg-[#0E1522] border border-slate-700/80 rounded-xl shadow-2xl z-50 flex flex-col overflow-hidden">
                <div className="p-2.5 border-b border-slate-800">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      autoFocus
                      type="text"
                      value={pairSearch}
                      onChange={(e) => setPairSearch(e.target.value)}
                      placeholder="Search pair..."
                      className="w-full bg-[#070A0F] border border-slate-800 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white outline-none focus:border-[#00A8F3]"
                    />
                  </div>
                </div>
                <div className="overflow-y-auto divide-y divide-slate-800/50">
                  {filteredPairs.map((m) => (
                    <button
                      key={m.tickerId}
                      onClick={() => {
                        setShowPairMenu(false);
                        setPairSearch('');
                        navigate(`/trade/${m.tickerId}`);
                      }}
                      className={`w-full px-3 py-2 flex items-center justify-between text-xs hover:bg-white/[0.05] cursor-pointer ${
                        m.tickerId === ticker.tickerId ? 'bg-[#00A8F3]/12' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <CoinBadge symbol={m.baseAsset} color={m.accentColor} size="xs" />
                        <span className="font-bold text-white">
                          {m.baseAsset}
                          <span className="text-slate-500 font-normal">/{m.quoteAsset}</span>
                        </span>
                        {m.dataSource === 'simulated' && (
                          <span className="text-[8px] px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                            SIM
                          </span>
                        )}
                        {m.dataSource === 'stale' && (
                          <span className="text-[8px] px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">
                            STALE
                          </span>
                        )}
                        {m.dataSource === 'unavailable' && (
                          <span className="text-[8px] px-1 py-0.5 rounded bg-slate-700/60 text-slate-300 font-bold">
                            NO DATA
                          </span>
                        )}
                      </div>
                      <div className="text-right">
                        <div className="num text-slate-200">
                          {isPairUnavailable(m) ? '—' : formatQuotePrice(m.last, m.quoteAsset)}
                        </div>
                        {(() => {
                          const pctLabel = formatUnavailableAwareChangePct(m);
                          const isDash = pctLabel === '—';
                          return (
                            <div
                              className={`num text-[10px] font-semibold ${
                                isDash ? 'text-slate-500' : m.changePercent24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                              }`}
                            >
                              {pctLabel}
                            </div>
                          );
                        })()}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => toggleFavorite(ticker.tickerId)}
            className="p-1.5 rounded-lg hover:bg-white/[0.04] cursor-pointer"
            title="Toggle Favorite"
          >
            <Star className={`w-4 h-4 ${isFav ? 'fill-amber-400 text-amber-400' : 'text-slate-500'}`} />
          </button>

          {/* Price & Stats */}
          <div className="flex flex-wrap items-center gap-5 sm:gap-6">
            <div>
              <div
                className={`num text-lg sm:text-xl font-bold leading-tight ${
                  pairSource === 'unavailable' || ticker.last <= 0
                    ? 'text-slate-400'
                    : ticker.changePercent24h >= 0
                    ? 'text-[#0ECB81]'
                    : 'text-[#F6465D]'
                }`}
              >
                {pairSource === 'unavailable' || ticker.last <= 0
                  ? '—'
                  : formatQuotePrice(ticker.last, ticker.quoteAsset, ticker.quoteAsset === 'IDR')}
              </div>
              <div className="num text-[11px] text-slate-400">
                {pairSource === 'unavailable' || pairSource === 'stale' || pairSource === 'fx_derived'
                  ? '—'
                  : `${ticker.changePercent24h >= 0 ? '+' : ''}${ticker.changePercent24h.toFixed(2)}% (24h)`}
              </div>
            </div>

            <div className="hidden sm:block">
              <div className="text-[10px] text-slate-500 uppercase">24h High</div>
              <div className="num text-xs text-slate-200 font-medium">
                {pairSource === 'unavailable' || ticker.last <= 0
                  ? '—'
                  : formatQuotePrice(ticker.high24h, ticker.quoteAsset)}
              </div>
            </div>
            <div className="hidden sm:block">
              <div className="text-[10px] text-slate-500 uppercase">24h Low</div>
              <div className="num text-xs text-slate-200 font-medium">
                {pairSource === 'unavailable' || ticker.last <= 0
                  ? '—'
                  : formatQuotePrice(ticker.low24h, ticker.quoteAsset)}
              </div>
            </div>
            <div className="hidden md:block">
              <div className="text-[10px] text-slate-500 uppercase">Ref 24h Vol ({ticker.baseAsset})</div>
              <div className="num text-xs text-slate-200 font-medium">{formatMarketBaseVolume(ticker)}</div>
            </div>
            <div className="hidden lg:block">
              <div className="text-[10px] text-slate-500 uppercase">Ref 24h Vol ({ticker.quoteAsset})</div>
              <div className="num text-xs text-slate-200 font-medium">{formatMarketVolume(ticker)}</div>
            </div>
          </div>
        </div>

        {/* Right Utilities: Honest Per-Pair Data Source Badge + Alarm + Lite Mode Switch (A2 + B4 + P1-2) */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="pair-source-badge"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-semibold ${
              pairSource === 'binance' || pairSource === 'fx_derived'
                ? 'bg-[#00A8F3]/10 border-[#00A8F3]/30 text-[#38C6FF]'
                : pairSource === 'unavailable'
                ? 'bg-slate-700/40 border-slate-600/60 text-slate-300'
                : pairSource === 'stale'
                ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                : 'bg-amber-500/12 border-amber-400/35 text-amber-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                pairSource === 'unavailable'
                  ? 'bg-slate-400'
                  : pairSource === 'stale'
                  ? 'bg-rose-400'
                  : pairSource === 'simulated'
                  ? 'bg-amber-400'
                  : 'bg-[#00A8F3]'
              }`}
            />
            {pairSource === 'binance'
              ? `Reference: Binance price × FX (not an Indonesian market)`
              : pairSource === 'fx_derived'
              ? `Reference: ECB FX (simulated order book)`
              : pairSource === 'unavailable'
              ? 'FEED UNAVAILABLE — Waiting for first live sync'
              : pairSource === 'stale'
              ? 'STALE FEED — Trading paused until live price resumes'
              : 'SIMULATED DATA'}
          </span>
          {user && (
            <button
              disabled={isOrderSubmissionBlocked(ticker)}
              title={
                isOrderSubmissionBlocked(ticker)
                  ? 'Price alarms are disabled while reference prices are unavailable or stale'
                  : 'Set price alarm'
              }
              onClick={() => {
                if (isOrderSubmissionBlocked(ticker)) return;
                setAlarmPrice(String(ticker.last));
                setShowAlarmModal(true);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#121926] hover:bg-slate-800 border border-slate-700/70 text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Bell className="w-3.5 h-3.5 text-amber-400" /> Alarm
            </button>
          )}
          <Link
            to="/lite"
            className="px-2.5 py-1.5 rounded-lg bg-[#00A8F3]/12 hover:bg-[#00A8F3]/22 border border-[#00A8F3]/30 text-xs font-semibold text-[#38C6FF] flex items-center gap-1"
          >
            <Zap className="w-3.5 h-3.5" /> Lite Simulator
          </Link>
        </div>
      </div>

      {/* Main 3-Zone Trading Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
        {/* Chart Zone */}
        <div className="lg:col-span-6 xl:col-span-7 min-h-[470px]">
          <PriceChart
            pairId={activePair}
            quoteAsset={ticker.quoteAsset}
            interval={interval}
            onIntervalChange={setInterval}
            candleSet={candleSet}
            candleSource={candleSource}
            liveCandle={liveCandle}
            orderBook={book}
          />
        </div>

        {/* Order Book + Market Trades Zone */}
        <div className="lg:col-span-3 xl:col-span-2 min-h-[470px] flex flex-col">
          <div className="flex items-center gap-1 mb-1.5 bg-[#0C111A] p-1 rounded-lg border border-slate-800/80">
            <button
              onClick={() => setRightTab('book')}
              className={`flex-1 py-1 rounded text-[11px] font-bold cursor-pointer ${
                rightTab === 'book' ? 'bg-[#121926] text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              Order Book
            </button>
            <button
              onClick={() => setRightTab('trades')}
              className={`flex-1 py-1 rounded text-[11px] font-bold cursor-pointer ${
                rightTab === 'trades' ? 'bg-[#121926] text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              Market Trades
            </button>
          </div>

          <div className="flex-1 min-h-0">
            {rightTab === 'book' ? (
              <OrderBook ticker={ticker} book={book} onSelectPrice={(p) => setSelectedPrice(p)} />
            ) : (
              <div className="h-full bg-[#0C111A] rounded-xl border border-slate-800/80 flex flex-col overflow-hidden">
                <div className="grid grid-cols-3 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-800/70 bg-[#0A0F18]">
                  <span>Price ({ticker.quoteAsset})</span>
                  <span className="text-right">Amount</span>
                  <span className="text-right">Time</span>
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-slate-800/30">
                  {trades.map((tr) => (
                    <div
                      key={tr.id}
                      onClick={() => setSelectedPrice(tr.price)}
                      className="grid grid-cols-3 px-3 py-1.5 text-[11px] hover:bg-white/[0.03] cursor-pointer"
                    >
                      <span className={`num font-medium ${tr.side === 'buy' ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                        {formatQuotePrice(tr.price, ticker.quoteAsset)}
                      </span>
                      <span className="num text-right text-slate-200">{formatCrypto(tr.amount, 5)}</span>
                      <span className="num text-right text-slate-500">{formatTimeHms(tr.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Order Entry Zone */}
        <div className="lg:col-span-3">
          <OrderForm
            ticker={ticker}
            orderBook={book}
            selectedPrice={selectedPrice}
            onOrderPlaced={refreshUserTradingData}
          />
        </div>
      </div>

      {/* Bottom Orders / History / Balances / Alarms Panel */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="flex items-center gap-1 px-3 py-2 border-b border-slate-800/80 bg-[#0A0F18] overflow-x-auto">
          {([
            ['open', `Open Orders (${openOrders.length})`],
            ['history', `Order History (${orderHistory.length})`],
            ['trades', `My Trades (${myTrades.length})`],
            ['balances', 'Virtual Balances'],
            ['alarms', `Price Alarms (${alarms.filter((a) => !a.triggered).length})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setBottomTab(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                bottomTab === key
                  ? 'bg-[#121926] text-white border border-slate-700/80'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="overflow-x-auto min-h-[180px]">
          {!user ? (
            <div className="py-12 text-center text-xs text-slate-500">
              Sign in or click <span className="text-[#0ECB81] font-semibold">Shared Demo</span> to practice orders
              and view virtual balances.
            </div>
          ) : bottomTab === 'open' ? (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800/60">
                  <th className="py-2.5 px-4">Time</th>
                  <th className="py-2.5 px-3">Pair</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3 text-right">Price</th>
                  <th className="py-2.5 px-3 text-right">Stop</th>
                  <th className="py-2.5 px-3 text-right">Amount</th>
                  <th className="py-2.5 px-3 text-right">Filled</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {openOrders.map((o) => (
                  <tr key={o.id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 px-4 num text-slate-400">{formatDateTime(o.createdAt)}</td>
                    <td className="py-2.5 px-3 font-bold text-white uppercase">{o.pairId.replace('_', '/')}</td>
                    <td className="py-2.5 px-3 uppercase text-slate-300">{o.type.replace('_', '-')}</td>
                    <td className={`py-2.5 px-3 font-bold uppercase ${o.side === 'buy' ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                      {o.side}
                    </td>
                    <td className="py-2.5 px-3 text-right num text-white">{o.price.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-3 text-right num text-amber-400">
                      {o.stopPrice ? o.stopPrice.toLocaleString('id-ID') : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right num text-slate-200">{formatCrypto(o.amount, 6)}</td>
                    <td className="py-2.5 px-3 text-right num text-slate-400">
                      {((o.filled / Math.max(o.amount, 1e-12)) * 100).toFixed(1)}%
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        onClick={() => handleCancelOrder(o.id)}
                        className="px-2.5 py-1 rounded bg-[#F6465D]/15 hover:bg-[#F6465D] text-[#F6465D] hover:text-white font-semibold cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
                {openOrders.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No open simulated orders.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : bottomTab === 'history' ? (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800/60">
                  <th className="py-2.5 px-4">Time</th>
                  <th className="py-2.5 px-3">Pair</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3 text-right">Limit Price</th>
                  <th className="py-2.5 px-3 text-right">Avg Price</th>
                  <th className="py-2.5 px-3 text-right">Amount</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                  <th className="py-2.5 px-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {orderHistory.map((o) => {
                  const quoteAsset: 'IDR' | 'USDT' = o.pairId.endsWith('_usdt') ? 'USDT' : 'IDR';
                  const { limitPriceLabel, avgPriceLabel } = formatOrderHistoryPrices(o, quoteAsset);
                  return (
                    <tr key={o.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 px-4 num text-slate-400">{formatDateTime(o.createdAt)}</td>
                      <td className="py-2.5 px-3 font-bold text-white uppercase">{o.pairId.replace('_', '/')}</td>
                      <td className="py-2.5 px-3 uppercase text-slate-300">{o.type.replace('_', '-')}</td>
                      <td className={`py-2.5 px-3 font-bold uppercase ${o.side === 'buy' ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                        {o.side}
                      </td>
                      <td className="py-2.5 px-3 text-right num text-slate-400">{limitPriceLabel}</td>
                      <td className="py-2.5 px-3 text-right num text-white">{avgPriceLabel}</td>
                      <td className="py-2.5 px-3 text-right num text-slate-200">{formatCrypto(o.amount, 6)}</td>
                      <td className="py-2.5 px-3 text-right num text-slate-300">{o.quoteSpent.toLocaleString('id-ID')}</td>
                      <td className="py-2.5 px-4 text-right">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            o.status === 'filled'
                              ? 'bg-[#0ECB81]/15 text-[#0ECB81]'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {o.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {orderHistory.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No completed simulated orders yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : bottomTab === 'trades' ? (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800/60">
                  <th className="py-2.5 px-4">Time</th>
                  <th className="py-2.5 px-3">Pair</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3 text-right">Price</th>
                  <th className="py-2.5 px-3 text-right">Executed</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                  <th className="py-2.5 px-4 text-right">Sim Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {myTrades.map((tr) => (
                  <tr key={tr.id}>
                    <td className="py-2.5 px-4 num text-slate-400">{formatDateTime(tr.createdAt)}</td>
                    <td className="py-2.5 px-3 font-bold text-white uppercase">{tr.pairId.replace('_', '/')}</td>
                    <td className={`py-2.5 px-3 font-bold uppercase ${tr.side === 'buy' ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                      {tr.side}
                    </td>
                    <td className="py-2.5 px-3 text-right num text-white">{tr.price.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-3 text-right num text-slate-200">{formatCrypto(tr.amount, 6)}</td>
                    <td className="py-2.5 px-3 text-right num text-slate-300">{tr.quoteVolume.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-4 text-right num text-slate-400">{tr.fee.toLocaleString('id-ID')}</td>
                  </tr>
                ))}
                {myTrades.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      No simulated trades yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : bottomTab === 'balances' ? (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800/60">
                  <th className="py-2.5 px-4">Asset</th>
                  <th className="py-2.5 px-3 text-right">Virtual Available</th>
                  <th className="py-2.5 px-3 text-right">In Orders (Locked)</th>
                  <th className="py-2.5 px-3 text-right">Simulated Earn</th>
                  <th className="py-2.5 px-4 text-right">Virtual Value (IDR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {(wallet?.assets ?? [])
                  .filter((a) => a.total > 0)
                  .map((a) => (
                    <tr key={a.asset}>
                      <td className="py-2.5 px-4 font-bold text-white flex items-center gap-2">
                        <CoinBadge symbol={a.asset} color={a.color} size="xs" />
                        {a.asset} <span className="text-slate-500 font-normal">{a.name}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right num text-slate-200">
                        {a.asset === 'IDR' ? formatIdr(a.available) : formatCrypto(a.available, 6)}
                      </td>
                      <td className="py-2.5 px-3 text-right num text-amber-400">
                        {a.asset === 'IDR' ? formatIdr(a.locked) : formatCrypto(a.locked, 6)}
                      </td>
                      <td className="py-2.5 px-3 text-right num text-[#38C6FF]">
                        {a.asset === 'IDR' ? '—' : formatCrypto(a.staked, 6)}
                      </td>
                      <td className="py-2.5 px-4 text-right num font-semibold text-white">
                        {a.priceUnavailable || a.valueIdr === null ? (
                          <span className="text-slate-500 font-normal">Unavailable</span>
                        ) : (
                          formatIdr(a.valueIdr)
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800/60">
                  <th className="py-2.5 px-4">Pair</th>
                  <th className="py-2.5 px-3">Condition</th>
                  <th className="py-2.5 px-3 text-right">Target Price</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {alarms.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 font-bold text-white uppercase">{a.pairId.replace('_', '/')}</td>
                    <td className="py-2.5 px-3 text-slate-300">Price crosses {a.direction}</td>
                    <td className="py-2.5 px-3 text-right num text-white">{a.targetPrice.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          a.triggered ? 'bg-[#0ECB81]/15 text-[#0ECB81]' : 'bg-amber-400/15 text-amber-400'
                        }`}
                      >
                        {a.triggered ? 'Triggered' : 'Watching'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        onClick={() => handleDeleteAlarm(a.id)}
                        className="text-slate-500 hover:text-[#F6465D] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
                {alarms.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">
                      No price alarms active. Click &ldquo;Alarm&rdquo; in the top bar to set one.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Price Alarm Modal */}
      {showAlarmModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateAlarm}
            className="bg-[#0C111A] border border-slate-700 rounded-2xl w-full max-w-sm p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-base text-white flex items-center gap-2">
                <Bell className="w-4 h-4 text-amber-400" /> Set Price Alarm (Demo)
              </h3>
              <button type="button" onClick={() => setShowAlarmModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-400">
              Current {ticker.baseAsset}/{ticker.quoteAsset}:{' '}
              <span className="num font-bold text-white">
                {isPairUnavailable(ticker)
                  ? '—'
                  : formatQuotePrice(ticker.last, ticker.quoteAsset, ticker.quoteAsset === 'IDR')}
              </span>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Target Price ({ticker.quoteAsset})</label>
              <input
                type="number"
                step="any"
                required
                value={alarmPrice}
                onChange={(e) => setAlarmPrice(e.target.value)}
                className="w-full num text-sm bg-[#070A0F] border border-slate-700 focus:border-[#00A8F3] rounded-xl px-3 py-2.5 text-white outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer"
            >
              Save Price Alarm
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
