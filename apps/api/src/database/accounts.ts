import { randomUUID } from 'node:crypto';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import type { PoolClient } from 'pg';
import type { DynamicIdentity } from '../auth/dynamic.js';
import { inTransaction } from './client.js';

export interface SynchronizedAccount {
  id: string;
  dynamicUserId: string;
  email: string | null;
  role: 'OWNER' | 'USER';
  walletAddress: string;
  idrAvailable: number;
  idrReserved: number;
  createdAt: string;
}

interface AccountRow {
  id: string;
  dynamic_user_id: string;
  email: string | null;
  role: 'OWNER' | 'USER';
  embedded_wallet_address: string;
  created_at: Date;
}

interface WalletRow {
  id: string;
  available_balance: string;
  reserved_balance: string;
}

const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function requireOwnerDynamicUserId(): string {
  const ownerDynamicUserId = process.env.OWNER_DYNAMIC_USER_ID?.trim();

  if (!ownerDynamicUserId) {
    throw new Error('OWNER_DYNAMIC_USER_ID is required');
  }

  return ownerDynamicUserId;
}

function mapAccount(
  account: AccountRow,
  wallet: WalletRow
): SynchronizedAccount {
  return {
    id: account.id,
    dynamicUserId: account.dynamic_user_id,
    email: account.email,
    role: account.role,
    walletAddress: account.embedded_wallet_address,
    idrAvailable: Number(wallet.available_balance),
    idrReserved: Number(wallet.reserved_balance),
    createdAt: account.created_at.toISOString()
  };
}

async function lockOrCreateAccount(
  client: PoolClient,
  identity: DynamicIdentity,
  walletAddress: string
): Promise<AccountRow> {
  const existingResult = await client.query<AccountRow>(
    `
      SELECT
        id,
        dynamic_user_id,
        email,
        role,
        embedded_wallet_address,
        created_at
      FROM accounts
      WHERE dynamic_user_id = $1
      FOR UPDATE
    `,
    [identity.dynamicUserId]
  );

  const existing = existingResult.rows[0];

  if (existing) {
    if (
      existing.embedded_wallet_address.toLowerCase() !==
      walletAddress.toLowerCase()
    ) {
      throw new Error(
        'Authenticated account is already linked to a different wallet'
      );
    }

    const updatedResult = await client.query<AccountRow>(
      `
        UPDATE accounts
        SET
          email = $2,
          updated_at = NOW()
        WHERE id = $1
        RETURNING
          id,
          dynamic_user_id,
          email,
          role,
          embedded_wallet_address,
          created_at
      `,
      [existing.id, identity.email]
    );

    return updatedResult.rows[0];
  }

  const role =
    identity.dynamicUserId === requireOwnerDynamicUserId()
      ? 'OWNER'
      : 'USER';

  const accountResult = await client.query<AccountRow>(
    `
      INSERT INTO accounts (
        dynamic_user_id,
        email,
        role,
        embedded_wallet_address
      )
      VALUES ($1, $2, $3, $4)
      RETURNING
        id,
        dynamic_user_id,
        email,
        role,
        embedded_wallet_address,
        created_at
    `,
    [
      identity.dynamicUserId,
      identity.email,
      role,
      walletAddress
    ]
  );

  return accountResult.rows[0];
}

async function lockOrCreateWallet(
  client: PoolClient,
  account: AccountRow
): Promise<WalletRow> {
  const existingResult = await client.query<WalletRow>(
    `
      SELECT
        id,
        available_balance,
        reserved_balance
      FROM idr_wallets
      WHERE account_id = $1
      FOR UPDATE
    `,
    [account.id]
  );

  const existing = existingResult.rows[0];

  if (existing) {
    return existing;
  }

  const initialBalance =
    account.role === 'OWNER'
      ? INDORAXX_CONFIG.initialBalances.ownerIdr
      : INDORAXX_CONFIG.initialBalances.userIdr;

  const walletResult = await client.query<WalletRow>(
    `
      INSERT INTO idr_wallets (
        account_id,
        available_balance,
        reserved_balance
      )
      VALUES ($1, $2, 0)
      RETURNING
        id,
        available_balance,
        reserved_balance
    `,
    [account.id, initialBalance]
  );

  const wallet = walletResult.rows[0];

  await client.query(
    `
      INSERT INTO idr_ledger_entries (
        wallet_id,
        entry_type,
        amount,
        available_balance_after,
        reserved_balance_after,
        reference_key
      )
      VALUES ($1, 'INITIAL_CREDIT', $2, $2, 0, $3)
    `,
    [
      wallet.id,
      initialBalance,
      `initial-credit:${account.id}`
    ]
  );

  return wallet;
}

export async function synchronizeAccount(
  identity: DynamicIdentity,
  rawWalletAddress: unknown
): Promise<SynchronizedAccount> {
  if (
    typeof rawWalletAddress !== 'string' ||
    !EVM_ADDRESS_PATTERN.test(rawWalletAddress)
  ) {
    throw new Error('A valid embedded EVM wallet address is required');
  }

  return inTransaction(async (client) => {
    const account = await lockOrCreateAccount(
      client,
      identity,
      rawWalletAddress
    );

    const wallet = await lockOrCreateWallet(client, account);

    return mapAccount(account, wallet);
  });
}

export async function getAccountWallet(
  dynamicUserId: string
): Promise<SynchronizedAccount | null> {
  return inTransaction(async (client) => {
    const result = await client.query<
      AccountRow & {
        wallet_id: string;
        available_balance: string;
        reserved_balance: string;
      }
    >(
      `
        SELECT
          a.id,
          a.dynamic_user_id,
          a.email,
          a.role,
          a.embedded_wallet_address,
          a.created_at,
          w.id AS wallet_id,
          w.available_balance,
          w.reserved_balance
        FROM accounts a
        JOIN idr_wallets w ON w.account_id = a.id
        WHERE a.dynamic_user_id = $1
        FOR SHARE
      `,
      [dynamicUserId]
    );

    const row = result.rows[0];

    if (!row) {
      return null;
    }

    return mapAccount(row, {
      id: row.wallet_id,
      available_balance: row.available_balance,
      reserved_balance: row.reserved_balance
    });
  });
}
