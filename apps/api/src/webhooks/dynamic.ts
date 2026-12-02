import {
  constants,
  createDecipheriv,
  privateDecrypt
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Context } from 'hono';
import {
  verifyDynamicWebhookSignature
} from '../delegation/crypto.js';
import {
  persistDelegationCreated,
  persistDelegationRevoked,
  persistIgnoredSignature
} from '../delegation/repository.js';
import {
  parseDynamicDelegationWebhook
} from '../delegation/types.js';

interface EncryptedHybridPayload {
  alg: string;
  ct: string;
  ek: string;
  iv: string;
  tag: string;
  kid?: string;
}

function isWebhookPayload(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function decodeBase64Url(value: string): Buffer {
  const normalized = value
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  const padding =
    normalized.length % 4 === 0
      ? ''
      : '='.repeat(4 - (normalized.length % 4));

  return Buffer.from(
    normalized + padding,
    'base64'
  );
}

function requirePrivateKey(): string {
  const inlinePem =
    process.env
      .DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PEM
      ?.trim();

  if (inlinePem) {
    return inlinePem.replace(/\\n/g, '\n');
  }

  const configuredPath =
    process.env
      .DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PATH
      ?.trim();

  if (!configuredPath) {
    throw new Error(
      'DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PEM or ' +
      'DYNAMIC_DELEGATED_RSA_PRIVATE_KEY_PATH is required'
    );
  }

  const privateKeyPath = isAbsolute(configuredPath)
    ? configuredPath
    : resolve(process.cwd(), configuredPath);

  return readFileSync(
    privateKeyPath,
    'utf8'
  );
}

function decryptHybridPayload(
  payload: EncryptedHybridPayload,
  privateKeyPem: string
): string {
  if (
    payload.alg !== 'HYBRID-RSA-AES-256'
  ) {
    throw new Error(
      `Unsupported delegated encryption algorithm: ${payload.alg}`
    );
  }

  const contentEncryptionKey = privateDecrypt(
    {
      key: privateKeyPem,
      padding:
        constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256'
    },
    decodeBase64Url(payload.ek)
  );

  if (contentEncryptionKey.length !== 32) {
    throw new Error(
      'Delegated content-encryption key must be 32 bytes'
    );
  }

  const decipher = createDecipheriv(
    'aes-256-gcm',
    contentEncryptionKey,
    decodeBase64Url(payload.iv)
  );

  decipher.setAuthTag(
    decodeBase64Url(payload.tag)
  );

  return Buffer.concat([
    decipher.update(
      decodeBase64Url(payload.ct)
    ),
    decipher.final()
  ]).toString('utf8');
}

function decryptDelegationPayloads(
  encryptedDelegatedShare:
    EncryptedHybridPayload,
  encryptedWalletApiKey:
    EncryptedHybridPayload
): {
  decryptedDelegatedShare: unknown;
  decryptedWalletApiKey: string;
} {
  const privateKeyPem = requirePrivateKey();

  const delegatedShareJson =
    decryptHybridPayload(
      encryptedDelegatedShare,
      privateKeyPem
    );

  const decryptedWalletApiKey =
    decryptHybridPayload(
      encryptedWalletApiKey,
      privateKeyPem
    );

  return {
    decryptedDelegatedShare:
      JSON.parse(delegatedShareJson) as unknown,
    decryptedWalletApiKey
  };
}

export async function handleDynamicWebhook(
  context: Context
): Promise<Response> {
  const rawBody = await context.req.text();
  const signature = context.req.header(
    'x-dynamic-signature-256'
  );

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    if (
      !verifyDynamicWebhookSignature(
        rawBody,
        signature
      )
    ) {
      return context.json(
        { error: 'Invalid webhook signature' },
        401
      );
    }

    return context.json(
      { error: 'Invalid JSON payload' },
      400
    );
  }

  if (
    isWebhookPayload(parsedJson) &&
    parsedJson.eventName === 'ping'
  ) {
    const expectedEnvironmentId =
      process.env.DYNAMIC_ENVIRONMENT_ID?.trim();

    if (
      !expectedEnvironmentId ||
      parsedJson.environmentId !==
        expectedEnvironmentId
    ) {
      return context.json(
        {
          error:
            'Webhook environment does not match'
        },
        400
      );
    }

    return context.json({ received: true });
  }

  if (
    !verifyDynamicWebhookSignature(
      rawBody,
      signature
    )
  ) {
    return context.json(
      { error: 'Invalid webhook signature' },
      401
    );
  }

  if (
    isWebhookPayload(parsedJson) &&
    parsedJson.eventName ===
      'wallet.offlineRecovery.created'
  ) {
    const expectedEnvironmentId =
      process.env.DYNAMIC_ENVIRONMENT_ID?.trim();

    if (
      !expectedEnvironmentId ||
      parsedJson.environmentId !==
        expectedEnvironmentId
    ) {
      return context.json(
        {
          error:
            'Webhook environment does not match'
        },
        400
      );
    }

    console.info(
      '[indoraxx-api] Ignoring Dynamic offline recovery event'
    );

    return context.json({
      received: true,
      ignored: true
    });
  }

  try {
    const event =
      parseDynamicDelegationWebhook(parsedJson);

    const expectedEnvironmentId =
      process.env.DYNAMIC_ENVIRONMENT_ID?.trim();

    if (
      !expectedEnvironmentId ||
      event.environmentId !==
        expectedEnvironmentId
    ) {
      return context.json(
        {
          error:
            'Webhook environment does not match'
        },
        400
      );
    }

    const expectedOwner =
      process.env.OWNER_DYNAMIC_USER_ID?.trim();

    const expectedTreasury =
      process.env
        .TREASURY_WALLET_ADDRESS
        ?.trim()
        .toLowerCase();

    if (
      !expectedOwner ||
      !expectedTreasury ||
      event.userId !== expectedOwner ||
      event.data.userId !== expectedOwner ||
      event.data.publicKey.toLowerCase() !==
        expectedTreasury
    ) {
      return context.json(
        {
          error:
            'Webhook does not belong to canonical treasury owner'
        },
        403
      );
    }

    if (
      event.eventName ===
      'wallet.delegation.created'
    ) {
      if (
        event.data.chain.toUpperCase() !== 'EVM'
      ) {
        return context.json(
          { error: 'Only EVM delegation is supported' },
          400
        );
      }
      const {
        decryptedDelegatedShare,
        decryptedWalletApiKey
      } = decryptDelegationPayloads(
        event.data.encryptedDelegatedShare,
        event.data.encryptedWalletApiKey
      );

      const result =
        await persistDelegationCreated(
          event,
          {
            delegatedShare:
              decryptedDelegatedShare,
            walletApiKey:
              decryptedWalletApiKey
          }
        );

      return context.json({
        received: true,
        result
      });
    }

    if (
      event.eventName ===
      'wallet.delegation.revoked'
    ) {
      if (
        event.data.chain.toUpperCase() !== 'EVM'
      ) {
        return context.json(
          { error: 'Only EVM delegation is supported' },
          400
        );
      }

      const result =
        await persistDelegationRevoked(event);

      return context.json({
        received: true,
        result
      });
    }

    const result =
      await persistIgnoredSignature(event);

    return context.json({
      received: true,
      result
    });
  } catch (error) {
    console.error(
      '[indoraxx-api] Dynamic webhook processing failed',
      error
    );

    return context.json(
      {
        error:
          'Dynamic webhook processing failed'
      },
      500
    );
  }
}
