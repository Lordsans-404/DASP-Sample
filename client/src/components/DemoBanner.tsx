import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';

export const StickyDemoStrip: React.FC = () => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-testid="sticky-demo-strip"
      role="status"
      aria-label="Persistent Demo Mode Indicator"
      className="w-full bg-amber-500/18 border-b border-amber-400/35 text-amber-100 px-2.5 sm:px-5 py-1 text-[10px] sm:text-[11px] leading-tight"
    >
      <div className="max-w-[1680px] mx-auto flex items-start sm:items-center justify-between gap-2">
        <div className="flex items-start sm:items-center gap-1.5 min-w-0">
          <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <p className="whitespace-normal break-words leading-tight">
            <strong className="text-amber-300">DEMO:</strong> No real money or crypto{' '}
            <span className="text-amber-400/70">·</span>{' '}
            <strong className="text-amber-300">SIMULASI:</strong> Tidak ada uang atau kripto asli
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-300 hover:text-amber-100 cursor-pointer"
          aria-expanded={expanded}
        >
          {expanded ? 'Hide' : 'Details'}
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      </div>
      {expanded && (
        <div className="max-w-[1680px] mx-auto mt-1.5 pt-1.5 border-t border-amber-400/25 space-y-1 text-[10px] sm:text-[11px] leading-snug text-amber-100/95">
          <p>
            <strong className="text-amber-300">DEMO / SIMULATOR. No real money or crypto.</strong> All balances,
            deposits, withdrawals, identity checks and rewards are simulated. Do not send real funds or enter real
            personal or banking data. Not a licensed exchange. Not affiliated with any bank, payment provider or exchange.
          </p>
          <p className="text-amber-200/90">
            <strong className="text-amber-300">MODE DEMO / SIMULASI. Tidak ada uang atau aset kripto asli.</strong>{' '}
            Semua saldo, deposit, penarikan, verifikasi identitas, dan reward hanyalah simulasi. Jangan kirim dana asli
            atau masukkan data pribadi/rekening asli. Bukan bursa berizin dan tidak berafiliasi dengan bank, penyedia pembayaran, atau bursa mana pun.
          </p>
        </div>
      )}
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
