import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Copy,
  Eye,
  EyeOff,
  Landmark,
  Search,
  X,
} from 'lucide-react';
import { CoinBadge } from '../components/CoinBadge';
import { useExchange } from '../context/ExchangeContext';
import { apiRequest } from '../lib/api';
import { formatCrypto, formatDateTime, formatIdr } from '../lib/format';
import { TransactionRecord, WalletAsset } from '../types';

interface ChannelInfo {
  id: string;
  name: string;
  type: string;
  fee: number;
  minDeposit: number;
  eta: string;
  vaPrefix: string;
}

interface BankInfo {
  id: string;
  name: string;
  fee: number;
}

export const WalletPage: React.FC = () => {
  const { user, wallet, loginDemo, pushToast, refreshWallet } = useExchange();

  const [hideZero, setHideZero] = useState(false);
  const [hideBalances, setHideBalances] = useState(false);
  const [search, setSearch] = useState('');
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [banks, setBanks] = useState<BankInfo[]>([]);

  const [modal, setModal] = useState<{ kind: 'deposit' | 'withdraw'; asset: WalletAsset } | null>(null);
  const [amountStr, setAmountStr] = useState('');
  const [selectedChannel, setSelectedChannel] = useState('');
  const [destination, setDestination] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadMetaAndTx = useCallback(async () => {
    const meta = await apiRequest<{ depositChannels: ChannelInfo[]; withdrawBanks: BankInfo[] }>('/api/meta/channels').catch(
      () => null
    );
    if (meta) {
      setChannels(meta.depositChannels);
      setBanks(meta.withdrawBanks);
    }
    if (user) {
      const txRes = await apiRequest<{ transactions: TransactionRecord[] }>('/api/wallets/transactions').catch(() => null);
      if (txRes) setTransactions(txRes.transactions);
    }
  }, [user]);

  useEffect(() => {
    loadMetaAndTx();
    if (user) refreshWallet();
  }, [loadMetaAndTx, refreshWallet, user]);

  const openModal = (kind: 'deposit' | 'withdraw', asset: WalletAsset) => {
    setModal({ kind, asset });
    setDestination('');
    if (asset.asset === 'IDR') {
      setAmountStr(kind === 'deposit' ? '10000000' : '1000000');
      setSelectedChannel(kind === 'deposit' ? channels[0]?.id ?? 'VA_BCA' : banks[0]?.id ?? 'BCA');
    } else {
      setAmountStr(kind === 'deposit' ? '1' : String(asset.networks[0]?.minWithdraw ?? 0.01));
      setSelectedChannel(asset.networks[0]?.id ?? 'MAINNET');
    }
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal) return;
    setSubmitting(true);
    try {
      if (modal.kind === 'deposit') {
        const res = await apiRequest<{ transaction: TransactionRecord }>('/api/wallets/deposit', {
          method: 'POST',
          body: JSON.stringify({
            asset: modal.asset.asset,
            amount: Number(amountStr),
            channel: selectedChannel,
          }),
        });
        pushToast(
          'success',
          `${modal.asset.asset} Deposit Settled`,
          `Credited ${
            modal.asset.asset === 'IDR'
              ? formatIdr(res.transaction.netAmount)
              : `${formatCrypto(res.transaction.netAmount, 6)} ${modal.asset.asset}`
          } (${res.transaction.referenceCode})`
        );
      } else {
        const res = await apiRequest<{ transaction: TransactionRecord }>('/api/wallets/withdraw', {
          method: 'POST',
          body: JSON.stringify({
            asset: modal.asset.asset,
            amount: Number(amountStr),
            channel: selectedChannel,
            destination,
          }),
        });
        pushToast(
          'success',
          `${modal.asset.asset} Withdrawal Processed`,
          `Sent ${
            modal.asset.asset === 'IDR'
              ? formatIdr(res.transaction.netAmount)
              : `${formatCrypto(res.transaction.netAmount, 6)} ${modal.asset.asset}`
          } to ${res.transaction.destination}`
        );
      }
      setModal(null);
      await Promise.all([refreshWallet(), loadMetaAndTx()]);
    } catch (err) {
      pushToast('error', 'Transaction Failed', err instanceof Error ? err.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (wallet?.assets ?? []).filter((a) => {
      if (hideZero && a.total <= 0) return false;
      if (q && !a.asset.toLowerCase().includes(q) && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [wallet, hideZero, search]);

  const topAllocations = useMemo(() => {
    const total = wallet?.summary.totalIdr || 1;
    return (wallet?.assets ?? [])
      .filter((a) => a.valueIdr > 0)
      .slice(0, 5)
      .map((a) => ({ ...a, pct: (a.valueIdr / total) * 100 }));
  }, [wallet]);

  if (!user) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-4">
        <Landmark className="w-10 h-10 text-[#00A8F3] mx-auto" />
        <h1 className="font-display text-2xl font-bold text-white">Wallet &amp; IDR Banking</h1>
        <p className="text-sm text-slate-400">
          Sign in to manage your Rupiah (IDR) Virtual Account deposits, bank withdrawals, and crypto portfolio.
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            onClick={() => loginDemo()}
            className="px-5 py-2.5 rounded-xl bg-[#0ECB81] text-slate-950 font-display font-bold text-sm cursor-pointer"
          >
            Demo Login (Rp 250 Jt)
          </button>
          <Link
            to="/auth"
            className="px-5 py-2.5 rounded-xl bg-[#121926] border border-slate-700 text-white font-semibold text-sm"
          >
            Sign In
          </Link>
        </div>
      </div>
    );
  }

  const idrAsset = wallet?.assets.find((a) => a.asset === 'IDR');

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Portfolio Valuation Banner */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl p-6 grid lg:grid-cols-12 gap-6 items-center">
        <div className="lg:col-span-6 space-y-2">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold uppercase tracking-wider">
            Estimated Portfolio Value
            <button
              onClick={() => setHideBalances((v) => !v)}
              className="text-slate-500 hover:text-white cursor-pointer"
            >
              {hideBalances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          <div className="num text-3xl sm:text-4xl font-bold text-white">
            {hideBalances ? 'Rp •••••••••' : formatIdr(wallet?.summary.totalIdr ?? 0)}
          </div>
          <div className="num text-xs text-slate-400">
            ≈ {hideBalances ? '•••• BTC' : `${formatCrypto(wallet?.summary.totalBtc ?? 0, 6)} BTC`} · Available IDR:{' '}
            <span className="text-[#0ECB81] font-semibold">
              {hideBalances ? '••••' : formatIdr(wallet?.summary.availableIdr ?? 0)}
            </span>
          </div>
        </div>

        <div className="lg:col-span-6 flex flex-col gap-4">
          {/* Quick IDR Actions */}
          {idrAsset && (
            <div className="flex flex-wrap gap-2.5 lg:justify-end">
              <button
                onClick={() => openModal('deposit', idrAsset)}
                className="px-4 py-2.5 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowDownToLine className="w-4 h-4" /> Deposit IDR (VA / QRIS)
              </button>
              <button
                onClick={() => openModal('withdraw', idrAsset)}
                className="px-4 py-2.5 rounded-xl bg-[#121926] hover:bg-slate-800 border border-slate-700 text-white font-display font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowUpFromLine className="w-4 h-4" /> Withdraw IDR to Bank
              </button>
            </div>
          )}

          {/* Asset Allocation Bar */}
          <div className="space-y-1.5">
            <div className="h-2 rounded-full overflow-hidden flex bg-[#070A0F]">
              {topAllocations.map((a) => (
                <div
                  key={a.asset}
                  style={{ width: `${Math.max(a.pct, 1.5)}%`, backgroundColor: a.color }}
                  title={`${a.asset}: ${a.pct.toFixed(1)}%`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
              {topAllocations.map((a) => (
                <span key={a.asset} className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: a.color }} />
                  <span className="text-slate-200 font-semibold">{a.asset}</span>
                  <span className="num">{a.pct.toFixed(1)}%</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Asset Balances Table */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display font-bold text-white text-base">Spot &amp; Fiat Balances</h2>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideZero}
                onChange={(e) => setHideZero(e.target.checked)}
                className="accent-[#00A8F3]"
              />
              Hide zero balances
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter coin..."
                className="bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-lg pl-8 pr-3 py-1.5 text-xs text-white outline-none w-44"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-slate-500 bg-[#0A0F18] border-b border-slate-800/60">
                <th className="py-3 px-5">Asset</th>
                <th className="py-3 px-4 text-right">Available</th>
                <th className="py-3 px-4 text-right hidden sm:table-cell">Locked in Orders</th>
                <th className="py-3 px-4 text-right hidden md:table-cell">Earn Staked</th>
                <th className="py-3 px-4 text-right">IDR Value</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/40">
              {filteredAssets.map((a) => (
                <tr key={a.asset} className="hover:bg-white/[0.02]">
                  <td className="py-3 px-5">
                    <div className="flex items-center gap-2.5">
                      <CoinBadge symbol={a.asset} color={a.color} size="sm" />
                      <div>
                        <div className="font-display font-bold text-white text-sm">{a.asset}</div>
                        <div className="text-[11px] text-slate-500">{a.name}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right num text-slate-200 font-medium">
                    {hideBalances ? '••••' : a.asset === 'IDR' ? formatIdr(a.available) : formatCrypto(a.available, 6)}
                  </td>
                  <td className="py-3 px-4 text-right num text-amber-400 hidden sm:table-cell">
                    {hideBalances ? '••••' : a.asset === 'IDR' ? formatIdr(a.locked) : formatCrypto(a.locked, 6)}
                  </td>
                  <td className="py-3 px-4 text-right num text-[#38C6FF] hidden md:table-cell">
                    {hideBalances ? '••••' : a.asset === 'IDR' ? '—' : formatCrypto(a.staked, 6)}
                  </td>
                  <td className="py-3 px-4 text-right num font-bold text-white">
                    {hideBalances ? '••••' : formatIdr(a.valueIdr)}
                  </td>
                  <td className="py-3 px-5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => openModal('deposit', a)}
                        className="px-2.5 py-1 rounded-md bg-[#0ECB81]/14 hover:bg-[#0ECB81] text-[#0ECB81] hover:text-slate-950 font-bold cursor-pointer transition-colors"
                      >
                        Deposit
                      </button>
                      <button
                        onClick={() => openModal('withdraw', a)}
                        className="px-2.5 py-1 rounded-md bg-[#121926] hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer transition-colors"
                      >
                        Withdraw
                      </button>
                      {a.asset !== 'IDR' && (
                        <Link
                          to={`/trade/${a.asset.toLowerCase()}_idr`}
                          className="px-2.5 py-1 rounded-md bg-[#00A8F3]/14 hover:bg-[#00A8F3] text-[#38C6FF] hover:text-slate-950 font-bold transition-colors"
                        >
                          Trade
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Transaction Ledger */}
      <div className="bg-[#0C111A] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80">
          <h2 className="font-display font-bold text-white text-base">Deposit, Withdrawal &amp; Earn Ledger</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-slate-500 bg-[#0A0F18] border-b border-slate-800/60">
                <th className="py-2.5 px-5">Time</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3">Asset</th>
                <th className="py-2.5 px-3">Channel / Network</th>
                <th className="py-2.5 px-3 text-right">Amount</th>
                <th className="py-2.5 px-3 text-right">Fee</th>
                <th className="py-2.5 px-3">Reference</th>
                <th className="py-2.5 px-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/40">
              {transactions.map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2.5 px-5 num text-slate-400">{formatDateTime(tx.createdAt)}</td>
                  <td className="py-2.5 px-3 uppercase font-bold text-slate-200">{tx.type.replace('_', ' ')}</td>
                  <td className="py-2.5 px-3 font-bold text-white">{tx.asset}</td>
                  <td className="py-2.5 px-3 text-slate-300">{tx.channel}</td>
                  <td className="py-2.5 px-3 text-right num text-white font-semibold">
                    {tx.asset === 'IDR' ? formatIdr(tx.netAmount) : formatCrypto(tx.netAmount, 6)}
                  </td>
                  <td className="py-2.5 px-3 text-right num text-slate-400">
                    {tx.asset === 'IDR' ? formatIdr(tx.fee) : formatCrypto(tx.fee, 6)}
                  </td>
                  <td className="py-2.5 px-3 num text-slate-400">{tx.referenceCode}</td>
                  <td className="py-2.5 px-5 text-right">
                    <span className="px-2 py-0.5 rounded bg-[#0ECB81]/15 text-[#0ECB81] font-bold uppercase text-[10px]">
                      {tx.status}
                    </span>
                  </td>
                </tr>
              ))}
              {transactions.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No wallet transactions yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Deposit / Withdraw Modal */}
      {modal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleModalSubmit}
            className="bg-[#0C111A] border border-slate-700 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <CoinBadge symbol={modal.asset.asset} color={modal.asset.color} size="sm" />
                <div>
                  <h3 className="font-display font-bold text-base text-white capitalize">
                    {modal.kind} {modal.asset.asset}
                  </h3>
                  <p className="text-[11px] text-slate-400">{modal.asset.name}</p>
                </div>
              </div>
              <button type="button" onClick={() => setModal(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Channel / Bank / Network Selector */}
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
                {modal.asset.asset === 'IDR'
                  ? modal.kind === 'deposit'
                    ? 'Payment Rail (Virtual Account / QRIS / E-Wallet)'
                    : 'Destination Indonesian Bank'
                  : 'Blockchain Network'}
              </label>
              <select
                value={selectedChannel}
                onChange={(e) => setSelectedChannel(e.target.value)}
                className="w-full bg-[#070A0F] border border-slate-700 focus:border-[#00A8F3] rounded-xl px-3 py-2.5 text-xs text-white outline-none"
              >
                {modal.asset.asset === 'IDR' && modal.kind === 'deposit'
                  ? channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} — Fee {c.fee === 0 ? 'FREE' : `${(c.fee * 100).toFixed(1)}%`} ({c.eta})
                      </option>
                    ))
                  : modal.asset.asset === 'IDR' && modal.kind === 'withdraw'
                  ? banks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} — Fee {formatIdr(b.fee)}
                      </option>
                    ))
                  : modal.asset.networks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} (Fee: {n.withdrawFee} {modal.asset.asset})
                      </option>
                    ))}
              </select>
            </div>

            {/* Generated VA Number or Crypto Deposit Address */}
            {modal.kind === 'deposit' && (
              <div className="bg-[#070A0F] border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase text-slate-500">
                    {modal.asset.asset === 'IDR' ? 'Your Virtual Account Number' : `Your ${modal.asset.asset} Deposit Address`}
                  </div>
                  <div className="num text-xs text-[#38C6FF] font-semibold truncate mt-0.5">
                    {modal.asset.asset === 'IDR'
                      ? `${channels.find((c) => c.id === selectedChannel)?.vaPrefix ?? '39012'}081288991337`
                      : `0xINDX${modal.asset.asset}7A9F42E1B8C304D6F28A1E55`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => pushToast('info', 'Copied to clipboard')}
                  className="p-2 rounded-lg bg-[#121926] text-slate-300 hover:text-white cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Withdraw Destination */}
            {modal.kind === 'withdraw' && (
              <div>
                <label className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
                  {modal.asset.asset === 'IDR' ? 'Bank Account Number' : `${modal.asset.asset} Wallet Address`}
                </label>
                <input
                  type="text"
                  required
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  placeholder={modal.asset.asset === 'IDR' ? 'e.g. 5210984412 (a.n. Operator)' : '0x... or bc1q...'}
                  className="w-full num text-xs bg-[#070A0F] border border-slate-700 focus:border-[#00A8F3] rounded-xl px-3 py-2.5 text-white outline-none"
                />
              </div>
            )}

            {/* Amount */}
            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1.5">
                <span className="uppercase font-semibold">Amount ({modal.asset.asset})</span>
                {modal.kind === 'withdraw' && (
                  <button
                    type="button"
                    onClick={() => setAmountStr(String(modal.asset.available))}
                    className="text-[#00A8F3] hover:underline cursor-pointer"
                  >
                    Max:{' '}
                    {modal.asset.asset === 'IDR'
                      ? formatIdr(modal.asset.available)
                      : formatCrypto(modal.asset.available, 6)}
                  </button>
                )}
              </div>
              <input
                type="number"
                step="any"
                required
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="w-full num text-base font-bold bg-[#070A0F] border border-slate-700 focus:border-[#00A8F3] rounded-xl px-3 py-2.5 text-white outline-none"
              />
              {modal.asset.asset === 'IDR' && modal.kind === 'deposit' && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[500_000, 2_000_000, 10_000_000, 50_000_000, 100_000_000].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setAmountStr(String(v))}
                      className="px-2 py-1 rounded bg-[#121926] text-[11px] num text-slate-300 hover:text-white cursor-pointer"
                    >
                      {formatIdr(v, { compact: true })}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              {submitting
                ? 'Processing...'
                : modal.kind === 'deposit'
                ? `Confirm & Credit ${modal.asset.asset} Deposit`
                : `Execute ${modal.asset.asset} Withdrawal`}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
