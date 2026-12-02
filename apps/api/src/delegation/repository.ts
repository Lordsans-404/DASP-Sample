import type {
  DelegationCreatedWebhook,
  DelegationRevokedWebhook,
  DelegationSignatureWebhook
} from './types.js';
import {
  encryptDelegatedMaterial
} from './crypto.js';
import { inTransaction } from '../database/client.js';

export interface DecryptedDelegation {
  delegatedShare: unknown;
  walletApiKey: string;
}

async function findCanonicalOwner(
  dynamicUserId: string,
  publicKey: string
): Promise<{
  accountId: string;
}> {
  return inTransaction(async (client) => {
    const result = await client.query<{
      id: string;
    }>(
      `
        SELECT id
        FROM accounts
        WHERE
          role = 'OWNER'
          AND dynamic_user_id = $1
          AND LOWER(embedded_wallet_address) =
              LOWER($2)
        FOR SHARE
      `,
      [dynamicUserId, publicKey]
    );

    if (result.rowCount !== 1) {
      throw new Error(
        'Delegation does not belong to the canonical treasury owner'
      );
    }

    return {
      accountId: result.rows[0].id
    };
  });
}

export async function persistDelegationCreated(
  event: DelegationCreatedWebhook,
  decrypted: DecryptedDelegation
): Promise<'PROCESSED' | 'DUPLICATE'> {
  const owner = await findCanonicalOwner(
    event.data.userId,
    event.data.publicKey
  );

  return inTransaction(async (client) => {
    const eventInsert = await client.query(
      `
        INSERT INTO dynamic_webhook_events (
          event_id,
          message_id,
          webhook_id,
          event_name,
          environment_id,
          dynamic_user_id,
          event_timestamp,
          processing_status
        )
        VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, 'PROCESSED'
        )
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `,
      [
        event.eventId,
        event.messageId,
        event.webhookId,
        event.eventName,
        event.environmentId,
        event.userId,
        event.timestamp
      ]
    );

    if (eventInsert.rowCount === 0) {
      return 'DUPLICATE';
    }

    const shareEnvelope =
      encryptDelegatedMaterial(
        JSON.stringify(decrypted.delegatedShare)
      );

    const apiKeyEnvelope =
      encryptDelegatedMaterial(
        decrypted.walletApiKey
      );

    await client.query(
      `
        INSERT INTO treasury_delegations (
          owner_account_id,
          dynamic_user_id,
          wallet_id,
          public_key,
          chain,
          status,
          delegated_share_envelope,
          wallet_api_key_envelope,
          created_event_id,
          delegated_at
        )
        VALUES (
          $1, $2, $3, $4, $5,
          'ACTIVE',
          $6::JSONB,
          $7::JSONB,
          $8,
          $9
        )
        ON CONFLICT (wallet_id)
        DO UPDATE SET
          owner_account_id =
            EXCLUDED.owner_account_id,
          dynamic_user_id =
            EXCLUDED.dynamic_user_id,
          public_key =
            EXCLUDED.public_key,
          chain =
            EXCLUDED.chain,
          status = 'ACTIVE',
          delegated_share_envelope =
            EXCLUDED.delegated_share_envelope,
          wallet_api_key_envelope =
            EXCLUDED.wallet_api_key_envelope,
          created_event_id =
            EXCLUDED.created_event_id,
          revoked_event_id = NULL,
          delegated_at =
            EXCLUDED.delegated_at,
          revoked_at = NULL,
          updated_at = NOW()
      `,
      [
        owner.accountId,
        event.data.userId,
        event.data.walletId,
        event.data.publicKey,
        event.data.chain,
        JSON.stringify(shareEnvelope),
        JSON.stringify(apiKeyEnvelope),
        event.eventId,
        event.timestamp
      ]
    );

    return 'PROCESSED';
  });
}

export async function persistDelegationRevoked(
  event: DelegationRevokedWebhook
): Promise<'PROCESSED' | 'DUPLICATE'> {
  await findCanonicalOwner(
    event.data.userId,
    event.data.publicKey
  );

  return inTransaction(async (client) => {
    const eventInsert = await client.query(
      `
        INSERT INTO dynamic_webhook_events (
          event_id,
          message_id,
          webhook_id,
          event_name,
          environment_id,
          dynamic_user_id,
          event_timestamp,
          processing_status
        )
        VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, 'PROCESSED'
        )
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `,
      [
        event.eventId,
        event.messageId,
        event.webhookId,
        event.eventName,
        event.environmentId,
        event.userId,
        event.timestamp
      ]
    );

    if (eventInsert.rowCount === 0) {
      return 'DUPLICATE';
    }

    const update = await client.query(
      `
        UPDATE treasury_delegations
        SET
          status = 'REVOKED',
          delegated_share_envelope = NULL,
          wallet_api_key_envelope = NULL,
          revoked_event_id = $2,
          revoked_at = $3,
          updated_at = NOW()
        WHERE
          wallet_id = $1
          AND dynamic_user_id = $4
          AND LOWER(public_key) = LOWER($5)
          AND status = 'ACTIVE'
      `,
      [
        event.data.walletId,
        event.eventId,
        event.timestamp,
        event.data.userId,
        event.data.publicKey
      ]
    );

    if (update.rowCount !== 1) {
      throw new Error(
        'Active treasury delegation was not found'
      );
    }

    return 'PROCESSED';
  });
}

export async function persistIgnoredSignature(
  event: DelegationSignatureWebhook
): Promise<'IGNORED' | 'DUPLICATE'> {
  return inTransaction(async (client) => {
    const result = await client.query(
      `
        INSERT INTO dynamic_webhook_events (
          event_id,
          message_id,
          webhook_id,
          event_name,
          environment_id,
          dynamic_user_id,
          event_timestamp,
          processing_status
        )
        VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, 'IGNORED'
        )
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `,
      [
        event.eventId,
        event.messageId,
        event.webhookId,
        event.eventName,
        event.environmentId,
        event.userId,
        event.timestamp
      ]
    );

    return result.rowCount === 0
      ? 'DUPLICATE'
      : 'IGNORED';
  });
}
