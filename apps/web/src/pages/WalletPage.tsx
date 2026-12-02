import { useEffect, useState } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import {
  synchronizeAuthenticatedAccount,
  type SynchronizedProfile
} from '../auth/api';

function formatIdr(value: number): string {
  return `${value.toLocaleString('id-ID')} IDR`;
}

export function WalletPage() {
  const { user, primaryWallet } = useDynamicContext();
  const [profile, setProfile] = useState<SynchronizedProfile | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!user || !primaryWallet?.address) {
      setProfile(null);
      setSyncError(null);
      return;
    }

    void synchronizeAuthenticatedAccount(primaryWallet.address)
      .then((result) => {
        if (!cancelled) {
          setProfile(result);
          setSyncError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProfile(null);
          setSyncError(
            error instanceof Error
              ? error.message
              : 'Account synchronization failed'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [primaryWallet?.address, user]);

  const idrAvailable = profile?.idrAvailable ?? 0;
  const idrReserved = profile?.idrReserved ?? 0;

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Wallet</h1>
        <p>View your available balances and account liquidity.</p>
      </div>

      <div className="wallet-summary">
        <div>
          <span>Estimated Asset Value</span>
          <strong>{formatIdr(idrAvailable)}</strong>
        </div>
        <div>
          <span>IDR Account Balance</span>
          <strong>{formatIdr(idrAvailable)}</strong>
        </div>
      </div>

      {syncError && (
        <div className="error-notice">
          IDR synchronization failed: {syncError}
        </div>
      )}

      <div className="asset-table-wrap">
        <table className="asset-table">
          <thead>
            <tr>
              <th>No.</th>
              <th>Asset Name</th>
              <th>Available Balance</th>
              <th>Reserved Balance</th>
              <th>Estimated IDR Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>1</td>
              <td>
                <div className="asset-name">
                  <span className="asset-icon asset-icon-idr">IDR</span>
                  <span>
                    <strong>IDR</strong>
                    <small>Rupiah</small>
                  </span>
                </div>
              </td>
              <td>{formatIdr(idrAvailable)}</td>
              <td>{formatIdr(idrReserved)}</td>
              <td>{formatIdr(idrAvailable)}</td>
            </tr>

            <tr>
              <td>2</td>
              <td>
                <div className="asset-name">
                  <span className="asset-icon asset-icon-usdc">$</span>
                  <span>
                    <strong>USDC</strong>
                    <small>USD Coin</small>
                  </span>
                </div>
              </td>
              <td>0 USDC</td>
              <td>0 USDC</td>
              <td>0 IDR</td>
            </tr>
          </tbody>
        </table>
      </div>

      {user && primaryWallet?.address && (
        <div className="wallet-address-panel">
          <span>Wallet address</span>
          <code>{primaryWallet.address}</code>
        </div>
      )}
    </section>
  );
}
