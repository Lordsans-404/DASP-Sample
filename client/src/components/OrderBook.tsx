import React, { useState } from 'react';
import { OrderBookSnapshot, TickerSnapshot } from '../types';
import { formatCrypto, formatQuotePrice } from '../lib/format';
import { formatOrderBookHeader, isPairUnavailable } from '../lib/uiLogic';

interface OrderBookProps {
  ticker: TickerSnapshot;
  book: OrderBookSnapshot | null;
  onSelectPrice: (price: number) => void;
}

export const OrderBook: React.FC<OrderBookProps> = ({ ticker, book, onSelectPrice }) => {
  const [mode, setMode] = useState<'both' | 'bids' | 'asks'>('both');

  const unavailable = isPairUnavailable(ticker);
  const { midPriceLabel, spreadLabel } = formatOrderBookHeader(ticker, book);
  const asksRaw = book?.asks ?? [];
  const bidsRaw = book?.bids ?? [];
  const rowCount = mode === 'both' ? 11 : 22;

  const asks = asksRaw.slice(0, rowCount).reverse(); // Highest ask on top, lowest ask right above spread
  const bids = bidsRaw.slice(0, rowCount);

  const maxAskTotal = asksRaw.slice(0, rowCount).reduce((m, r) => Math.max(m, r.total), 0) || 1;
  const maxBidTotal = bids.reduce((m, r) => Math.max(m, r.total), 0) || 1;

  return (
    <div className="flex flex-col h-full bg-[#0C111A] rounded-xl border border-slate-800/80 overflow-hidden select-none">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/80 bg-[#0A0F18]">
        <span className="text-xs font-display font-bold text-slate-200 tracking-wide">Order Book</span>
        <div className="flex items-center gap-1">
          {(['both', 'bids', 'asks'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              title={m === 'both' ? 'Bids & Asks' : m === 'bids' ? 'Bids Only' : 'Asks Only'}
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase cursor-pointer ${
                mode === m
                  ? 'bg-[#121926] text-white border border-slate-700'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {m === 'both' ? 'All' : m === 'bids' ? 'Buy' : 'Sell'}
            </button>
          ))}
        </div>
      </div>

      {/* Column Labels */}
      <div className="grid grid-cols-3 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-800/50">
        <span>Price ({ticker.quoteAsset})</span>
        <span className="text-right">Amount ({ticker.baseAsset})</span>
        <span className="text-right">Total</span>
      </div>

      {/* Asks (Sell side) */}
      {(mode === 'both' || mode === 'asks') && (
        <div className="flex-1 flex flex-col justify-end overflow-hidden py-0.5">
          {asks.map((lvl) => {
            const pct = Math.min(100, (lvl.total / maxAskTotal) * 100);
            return (
              <button
                key={`ask-${lvl.price}`}
                onClick={() => onSelectPrice(lvl.price)}
                className="relative grid grid-cols-3 items-center px-3 py-[3px] text-[11px] hover:bg-white/[0.04] transition-colors cursor-pointer text-left"
              >
                <div
                  className="absolute inset-y-0 right-0 bg-[#F6465D]/14 pointer-events-none"
                  style={{ width: `${pct}%` }}
                />
                <span className="relative num font-medium text-[#F6465D] flex items-center gap-1">
                  {lvl.hasUserOrder && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Your open order" />}
                  {formatQuotePrice(lvl.price, ticker.quoteAsset)}
                </span>
                <span className="relative num text-right text-slate-200">{formatCrypto(lvl.amount, 5)}</span>
                <span className="relative num text-right text-slate-400">{formatCrypto(lvl.total, 4)}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Mid Price & Spread Bar */}
      <div className="px-3 py-2 bg-[#090E16] border-y border-slate-800/80 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span
            className={`num text-sm font-bold ${
              unavailable
                ? 'text-slate-400'
                : ticker.changePercent24h >= 0
                ? 'text-[#0ECB81]'
                : 'text-[#F6465D]'
            }`}
          >
            {midPriceLabel}
          </span>
        </div>
        <span className="num text-[10px] text-slate-400">{spreadLabel}</span>
      </div>

      {/* Bids (Buy side) */}
      {(mode === 'both' || mode === 'bids') && (
        <div className="flex-1 flex flex-col justify-start overflow-hidden py-0.5">
          {bids.map((lvl) => {
            const pct = Math.min(100, (lvl.total / maxBidTotal) * 100);
            return (
              <button
                key={`bid-${lvl.price}`}
                onClick={() => onSelectPrice(lvl.price)}
                className="relative grid grid-cols-3 items-center px-3 py-[3px] text-[11px] hover:bg-white/[0.04] transition-colors cursor-pointer text-left"
              >
                <div
                  className="absolute inset-y-0 right-0 bg-[#0ECB81]/14 pointer-events-none"
                  style={{ width: `${pct}%` }}
                />
                <span className="relative num font-medium text-[#0ECB81] flex items-center gap-1">
                  {lvl.hasUserOrder && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Your open order" />}
                  {formatQuotePrice(lvl.price, ticker.quoteAsset)}
                </span>
                <span className="relative num text-right text-slate-200">{formatCrypto(lvl.amount, 5)}</span>
                <span className="relative num text-right text-slate-400">{formatCrypto(lvl.total, 4)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
