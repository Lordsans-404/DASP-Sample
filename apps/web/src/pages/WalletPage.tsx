import { useEffect, useState } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchOnchainBalances,
  synchronizeAuthenticatedAccount,
  type OnchainBalances,
  type SynchronizedProfile
} from '../auth/api';

function formatIdr(value: number): string {
  return `${Math.trunc(value).toLocaleString('id-ID')} IDR`;
}

function formatToken(value: string, maximumFractionDigits = 6): string {
  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return '0';
  }

  return parsed.toLocaleString('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits
  });
}

export function WalletPage() {
  const { user, primaryWallet } = useDynamicContext();

  const [profile, setProfile] =
    useState<SynchronizedProfile | null>(null);
  const [onchain, setOnchain] =
    useState<OnchainBalances | null>(null);
  const [syncError, setSyncError] =
    useState<string | null>(null);
  const [chainError, setChainError] =
    useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!user || !primaryWallet?.address) {
      setProfile(null);
      setOnchain(null);
      setSyncError(null);
      setChainError(null);
      return;
    }

    void synchronizeAuthenticatedAccount(primaryWallet.address)
      .then(async (synchronizedProfile) => {
        if (cancelled) {
          return;
        }

        setProfile(synchronizedProfile);
        setSyncError(null);

        try {
          const balances = await fetchOnchainBalances();

          if (!cancelled) {
            setOnchain(balances);
            setChainError(null);
          }
        } catch (error: unknown) {
          if (!cancelled) {
            setOnchain(null);
            setChainError(
              error instanceof Error
                ? error.message
                : 'On-chain balance read failed'
            );
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProfile(null);
          setOnchain(null);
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
  const usdcBalance = Number(onchain?.usdcFormatted ?? '0');

  const usdcIdrValue = Number.isFinite(usdcBalance)
    ? Math.trunc(
        usdcBalance * INDORAXX_CONFIG.conversion.idrPerUsdc
      )
    : 0;

  const totalEstimatedIdr =
    idrAvailable + usdcIdrValue;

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
          <strong>{formatIdr(totalEstimatedIdr)}</strong>
        </div>

        <div>
          <span>IDR Account Balance</span>
          <strong>{formatIdr(idrAvailable)}</strong>
        </div>

        <div>
          <span>Network Gas</span>
          <strong>
            {onchain
              ? `${formatToken(onchain.ethFormatted, 8)} ETH`
              : 'Loading...'}
          </strong>
        </div>
      </div>

      {syncError && (
        <div className="error-notice">
          IDR synchronization failed: {syncError}
        </div>
      )}

      {chainError && (
        <div className="error-notice">
          OP Sepolia balance read failed: {chainError}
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
                  <span className="asset-icon asset-icon-idr">
                    IDR
                  </span>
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
                  <span className="asset-icon asset-icon-usdc">
                    $
                  </span>
                  <span>
                    <strong>USDC</strong>
                    <small>USD Coin · OP Sepolia</small>
                  </span>
                </div>
              </td>
              <td>
                {onchain
                  ? `${formatToken(onchain.usdcFormatted)} USDC`
                  : 'Loading...'}
              </td>
              <td>0 USDC</td>
              <td>{formatIdr(usdcIdrValue)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {user && primaryWallet?.address && (
        <div className="wallet-address-panel">
          <span>Wallet address</span>
          <code>{primaryWallet.address}</code>

          {onchain && (
            <>
              <span>USDC contract</span>
              <code>{onchain.usdcContractAddress}</code>

              <span>Latest observed block</span>
              <code>{onchain.blockNumber}</code>
            </>
          )}
        </div>
      )}
    </section>
  );
}
