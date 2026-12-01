import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  IChartApi,
  ISeriesApi,
  LineSeries,
  UTCTimestamp,
  createChart,
} from 'lightweight-charts';
import {
  TaggedCandleSet,
  TaggedLiveCandle,
  applyTaggedLiveCandle,
  isAlignedToInterval,
  reconcileCandleHistory,
} from '../lib/candleSeries';
import { CandleInterval, CandleRecord, CandleSourceKind, OrderBookSnapshot } from '../types';
import { formatQuotePrice } from '../lib/format';
import { getChartEmptyOverlayText } from '../lib/uiLogic';

interface PriceChartProps {
  pairId: string;
  quoteAsset: 'IDR' | 'USDT';
  interval: CandleInterval;
  onIntervalChange: (iv: CandleInterval) => void;
  candleSet: TaggedCandleSet | null;
  candleSource: CandleSourceKind;
  liveCandle: TaggedLiveCandle | null;
  orderBook: OrderBookSnapshot | null;
}

const INTERVALS: CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

function computeMA(data: CandleRecord[], period: number): { time: UTCTimestamp; value: number }[] {
  const out: { time: UTCTimestamp; value: number }[] = [];
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum += data[i].close;
    if (i >= period) sum -= data[i - period].close;
    if (i >= period - 1) {
      out.push({ time: data[i].time as UTCTimestamp, value: sum / period });
    }
  }
  return out;
}

function computeLastMA(data: CandleRecord[], period: number): { time: UTCTimestamp; value: number } | null {
  if (data.length < period) return null;
  let sum = 0;
  for (let i = data.length - period; i < data.length; i++) {
    sum += data[i].close;
  }
  return {
    time: data[data.length - 1].time as UTCTimestamp,
    value: sum / period,
  };
}

const DepthChartView: React.FC<{
  book: OrderBookSnapshot | null;
  quoteAsset: 'IDR' | 'USDT';
  candleSource: CandleSourceKind;
}> = ({ book, quoteAsset, candleSource }) => {
  if (!book || book.bids.length === 0 || book.asks.length === 0) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-slate-500">
        {candleSource === 'unavailable' ? 'No depth data available (waiting for live feed)' : 'Loading simulated depth...'}
      </div>
    );
  }

  const bids = [...book.bids].reverse();
  const asks = [...book.asks];
  const maxTotal = Math.max(bids[0]?.total ?? 1, asks[asks.length - 1]?.total ?? 1, 1e-9);
  const minPrice = bids[0].price;
  const maxPrice = asks[asks.length - 1].price;
  const priceSpan = maxPrice - minPrice || 1;

  const W = 800;
  const H = 320;
  const padX = 16;
  const padY = 20;

  const mapX = (p: number) => padX + ((p - minPrice) / priceSpan) * (W - padX * 2);
  const mapY = (t: number) => H - padY - (t / maxTotal) * (H - padY * 2);

  const bidPts = bids.map((b) => `${mapX(b.price).toFixed(1)},${mapY(b.total).toFixed(1)}`);
  const bidArea = `M ${mapX(bids[0].price).toFixed(1)},${H - padY} L ${bidPts.join(' L ')} L ${mapX(
    bids[bids.length - 1].price
  ).toFixed(1)},${H - padY} Z`;

  const askPts = asks.map((a) => `${mapX(a.price).toFixed(1)},${mapY(a.total).toFixed(1)}`);
  const askArea = `M ${mapX(asks[0].price).toFixed(1)},${H - padY} L ${askPts.join(' L ')} L ${mapX(
    asks[asks.length - 1].price
  ).toFixed(1)},${H - padY} Z`;

  return (
    <div className="h-full flex flex-col justify-between p-3 select-none">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#0ECB81]" /> Cumulative Bids
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#F6465D]" /> Cumulative Asks
          </span>
        </div>
        <span className="num text-slate-300">
          Spread: {formatQuotePrice(book.spread, quoteAsset, quoteAsset === 'IDR')} ({book.spreadPercent.toFixed(3)}%)
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full flex-1 mt-2">
        <defs>
          <linearGradient id="bidGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0ECB81" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#0ECB81" stopOpacity="0.03" />
          </linearGradient>
          <linearGradient id="askGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F6465D" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#F6465D" stopOpacity="0.03" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => (
          <line
            key={g}
            x1={padX}
            y1={padY + g * (H - padY * 2)}
            x2={W - padX}
            y2={padY + g * (H - padY * 2)}
            stroke="rgba(148,163,184,0.08)"
            strokeDasharray="4 4"
          />
        ))}
        <path d={bidArea} fill="url(#bidGrad)" />
        <polyline fill="none" stroke="#0ECB81" strokeWidth="2" points={bidPts.join(' ')} />
        <path d={askArea} fill="url(#askGrad)" />
        <polyline fill="none" stroke="#F6465D" strokeWidth="2" points={askPts.join(' ')} />
      </svg>
      <div className="flex justify-between num text-[10px] text-slate-500 pt-1 border-t border-slate-800/70">
        <span>{formatQuotePrice(minPrice, quoteAsset, quoteAsset === 'IDR')}</span>
        <span>Mid: {formatQuotePrice((book.bids[0].price + book.asks[0].price) / 2, quoteAsset, quoteAsset === 'IDR')}</span>
        <span>{formatQuotePrice(maxPrice, quoteAsset, quoteAsset === 'IDR')}</span>
      </div>
    </div>
  );
};

export const PriceChart: React.FC<PriceChartProps> = ({
  pairId,
  quoteAsset,
  interval,
  onIntervalChange,
  candleSet,
  candleSource,
  liveCandle,
  orderBook,
}) => {
  const [viewMode, setViewMode] = useState<'candles' | 'depth'>('candles');
  const [showMA, setShowMA] = useState(true);
  const [hoverOhlc, setHoverOhlc] = useState<CandleRecord | null>(null);
  const [seriesStats, setSeriesStats] = useState({
    pairId: '',
    interval: '' as string,
    count: 0,
    lastTime: 0,
    misaligned: 0,
    liveUpdates: 0,
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const ma7SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ma25SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const candlesMapRef = useRef<Map<number, CandleRecord>>(new Map());
  const activeSeriesRef = useRef<TaggedCandleSet | null>(null);
  const showMARef = useRef<boolean>(showMA);
  showMARef.current = showMA;

  const matchingCandleSet =
    candleSet && candleSet.pairId === pairId && candleSet.interval === interval ? candleSet : null;

  const latestBar = useMemo(() => {
    if (hoverOhlc) return hoverOhlc;
    if (liveCandle && liveCandle.pairId === pairId && liveCandle.interval === interval) {
      return liveCandle.candle;
    }
    if (matchingCandleSet && matchingCandleSet.candles.length > 0) {
      return matchingCandleSet.candles[matchingCandleSet.candles.length - 1];
    }
    return null;
  }, [hoverOhlc, liveCandle, pairId, interval, matchingCandleSet]);

  // Create chart instance once per viewMode / quoteAsset
  useEffect(() => {
    if (viewMode !== 'candles' || !containerRef.current) return;

    const chart = createChart(containerRef.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#0C111A' },
        textColor: '#8B9BB4',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.06)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.06)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(0, 168, 243, 0.45)', labelBackgroundColor: '#121926' },
        horzLine: { color: 'rgba(0, 168, 243, 0.45)', labelBackgroundColor: '#121926' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        timeVisible: true,
        secondsVisible: false,
      },
      localization: {
        priceFormatter: (p: number) => formatQuotePrice(p, quoteAsset, false),
      },
    });

    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: '#0ECB81',
        downColor: '#F6465D',
        borderUpColor: '#0ECB81',
        borderDownColor: '#F6465D',
        wickUpColor: '#0ECB81',
        wickDownColor: '#F6465D',
      },
      0
    );

    const ma7Series = chart.addSeries(
      LineSeries,
      {
        color: '#F59E0B',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      },
      0
    );

    const ma25Series = chart.addSeries(
      LineSeries,
      {
        color: '#00A8F3',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      },
      0
    );

    const volSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceLineVisible: false,
        lastValueVisible: false,
      },
      1
    );

    const panes = chart.panes();
    if (panes[1]) {
      panes[1].setHeight(82);
    }

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoverOhlc(null);
        return;
      }
      const bar = candlesMapRef.current.get(Number(param.time));
      setHoverOhlc(bar ?? null);
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;
    ma7SeriesRef.current = ma7Series;
    ma25SeriesRef.current = ma25Series;

    return () => {
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volSeriesRef.current = null;
      ma7SeriesRef.current = null;
      ma25SeriesRef.current = null;
    };
  }, [viewMode, quoteAsset]);

  // History effect: strictly validates (pairId, interval) tag, clears old series while loading, never triggered by showMA
  useEffect(() => {
    if (viewMode !== 'candles' || !candleSeriesRef.current || !volSeriesRef.current) return;

    const reconciled = reconcileCandleHistory(activeSeriesRef.current, candleSet, pairId, interval);
    activeSeriesRef.current = reconciled;

    if (!reconciled || reconciled.candles.length === 0) {
      candlesMapRef.current = new Map();
      candleSeriesRef.current.setData([]);
      volSeriesRef.current.setData([]);
      ma7SeriesRef.current?.setData([]);
      ma25SeriesRef.current?.setData([]);
      setHoverOhlc(null);
      setSeriesStats({ pairId, interval, count: 0, lastTime: 0, misaligned: 0, liveUpdates: 0 });
      return;
    }

    const list = reconciled.candles;
    const map = new Map<number, CandleRecord>();
    let misaligned = 0;
    for (const c of list) {
      map.set(c.time, c);
      if (!isAlignedToInterval(c.time, interval)) misaligned++;
    }
    candlesMapRef.current = map;

    candleSeriesRef.current.setData(
      list.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    volSeriesRef.current.setData(
      list.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(14, 203, 129, 0.38)' : 'rgba(246, 70, 93, 0.38)',
      }))
    );

    if (showMARef.current) {
      ma7SeriesRef.current?.setData(computeMA(list, 7));
      ma25SeriesRef.current?.setData(computeMA(list, 25));
    } else {
      ma7SeriesRef.current?.setData([]);
      ma25SeriesRef.current?.setData([]);
    }

    setSeriesStats((prev) => ({
      pairId,
      interval,
      count: list.length,
      lastTime: list[list.length - 1].time,
      misaligned,
      liveUpdates: prev.pairId === pairId && prev.interval === interval ? prev.liveUpdates : 0,
    }));

    chartRef.current?.timeScale().fitContent();
  }, [candleSet, pairId, interval, viewMode]);

  // Dedicated MA toggle effect: updates ONLY MA7/MA25 from live-merged activeSeriesRef without touching candles/volume or fitContent()
  useEffect(() => {
    if (viewMode !== 'candles') return;
    const list = activeSeriesRef.current?.candles ?? [];
    if (showMA && list.length > 0) {
      ma7SeriesRef.current?.setData(computeMA(list, 7));
      ma25SeriesRef.current?.setData(computeMA(list, 25));
    } else {
      ma7SeriesRef.current?.setData([]);
      ma25SeriesRef.current?.setData([]);
    }
  }, [showMA, viewMode]);

  // Incremental live tick effect: refuses mismatched pairId/interval or misaligned bars, updates candles + volume + MA7/MA25
  useEffect(() => {
    if (viewMode !== 'candles' || !liveCandle || !candleSeriesRef.current || !volSeriesRef.current) return;

    const { next, applied } = applyTaggedLiveCandle(activeSeriesRef.current, liveCandle, pairId, interval);
    if (!applied || !next) return;

    activeSeriesRef.current = next;
    candlesMapRef.current.set(applied.time, applied);

    try {
      candleSeriesRef.current.update({
        time: applied.time as UTCTimestamp,
        open: applied.open,
        high: applied.high,
        low: applied.low,
        close: applied.close,
      });
      volSeriesRef.current.update({
        time: applied.time as UTCTimestamp,
        value: applied.volume,
        color: applied.close >= applied.open ? 'rgba(14, 203, 129, 0.38)' : 'rgba(246, 70, 93, 0.38)',
      });

      if (showMARef.current) {
        const pt7 = computeLastMA(next.candles, 7);
        const pt25 = computeLastMA(next.candles, 25);
        if (pt7) ma7SeriesRef.current?.update(pt7);
        if (pt25) ma25SeriesRef.current?.update(pt25);
      }

      const misaligned = next.candles.reduce((acc, c) => acc + (isAlignedToInterval(c.time, interval) ? 0 : 1), 0);
      setSeriesStats((prev) => ({
        pairId,
        interval,
        count: next.candles.length,
        lastTime: next.candles[next.candles.length - 1].time,
        misaligned,
        liveUpdates: prev.liveUpdates + 1,
      }));
    } catch {
      // ignore out-of-order edge ticks
    }
  }, [liveCandle, pairId, interval, viewMode]);

  const isLoading = viewMode === 'candles' && !matchingCandleSet;
  const chartEmptyState = getChartEmptyOverlayText(
    candleSource,
    isLoading,
    pairId,
    interval,
    seriesStats.count
  );

  return (
    <div
      data-testid="price-chart"
      data-series-pair={seriesStats.pairId}
      data-series-interval={seriesStats.interval}
      data-bar-count={seriesStats.count}
      data-last-bar-time={seriesStats.lastTime}
      data-misaligned-count={seriesStats.misaligned}
      data-live-updates={seriesStats.liveUpdates}
      data-ma-enabled={showMA ? 'true' : 'false'}
      data-candle-source={candleSource}
      className="flex flex-col h-full bg-[#0C111A] rounded-xl border border-slate-800/80 overflow-hidden"
    >
      {/* Chart Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800/80 bg-[#0A0F18]">
        <div className="flex items-center gap-1">
          {INTERVALS.map((iv) => (
            <button
              key={iv}
              data-interval-btn={iv}
              onClick={() => onIntervalChange(iv)}
              className={`px-2 py-1 rounded text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                interval === iv && viewMode === 'candles'
                  ? 'bg-[#00A8F3]/20 text-[#38C6FF] border border-[#00A8F3]/35'
                  : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              {iv}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-slate-800" />
          <button
            data-testid="toggle-ma-btn"
            onClick={() => setShowMA((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
              showMA ? 'text-amber-400 bg-amber-400/10' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            MA 7/25
          </button>
          {candleSource === 'simulated' && (
            <span className="ml-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-amber-300 text-[10px] font-bold">
              SIMULATED CANDLES
            </span>
          )}
          {candleSource === 'stale' && (
            <span className="ml-1 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-400/35 text-rose-300 text-[10px] font-bold">
              STALE CANDLES
            </span>
          )}
          {candleSource === 'unavailable' && (
            <span className="ml-1 px-2 py-0.5 rounded bg-slate-700/40 border border-slate-600/60 text-slate-300 text-[10px] font-bold">
              FEED UNAVAILABLE
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 bg-[#070A0F] p-0.5 rounded-lg border border-slate-800">
          <button
            onClick={() => setViewMode('candles')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
              viewMode === 'candles' ? 'bg-[#121926] text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Chart
          </button>
          <button
            onClick={() => setViewMode('depth')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
              viewMode === 'depth' ? 'bg-[#121926] text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Depth
          </button>
        </div>
      </div>

      {/* OHLCV Strip */}
      {viewMode === 'candles' && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 text-[11px] border-b border-slate-800/50 bg-[#0C111A] min-h-[28px]">
          {latestBar ? (
            <>
              <span className="text-slate-500">
                O <span className="num text-slate-200">{formatQuotePrice(latestBar.open, quoteAsset)}</span>
              </span>
              <span className="text-slate-500">
                H <span className="num text-[#0ECB81]">{formatQuotePrice(latestBar.high, quoteAsset)}</span>
              </span>
              <span className="text-slate-500">
                L <span className="num text-[#F6465D]">{formatQuotePrice(latestBar.low, quoteAsset)}</span>
              </span>
              <span className="text-slate-500">
                C{' '}
                <span
                  className={`num font-semibold ${
                    latestBar.close >= latestBar.open ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {formatQuotePrice(latestBar.close, quoteAsset)}
                </span>
              </span>
              <span className="text-slate-500">
                Vol{' '}
                <span className="num text-slate-300">
                  {latestBar.volume.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                </span>
              </span>
              {showMA && (
                <span className="hidden sm:inline-flex items-center gap-2 ml-auto text-[10px]">
                  <span className="text-amber-400">● MA7</span>
                  <span className="text-[#00A8F3]">● MA25</span>
                </span>
              )}
            </>
          ) : (
            <span className="text-slate-500">{chartEmptyState.stripText}</span>
          )}
        </div>
      )}

      {/* Main Canvas Area */}
      <div className="relative flex-1 min-h-[340px]">
        {viewMode === 'candles' ? (
          <>
            <div ref={containerRef} className="w-full h-full" />
            {chartEmptyState.overlayText && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#0C111A]/60 pointer-events-none text-xs text-slate-400">
                {chartEmptyState.overlayText}
              </div>
            )}
          </>
        ) : (
          <DepthChartView book={orderBook} quoteAsset={quoteAsset} candleSource={candleSource} />
        )}
      </div>
    </div>
  );
};
