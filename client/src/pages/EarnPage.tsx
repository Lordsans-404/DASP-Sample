import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Sparkles, Unlock, X } from 'lucide-react';
import { CoinBadge } from '../components/CoinBadge';
import { SimulatedNotice } from '../components/DemoBanner';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatDateTime, formatIdr } from '../lib/format';
import { EarnProduct, StakingPosition } from '../types';

export const EarnPage: React.FC = () => {
  const { user, wallet, loginDemo, pushToast, refreshWallet } = useExchange();
  const [products, setProducts] = useState<EarnProduct[]>([]);
  const [positions, setPositions] = useState<StakingPosition[]>([]);
  const [selected, setSelected] = useState<EarnProduct | null>(null);
  const [stakeAmt, setStakeAmt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    const pRes = await apiRequest<{ products: EarnProduct[] }>('/api/earn/products').catch(() => null);
    if (pRes) setProducts(pRes.products);
    if (user) {
      const posRes = await apiRequest<{ positions: StakingPosition[] }>('/api/earn/positions').catch(() => null);
      if (posRes) setPositions(posRes.positions);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleStake = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setSubmitting(true);
    try {
      await apiRequest('/api/earn/stake', {
        method: 'POST',
        body: JSON.stringify({ productId: selected.id, amount: Number(stakeAmt) }),
      });
      pushToast(
        'success',
        'Simulated Earn Position Created',
        `Locked ${stakeAmt} virtual ${selected.asset} at ${selected.apy}% example rate (no real yield)`
      );
      setSelected(null);
      setStakeAmt('');
      await Promise.all([loadData(), refreshWallet()]);
    } catch (err) {
      pushToast('error', 'Simulated Stake Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRedeem = async (id: string) => {
    try {
      const res = await apiRequest<{ redeemed: { asset: string; totalReturn: number } }>(`/api/earn/redeem/${id}`, {
        method: 'POST',
      });
      pushToast(
        'success',
        'Simulated Position Redeemed',
        `Returned ${formatCrypto(res.redeemed.totalReturn, 6)} virtual ${res.redeemed.asset} to demo wallet`
      );
      await Promise.all([loadData(), refreshWallet()]);
    } catch (err) {
      pushToast('error', 'Redeem Blocked', err instanceof Error ? err.message : 'Failed');
    }
  };

  const activePositions = positions.filter((p) => p.status === 'active');
  const unavailableActivePositions = activePositions.filter((p) => p.priceUnavailable || p.valueIdr === null);
  const totalStakedIdr = activePositions.reduce((s, p) => s + (p.valueIdr ?? 0), 0);
  const now = Date.now();

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      <SimulatedNotice message="Simulated rewards, not real yield. APY percentages below are hardcoded example rates and no on-chain staking or lending occurs." />

      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-400 uppercase tracking-wider mb-1">
            <Sparkles className="w-3.5 h-3.5" /> Indoraxx Simulated Earn
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Simulated Rewards (Not Real Yield)
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Practice flexible and locked earn terms with hardcoded example APY rates on virtual demo balances.
          </p>
        </div>
        <div className="bg-[#070A0F] border border-slate-800 rounded-xl px-5 py-3.5 text-right">
          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">Virtual Active Staked</div>
          <div className="num text-xl font-bold text-[#0ECB81] mt-0.5">
            {activePositions.length > 0 && unavailableActivePositions.length === activePositions.length
              ? '—'
              : formatIdr(totalStakedIdr)}
          </div>
          <div className="text-[11px] text-slate-400">
            {activePositions.length} simulated positions
            {unavailableActivePositions.length > 0 ? ' (some prices unavailable)' : ''}
          </div>
        </div>
      </div>

      {/* Simulated Pools Grid */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {products.map((p) => {
          const avail = wallet?.assets.find((a) => a.asset === p.asset)?.available ?? 0;
          return (
            <div
              key={p.id}
              className="bg-[#0C111A] border border-slate-800/80 hover:border-[#00A8F3]/45 rounded-2xl p-5 flex flex-col justify-between gap-4 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <CoinBadge symbol={p.asset} color={p.accentColor} />
                  <div>
                    <div className="font-display font-bold text-white text-sm">{p.asset}</div>
                    <div className="text-[11px] text-slate-400">{p.name}</div>
                  </div>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded-md bg-amber-500/14 text-amber-300 font-bold shrink-0">
                  Example Rate
                </span>
              </div>

              <div className="flex items-end justify-between py-2 border-y border-slate-800/60">
                <div>
                  <div className="text-[10px] uppercase text-slate-500">Example APY</div>
                  <div className="num text-2xl font-bold text-[#0ECB81]">{p.apy.toFixed(1)}%</div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase text-slate-500">Term</div>
                  <div className="text-xs font-bold text-slate-200 flex items-center gap-1 justify-end mt-0.5">
                    {p.lockDays === 0 ? (
                      <>
                        <Unlock className="w-3 h-3 text-[#0ECB81]" /> Flexible
                      </>
                    ) : (
                      <>
                        <Lock className="w-3 h-3 text-amber-400" /> {p.lockDays} Days Lock
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Min Virtual Stake</span>
                  <span className="num text-slate-200">
                    {p.minStake} {p.asset}
                  </span>
                </div>
                {user && (
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Virtual Balance</span>
                    <span className="num text-slate-200">
                      {formatCrypto(avail, 5)} {p.asset}
                    </span>
                  </div>
                )}
                <button
                  onClick={() => {
                    if (!user) {
                      loginDemo();
                      return;
                    }
                    setSelected(p);
                    setStakeAmt(String(p.minStake));
                  }}
                  className="w-full py-2 rounded-xl bg-[#00A8F3]/14 hover:bg-[#00A8F3] text-[#38C6FF] hover:text-slate-950 font-display font-bold text-xs transition-colors cursor-pointer"
                >
                  {user ? `Simulate Stake ${p.asset}` : 'Shared Demo Login to Practice'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* My Simulated Positions */}
      {user && (
        <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80">
            <h2 className="font-display font-bold text-white text-base">Your Simulated Earn Positions</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-slate-500 bg-[#0A0F18] border-b border-slate-800/60">
                  <th className="py-2.5 px-5">Asset</th>
                  <th className="py-2.5 px-3 text-right">Virtual Principal</th>
                  <th className="py-2.5 px-3 text-right">Example APY</th>
                  <th className="py-2.5 px-3 text-right">Simulated Reward</th>
                  <th className="py-2.5 px-3 text-right">Virtual IDR Value</th>
                  <th className="py-2.5 px-3">Unlock Date</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/40">
                {positions.map((pos) => {
                  const isLocked = pos.status === 'active' && pos.lockDays > 0 && now < pos.unlocksAt;
                  return (
                    <tr key={pos.id}>
                      <td className="py-3 px-5 font-bold text-white">{pos.asset}</td>
                      <td className="py-3 px-3 text-right num text-slate-200">{formatCrypto(pos.amount, 6)}</td>
                      <td className="py-3 px-3 text-right num text-[#0ECB81] font-bold">{pos.apy.toFixed(1)}%</td>
                      <td className="py-3 px-3 text-right num text-[#38C6FF]">+{pos.accruedReward.toFixed(8)}</td>
                      <td className="py-3 px-3 text-right num font-semibold text-white">
                        {pos.priceUnavailable || pos.valueIdr === null ? (
                          <span className="text-slate-500 font-normal">Unavailable</span>
                        ) : (
                          formatIdr(pos.valueIdr)
                        )}
                      </td>
                      <td className="py-3 px-3 num text-slate-400">
                        {pos.lockDays === 0 ? 'Flexible' : formatDateTime(pos.unlocksAt)}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            pos.status === 'active'
                              ? isLocked
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-[#0ECB81]/15 text-[#0ECB81]'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {pos.status === 'active' && isLocked ? 'Locked' : pos.status}
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right">
                        {pos.status === 'active' && (
                          <button
                            disabled={isLocked}
                            title={isLocked ? `Locked until ${formatDateTime(pos.unlocksAt)}` : 'Redeem virtual balance'}
                            onClick={() => handleRedeem(pos.id)}
                            className={`px-3 py-1 rounded-lg font-bold transition-colors ${
                              isLocked
                                ? 'bg-slate-800/70 text-slate-500 cursor-not-allowed'
                                : 'bg-[#121926] hover:bg-[#00A8F3] text-slate-200 hover:text-slate-950 cursor-pointer'
                            }`}
                          >
                            {isLocked ? `Locked (${pos.lockDays}d)` : 'Redeem'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {positions.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No simulated earn positions yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Simulated Stake Modal */}
      {selected && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleStake}
            className="bg-[#0C111A] border border-slate-700 rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CoinBadge symbol={selected.asset} color={selected.accentColor} size="sm" />
                <div>
                  <h3 className="font-display font-bold text-white text-base">Simulate Stake {selected.asset}</h3>
                  <div className="text-[11px] text-[#0ECB81] font-bold">
                    {selected.apy}% Example APY · {selected.lockDays === 0 ? 'Flexible' : `${selected.lockDays}-day lock`}
                  </div>
                </div>
              </div>
              <button type="button" onClick={() => setSelected(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <SimulatedNotice message="Simulated rewards only — no real staking or yield. Locked terms enforce their unlock date." />

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Virtual Stake Amount ({selected.asset})</span>
                <button
                  type="button"
                  onClick={() => {
                    const av = wallet?.assets.find((a) => a.asset === selected.asset)?.available ?? 0;
                    setStakeAmt(String(av));
                  }}
                  className="text-[#00A8F3] hover:underline cursor-pointer"
                >
                  Max: {formatCrypto(wallet?.assets.find((a) => a.asset === selected.asset)?.available ?? 0, 6)}
                </button>
              </div>
              <input
                type="number"
                step="any"
                required
                min={selected.minStake}
                value={stakeAmt}
                onChange={(e) => setStakeAmt(e.target.value)}
                className="w-full num text-base font-bold bg-[#070A0F] border border-slate-700 focus:border-[#00A8F3] rounded-xl px-3 py-2.5 text-white outline-none"
              />
              <div className="text-[11px] text-slate-500 mt-1">
                Simulated annual reward: +{formatCrypto((Number(stakeAmt) || 0) * (selected.apy / 100), 6)}{' '}
                {selected.asset}
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-[#0ECB81] hover:bg-[#12DF8F] text-slate-950 font-display font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Simulating...' : `Confirm Simulated Stake ${selected.asset}`}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
