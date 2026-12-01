import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Copy, KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { ApiKeyItem } from '../types';

export const AccountPage: React.FC = () => {
  const { user, loginDemo, refreshUser, pushToast } = useExchange();

  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [createdSecret, setCreatedSecret] = useState<{ apiKey: string; secret: string } | null>(null);

  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [nik, setNik] = useState('');

  const loadKeys = useCallback(async () => {
    if (!user) return;
    const res = await apiRequest<{ keys: ApiKeyItem[] }>('/api/keys').catch(() => null);
    if (res) setKeys(res.keys);
  }, [user]);

  useEffect(() => {
    setFullName(user?.fullName ?? '');
    setPhone(user?.phone ?? '');
    loadKeys();
  }, [user, loadKeys]);

  const handleKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/auth/kyc', {
        method: 'POST',
        body: JSON.stringify({ fullName, phone, nik }),
      });
      await refreshUser();
      pushToast('success', 'KYC Level 2 Verified', 'Unlimited IDR deposits and withdrawals unlocked');
      setNik('');
    } catch (err) {
      pushToast('error', 'KYC Error', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ key: ApiKeyItem }>('/api/keys', {
        method: 'POST',
        body: JSON.stringify({ label: newKeyLabel, permissions: ['view', 'trade'] }),
      });
      setCreatedSecret({ apiKey: res.key.apiKey, secret: res.key.secret ?? '' });
      setNewKeyLabel('');
      loadKeys();
      pushToast('success', 'Trade API Key Created');
    } catch (err) {
      pushToast('error', 'Create Key Failed', err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleDeleteKey = async (id: string) => {
    await apiRequest(`/api/keys/${id}`, { method: 'DELETE' }).catch(() => {});
    loadKeys();
    pushToast('info', 'API Key Revoked');
  };

  if (!user) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-4">
        <KeyRound className="w-10 h-10 text-[#00A8F3] mx-auto" />
        <h1 className="font-display text-2xl font-bold text-white">Account, KYC &amp; Trade API</h1>
        <p className="text-sm text-slate-400">Sign in to manage verification and programmatic Trade API keys.</p>
        <div className="flex justify-center gap-3">
          <button
            onClick={() => loginDemo()}
            className="px-5 py-2.5 rounded-xl bg-[#0ECB81] text-slate-950 font-display font-bold text-sm cursor-pointer"
          >
            Demo Login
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
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">Account &amp; Trade API</h1>
        <p className="text-xs sm:text-sm text-slate-400 mt-1">
          Identity verification (e-KTP / NIK), security level, and Indodax-compatible REST API access.
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        {/* Profile & KYC Card */}
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display font-bold text-white text-base flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#00A8F3]" /> Identity &amp; KYC Status
            </h2>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                user.kycLevel >= 2 ? 'bg-[#0ECB81]/15 text-[#0ECB81]' : 'bg-amber-400/15 text-amber-400'
              }`}
            >
              {user.kycLevel >= 2 ? 'KYC Level 2 Verified' : 'KYC Level 1 Basic'}
            </span>
          </div>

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
              <div className="text-slate-500">Full Name</div>
              <div className="font-semibold text-slate-200 mt-0.5">{user.fullName}</div>
            </div>
            <div>
              <div className="text-slate-500">Phone</div>
              <div className="num text-slate-200 mt-0.5">{user.phone || 'Not set'}</div>
            </div>
          </div>

          {user.kycLevel < 2 ? (
            <form onSubmit={handleKyc} className="space-y-3 pt-1">
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Legal Full Name (as on KTP)"
                className="w-full bg-[#070A0F] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#00A8F3]"
              />
              <input
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+62 812..."
                className="w-full bg-[#070A0F] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#00A8F3]"
              />
              <input
                type="text"
                required
                value={nik}
                onChange={(e) => setNik(e.target.value)}
                placeholder="16-digit Indonesian NIK (e-KTP)"
                className="w-full num bg-[#070A0F] border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#00A8F3]"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer"
              >
                Verify e-KTP &amp; Upgrade to KYC2
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#0ECB81] bg-[#0ECB81]/10 border border-[#0ECB81]/25 rounded-xl p-3">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              Full access enabled: Unlimited IDR Virtual Account deposits, bank withdrawals, and Spot/Earn APIs.
            </div>
          )}
        </div>

        {/* Public API Reference Card */}
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-3">
          <h2 className="font-display font-bold text-white text-base">Indodax-Compatible REST &amp; WS API</h2>
          <p className="text-xs text-slate-400">
            Connect trading bots, portfolio trackers, or market-makers directly to your local INDORAXX instance:
          </p>
          <div className="space-y-1.5 text-[11px] font-mono">
            {[
              ['GET', '/api/pairs', 'All 59 pairs & precision rules'],
              ['GET', '/api/summaries', '24h tickers & IDR volumes'],
              ['GET', '/api/btc_idr/ticker', 'Live pair ticker'],
              ['GET', '/api/btc_idr/depth', 'Live order book bids & asks'],
              ['GET', '/api/btc_idr/candles?interval=15m', 'OHLCV candlesticks'],
              ['WS', '/ws', 'Real-time ticker, depth & fills'],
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

      {/* API Keys Management */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display font-bold text-white text-base flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#00A8F3]" /> Trade API Keys
          </h2>
          <form onSubmit={handleCreateKey} className="flex items-center gap-2">
            <input
              type="text"
              required
              value={newKeyLabel}
              onChange={(e) => setNewKeyLabel(e.target.value)}
              placeholder="Bot label (e.g. GridBot-IDR)"
              className="bg-[#070A0F] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-[#00A8F3]"
            />
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded-lg bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer"
            >
              Generate Key
            </button>
          </form>
        </div>

        {createdSecret && (
          <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 space-y-2 text-xs">
            <div className="font-bold text-amber-300">Save this API Secret now — it will not be shown again:</div>
            <div className="flex items-center justify-between gap-2 bg-[#070A0F] rounded-lg px-3 py-2 font-mono text-slate-200">
              <span className="truncate">Key: {createdSecret.apiKey}</span>
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(createdSecret.apiKey);
                  pushToast('info', 'API Key copied');
                }}
                className="text-[#38C6FF] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 bg-[#070A0F] rounded-lg px-3 py-2 font-mono text-emerald-300">
              <span className="truncate">Secret: {createdSecret.secret}</span>
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(createdSecret.secret);
                  pushToast('info', 'API Secret copied');
                }}
                className="text-[#38C6FF] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                <th className="py-2 px-3">Label</th>
                <th className="py-2 px-3">API Key</th>
                <th className="py-2 px-3">Permissions</th>
                <th className="py-2 px-3">Created</th>
                <th className="py-2 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50">
              {keys.map((k) => (
                <tr key={k.id}>
                  <td className="py-2.5 px-3 font-bold text-white">{k.label}</td>
                  <td className="py-2.5 px-3 font-mono text-slate-300">{k.apiKey}</td>
                  <td className="py-2.5 px-3">
                    <div className="flex gap-1">
                      {k.permissions.map((p) => (
                        <span key={p} className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase text-[10px]">
                          {p}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 num text-slate-400">{formatDateTime(k.createdAt)}</td>
                  <td className="py-2.5 px-3 text-right">
                    <button
                      onClick={() => handleDeleteKey(k.id)}
                      className="text-slate-500 hover:text-[#F6465D] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                </tr>
              ))}
              {keys.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    No API keys generated yet.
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
