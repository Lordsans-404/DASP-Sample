import { useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { AccountPage } from './pages/AccountPage';
import { FundsPage } from './pages/FundsPage';
import { WalletPage } from './pages/WalletPage';
import logoUrl from './assets/images/indorax-logo.png';

const navClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'sidebar-link sidebar-link-active' : 'sidebar-link';

export function App() {
  const { user, primaryWallet, handleLogOut } = useDynamicContext();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const closeSidebar = () => setSidebarOpen(false);
  const identity =
    user?.email ??
    (primaryWallet?.address
      ? `${primaryWallet.address.slice(0, 6)}...${primaryWallet.address.slice(-4)}`
      : 'Account');

  return (
    <div className="app-shell">
      <header className="top-header">
        <button
          type="button"
          className="mobile-menu-button"
          aria-label="Open navigation"
          onClick={() => setSidebarOpen(true)}
        >
          <span />
          <span />
          <span />
        </button>

        <div className="header-rate">
          <span className="usdc-mark">$</span>
          <span>1 USDC = 18.000 IDR</span>
        </div>

        <NavLink className="header-wallet-link" to="/wallet">
          Wallet
        </NavLink>
      </header>

      <aside className={sidebarOpen ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-brand">
          <img src={logoUrl} alt="INDORAX" />
          <button
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={closeSidebar}
          >
            ×
          </button>
        </div>

        <div className="account-summary">
          <div className="account-avatar" aria-hidden="true">
            {identity.slice(0, 1).toUpperCase()}
          </div>
          <div>
            <strong>{identity}</strong>
            <span>INDORAX account</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <NavLink className={navClass} to="/wallet" onClick={closeSidebar}>
            <span className="nav-icon">◉</span>
            Wallet
          </NavLink>

          <NavLink className={navClass} to="/funds" onClick={closeSidebar}>
            <span className="nav-icon">⇄</span>
            Funds
          </NavLink>

          <NavLink className={navClass} to="/account" onClick={closeSidebar}>
            <span className="nav-icon">●</span>
            Account
          </NavLink>
        </nav>

        {user && (
          <button
            type="button"
            className="sidebar-logout"
            onClick={() => void handleLogOut()}
          >
            Log out
          </button>
        )}
      </aside>

      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="Close navigation"
          onClick={closeSidebar}
        />
      )}

      <main className="content">
        <Routes>
          <Route path="/wallet" element={<WalletPage />} />
          <Route path="/funds" element={<FundsPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="*" element={<Navigate replace to="/wallet" />} />
        </Routes>
      </main>
    </div>
  );
}
