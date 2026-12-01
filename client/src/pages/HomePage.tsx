import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  Flame,
  Landmark,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { CoinBadge, Sparkline } from '../components/CoinBadge';
import { SimulatedNotice } from '../components/DemoBanner';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatIdr } from '../lib/format';
import {
  computeDisplayedVolume24hIdr,
  formatMarketVolume,
  getOrderBlockedReason,
  getUiFeedState,
  isOrderSubmissionBlocked,
  isPairUnavailable,
} from '../lib/uiLogic';

export const HomePage: React.FC = () => {
  const { markets, feedStatus, user, loginDemo, pushToast, beginLocalOrderRequest, refreshWallet } = useExchange();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'hot' | 'gainers' | 'volume' | 'new'>('hot');
  const [quickAsset, setQuickAsset] = useState<string>('btc_idr');
  const [quickIdr, setQuickIdr] = useState<string>('1000000');
  const [buying, setBuying] = useState(false);

  const feedState = getUiFeedState(feedStatus);
  const idrMarkets = useMemo(() => markets.filter((m) => m.quoteAsset === 'IDR'), [markets]);
  const selectedMarket = useMemo(
    () => idrMarkets.find((m) => m.tickerId === quickAsset) ?? idrMarkets[0],
    [idrMarkets, quickAsset]
  );

  const totalVol24hIdr = useMemo(
    () => computeDisplayedVolume24hIdr(idrMarkets, feedState),
    [idrMarkets, feedState]
  );

  const boardList = useMemo(() => {
    const arr = [...idrMarkets];
    if (tab === 'gainers') return arr.sort((a, b) => b.changePercent24h - a.changePercent24h).slice(0, 10);
    if (tab === 'volume') return arr.sort((a, b) => b.volQuote - a.volQuote).slice(0, 10);
    if (tab === 'new') return arr.filter((m) => m.isNew).slice(0, 10);
    return arr.filter((m) => m.featured).slice(0, 10);
  }, [idrMarkets, tab]);

  const topStrip = useMemo(() => idrMarkets.slice(0, 6), [idrMarkets]);

  const numIdr = Number(quickIdr) || 0;
  const quickBuyUnavailable = isPairUnavailable(selectedMarket);
  const quickBuyBlocked = isOrderSubmissionBlocked(selectedMarket);
  const quickBuyBlockedReason = getOrderBlockedReason(selectedMarket);
  const estCrypto =
    selectedMarket && !quickBuyUnavailable && selectedMarket.sell > 0 ? (numIdr / selectedMarket.sell) * 0.9975 : 0;

  const handleQuickBuy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMarket || quickBuyBlocked) return;
    if (!user) {
      await loginDemo();
    }
    setBuying(true);
    try {
      const clientOrderId = beginLocalOrderRequest();
      const res = await apiRequest<{ order: { id: string; amount: number; price: number } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          pair: selectedMarket.tickerId,
          side: 'buy',
          type: 'market',
          quoteAmount: numIdr,
          clientOrderId,
        }),
      });
      pushToast(
        'success',
        'Simulated Buy Filled',
        `Virtual buy: ${formatCrypto(res.order.amount, 6)} ${selectedMarket.baseAsset} @ ${formatIdr(res.order.price)}`
      );
      await refreshWallet();
      navigate(`/trade/${selectedMarket.tickerId}`);
    } catch (err) {
      pushToast('error', 'Simulated Buy Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBuying(false);
    }
  };

  return (
    <div className="min-h-screen grid-bg">
      {/* Market Pulse Bar — reflects 3-state UI feed status: live | stale | simulated (R2-5) */}
      <div className="border-b border-slate-800/70 bg-[#0A0F18]/90">
        <div className="max-w-[1440px] mx-auto px-4 py-2 flex items-center gap-6 overflow-x-auto no-scrollbar">
          <span
            data-testid="pulse-feed-label"
            className={`text-[10px] font-bold uppercase tracking-[0.15em] shrink-0 flex items-center gap-1.5 ${
              feedState === 'live' ? 'text-[#38C6FF]' : feedState === 'stale' ? 'text-rose-300' : 'text-amber-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                feedState === 'live' ? 'bg-[#00A8F3]' : feedState === 'stale' ? 'bg-rose-400' : 'bg-amber-400'
              }`}
            />
            {feedState === 'live'
              ? 'REF PRICES (USD × FX)'
              : feedState === 'stale'
              ? 'FEED STALE / OFFLINE'
              : 'SIMULATED DATA'}
          </span>
          {topStrip.map((m) => (
            <Link
              key={m.tickerId}
              to={`/trade/${m.tickerId}`}
              className="flex items-center gap-2 shrink-0 text-xs hover:text-white transition-colors"
            >
              <span className="font-bold text-slate-300">{m.baseAsset}/IDR</span>
              <span className="num text-white">
                {m.dataSource === 'unavailable' || m.last <= 0 ? '—' : formatIdr(m.last)}
              </span>
              {m.dataSource !== 'unavailable' && m.dataSource !== 'fx_derived' && m.dataSource !== 'stale' && m.last > 0 && (
                <span
                  className={`num text-[11px] font-semibold ${
                    m.changePercent24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {m.changePercent24h >= 0 ? '+' : ''}
                  {m.changePercent24h.toFixed(2)}%
                </span>
              )}
            </Link>
          ))}
        </div>
      </div>

      {/* Asymmetric Hero + Simulated Quick Buy Widget */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-10 pb-14">
        <div className="grid lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/12 border border-amber-400/35 text-amber-300 text-xs font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              Demo Simulator · Simulated IDR Order Books (Virtual Funds Only)
            </div>

            <h1 className="font-display text-4xl sm:text-5xl xl:text-[54px] font-bold tracking-tight text-white leading-[1.06]">
              Paper-Trade Bitcoin &amp; 50+ Crypto Assets in{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#00A8F3] via-[#38C6FF] to-[#0ECB81]">
                Virtual Rupiah (IDR).
              </span>
            </h1>

            <p className="text-slate-400 text-base sm:text-lg max-w-2xl leading-relaxed">
              Local spot paper-trading simulator using <code className="text-slate-300">lightweight-charts</code> for
              candlesticks, simulated virtual deposits and withdrawals, Limit/Market/Stop-Limit matching, and simulated
              Earn rewards. No real money, crypto, bank transfers, or licensed exchange services.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/trade/btc_idr"
                className="px-6 py-3 rounded-xl bg-[#00A8F3] hover:bg-[#1BB5FA] text-slate-950 font-display font-bold text-sm flex items-center gap-2 shadow-[0_0_28px_rgba(0,168,243,0.32)] transition-all"
              >
                Open Trade Simulator <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/markets"
                className="px-5 py-3 rounded-xl bg-[#0C111A] hover:bg-[#121926] border border-slate-800 text-white font-semibold text-sm transition-colors"
              >
                Browse {markets.length} Demo Pairs
              </Link>
              {!user && (
                <button
                  onClick={() => loginDemo()}
                  className="px-5 py-3 rounded-xl bg-[#0ECB81]/14 hover:bg-[#0ECB81]/22 border border-[#0ECB81]/35 text-[#0ECB81] font-bold text-sm cursor-pointer transition-colors"
                >
                  Shared Demo Account (Virtual Rp 250 Jt)
                </button>
              )}
            </div>

            {/* Simulator Metrics Strip */}
            <div className="grid grid-cols-3 gap-4 pt-4 border-t border-slate-800/70 max-w-2xl">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                  {feedState === 'live'
                    ? 'Ref 24h Vol (Binance × FX)'
                    : feedState === 'stale'
                    ? 'Ref 24h Vol (Feed Offline)'
                    : 'Simulated 24h Vol (IDR)'}
                </div>
                <div className="num text-lg sm:text-xl font-bold text-white mt-0.5">
                  {totalVol24hIdr === null ? '—' : formatIdr(totalVol24hIdr, { compact: true })}
                </div>
                <div className="text-[10px] text-slate-500">
                  {feedState === 'stale' ? 'Reference feed offline' : 'Not traded on this app'}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">Demo Pairs</div>
                <div className="num text-lg sm:text-xl font-bold text-white mt-0.5">{markets.length} Pairs</div>
                <div className="text-[10px] text-slate-500">Simulated order books</div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                  Simulated Fees
                </div>
                <div className="num text-lg sm:text-xl font-bold text-[#0ECB81] mt-0.5">0.15% / 0.25%</div>
                <div className="text-[10px] text-slate-500">Maker / Taker (no tax)</div>
              </div>
            </div>
          </div>

          {/* Right: Simulated Quick Buy Card */}
          <div className="lg:col-span-5">
            <form
              onSubmit={handleQuickBuy}
              className="bg-[#0C111A]/95 backdrop-blur-md border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-[0_24px_80px_rgba(0,0,0,0.65)] relative overflow-hidden"
            >
              <div className="absolute top-0 inset-x-0 h-[2px] bg-gradient-to-r from-[#00A8F3] via-[#38C6FF] to-[#0ECB81]" />
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="font-display font-bold text-lg text-white flex items-center gap-2">
                    <Zap className="w-4 h-4 text-[#00A8F3]" /> Simulated Quick Buy
                  </h2>
                  <p className="text-xs text-slate-400">Simulated execution — virtual balances only</p>
                </div>
                <Link to="/lite" className="text-xs text-[#38C6FF] hover:underline font-semibold flex items-center gap-0.5">
                  Lite Simulator <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <SimulatedNotice
                className="mb-3"
                message="Uses virtual (fake) IDR only. No real money or cryptocurrency is bought or sold."
              />

              <div className="space-y-3">
                <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-3.5">
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                    <span>Spend Virtual IDR</span>
                    <span className="num text-slate-500">Min Rp 10.000</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#00A8F3]">Rp</span>
                    <input
                      type="number"
                      min={10000}
                      step={10000}
                      value={quickIdr}
                      onChange={(e) => setQuickIdr(e.target.value)}
                      className="w-full bg-transparent num text-xl font-bold text-white outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-2.5">
                    {[100_000, 500_000, 1_000_000, 5_000_000, 10_000_000].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setQuickIdr(String(v))}
                        className={`px-2 py-1 rounded-md text-[11px] num font-semibold border transition-colors cursor-pointer ${
                          Number(quickIdr) === v
                            ? 'bg-[#00A8F3]/18 border-[#00A8F3]/45 text-[#38C6FF]'
                            : 'bg-[#0C111A] border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {formatIdr(v, { compact: true })}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-3.5">
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                    <span>Est. Virtual Receive</span>
                    {selectedMarket && (
                      <span className="num text-slate-400">
                        1 {selectedMarket.baseAsset} ≈{' '}
                        {quickBuyUnavailable || selectedMarket.sell <= 0 ? '—' : formatIdr(selectedMarket.sell)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <div
                      className={`num text-xl font-bold truncate ${
                        quickBuyUnavailable || !selectedMarket || selectedMarket.sell <= 0
                          ? 'text-slate-500'
                          : 'text-[#0ECB81]'
                      }`}
                    >
                      {quickBuyUnavailable || !selectedMarket || selectedMarket.sell <= 0
                        ? '—'
                        : formatCrypto(estCrypto, 6)}
                    </div>
                    <select
                      value={quickAsset}
                      onChange={(e) => setQuickAsset(e.target.value)}
                      className="bg-[#121926] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-bold text-white outline-none cursor-pointer"
                    >
                      {idrMarkets.slice(0, 20).map((m) => (
                        <option key={m.tickerId} value={m.tickerId}>
                          {m.baseAsset} — {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {quickBuyBlockedReason && (
                  <div className="rounded-xl bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-[11px] text-rose-200">
                    {quickBuyBlockedReason}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={buying || quickBuyBlocked || numIdr < 10000}
                  className="w-full py-3 rounded-xl bg-[#0ECB81] hover:bg-[#13DF8E] disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-display font-bold text-sm transition-all cursor-pointer"
                >
                  {buying
                    ? 'Simulating Order...'
                    : quickBuyBlocked
                    ? quickBuyUnavailable
                      ? 'Feed Unavailable — Orders Paused'
                      : 'Feed Stale — Orders Paused'
                    : user
                    ? `Simulate Buy ${selectedMarket?.baseAsset ?? 'BTC'}`
                    : `Shared Demo Login & Simulate Buy ${selectedMarket?.baseAsset ?? 'BTC'}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      {/* Market Board */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 pb-16">
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2">
              {([
                ['hot', 'Featured IDR', Flame],
                ['gainers', 'Top Gainers', TrendingUp],
                ['volume', 'Top Ref Volume', Landmark],
                ['new', 'New (Hardcoded Flag)', Sparkles],
              ] as const).map(([key, label, Icon]) => (
                <button
                  key={key}
                  onClick={() => setTab(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                    tab === key
                      ? 'bg-[#00A8F3]/15 text-[#38C6FF] border border-[#00A8F3]/35'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {label}
                </button>
              ))}
            </div>
            <Link to="/markets" className="text-xs font-bold text-[#38C6FF] hover:underline flex items-center gap-1">
              View All {markets.length} Demo Pairs <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-800/60 bg-[#0A0F18]">
                  <th className="py-3 px-5 font-semibold">Asset</th>
                  <th className="py-3 px-4 font-semibold text-right">Ref / Sim Price (IDR)</th>
                  <th className="py-3 px-4 font-semibold text-right">24h Change</th>
                  <th className="py-3 px-4 font-semibold text-right hidden md:table-cell">24h High / Low</th>
                  <th className="py-3 px-4 font-semibold text-right hidden sm:table-cell">Ref / Sim Vol (IDR)</th>
                  <th className="py-3 px-4 font-semibold text-center hidden lg:table-cell">24h Trend</th>
                  <th className="py-3 px-5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50 text-sm">
                {boardList.map((m) => (
                  <tr
                    key={m.tickerId}
                    onClick={() => navigate(`/trade/${m.tickerId}`)}
                    className="hover:bg-white/[0.025] transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3">
                        <CoinBadge symbol={m.baseAsset} color={m.accentColor} />
                        <div>
                          <div className="font-display font-bold text-white flex items-center gap-1.5">
                            {m.baseAsset}
                            <span className="text-xs font-normal text-slate-500">/IDR</span>
                            {m.dataSource === 'simulated' && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/18 text-amber-300 font-bold">
                                SIMULATED
                              </span>
                            )}
                            {m.dataSource === 'stale' && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">
                                STALE
                              </span>
                            )}
                            {m.dataSource === 'unavailable' && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-700/60 text-slate-300 font-bold">
                                NO DATA
                              </span>
                            )}
                            {m.dataSource === 'fx_derived' && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#00A8F3]/15 text-[#38C6FF] font-bold">
                                FX REF
                              </span>
                            )}
                            {m.isNew && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#00A8F3]/18 text-[#38C6FF] font-bold">
                                NEW
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500">{m.name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right num font-semibold text-white">
                      {m.dataSource === 'unavailable' || m.last <= 0 ? '—' : formatIdr(m.last)}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {m.dataSource === 'fx_derived' || m.dataSource === 'stale' || m.dataSource === 'unavailable' ? (
                        <span className="inline-block num text-xs font-semibold text-slate-500">—</span>
                      ) : (
                        <span
                          className={`inline-block num text-xs font-bold px-2 py-0.5 rounded-md ${
                            m.changePercent24h >= 0
                              ? 'bg-[#0ECB81]/14 text-[#0ECB81]'
                              : 'bg-[#F6465D]/14 text-[#F6465D]'
                          }`}
                        >
                          {m.changePercent24h >= 0 ? '+' : ''}
                          {m.changePercent24h.toFixed(2)}%
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right hidden md:table-cell">
                      {m.dataSource === 'unavailable' || m.last <= 0 ? (
                        <span className="num text-xs text-slate-500">—</span>
                      ) : (
                        <>
                          <div className="num text-xs text-slate-300">{formatIdr(m.high24h, { withPrefix: false })}</div>
                          <div className="num text-[11px] text-slate-500">{formatIdr(m.low24h, { withPrefix: false })}</div>
                        </>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right num text-xs text-slate-300 hidden sm:table-cell">
                      {formatMarketVolume(m)}
                    </td>
                    <td className="py-3.5 px-4 hidden lg:table-cell">
                      <div className="flex justify-center">
                        <Sparkline data={m.sparkline} positive={m.changePercent24h >= 0} />
                      </div>
                    </td>
                    <td className="py-3.5 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                      <Link
                        to={`/trade/${m.tickerId}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#00A8F3]/14 hover:bg-[#00A8F3] text-[#38C6FF] hover:text-slate-950 font-bold text-xs transition-colors"
                      >
                        Trade
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Honest Simulator Capability Cards */}
        <div className="grid md:grid-cols-3 gap-4 mt-8">
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Building2 className="w-5 h-5 text-[#00A8F3] mb-3" />
            <h3 className="font-display font-bold text-white text-base">Simulated Deposits &amp; Withdrawals</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Add virtual IDR or crypto funds and simulate withdrawals for practice. No real bank accounts, payment
              gateways, or blockchain transfers are connected.
            </p>
          </div>
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Zap className="w-5 h-5 text-[#0ECB81] mb-3" />
            <h3 className="font-display font-bold text-white text-base">Simulated Matching Engine + Public API</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Local price-time priority spot simulator with Limit, Market, and Stop-Limit execution, WebSocket updates,
              and public demo endpoints (<code className="text-slate-300">/api/summaries</code>,{' '}
              <code className="text-slate-300">/api/btc_idr/depth</code>).
            </p>
          </div>
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Sparkles className="w-5 h-5 text-amber-400 mb-3" />
            <h3 className="font-display font-bold text-white text-base">Simulated Rewards &amp; Price Alarms</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Simulated rewards with example APY rates — no real staking or yield. Also includes server-side price
              alarms for practice alerts.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
