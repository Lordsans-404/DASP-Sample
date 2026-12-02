import { useEffect, useState } from 'react';
import {
  DynamicWidget,
  useDynamicContext
} from '@dynamic-labs/sdk-react-core';
import type { AuthenticatedAccount } from '../auth/api';
import { fetchAuthenticatedAccount } from '../auth/api';

export function AccountPage() {
  const { user, primaryWallet, sdkHasLoaded, handleLogOut } =
    useDynamicContext();

  const [account, setAccount] = useState<AuthenticatedAccount | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!user) {
      setAccount(null);
      setApiError(null);
      return;
    }

    void fetchAuthenticatedAccount()
      .then((result) => {
        if (!cancelled) {
          setAccount(result);
          setApiError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setApiError(
            error instanceof Error ? error.message : 'Account verification failed'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [user]);

  if (!sdkHasLoaded) {
    return <p className="status-message">Loading account...</p>;
  }

  if (!user) {
    return (
      <section>
        <div className="page-heading">
          <p className="page-kicker">INDORAX</p>
          <h1>Account</h1>
          <p>Sign in to access your wallet and balances.</p>
        </div>

        <article className="account-panel">
          <DynamicWidget />
        </article>
      </section>
    );
  }

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Account</h1>
        <p>Manage your identity and wallet connection.</p>
      </div>

      <article className="account-panel">
        <div className="detail-row">
          <span>Email</span>
          <strong>{user.email ?? 'Not provided'}</strong>
        </div>

        <div className="detail-row">
          <span>Wallet address</span>
          <code>{primaryWallet?.address ?? 'Wallet unavailable'}</code>
        </div>

        <div className="detail-row">
          <span>Network</span>
          <strong>OP Sepolia</strong>
        </div>

        <div className="detail-row">
          <span>Account role</span>
          <strong>{account?.profile?.role ?? 'Synchronizing...'}</strong>
        </div>

        <div className="detail-row">
          <span>Dynamic user ID</span>
          <code>
            {account?.dynamicUserId ??
              (apiError ? `Verification failed: ${apiError}` : 'Verifying...')}
          </code>
        </div>

        <button
          type="button"
          className="secondary-button"
          onClick={() => void handleLogOut()}
        >
          Log out
        </button>
      </article>
    </section>
  );
}
