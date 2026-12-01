import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatIdr, formatQuotePrice } from '../lib/format';
import { getOrderBlockedReason, isOrderSubmissionBlocked, isPairUnavailable } from '../lib/uiLogic';
import { OrderBookSnapshot, OrderSide, OrderType, TickerSnapshot } from '../types';

interface OrderFormProps {
  ticker: TickerSnapshot;
  orderBook: OrderBookSnapshot | null;
  selectedPrice: number | null;
  onOrderPlaced: () => void;
}

export const OrderForm: React.FC<OrderFormProps> = ({ ticker, orderBook, selectedPrice, onOrderPlaced }) => {
  const { user, wallet, loginDemo, pushToast, beginLocalOrderRequest, refreshWallet } = useExchange();

  const pairUnavailable = isPairUnavailable(ticker);
  const orderBlocked = isOrderSubmissionBlocked(ticker);
  const orderBlockedReason = getOrderBlockedReason(ticker);

  const [side, setSide] = useState<OrderSide>('buy');
  const [orderType, setOrderType] = useState<OrderType>('limit');
  const [priceStr, setPriceStr] = useState<string>(() => (isPairUnavailable(ticker) ? '' : String(ticker.last)));
  const [stopPriceStr, setStopPriceStr] = useState<string>('');
  const [amountStr, setAmountStr] = useState<string>('');
  const [quoteStr, setQuoteStr] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPriceStr(isPairUnavailable(ticker) ? '' : String(ticker.last));
    setStopPriceStr('');
    setAmountStr('');
    setQuoteStr('');
  }, [ticker.tickerId]);

  useEffect(() => {
    if (!pairUnavailable && priceStr === '' && ticker.last > 0) {
      setPriceStr(String(ticker.last));
    }
  }, [pairUnavailable, ticker.last, priceStr]);

  useEffect(() => {
    if (selectedPrice !== null && Number.isFinite(selectedPrice)) {
      setPriceStr(String(selectedPrice));
      if (orderType === 'market') setOrderType('limit');
      const amt = Number(amountStr);
      if (amt > 0) {
        setQuoteStr(String(Math.round(amt * selectedPrice * 100) / 100));
      }
    }
  }, [selectedPrice]);

  const quoteBal = wallet?.assets.find((a) => a.asset === ticker.quoteAsset)?.available ?? 0;
  const baseBal = wallet?.assets.find((a) => a.asset === ticker.baseAsset)?.available ?? 0;

  const bestAsk = orderBook?.asks[0]?.price ?? ticker.sell;
  const bestBid = orderBook?.bids[0]?.price ?? ticker.buy;

  const limitPriceNum = Number(priceStr) || 0;
  const effPrice = orderType === 'market' ? (side === 'buy' ? bestAsk : bestBid) : limitPriceNum;
  const numAmount = Number(amountStr) || 0;
  const numQuote = Number(quoteStr) || 0;

  const estimatedTotal = orderType === 'market' && side === 'buy' ? numQuote : effPrice * numAmount;

  // B6: Accurate maker/taker fee estimation for crossing vs resting Limit orders and Stop-Limit
  const feeInfo = useMemo(() => {
    if (orderType === 'market') {
      return { minRate: 0.0025, maxRate: 0.0025, label: '0.25% (taker)' };
    }
    if (orderType === 'stop_limit') {
      return { minRate: 0.0015, maxRate: 0.0025, label: '0.15% to 0.25%' };
    }
    // Limit order: check if limit price crosses the spread
    const crosses =
      limitPriceNum > 0 &&
      ((side === 'buy' && limitPriceNum >= bestAsk) || (side === 'sell' && limitPriceNum <= bestBid));
    if (!crosses) {
      return { minRate: 0.0015, maxRate: 0.0015, label: '0.15% (maker)' };
    }
    // Check if crossing order could fill partly now (taker) and rest partly (maker)
    const crossingLevels = (side === 'buy' ? orderBook?.asks ?? [] : orderBook?.bids ?? []).filter((lvl) =>
      side === 'buy' ? lvl.price <= limitPriceNum : lvl.price >= limitPriceNum
    );
    const crossingLiquidity = crossingLevels.reduce((s, l) => s + l.amount, 0);
    if (numAmount > 0 && crossingLiquidity > 0 && numAmount > crossingLiquidity) {
      return { minRate: 0.0015, maxRate: 0.0025, label: '0.15% to 0.25%' };
    }
    return { minRate: 0.0025, maxRate: 0.0025, label: '0.25% (taker)' };
  }, [orderType, side, limitPriceNum, bestAsk, bestBid, orderBook, numAmount]);

  const isRangeFee = feeInfo.minRate !== feeInfo.maxRate;
  const estFeeMin = estimatedTotal * feeInfo.minRate;
  const estFeeMax = estimatedTotal * feeInfo.maxRate;

  const handleAmountChange = (val: string) => {
    setAmountStr(val);
    const n = Number(val);
    if (n > 0 && effPrice > 0) {
      setQuoteStr(String(ticker.quoteAsset === 'IDR' ? Math.round(n * effPrice) : Number((n * effPrice).toFixed(4))));
    } else {
      setQuoteStr('');
    }
  };

  const handleQuoteChange = (val: string) => {
    setQuoteStr(val);
    const n = Number(val);
    if (n > 0 && effPrice > 0) {
      setAmountStr(String(Number((n / effPrice).toFixed(6))));
    } else {
      setAmountStr('');
    }
  };

  const applyPercent = (pct: number) => {
    const ratio = pct / 100;
    if (side === 'buy') {
      const spend = quoteBal * ratio * 0.999;
      if (spend <= 0) return;
      const formattedQuote = ticker.quoteAsset === 'IDR' ? Math.floor(spend) : Number(spend.toFixed(4));
      setQuoteStr(String(formattedQuote));
      if (effPrice > 0) {
        setAmountStr(String(Number((formattedQuote / effPrice).toFixed(6))));
      }
    } else {
      const sellAmt = baseBal * ratio;
      if (sellAmt <= 0) return;
      const formattedAmt = Number(sellAmt.toFixed(6));
      setAmountStr(String(formattedAmt));
      if (effPrice > 0) {
        setQuoteStr(
          String(
            ticker.quoteAsset === 'IDR'
              ? Math.floor(formattedAmt * effPrice)
              : Number((formattedAmt * effPrice).toFixed(4))
          )
        );
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || orderBlocked) return;
    setSubmitting(true);
    try {
      const clientOrderId = beginLocalOrderRequest();
      const payload: Record<string, unknown> = {
        pair: ticker.tickerId,
        side,
        type: orderType,
        clientOrderId,
      };
      if (orderType === 'market') {
        if (side === 'buy') {
          payload.quoteAmount = Number(quoteStr);
        } else {
          payload.amount = Number(amountStr);
        }
      } else {
        payload.price = Number(priceStr);
        payload.amount = Number(amountStr);
        if (orderType === 'stop_limit') {
          payload.stopPrice = Number(stopPriceStr);
        }
      }

      const res = await apiRequest<{ order: { id: string; status: string; amount: number; price: number } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      pushToast(
        'success',
        `Simulated ${side === 'buy' ? 'Buy' : 'Sell'} ${orderType.replace('_', '-')} ${res.order.status}`,
        `${formatCrypto(res.order.amount, 6)} ${ticker.baseAsset} @ ${formatQuotePrice(
          res.order.price,
          ticker.quoteAsset,
          ticker.quoteAsset === 'IDR'
        )}`
      );
      setAmountStr('');
      setQuoteStr('');
      await refreshWallet();
      onOrderPlaced();
    } catch (err) {
      pushToast('error', 'Order Rejected', err instanceof Error ? err.message : 'Unable to place order');
    } finally {
      setSubmitting(false);
    }
  };

  const fmtQuoteAmt = (v: number) =>
    ticker.quoteAsset === 'IDR' ? formatIdr(v) : `${formatCrypto(v, 4)} USDT`;

  return (
    <div className="flex flex-col bg-[#0C111A] rounded-xl border border-slate-800/80 overflow-hidden">
      {/* Buy / Sell Segmented Tabs */}
      <div className="grid grid-cols-2 p-1.5 bg-[#090E16] border-b border-slate-800/80 gap-1.5">
        <button
          type="button"
          onClick={() => setSide('buy')}
          className={`py-2 rounded-lg text-xs font-display font-bold tracking-wide transition-all cursor-pointer ${
            side === 'buy'
              ? 'bg-[#0ECB81] text-slate-950 shadow-[0_0_16px_rgba(14,203,129,0.28)]'
              : 'bg-transparent text-slate-400 hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          Buy {ticker.baseAsset}
        </button>
        <button
          type="button"
          onClick={() => setSide('sell')}
          className={`py-2 rounded-lg text-xs font-display font-bold tracking-wide transition-all cursor-pointer ${
            side === 'sell'
              ? 'bg-[#F6465D] text-white shadow-[0_0_16px_rgba(246,70,93,0.28)]'
              : 'bg-transparent text-slate-400 hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          Sell {ticker.baseAsset}
        </button>
      </div>

      {/* Order Type Selector */}
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
        <div className="flex items-center gap-3">
          {([
            ['limit', 'Limit'],
            ['market', 'Market'],
            ['stop_limit', 'Stop-Limit'],
          ] as const).map(([t, label]) => (
            <button
              key={t}
              type="button"
              onClick={() => setOrderType(t)}
              className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                orderType === t
                  ? 'border-[#00A8F3] text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-[10px] text-slate-500 font-mono">Sim Fee {feeInfo.label}</span>
      </div>

      {/* Virtual Available Balance Bar */}
      <div className="px-3 py-1.5 flex items-center justify-between text-[11px]">
        <span className="text-slate-400 flex items-center gap-1">
          <Wallet className="w-3 h-3 text-slate-500" /> Virtual Avail
        </span>
        <div className="flex items-center gap-2">
          <span className="num text-slate-200 font-semibold">
            {side === 'buy'
              ? ticker.quoteAsset === 'IDR'
                ? formatIdr(quoteBal)
                : `${formatCrypto(quoteBal, 2)} USDT`
              : `${formatCrypto(baseBal, 6)} ${ticker.baseAsset}`}
          </span>
          {user && (
            <Link to="/wallet" className="text-[10px] text-[#00A8F3] hover:underline font-semibold">
              + Virtual
            </Link>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="p-3 pt-1 flex flex-col gap-2.5">
        {/* Stop Trigger Price (Stop-Limit only) + B5 Rule */}
        {orderType === 'stop_limit' && (
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
              Stop Trigger ({ticker.quoteAsset})
            </label>
            <div className="relative">
              <input
                type="number"
                step="any"
                required
                value={stopPriceStr}
                onChange={(e) => setStopPriceStr(e.target.value)}
                placeholder={pairUnavailable ? '—' : side === 'buy' ? `> ${ticker.last}` : `< ${ticker.last}`}
                className="w-full num text-xs bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-lg px-3 py-2 pr-14 text-white outline-none"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500">
                {ticker.quoteAsset}
              </span>
            </div>
            <div className="text-[10px] text-amber-300/90 mt-1">
              {pairUnavailable
                ? 'Reference price unavailable — stop trigger disabled until live feed syncs'
                : side === 'buy'
                ? `Rule: Buy stop must be strictly above last price (${formatQuotePrice(ticker.last, ticker.quoteAsset)})`
                : `Rule: Sell stop must be strictly below last price (${formatQuotePrice(ticker.last, ticker.quoteAsset)})`}
            </div>
          </div>
        )}

        {/* Limit Price Input */}
        <div>
          <div className="flex justify-between text-[10px] uppercase tracking-wider text-slate-500 mb-1">
            <span>Price ({ticker.quoteAsset})</span>
            {orderType !== 'market' && (
              <button
                type="button"
                disabled={pairUnavailable}
                onClick={() => {
                  if (!pairUnavailable) setPriceStr(String(ticker.last));
                }}
                className="text-[#00A8F3] hover:underline cursor-pointer normal-case disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Last
              </button>
            )}
          </div>
          {orderType === 'market' ? (
            <div className="w-full text-xs bg-[#090E16] border border-slate-800/70 rounded-lg px-3 py-2 text-slate-400 flex justify-between">
              <span>Best Book Price</span>
              <span className="num text-slate-300">
                {pairUnavailable || effPrice <= 0
                  ? '—'
                  : `≈ ${formatQuotePrice(effPrice, ticker.quoteAsset, ticker.quoteAsset === 'IDR')}`}
              </span>
            </div>
          ) : (
            <div className="relative">
              <input
                type="number"
                step="any"
                required
                value={priceStr}
                onChange={(e) => {
                  setPriceStr(e.target.value);
                  const p = Number(e.target.value);
                  const a = Number(amountStr);
                  if (p > 0 && a > 0) {
                    setQuoteStr(
                      String(ticker.quoteAsset === 'IDR' ? Math.round(p * a) : Number((p * a).toFixed(4)))
                    );
                  }
                }}
                className="w-full num text-xs bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-lg px-3 py-2 pr-14 text-white outline-none"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500">
                {ticker.quoteAsset}
              </span>
            </div>
          )}
        </div>

        {/* Amount Input */}
        {!(orderType === 'market' && side === 'buy') && (
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
              Amount ({ticker.baseAsset})
            </label>
            <div className="relative">
              <input
                type="number"
                step="any"
                required
                value={amountStr}
                onChange={(e) => handleAmountChange(e.target.value)}
                placeholder="0.00"
                className="w-full num text-xs bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-lg px-3 py-2 pr-14 text-white outline-none"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500">
                {ticker.baseAsset}
              </span>
            </div>
          </div>
        )}

        {/* Total Quote Input */}
        {!(orderType === 'market' && side === 'sell') && (
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">
              Total Virtual ({ticker.quoteAsset})
            </label>
            <div className="relative">
              <input
                type="number"
                step="any"
                required={orderType === 'market' && side === 'buy'}
                value={quoteStr}
                onChange={(e) => handleQuoteChange(e.target.value)}
                placeholder={ticker.quoteAsset === 'IDR' ? 'Min 10000' : 'Min 5'}
                className="w-full num text-xs bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-lg px-3 py-2 pr-14 text-white outline-none"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-500">
                {ticker.quoteAsset}
              </span>
            </div>
          </div>
        )}

        {/* Quick Percentage Chips */}
        <div className="grid grid-cols-4 gap-1.5">
          {[25, 50, 75, 100].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => applyPercent(pct)}
              className="py-1 rounded-md bg-[#090E16] hover:bg-[#121926] border border-slate-800 text-[11px] num font-semibold text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              {pct}%
            </button>
          ))}
        </div>

        {/* Simulated Fee & Estimate Summary (A2 + B6) */}
        <div className="rounded-lg bg-[#090E16] border border-slate-800/70 p-2.5 text-[11px] space-y-1">
          <div className="flex justify-between text-slate-400">
            <span>Est. simulated fee ({feeInfo.label})</span>
            <span className="num text-slate-300">
              {isRangeFee ? `${fmtQuoteAmt(estFeeMin)} – ${fmtQuoteAmt(estFeeMax)}` : fmtQuoteAmt(estFeeMax)}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Est. Virtual {side === 'buy' ? 'Receive' : 'Payout'}</span>
            <span className="num font-semibold text-white">
              {side === 'buy'
                ? isRangeFee
                  ? `${formatCrypto(effPrice > 0 ? (estimatedTotal / effPrice) * (1 - feeInfo.maxRate) : 0, 6)} – ${formatCrypto(
                      effPrice > 0 ? (estimatedTotal / effPrice) * (1 - feeInfo.minRate) : 0,
                      6
                    )} ${ticker.baseAsset}`
                  : `${formatCrypto(effPrice > 0 ? (estimatedTotal / effPrice) * (1 - feeInfo.maxRate) : 0, 6)} ${ticker.baseAsset}`
                : isRangeFee
                ? `${fmtQuoteAmt(Math.max(0, estimatedTotal - estFeeMax))} – ${fmtQuoteAmt(
                    Math.max(0, estimatedTotal - estFeeMin)
                  )}`
                : fmtQuoteAmt(Math.max(0, estimatedTotal - estFeeMax))}
            </span>
          </div>
        </div>

        {/* Feed Unavailable / Stale Notice (R3-4) */}
        {orderBlockedReason && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-400/35 px-2.5 py-2 text-[11px] text-rose-200 leading-snug">
            {orderBlockedReason}
          </div>
        )}

        {/* Submit / Auth Gate */}
        {user ? (
          <button
            type="submit"
            disabled={submitting || orderBlocked}
            className={`w-full py-2.5 rounded-lg font-display font-bold text-xs tracking-wide transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              side === 'buy'
                ? 'bg-[#0ECB81] hover:bg-[#10DF8E] text-slate-950'
                : 'bg-[#F6465D] hover:bg-[#FF556C] text-white'
            }`}
          >
            {submitting
              ? 'Simulating Order...'
              : orderBlocked
              ? pairUnavailable
                ? 'Feed Unavailable — Orders Paused'
                : 'Feed Stale — Orders Paused'
              : `Simulate ${side === 'buy' ? 'Buy' : 'Sell'} ${ticker.baseAsset} (${orderType.replace('_', '-')})`}
          </button>
        ) : (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => loginDemo()}
              className="w-full py-2.5 rounded-lg bg-[#00A8F3] hover:bg-[#1DB6FC] text-slate-950 font-display font-bold text-xs cursor-pointer"
            >
              Shared Demo Account (Virtual Rp 250 Jt)
            </button>
            <Link
              to="/auth"
              className="w-full py-2 rounded-lg bg-[#121926] hover:bg-slate-800 text-slate-300 text-center text-xs font-semibold"
            >
              Sign In or Create Demo Account
            </Link>
          </div>
        )}

        {/* B7 Demo Simulation Note */}
        <p className="text-[10px] text-slate-500 leading-snug pt-0.5">
          Demo note: resting orders fill up to crossing book depth; external depth refreshes replenish simulated
          liquidity and your orders have no real market impact.
        </p>
      </form>
    </div>
  );
};
