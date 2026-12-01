import React from 'react';
import { AlertTriangle } from 'lucide-react';

export const DemoBanner: React.FC = () => {
  return (
    <div
      role="region"
      aria-label="Demo Simulator Warning"
      className="w-full bg-amber-500/15 border-b border-amber-400/40 text-amber-100 px-3 sm:px-5 py-2 text-[11px] leading-snug"
    >
      <div className="max-w-[1680px] mx-auto flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p>
            <strong className="text-amber-300">DEMO / SIMULATOR. No real money or crypto.</strong> All balances,
            deposits, withdrawals, identity checks and rewards are simulated. Do not send real funds or enter real
            personal or banking data. Not a licensed exchange. Not affiliated with any bank, payment provider or
            exchange.
          </p>
          <p className="text-amber-200/90">
            <strong className="text-amber-300">MODE DEMO / SIMULASI. Tidak ada uang atau aset kripto asli.</strong>{' '}
            Semua saldo, deposit, penarikan, verifikasi identitas, dan reward hanyalah simulasi. Jangan kirim dana asli
            dan jangan masukkan data pribadi atau rekening asli. Bukan bursa berizin dan tidak berafiliasi dengan bank,
            penyedia pembayaran, atau bursa mana pun.
          </p>
        </div>
      </div>
    </div>
  );
};

export const StickyDemoStrip: React.FC = () => {
  return (
    <div
      data-testid="sticky-demo-strip"
      role="status"
      aria-label="Persistent Demo Mode Indicator"
      className="w-full bg-amber-500/20 border-b border-amber-400/40 text-amber-100 px-2.5 sm:px-5 py-1 text-[10px] sm:text-[11px] leading-snug"
    >
      <div className="max-w-[1680px] mx-auto flex items-start sm:items-center justify-center gap-1.5 text-left sm:text-center">
        <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
        <div className="flex flex-wrap items-center justify-start sm:justify-center gap-x-2 gap-y-0.5 whitespace-normal break-words">
          <span>
            <strong className="text-amber-300">DEMO / SIMULATOR:</strong> No real money or crypto.
          </span>
          <span className="hidden sm:inline text-amber-400/60">·</span>
          <span>
            <strong className="text-amber-300">MODE SIMULASI:</strong> Tidak ada uang/kripto asli.
          </span>
        </div>
      </div>
    </div>
  );
};

export const SimulatedNotice: React.FC<{ message?: string; className?: string }> = ({ message, className = '' }) => {
  return (
    <div
      className={`rounded-xl bg-amber-500/12 border border-amber-400/35 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2 ${className}`}
    >
      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
      <span>
        <strong className="text-amber-300">SIMULATED:</strong>{' '}
        {message ?? 'Demo mode only. No real money, crypto, bank transfer, or identity verification occurs.'}
      </span>
    </div>
  );
};
