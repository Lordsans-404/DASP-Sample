import React from 'react';
import { Bell, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { useExchange } from '../context/ExchangeContext';

export const ToastStack: React.FC = () => {
  const { toasts, dismissToast } = useExchange();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)]">
      {toasts.map((t) => {
        const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? AlertCircle : Bell;
        const accent =
          t.kind === 'success'
            ? 'border-[#0ECB81]/40 text-[#0ECB81]'
            : t.kind === 'error'
            ? 'border-[#F6465D]/40 text-[#F6465D]'
            : 'border-[#00A8F3]/40 text-[#38C6FF]';

        return (
          <div
            key={t.id}
            className={`bg-[#0E1522]/95 backdrop-blur-md border ${accent} rounded-xl p-3 shadow-2xl flex items-start gap-2.5`}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-white">{t.title}</div>
              {t.detail && <div className="text-[11px] text-slate-300 mt-0.5 break-words">{t.detail}</div>}
            </div>
            <button
              onClick={() => dismissToast(t.id)}
              className="text-slate-500 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
