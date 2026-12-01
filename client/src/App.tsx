import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { DemoBanner } from './components/DemoBanner';
import { Navbar } from './components/Navbar';
import { ToastStack } from './components/ToastStack';
import { ExchangeProvider } from './context/ExchangeContext';
import { AccountPage } from './pages/AccountPage';
import { AuthPage } from './pages/AuthPage';
import { EarnPage } from './pages/EarnPage';
import { HomePage } from './pages/HomePage';
import { LitePage } from './pages/LitePage';
import { MarketsPage } from './pages/MarketsPage';
import { TradePage } from './pages/TradePage';
import { WalletPage } from './pages/WalletPage';

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <ExchangeProvider>
        <div className="min-h-screen flex flex-col bg-[#070A0F] text-[#E6ECF5]">
          <DemoBanner />
          <Navbar />
          <main className="flex-1">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/markets" element={<MarketsPage />} />
              <Route path="/trade" element={<Navigate to="/trade/btc_idr" replace />} />
              <Route path="/trade/:pair" element={<TradePage />} />
              <Route path="/lite" element={<LitePage />} />
              <Route path="/wallet" element={<WalletPage />} />
              <Route path="/earn" element={<EarnPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/auth" element={<AuthPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <footer className="border-t border-slate-800/70 bg-[#0A0F18] py-4 px-5 text-[11px] text-slate-500">
            <div className="max-w-[1680px] mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-display font-bold text-slate-300">INDORAXX DEMO SIMULATOR</span>
                <span>· Paper-trading simulator only. Virtual balances, no real money or crypto.</span>
              </div>
              <div className="num">Local SQLite Demo · Reference Prices / Simulated Fallback</div>
            </div>
          </footer>
          <ToastStack />
        </div>
      </ExchangeProvider>
    </BrowserRouter>
  );
};

export default App;
