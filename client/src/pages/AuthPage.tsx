import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Zap } from 'lucide-react';
import { SimulatedNotice } from '../components/DemoBanner';
import { useExchange } from '../context/ExchangeContext';

export const AuthPage: React.FC = () => {
  const { login, register, loginDemo, pushToast } = useExchange();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register({ email, username, password, fullName });
      }
      navigate('/trade/btc_idr');
    } catch (err) {
      pushToast('error', 'Authentication Failed', err instanceof Error ? err.message : 'Error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[82vh] grid-bg flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md bg-[#0C111A] border border-slate-800 rounded-2xl p-6 sm:p-7 space-y-5 shadow-2xl">
        <div className="text-center space-y-1">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-[#00A8F3]">
            <ShieldCheck className="w-3.5 h-3.5" /> INDORAXX Demo Simulator
          </div>
          <h1 className="font-display text-2xl font-bold text-white">
            {mode === 'login' ? 'Sign In to Demo Simulator' : 'Create Demo Account'}
          </h1>
          <p className="text-xs text-slate-400">
            New accounts start with a virtual (fake) Rp 250.000.000 demo balance.{' '}
            <strong className="text-amber-300">Do not reuse a real password.</strong>
          </p>
        </div>

        <SimulatedNotice
          message={
            mode === 'login'
              ? 'Demo login only. Do not enter real banking credentials or reuse passwords from real services.'
              : 'Demo registration only. Creates a local virtual (fake) balance. Do not reuse a real password or enter real personal data.'
          }
        />

        {/* Shared Public Demo Account Login */}
        <button
          type="button"
          onClick={async () => {
            await loginDemo();
            navigate('/trade/btc_idr');
          }}
          className="w-full py-2.5 rounded-xl bg-[#0ECB81]/15 hover:bg-[#0ECB81]/25 border border-[#0ECB81]/40 text-[#0ECB81] font-display font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors"
        >
          <Zap className="w-4 h-4" /> Public Shared Demo Account (demo@indoraxx.com)
        </button>

        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <span className="flex-1 h-px bg-slate-800" />
          <span>or continue with demo credentials</span>
          <span className="flex-1 h-px bg-slate-800" />
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-2 p-1 bg-[#070A0F] rounded-xl border border-slate-800 gap-1">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${
              mode === 'login' ? 'bg-[#121926] text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => setMode('register')}
            className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${
              mode === 'register' ? 'bg-[#121926] text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Create Demo Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              {mode === 'login' ? 'Email or Username' : 'Email Address (any fake email works)'}
            </label>
            <input
              type={mode === 'login' ? 'text' : 'email'}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="tester@example.test"
              className="w-full bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
            />
          </div>

          {mode === 'register' && (
            <>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Username</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="demo_trader"
                  className="w-full bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Display Name (Optional, fake name)</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Demo Trader"
                  className="w-full bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Password (min. 8 chars — do not reuse a real password)
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Demo password only"
              className="w-full bg-[#070A0F] border border-slate-800 focus:border-[#00A8F3] rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-[#00A8F3] hover:bg-[#19B5FB] text-slate-950 font-display font-bold text-xs cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Authenticating...' : mode === 'login' ? 'Sign In (Demo)' : 'Create Demo Account'}
          </button>
        </form>
      </div>
    </div>
  );
};
