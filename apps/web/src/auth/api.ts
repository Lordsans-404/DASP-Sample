import { getAuthToken } from '@dynamic-labs/sdk-react-core';

const apiUrl =
  import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') ?? '';

export interface SynchronizedProfile {
  id: string;
  dynamicUserId: string;
  email: string | null;
  role: 'OWNER' | 'USER';
  walletAddress: string;
  idrAvailable: number;
  idrReserved: number;
  createdAt: string;
}

export interface AuthenticatedAccount {
  dynamicUserId: string;
  email: string | null;
  scope: string[];
  synchronized: boolean;
  profile: SynchronizedProfile | null;
}

export interface OnchainBalances {
  walletAddress: string;
  network: string;
  chainId: number;
  usdcContractAddress: string;
  usdcAtomic: string;
  usdcFormatted: string;
  ethWei: string;
  ethFormatted: string;
  blockNumber: string;
}

async function authenticatedRequest<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const token = getAuthToken();

  if (!token) {
    throw new Error('Dynamic access token is unavailable');
  }

  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);

  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers
  });

  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(
      body.error ?? `Request failed (${response.status})`
    );
  }

  return body as T;
}

export async function fetchAuthenticatedAccount():
Promise<AuthenticatedAccount> {
  const body = await authenticatedRequest<{
    account: AuthenticatedAccount;
  }>('/api/auth/me');

  return body.account;
}

export async function synchronizeAuthenticatedAccount(
  walletAddress: string
): Promise<SynchronizedProfile> {
  const body = await authenticatedRequest<{
    account: SynchronizedProfile;
  }>('/api/auth/synchronize', {
    method: 'POST',
    body: JSON.stringify({ walletAddress })
  });

  return body.account;
}

export async function fetchOnchainBalances():
Promise<OnchainBalances> {
  const body = await authenticatedRequest<{
    balances: OnchainBalances;
  }>('/api/wallet/onchain');

  return body.balances;
}
