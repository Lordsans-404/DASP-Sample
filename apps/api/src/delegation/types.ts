export interface DynamicEncryptedPayload {
  alg: string;
  ct: string;
  ek: string;
  iv: string;
  tag: string;
  kid?: string;
}

interface DynamicWebhookBase {
  environmentId: string;
  environmentName: string;
  eventId: string;
  eventName: string;
  messageId: string;
  timestamp: string;
  userId: string;
  webhookId: string;
}

export interface DelegationCreatedWebhook
  extends DynamicWebhookBase {
  eventName: 'wallet.delegation.created';
  data: {
    chain: string;
    encryptedDelegatedShare:
      DynamicEncryptedPayload;
    encryptedWalletApiKey:
      DynamicEncryptedPayload;
    publicKey: string;
    userId: string;
    walletId: string;
  };
}

export interface DelegationRevokedWebhook
  extends DynamicWebhookBase {
  eventName: 'wallet.delegation.revoked';
  data: {
    chain: string;
    publicKey: string;
    userId: string;
    walletId: string;
  };
}

export interface DelegationSignatureWebhook
  extends DynamicWebhookBase {
  eventName: 'wallet.delegation.signature';
  data: {
    publicKey: string;
    userId: string;
    walletId: string;
    message?: string;
    context?: unknown;
  };
}

export type DynamicDelegationWebhook =
  | DelegationCreatedWebhook
  | DelegationRevokedWebhook
  | DelegationSignatureWebhook;

const EVM_ADDRESS =
  /^0x[0-9a-fA-F]{40}$/;

function requireString(
  source: Record<string, unknown>,
  key: string
): string {
  const value = source[key];

  if (
    typeof value !== 'string' ||
    value.trim().length === 0
  ) {
    throw new Error(
      `Webhook field ${key} is required`
    );
  }

  return value;
}

function requireObject(
  value: unknown,
  field: string
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new Error(
      `Webhook field ${field} must be an object`
    );
  }

  return value as Record<string, unknown>;
}

function validateEncryptedPayload(
  value: unknown,
  field: string
): DynamicEncryptedPayload {
  const object = requireObject(value, field);

  return {
    alg: requireString(object, 'alg'),
    ct: requireString(object, 'ct'),
    ek: requireString(object, 'ek'),
    iv: requireString(object, 'iv'),
    tag: requireString(object, 'tag'),
    ...(typeof object.kid === 'string'
      ? { kid: object.kid }
      : {})
  };
}

export function parseDynamicDelegationWebhook(
  payload: unknown
): DynamicDelegationWebhook {
  const root = requireObject(payload, 'payload');
  const data = requireObject(root.data, 'data');

  const base = {
    environmentId:
      requireString(root, 'environmentId'),
    environmentName:
      requireString(root, 'environmentName'),
    eventId:
      requireString(root, 'eventId'),
    eventName:
      requireString(root, 'eventName'),
    messageId:
      requireString(root, 'messageId'),
    timestamp:
      requireString(root, 'timestamp'),
    userId:
      requireString(root, 'userId'),
    webhookId:
      requireString(root, 'webhookId')
  };

  const dataUserId =
    requireString(data, 'userId');

  if (base.userId !== dataUserId) {
    throw new Error(
      'Webhook userId does not match data.userId'
    );
  }

  const publicKey =
    requireString(data, 'publicKey');

  if (!EVM_ADDRESS.test(publicKey)) {
    throw new Error(
      'Webhook publicKey is not a valid EVM address'
    );
  }

  const commonData = {
    chain: requireString(data, 'chain'),
    publicKey,
    userId: dataUserId,
    walletId: requireString(data, 'walletId')
  };

  if (
    base.eventName ===
    'wallet.delegation.created'
  ) {
    return {
      ...base,
      eventName: base.eventName,
      data: {
        ...commonData,
        encryptedDelegatedShare:
          validateEncryptedPayload(
            data.encryptedDelegatedShare,
            'encryptedDelegatedShare'
          ),
        encryptedWalletApiKey:
          validateEncryptedPayload(
            data.encryptedWalletApiKey,
            'encryptedWalletApiKey'
          )
      }
    };
  }

  if (
    base.eventName ===
    'wallet.delegation.revoked'
  ) {
    return {
      ...base,
      eventName: base.eventName,
      data: commonData
    };
  }

  if (
    base.eventName ===
    'wallet.delegation.signature'
  ) {
    return {
      ...base,
      eventName: base.eventName,
      data: {
        ...commonData,
        ...(typeof data.message === 'string'
          ? { message: data.message }
          : {}),
        ...(data.context !== undefined
          ? { context: data.context }
          : {})
      }
    };
  }

  throw new Error(
    `Unsupported Dynamic event: ${base.eventName}`
  );
}
