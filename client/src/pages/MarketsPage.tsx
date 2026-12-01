import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpDown, Search, Star } from 'lucide-react';
import { CoinBadge, Sparkline } from '../components/CoinBadge';
import { useExchange } from '../context/ExchangeContext';
import { formatIdr, formatQuotePrice } from '../lib/format';
import { formatMarketVolume, formatUnavailableAwareChangePct, isPairUnavailable } from '../lib/uiLogic';

type SortKey = 'volQuote' | 'last' | 'changePercent24h' | 'baseAsset';

const CATEGORIES = ['All', 'Favorites', 'Layer 1', 'DeFi', 'AI & Infra', 'Meme', 'Gaming', 'Stablecoin', 'Exchange'] as const;

export const MarketsPage: React.FC = () => {
  const { markets, favorites, toggleFavorite } = useExchange();
  const navigate = useNavigate();

  const [quoteFilter, setQuoteFilter] = useState<'ALL' | 'IDR' | 'USDT'>('IDR');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('volQuote');
  const [sortAsc, setSortAsc] = useState(false);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v);
    else {
      setSortKey(key);
      setSortAsc(key === 'baseAsset');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return markets
      .filter((m) => {
        if (quoteFilter !== 'ALL' && m.quoteAsset !== quoteFilter) return false;
        if (category === 'Favorites' && !favorites.has(m.tickerId)) return false;
        if (category !== 'All' && category !== 'Favorites' && m.category !== category) return false;
        if (
          q &&
          !m.baseAsset.toLowerCase().includes(q) &&
          !m.name.toLowerCase().includes(q) &&
          !m.symbol.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dir = sortAsc ? 1 : -1;
        if (sortKey === 'baseAsset') return a.baseAsset.localeCompare(b.baseAsset) * dir;
        return (a[sortKey] - b[sortKey]) * dir;
      });
  }, [markets, quoteFilter, category, search, sortKey, sortAsc, favorites]);

  const pricedIdrMarkets = useMemo(
    () =>
      markets.filter(
        (m) =>
          m.quoteAsset === 'IDR' &&
          !isPairUnavailable(m) &&
          m.dataSource !== 'stale' &&
          m.dataSource !== 'fx_derived'
      ),
    [markets]
  );

  const topGainer = useMemo(
    () => [...pricedIdrMarkets].sort((a, b) => b.changePercent24h - a.changePercent24h)[0],
    [pricedIdrMarkets]
  );
  const topVolume = useMemo(
    () => [...pricedIdrMarkets].sort((a, b) => b.volQuote - a.volQuote)[0],
    [pricedIdrMarkets]
  );
  const topLoser = useMemo(
    () => [...pricedIdrMarkets].sort((a, b) => a.changePercent24h - b.changePercent24h)[0],
    [pricedIdrMarkets]
  );

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Demo Markets Explorer</h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Reference USD(T) prices from Binance Vision converted to IDR with Frankfurter ECB FX (polled every 3 seconds
            when live) or locally simulated fallback data. Not a real Indonesian market.
          </p>
        </div>

        {/* Quote Filter */}
        <div className="flex items-center gap-1 bg-[#0C111A] p-1 rounded-xl border border-slate-800">
          {(['IDR', 'USDT', 'ALL'] as const).map((q) => (
            <button
              key={q}
              onClick={() => setQuoteFilter(q)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                quoteFilter === q ? 'bg-[#00A8F3] text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              {q === 'ALL' ? 'All Pairs' : `${q} Markets`}
            </button>
          ))}
        </div>
      </div>

      {/* Market Highlight Cards */}
      <div className="grid sm:grid-cols-3 gap-3">
        {[
          { label: 'Top Gainer (24h)', item: topGainer },
          { label: 'Highest IDR Volume', item: topVolume },
          { label: 'Biggest Pullback (24h)', item: topLoser },
        ].map(({ label, item }) =>
          item ? (
            <Link
              key={label}
              to={`/trade/${item.tickerId}`}
              className="bg-[#0C111A] border border-slate-800/80 hover:border-[#00A8F3]/40 rounded-xl p-4 flex items-center justify-between transition-colors"
            >
              <div className="flex items-center gap-3">
                <CoinBadge symbol={item.baseAsset} color={item.accentColor} />
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">{label}</div>
                  <div className="font-display font-bold text-white text-sm">
                    {item.baseAsset}/{item.quoteAsset}{' '}
                    <span className="num text-xs text-slate-300 font-normal">
                      {isPairUnavailable(item) ? '—' : formatIdr(item.last)}
                    </span>
                  </div>
                </div>
              </div>
              {(() => {
                const pctLabel = formatUnavailableAwareChangePct(item);
                const isDash = pctLabel === '—';
                return (
                  <span
                    className={`num text-xs font-bold px-2 py-1 rounded-md ${
                      isDash
                        ? 'bg-slate-800/70 text-slate-400'
                        : item.changePercent24h >= 0
                        ? 'bg-[#0ECB81]/14 text-[#0ECB81]'
                        : 'bg-[#F6465D]/14 text-[#F6465D]'
                    }`}
                  >
                    {pctLabel}
                  </span>
                );
              })()}
            </Link>
          ) : null
        )}
      </div>

      {/* Category Pills + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                category === cat
                  ? 'bg-[#121926] text-white border border-slate-700'
                  : 'text-slate-400 hover:text-white border border-transparent hover:bg-white/[0.03]'
              }`}
            >
              {cat === 'Favorites' ? '★ Favorites' : cat}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search BTC, ETH, SOL, PEPE..."
            className="w-full bg-[#0C111A] border border-slate-800 focus:border-[#00A8F3] rounded-xl pl-9 pr-3 py-2 text-xs text-white outline-none"
          />
        </div>
      </div>

      {/* Main Markets Table */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-slate-500 bg-[#0A0F18] border-b border-slate-800/70">
                <th className="py-3 pl-4 pr-2 w-10" />
                <th className="py-3 px-3">
                  <button
                    onClick={() => handleSort('baseAsset')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer uppercase font-semibold"
                  >
                    Pair <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-right">
                  <button
                    onClick={() => handleSort('last')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer uppercase font-semibold"
                  >
                    Last Price <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-right">
                  <button
                    onClick={() => handleSort('changePercent24h')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer uppercase font-semibold"
                  >
                    24h Change <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-right hidden md:table-cell">24h High / Low</th>
                <th className="py-3 px-4 text-right hidden sm:table-cell">
                  <button
                    onClick={() => handleSort('volQuote')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer uppercase font-semibold"
                  >
                    24h Volume <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-center hidden lg:table-cell">24h Chart</th>
                <th className="py-3 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 text-xs">
              {filtered.map((m) => {
                const isFav = favorites.has(m.tickerId);
                return (
                  <tr
                    key={m.tickerId}
                    onClick={() => navigate(`/trade/${m.tickerId}`)}
                    className="hover:bg-white/[0.025] transition-colors cursor-pointer"
                  >
                    <td
                      className="py-3 pl-4 pr-2"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFavorite(m.tickerId);
                      }}
                    >
                      <button className="cursor-pointer p-1">
                        <Star
                          className={`w-3.5 h-3.5 ${
                            isFav ? 'fill-amber-400 text-amber-400' : 'text-slate-600 hover:text-slate-300'
                          }`}
                        />
                      </button>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2.5">
                        <CoinBadge symbol={m.baseAsset} color={m.accentColor} size="sm" />
                        <div>
                          <div className="font-display font-bold text-sm text-white flex items-center gap-1.5">
                            {m.baseAsset}
                            <span className="text-[11px] font-normal text-slate-500">/{m.quoteAsset}</span>
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-semibold">
                              {m.category}
                            </span>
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
                          </div>
                          <div className="text-[11px] text-slate-500">{m.name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right num font-semibold text-sm text-white">
                      {m.dataSource === 'unavailable' || m.last <= 0
                        ? '—'
                        : formatQuotePrice(m.last, m.quoteAsset, m.quoteAsset === 'IDR')}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {m.dataSource === 'fx_derived' || m.dataSource === 'stale' || m.dataSource === 'unavailable' ? (
                        <span className="inline-block num text-slate-500 font-semibold">—</span>
                      ) : (
                        <span
                          className={`inline-block num font-bold px-2 py-0.5 rounded-md ${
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
                    <td className="py-3 px-4 text-right hidden md:table-cell">
                      {m.dataSource === 'unavailable' || m.last <= 0 ? (
                        <span className="num text-slate-500">—</span>
                      ) : (
                        <>
                          <div className="num text-slate-300">{formatQuotePrice(m.high24h, m.quoteAsset)}</div>
                          <div className="num text-[11px] text-slate-500">{formatQuotePrice(m.low24h, m.quoteAsset)}</div>
                        </>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right num text-slate-300 hidden sm:table-cell">
                      {formatMarketVolume(m)}
                    </td>
                    <td className="py-3 px-4 hidden lg:table-cell">
                      <div className="flex justify-center">
                        <Sparkline data={m.sparkline} positive={m.changePercent24h >= 0} />
                      </div>
                    </td>
                    <td className="py-3 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                      <Link
                        to={`/trade/${m.tickerId}`}
                        className="inline-flex px-3 py-1.5 rounded-lg bg-[#00A8F3]/14 hover:bg-[#00A8F3] text-[#38C6FF] hover:text-slate-950 font-bold transition-colors"
                      >
                        Trade
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500">
                    No matching trading pairs found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
