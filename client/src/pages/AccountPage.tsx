import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { SimulatedNotice } from '../components/DemoBanner';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';

export const AccountPage: React.FC = () => {
  const { user, loginDemo, refreshUser, pushToast } = useExchange();
  const [simulatingKyc, setSimulatingKyc] = useState(false);

  const handleSimulateVerification = async () => {
    setSimulatingKyc(true);
    try {
      await apiRequest('/api/auth/kyc', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refreshUser();
      pushToast('info', 'Demo Level 2 Set', 'Simulated verification flag updated (not a real identity check)');
    } catch (err) {
      pushToast('error', 'Simulated Verification Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setSimulatingKyc(false);
    }
  };

  if (!user) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-4">
        <KeyRound className="w-10 h-10 text-[#00A8F3] mx-auto" />
        <h1 className="font-display text-2xl font-bold text-white">Demo Account Settings</h1>
        <p className="text-sm text-slate-400">Sign in to view your demo profile and simulated status flags.</p>
        <div className="flex justify-center gap-3">
          <button
            onClick={() => loginDemo()}
            className="px-5 py-2.5 rounded-xl bg-[#0ECB81] text-slate-950 font-display font-bold text-sm cursor-pointer"
          >
            Shared Demo Account
          </button>
          <Link to="/auth" className="px-5 py-2.5 rounded-xl bg-[#121926] border border-slate-700 text-white text-sm font-semibold">
            Sign In
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Demo Account &amp; Public Endpoints</h1>
        <p className="text-xs sm:text-sm text-slate-400 mt-1">
          Simulated account status and read-only public demo API reference.
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        {/* Simulated Verification Card (A5) */}
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display font-bold text-white text-base flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#00A8F3]" /> Simulated Account Tier
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300">
              {user.kycLevel >= 2 ? 'Demo level 2 (not a real identity check)' : 'Demo level 1'}
            </span>
          </div>

          <SimulatedNotice message="Identity verification is simulated. Never enter a real NIK (e-KTP), legal name, or phone number." />

          <div className="grid grid-cols-2 gap-3 text-xs bg-[#070A0F] border border-slate-800 rounded-xl p-3.5">
            <div>
              <div className="text-slate-500">Username</div>
              <div className="font-bold text-white mt-0.5">{user.username}</div>
            </div>
            <div>
              <div className="text-slate-500">Email</div>
              <div className="font-semibold text-slate-200 mt-0.5 truncate">{user.email}</div>
            </div>
            <div>
              <div className="text-slate-500">Display Name</div>
              <div className="font-semibold text-slate-200 mt-0.5">{user.fullName}</div>
            </div>
            <div>
              <div className="text-slate-500">Account Type</div>
              <div className="text-amber-300 font-semibold mt-0.5">
                {user.email === 'demo@indoraxx.com' ? 'Public Shared Demo' : 'Local Demo User'}
              </div>
            </div>
          </div>

          {user.kycLevel < 2 ? (
            <button
              type="button"
              disabled={simulatingKyc}
              onClick={handleSimulateVerification}
              className="w-full py-2.5 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              {simulatingKyc ? 'Updating...' : 'Simulate verification (demo)'}
            </button>
          ) : (
            <div className="flex items-center gap-2 text-xs text-amber-200 bg-amber-500/10 border border-amber-400/25 rounded-xl p-3">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-amber-400" />
              Demo level 2 (not a real identity check). No personal identity documents are collected or verified.
            </div>
          )}
        </div>

        {/* Public Demo REST & WS Reference Card (A6) */}
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-3">
          <h2 className="font-display font-bold text-white text-base">Public Demo REST &amp; WebSocket Endpoints</h2>
          <p className="text-xs text-slate-400">
            Read-only market data endpoints exposed by this local demo server:
          </p>
          <div className="space-y-1.5 text-[11px] font-mono">
            {[
              ['GET', '/api/health', 'Demo server status & mode'],
              ['GET', '/api/feed/status', 'Reference feed / fallback state'],
              ['GET', '/api/pairs', 'Configured demo pairs & rules'],
              ['GET', '/api/summaries', '24h reference/simulated tickers'],
              ['GET', '/api/btc_idr/ticker', 'Single pair ticker'],
              ['GET', '/api/btc_idr/depth', 'Simulated / reference order book'],
              ['GET', '/api/btc_idr/candles?interval=15m', 'OHLCV candlesticks'],
              ['WS', '/ws', 'Ticker, depth & demo order updates'],
            ].map(([method, endpoint, desc]) => (
              <div
                key={endpoint}
                className="flex items-center justify-between gap-2 bg-[#070A0F] border border-slate-800/80 rounded-lg px-2.5 py-1.5"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[#0ECB81] font-bold shrink-0">{method}</span>
                  <span className="text-slate-200 truncate">{endpoint}</span>
                </div>
                <span className="text-slate-500 text-[10px] hidden sm:inline shrink-0">{desc}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* API Keys — Disabled honestly (A6) */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-3">
        <h2 className="font-display font-bold text-white text-base flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-slate-400" /> API Keys
        </h2>
        <SimulatedNotice message="API keys are not implemented in this demo. Authenticated trading endpoints use browser session cookies/Bearer tokens only." />
      </div>
    </div>
  );
};
