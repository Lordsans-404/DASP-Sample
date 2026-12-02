import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual
} from 'node:crypto';

export interface EncryptedEnvelope {
  algorithm: 'aes-256-gcm';
  version: 1;
  iv: string;
  ciphertext: string;
  authTag: string;
}

function requireStorageKey(): Buffer {
  const encoded =
    process.env.DYNAMIC_DELEGATION_STORAGE_KEY_BASE64?.trim();

  if (!encoded) {
    throw new Error(
      'DYNAMIC_DELEGATION_STORAGE_KEY_BASE64 is required'
    );
  }

  const key = Buffer.from(encoded, 'base64');

  if (key.length !== 32) {
    throw new Error(
      'Delegation storage key must decode to 32 bytes'
    );
  }

  return key;
}

export function verifyDynamicWebhookSignature(
  rawBody: string,
  receivedSignature: string | undefined
): boolean {
  const secret =
    process.env.DYNAMIC_WEBHOOK_SECRET?.trim();

  if (!secret || !receivedSignature) {
    return false;
  }

  const calculatedDigest = createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');

  const trusted = Buffer.from(
    `sha256=${calculatedDigest}`,
    'ascii'
  );

  const received = Buffer.from(
    receivedSignature,
    'ascii'
  );

  if (trusted.length !== received.length) {
    return false;
  }

  return timingSafeEqual(trusted, received);
}

export function encryptDelegatedMaterial(
  plaintext: string
): EncryptedEnvelope {
  const key = requireStorageKey();
  const iv = randomBytes(12);

  const cipher = createCipheriv(
    'aes-256-gcm',
    key,
    iv
  );

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final()
  ]);

  const authTag = cipher.getAuthTag();

  return {
    algorithm: 'aes-256-gcm',
    version: 1,
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    authTag: authTag.toString('base64')
  };
}

export function decryptDelegatedMaterial(
  envelope: EncryptedEnvelope
): string {
  if (
    envelope.algorithm !== 'aes-256-gcm' ||
    envelope.version !== 1
  ) {
    throw new Error(
      'Unsupported delegated material envelope'
    );
  }

  const decipher = createDecipheriv(
    'aes-256-gcm',
    requireStorageKey(),
    Buffer.from(envelope.iv, 'base64')
  );

  decipher.setAuthTag(
    Buffer.from(envelope.authTag, 'base64')
  );

  return Buffer.concat([
    decipher.update(
      Buffer.from(envelope.ciphertext, 'base64')
    ),
    decipher.final()
  ]).toString('utf8');
}
