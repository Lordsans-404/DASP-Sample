import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownUp, Activity, ShieldCheck, Zap } from 'lucide-react';
import { CoinBadge } from '../components/CoinBadge';
import { SimulatedNotice } from '../components/DemoBanner';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatIdr } from '../lib/format';
import {
  formatLiteOptionLabel,
  formatUnavailableAwareChangePct,
  getOrderBlockedReason,
  isOrderSubmissionBlocked,
  isPairUnavailable,
  resolveLiteInputOnPairChange,
} from '../lib/uiLogic';

export const LitePage: React.FC = () => {
  const { markets, user, wallet, loginDemo, pushToast, beginLocalOrderRequest, refreshWallet } = useExchange();
  const idrMarkets = useMemo(() => markets.filter((m) => m.quoteAsset === 'IDR'), [markets]);

  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [selectedPair, setSelectedPair] = useState<string>('btc_idr');
  const [inputValue, setInputValue] = useState<string>('1000000');
  const [submitting, setSubmitting] = useState(false);

  const market = useMemo(
    () => idrMarkets.find((m) => m.tickerId === selectedPair) ?? idrMarkets[0],
    [idrMarkets, selectedPair]
  );

  // P3-7: Recalculate/reset sell quantity whenever the selected asset changes
  const handleSelectPair = (nextPairId: string) => {
    setSelectedPair(nextPairId);
    const nextMarket = idrMarkets.find((m) => m.tickerId === nextPairId);
    const nextCoinAvail = nextMarket
      ? wallet?.assets.find((a) => a.asset === nextMarket.baseAsset)?.available ?? 0
      : 0;
    setInputValue((prev) => resolveLiteInputOnPairChange(side, prev, nextCoinAvail));
  };

  const idrAvail = wallet?.assets.find((a) => a.asset === 'IDR')?.available ?? 0;
  const coinAvail = market ? wallet?.assets.find((a) => a.asset === market.baseAsset)?.available ?? 0 : 0;

  const numInput = Number(inputValue) || 0;
  const marketUnavailable = isPairUnavailable(market);
  const orderBlocked = isOrderSubmissionBlocked(market);
  const orderBlockedReason = getOrderBlockedReason(market);
  const execRate = market && !marketUnavailable ? (side === 'buy' ? market.sell : market.buy) : 0;
  const feeRate = 0.0025;

  const estReceive = useMemo(() => {
    if (!market || marketUnavailable || execRate <= 0 || numInput <= 0) return 0;
    if (side === 'buy') {
      return (numInput / execRate) * (1 - feeRate);
    }
    return numInput * execRate * (1 - feeRate);
  }, [market, marketUnavailable, execRate, numInput, side]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!market || orderBlocked) return;
    if (!user) {
      await loginDemo();
      return;
    }
    setSubmitting(true);
    try {
      const clientOrderId = beginLocalOrderRequest();
      const payload =
        side === 'buy'
          ? { pair: market.tickerId, side: 'buy', type: 'market', quoteAmount: numInput, clientOrderId }
          : { pair: market.tickerId, side: 'sell', type: 'market', amount: numInput, clientOrderId };

      const res = await apiRequest<{ order: { id: string; amount: number; price: number; quoteSpent: number } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      pushToast(
        'success',
        side === 'buy' ? `Simulated Buy ${market.baseAsset}` : `Simulated Sell ${market.baseAsset}`,
        `Virtual order: ${formatCrypto(res.order.amount, 6)} ${market.baseAsset} @ ${formatIdr(res.order.price)}`
      );
      await refreshWallet();
    } catch (err) {
      pushToast('error', 'Simulated Order Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (!market) return null;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#00A8F3] uppercase tracking-wider mb-1">
            <Zap className="w-3.5 h-3.5" /> Indoraxx Lite (Simulated)
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Simulated Quick Buy &amp; Sell (Virtual IDR)
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Practice converting virtual IDR and crypto against simulated order-book depth. No real money or crypto.
          </p>
        </div>
        <Link
          to={`/trade/${market.tickerId}`}
          className="px-3.5 py-2 rounded-xl bg-[#0C111A] hover:bg-[#121926] border border-slate-800 text-xs font-bold text-slate-200 flex items-center gap-1.5"
        >
          <Activity className="w-3.5 h-3.5 text-[#00A8F3]" /> Open Chart Simulator
        </Link>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-[#0C111A] border border-slate-800 rounded-2xl p-5 sm:p-7 space-y-5 shadow-2xl"
      >
        <SimulatedNotice message="Simulated market order using virtual balances only. No real funds or crypto are traded." />

        {/* Mode Toggle */}
        <div className="grid grid-cols-2 p-1 bg-[#070A0F] rounded-xl border border-slate-800 gap-1">
          <button
            type="button"
            onClick={() => {
              setSide('buy');
              setInputValue('1000000');
            }}
            className={`py-2.5 rounded-lg font-display font-bold text-sm transition-all cursor-pointer ${
              side === 'buy' ? 'bg-[#0ECB81] text-slate-950' : 'text-slate-400 hover:text-white'
            }`}
          >
            Simulate Buy with Virtual IDR
          </button>
          <button
            type="button"
            onClick={() => {
              setSide('sell');
              setInputValue(coinAvail > 0 ? String(Number((coinAvail * 0.25).toFixed(6))) : '0.005');
            }}
            className={`py-2.5 rounded-lg font-display font-bold text-sm transition-all cursor-pointer ${
              side === 'sell' ? 'bg-[#F6465D] text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Simulate Sell to Virtual IDR
          </button>
        </div>

        {/* Asset Selector Grid */}
        <div>
          <label className="block text-[11px] uppercase tracking-wider text-slate-500 font-bold mb-2">
            Select Demo Asset
          </label>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-2.5">
            {idrMarkets.slice(0, 6).map((m) => {
              const changeLabel = formatUnavailableAwareChangePct(m);
              const isDash = changeLabel === '—';
              return (
                <button
                  key={m.tickerId}
                  type="button"
                  onClick={() => handleSelectPair(m.tickerId)}
                  className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                    selectedPair === m.tickerId
                      ? 'bg-[#00A8F3]/14 border-[#00A8F3]/50 text-white'
                      : 'bg-[#070A0F] border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <CoinBadge symbol={m.baseAsset} color={m.accentColor} size="xs" />
                    <span className="font-display font-bold text-xs">{m.baseAsset}</span>
                  </div>
                  <div
                    className={`num text-[10px] mt-1 font-semibold ${
                      isDash ? 'text-slate-500' : m.changePercent24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                    }`}
                  >
                    {changeLabel}
                  </div>
                </button>
              );
            })}
          </div>
          <select
            value={selectedPair}
            onChange={(e) => handleSelectPair(e.target.value)}
            className="w-full bg-[#070A0F] border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-white outline-none focus:border-[#00A8F3]"
          >
            {idrMarkets.map((m) => (
              <option key={m.tickerId} value={m.tickerId}>
                {formatLiteOptionLabel(m)}
              </option>
            ))}
          </select>
        </div>

        {/* Input Box */}
        <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-4">
          <div className="flex justify-between text-xs text-slate-400 mb-2">
            <span>{side === 'buy' ? 'Spend Virtual IDR' : `Sell Virtual ${market.baseAsset}`}</span>
            <span className="num">
              Virtual Available:{' '}
              <strong className="text-slate-200">
                {side === 'buy' ? formatIdr(idrAvail) : `${formatCrypto(coinAvail, 6)} ${market.baseAsset}`}
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              step="any"
              required
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              className="w-full bg-transparent num text-2xl font-bold text-white outline-none"
            />
            <span className="px-3 py-1 rounded-lg bg-[#121926] text-xs font-bold text-white">
              {side === 'buy' ? 'IDR' : market.baseAsset}
            </span>
          </div>

          {side === 'buy' ? (
            <div className="flex flex-wrap gap-2 mt-3">
              {[100_000, 500_000, 1_000_000, 5_000_000, 25_000_000].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setInputValue(String(v))}
                  className="px-2.5 py-1 rounded-lg bg-[#0C111A] hover:bg-[#121926] border border-slate-800 text-xs num text-slate-300 cursor-pointer"
                >
                  {formatIdr(v, { compact: true })}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex gap-2 mt-3">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setInputValue(String(Number(((coinAvail * pct) / 100).toFixed(6))))}
                  className="px-3 py-1 rounded-lg bg-[#0C111A] hover:bg-[#121926] border border-slate-800 text-xs num text-slate-300 cursor-pointer"
                >
                  {pct}%
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Arrow Divider */}
        <div className="flex justify-center -my-2">
          <div className="w-8 h-8 rounded-full bg-[#121926] border border-slate-700 flex items-center justify-center text-[#00A8F3]">
            <ArrowDownUp className="w-4 h-4" />
          </div>
        </div>

        {/* Output Preview */}
        <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-4">
          <div className="flex justify-between text-xs text-slate-400 mb-1">
            <span>Estimated Virtual Receive</span>
            <span className="num">
              1 {market.baseAsset} ≈ {marketUnavailable || execRate <= 0 ? '—' : formatIdr(execRate)}
            </span>
          </div>
          <div className={`num text-2xl font-bold ${marketUnavailable || execRate <= 0 ? 'text-slate-500' : 'text-[#0ECB81]'}`}>
            {marketUnavailable || execRate <= 0
              ? '—'
              : side === 'buy'
              ? `${formatCrypto(estReceive, 6)} ${market.baseAsset}`
              : formatIdr(estReceive)}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 mt-2 pt-2 border-t border-slate-800/70">
            <span className="flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[#00A8F3]" /> Simulated taker fee: 0.25% (no tax calculated)
            </span>
            <span>Simulated Execution</span>
          </div>
        </div>

        {orderBlockedReason && (
          <div className="rounded-xl bg-rose-500/10 border border-rose-400/35 px-3.5 py-2.5 text-xs text-rose-200">
            {orderBlockedReason}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || orderBlocked || numInput <= 0}
          className={`w-full py-3.5 rounded-xl font-display font-bold text-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
            side === 'buy'
              ? 'bg-[#0ECB81] hover:bg-[#10DF8E] text-slate-950'
              : 'bg-[#F6465D] hover:bg-[#FF556C] text-white'
          }`}
        >
          {submitting
            ? 'Simulating Order...'
            : orderBlocked
            ? marketUnavailable
              ? 'Feed Unavailable — Orders Paused'
              : 'Feed Stale — Orders Paused'
            : !user
            ? 'Shared Demo Login & Continue'
            : side === 'buy'
            ? `Simulate Buy ${market.baseAsset}`
            : `Simulate Sell ${market.baseAsset} for Virtual IDR`}
        </button>
      </form>
    </div>
  );
};
