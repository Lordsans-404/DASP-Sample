import React from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  KeyRound,
  LogOut,
  Sparkles,
  Wallet,
  Zap,
  ChevronRight,
} from 'lucide-react';
import { useExchange } from '../context/ExchangeContext';
import { formatIdr } from '../lib/format';
import { getUiFeedState } from '../lib/uiLogic';
import { StickyDemoStrip } from './DemoBanner';

export const Navbar: React.FC = () => {
  const { user, wallet, wsConnected, feedStatus, marketMap, loginDemo, logout } = useExchange();
  const navigate = useNavigate();
  const btc = marketMap.get('btc_idr');
  const feedState = getUiFeedState(feedStatus);

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `px-3 py-1.5 rounded-lg text-[13px] font-semibold transition-colors flex items-center gap-1.5 ${
      isActive
        ? 'bg-[#00A8F3]/14 text-[#38C6FF] border border-[#00A8F3]/30'
        : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent'
    }`;

  return (
    <header data-testid="sticky-header" className="sticky top-0 z-40 bg-[#070A0F]/95 backdrop-blur-md border-b border-slate-800/80">
      <StickyDemoStrip />
      <div className="max-w-[1680px] mx-auto h-11 sm:h-14 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3">
        {/* Brand + Primary Nav */}
        <div className="flex items-center gap-5 min-w-0">
          <Link to="/" className="flex items-center gap-2.5 shrink-0 group">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#00A8F3] to-[#0057B8] flex items-center justify-center shadow-[0_0_20px_rgba(0,168,243,0.3)] group-hover:scale-105 transition-transform">
              <svg viewBox="0 0 24 24" className="w-5 h-5 text-white" fill="none">
                <path d="M4 17L9.5 7L14 14L20 6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="20" cy="6" r="2" fill="#0ECB81" />
              </svg>
            </div>
            <div className="leading-none">
              <div className="font-display font-bold text-[15px] tracking-wider text-white flex items-center gap-1.5">
                <span>
                  INDO<span className="text-[#00A8F3]">RAXX</span>
                </span>
                <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-300 font-bold tracking-wider">
                  DEMO
                </span>
              </div>
              <div className="text-[9px] uppercase tracking-[0.14em] text-slate-500 font-semibold">
                Demo Trading Simulator
              </div>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-1">
            <NavLink to="/markets" className={navClass}>
              <BarChart3 className="w-3.5 h-3.5" /> Markets
            </NavLink>
            <NavLink to="/trade/btc_idr" className={navClass}>
              <Activity className="w-3.5 h-3.5" /> Trade Pro
            </NavLink>
            <NavLink to="/lite" className={navClass}>
              <Zap className="w-3.5 h-3.5" /> Lite Buy/Sell
            </NavLink>
            <NavLink to="/wallet" className={navClass}>
              <Wallet className="w-3.5 h-3.5" /> Wallet
            </NavLink>
            <NavLink to="/earn" className={navClass}>
              <Sparkles className="w-3.5 h-3.5" /> Earn
            </NavLink>
            <NavLink to="/account" className={navClass}>
              <KeyRound className="w-3.5 h-3.5" /> Account
            </NavLink>
          </nav>
        </div>

        {/* Right: Feed Status + BTC Ticker + User / Auth */}
        <div className="flex items-center gap-2.5">
          {feedStatus && (
            <div
              data-testid="navbar-feed-badge"
              title={`Crypto: ${feedStatus.cryptoSource} (${feedStatus.syncedSymbols}/${feedStatus.totalMappedSymbols}) · FX: ${feedStatus.fxSource} (USD/IDR ${feedStatus.usdIdrRate})`}
              className={`hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10px] font-semibold ${
                feedState === 'live'
                  ? 'bg-[#00A8F3]/10 border-[#00A8F3]/30 text-[#38C6FF]'
                  : feedState === 'stale'
                  ? 'bg-rose-500/12 border-rose-400/35 text-rose-300'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  feedState === 'live' ? 'bg-[#00A8F3]' : feedState === 'stale' ? 'bg-rose-400' : 'bg-amber-400'
                }`}
              />
              <span>
                {feedState === 'live'
                  ? 'REF: BINANCE × FX'
                  : feedState === 'stale'
                  ? 'FEED STALE / OFFLINE'
                  : 'SIMULATED DATA'}
              </span>
              {feedState === 'live' && (
                <span className="num text-slate-300">
                  1$ = Rp {feedStatus.usdIdrRate.toLocaleString('id-ID')}
                </span>
              )}
            </div>
          )}

          {btc && (
            <Link
              to="/trade/btc_idr"
              className="hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0C111A] border border-slate-800/80 hover:border-slate-700 transition-colors"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${wsConnected ? 'bg-[#0ECB81]' : 'bg-amber-500'}`}
                title={wsConnected ? 'WebSocket Connected' : 'Reconnecting'}
              />
              <span className="text-[11px] font-semibold text-slate-400">BTC/IDR</span>
              <span className="num text-[12px] font-semibold text-white">
                {btc.dataSource === 'unavailable' || btc.last <= 0 ? '—' : formatIdr(btc.last)}
              </span>
              {btc.dataSource !== 'unavailable' && btc.last > 0 && (
                <span
                  className={`num text-[11px] font-semibold ${
                    btc.changePercent24h >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {btc.changePercent24h >= 0 ? '+' : ''}
                  {btc.changePercent24h.toFixed(2)}%
                </span>
              )}
            </Link>
          )}

          {user ? (
            <div className="flex items-center gap-2">
              <Link
                to="/wallet"
                className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0C111A] border border-slate-800 hover:border-[#00A8F3]/50 transition-colors"
              >
                <span className="text-[11px] text-slate-400">Virtual IDR</span>
                <span className="num text-[12px] font-bold text-white">
                  {formatIdr(wallet?.summary.availableIdr ?? 0, { withPrefix: false })}
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#00A8F3]/15 text-[#38C6FF] font-bold">
                  + Virtual
                </span>
              </Link>

              <Link
                to="/account"
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#121926] border border-slate-800 hover:border-slate-700 text-xs font-semibold text-slate-200"
              >
                <span className="w-5 h-5 rounded-md bg-[#00A8F3]/20 text-[#38C6FF] flex items-center justify-center font-display font-bold text-[11px]">
                  {user.username[0]?.toUpperCase()}
                </span>
                <span className="hidden sm:inline max-w-[96px] truncate">{user.username}</span>
                {user.kycLevel >= 2 && (
                  <span
                    title="Demo level 2 (not a real identity check)"
                    className="hidden lg:inline text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-bold"
                  >
                    DEMO L2
                  </span>
                )}
              </Link>

              <button
                onClick={async () => {
                  await logout();
                  navigate('/');
                }}
                title="Sign out"
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/70 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                onClick={() => loginDemo()}
                className="px-3 py-1.5 rounded-lg bg-[#0ECB81]/15 hover:bg-[#0ECB81]/25 border border-[#0ECB81]/35 text-[#0ECB81] text-xs font-bold transition-colors cursor-pointer"
              >
                Shared Demo
              </button>
              <Link
                to="/auth"
                className="px-3.5 py-1.5 rounded-lg bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 text-xs font-bold flex items-center gap-1 transition-colors"
              >
                Sign In <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Mobile quick nav */}
      <div className="md:hidden flex items-center gap-1 px-2 py-1 bg-[#0C111A] border-t border-slate-800/70 overflow-x-auto">
        <NavLink to="/markets" className={navClass}>Markets</NavLink>
        <NavLink to="/trade/btc_idr" className={navClass}>Trade</NavLink>
        <NavLink to="/lite" className={navClass}>Lite</NavLink>
        <NavLink to="/wallet" className={navClass}>Wallet</NavLink>
        <NavLink to="/earn" className={navClass}>Earn</NavLink>
        <NavLink to="/account" className={navClass}>Account</NavLink>
      </div>
    </header>
  );
};
