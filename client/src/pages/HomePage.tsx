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
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatIdr } from '../lib/format';

export const HomePage: React.FC = () => {
  const { markets, user, loginDemo, pushToast, refreshWallet } = useExchange();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'hot' | 'gainers' | 'volume' | 'new'>('hot');
  const [quickAsset, setQuickAsset] = useState<string>('btc_idr');
  const [quickIdr, setQuickIdr] = useState<string>('1000000');
  const [buying, setBuying] = useState(false);

  const idrMarkets = useMemo(() => markets.filter((m) => m.quoteAsset === 'IDR'), [markets]);
  const selectedMarket = useMemo(
    () => idrMarkets.find((m) => m.tickerId === quickAsset) ?? idrMarkets[0],
    [idrMarkets, quickAsset]
  );

  const totalVol24hIdr = useMemo(
    () => idrMarkets.reduce((sum, m) => sum + m.volQuote, 0),
    [idrMarkets]
  );

  const boardList = useMemo(() => {
    const arr = [...idrMarkets];
    if (tab === 'gainers') return arr.sort((a, b) => b.changePercent24h - a.changePercent24h).slice(0, 10);
    if (tab === 'volume') return arr.sort((a, b) => b.volQuote - a.volQuote).slice(0, 10);
    if (tab === 'new') return arr.filter((m) => m.isNew || m.featured).slice(0, 10);
    return arr.filter((m) => m.featured).slice(0, 10);
  }, [idrMarkets, tab]);

  const topStrip = useMemo(() => idrMarkets.slice(0, 6), [idrMarkets]);

  const numIdr = Number(quickIdr) || 0;
  const estCrypto = selectedMarket && selectedMarket.sell > 0 ? (numIdr / selectedMarket.sell) * 0.9975 : 0;

  const handleQuickBuy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMarket) return;
    if (!user) {
      await loginDemo();
    }
    setBuying(true);
    try {
      const res = await apiRequest<{ order: { amount: number; price: number } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          pair: selectedMarket.tickerId,
          side: 'buy',
          type: 'market',
          quoteAmount: numIdr,
        }),
      });
      pushToast(
        'success',
        `Instant Buy Filled`,
        `Bought ${formatCrypto(res.order.amount, 6)} ${selectedMarket.baseAsset} @ ${formatIdr(res.order.price)}`
      );
      await refreshWallet();
      navigate(`/trade/${selectedMarket.tickerId}`);
    } catch (err) {
      pushToast('error', 'Instant Buy Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setBuying(false);
    }
  };

  return (
    <div className="min-h-screen grid-bg">
      {/* Live Market Pulse Bar */}
      <div className="border-b border-slate-800/70 bg-[#0A0F18]/90">
        <div className="max-w-[1440px] mx-auto px-4 py-2 flex items-center gap-6 overflow-x-auto no-scrollbar">
          <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#00A8F3] shrink-0 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-[#0ECB81] animate-pulse" /> LIVE IDR FEED
          </span>
          {topStrip.map((m) => (
            <Link
              key={m.tickerId}
              to={`/trade/${m.tickerId}`}
              className="flex items-center gap-2 shrink-0 text-xs hover:text-white transition-colors"
            >
              <span className="font-bold text-slate-300">{m.baseAsset}/IDR</span>
              <span className="num text-white">{formatIdr(m.last)}</span>
              <span
                className={`num text-[11px] font-semibold ${
                  m.changePercent24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                }`}
              >
                {m.changePercent24h >= 0 ? '+' : ''}
                {m.changePercent24h.toFixed(2)}%
              </span>
            </Link>
          ))}
        </div>
      </div>

      {/* Asymmetric Hero + Instant Rupiah Buy Widget */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-12 pb-14">
        <div className="grid lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#00A8F3]/12 border border-[#00A8F3]/30 text-[#38C6FF] text-xs font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              Indonesia Digital Asset Exchange · Direct Rupiah (IDR) Order Books
            </div>

            <h1 className="font-display text-4xl sm:text-5xl xl:text-[56px] font-bold tracking-tight text-white leading-[1.06]">
              Trade Bitcoin &amp; 50+ Crypto Assets Directly in{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#00A8F3] via-[#38C6FF] to-[#0ECB81]">
                Indonesian Rupiah.
              </span>
            </h1>

            <p className="text-slate-400 text-base sm:text-lg max-w-2xl leading-relaxed">
              Full-stack spot matching engine built for IDR liquidity. Instant BCA, Mandiri, BNI, BRI Virtual
              Accounts &amp; QRIS settlement, TradingView candlestick terminals, Stop-Limit execution, and native Earn
              staking — zero intermediaries.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/trade/btc_idr"
                className="px-6 py-3 rounded-xl bg-[#00A8F3] hover:bg-[#1BB5FA] text-slate-950 font-display font-bold text-sm flex items-center gap-2 shadow-[0_0_28px_rgba(0,168,243,0.32)] transition-all"
              >
                Launch Trade Pro <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/markets"
                className="px-5 py-3 rounded-xl bg-[#0C111A] hover:bg-[#121926] border border-slate-800 text-white font-semibold text-sm transition-colors"
              >
                Explore {markets.length} Markets
              </Link>
              {!user && (
                <button
                  onClick={() => loginDemo()}
                  className="px-5 py-3 rounded-xl bg-[#0ECB81]/14 hover:bg-[#0ECB81]/22 border border-[#0ECB81]/35 text-[#0ECB81] font-bold text-sm cursor-pointer transition-colors"
                >
                  Instant Demo (Rp 250 Jt)
                </button>
              )}
            </div>

            {/* Exchange Metrics Strip */}
            <div className="grid grid-cols-3 gap-4 pt-4 border-t border-slate-800/70 max-w-xl">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">24h IDR Volume</div>
                <div className="num text-lg sm:text-xl font-bold text-white mt-0.5">
                  {formatIdr(totalVol24hIdr, { compact: true })}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">Live Pairs</div>
                <div className="num text-lg sm:text-xl font-bold text-white mt-0.5">{markets.length} Pairs</div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">Maker / Taker</div>
                <div className="num text-lg sm:text-xl font-bold text-[#0ECB81] mt-0.5">0.15% / 0.25%</div>
              </div>
            </div>
          </div>

          {/* Right: Live Instant Rupiah Converter Card */}
          <div className="lg:col-span-5">
            <form
              onSubmit={handleQuickBuy}
              className="bg-[#0C111A]/95 backdrop-blur-md border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-[0_24px_80px_rgba(0,0,0,0.65)] relative overflow-hidden"
            >
              <div className="absolute top-0 inset-x-0 h-[2px] bg-gradient-to-r from-[#00A8F3] via-[#38C6FF] to-[#0ECB81]" />
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="font-display font-bold text-lg text-white flex items-center gap-2">
                    <Zap className="w-4 h-4 text-[#00A8F3]" /> Instant Buy Crypto
                  </h2>
                  <p className="text-xs text-slate-400">Real-time IDR order book execution</p>
                </div>
                <Link to="/lite" className="text-xs text-[#38C6FF] hover:underline font-semibold flex items-center gap-0.5">
                  Lite Mode <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="space-y-3">
                <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-3.5">
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                    <span>You Pay (IDR)</span>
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
                    <span>You Receive (Est.)</span>
                    {selectedMarket && (
                      <span className="num text-slate-400">
                        1 {selectedMarket.baseAsset} ≈ {formatIdr(selectedMarket.sell)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <div className="num text-xl font-bold text-[#0ECB81] truncate">
                      {formatCrypto(estCrypto, 6)}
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

                <button
                  type="submit"
                  disabled={buying || numIdr < 10000}
                  className="w-full py-3 rounded-xl bg-[#0ECB81] hover:bg-[#13DF8E] disabled:opacity-50 text-slate-950 font-display font-bold text-sm transition-all cursor-pointer"
                >
                  {buying
                    ? 'Executing on Order Book...'
                    : user
                    ? `Buy ${selectedMarket?.baseAsset ?? 'BTC'} Now`
                    : `Demo Login & Buy ${selectedMarket?.baseAsset ?? 'BTC'}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      {/* Live IDR Market Board */}
      <section className="max-w-[1440px] mx-auto px-4 sm:px-6 pb-16">
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-800/80">
            <div className="flex items-center gap-2">
              {([
                ['hot', 'Featured IDR', Flame],
                ['gainers', 'Top Gainers', TrendingUp],
                ['volume', 'Top Volume', Landmark],
                ['new', 'New Listings', Sparkles],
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
              View All {markets.length} Markets <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-800/60 bg-[#0A0F18]">
                  <th className="py-3 px-5 font-semibold">Asset</th>
                  <th className="py-3 px-4 font-semibold text-right">Last Price (IDR)</th>
                  <th className="py-3 px-4 font-semibold text-right">24h Change</th>
                  <th className="py-3 px-4 font-semibold text-right hidden md:table-cell">24h High / Low</th>
                  <th className="py-3 px-4 font-semibold text-right hidden sm:table-cell">24h Volume (IDR)</th>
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
                      {formatIdr(m.last)}
                    </td>
                    <td className="py-3.5 px-4 text-right">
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
                    </td>
                    <td className="py-3.5 px-4 text-right hidden md:table-cell">
                      <div className="num text-xs text-slate-300">{formatIdr(m.high24h, { withPrefix: false })}</div>
                      <div className="num text-[11px] text-slate-500">{formatIdr(m.low24h, { withPrefix: false })}</div>
                    </td>
                    <td className="py-3.5 px-4 text-right num text-xs text-slate-300 hidden sm:table-cell">
                      {formatIdr(m.volQuote, { compact: true })}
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

        {/* Indonesian Banking Rails & Capabilities */}
        <div className="grid md:grid-cols-3 gap-4 mt-8">
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Building2 className="w-5 h-5 text-[#00A8F3] mb-3" />
            <h3 className="font-display font-bold text-white text-base">Direct Indonesian IDR Rails</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Instant 24/7 Rupiah deposits via BCA, Mandiri, BNI, BRI, Permata Virtual Accounts, QRIS, GoPay, OVO, and
              DANA. Withdraw to any Indonesian bank account.
            </p>
          </div>
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Zap className="w-5 h-5 text-[#0ECB81] mb-3" />
            <h3 className="font-display font-bold text-white text-base">Real Matching Engine + Public API</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Price-time priority order books with Limit, Market, and Stop-Limit execution, live WebSocket order flow,
              and Indodax-compatible REST endpoints (<code className="text-slate-300">/api/summaries</code>,{' '}
              <code className="text-slate-300">/api/btc_idr/depth</code>).
            </p>
          </div>
          <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5">
            <Sparkles className="w-5 h-5 text-amber-400 mb-3" />
            <h3 className="font-display font-bold text-white text-base">Indoraxx Earn &amp; Price Alarms</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Put idle BTC, ETH, SOL, USDT, DOT, and ATOM to work for up to 13.2% APY, and set real-time server-side
              IDR price alarms that alert you live.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
