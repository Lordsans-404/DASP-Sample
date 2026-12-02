import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface DynamicIdentity {
  dynamicUserId: string;
  email: string | null;
  scope: string[];
}

const environmentId = process.env.DYNAMIC_ENVIRONMENT_ID?.trim();
const configuredJwksUrl = process.env.DYNAMIC_JWKS_URL?.trim();

if (!environmentId) {
  throw new Error('DYNAMIC_ENVIRONMENT_ID is required');
}

const jwksUrl =
  configuredJwksUrl ??
  `https://app.dynamicauth.com/api/v0/sdk/${environmentId}/.well-known/jwks`;

const jwks = createRemoteJWKSet(new URL(jwksUrl));

export async function verifyDynamicAccessToken(
  authorizationHeader: string | undefined
): Promise<DynamicIdentity> {
  if (!authorizationHeader?.startsWith('Bearer ')) {
    throw new Error('Missing bearer token');
  }

  const token = authorizationHeader.slice(7).trim();

  if (!token) {
    throw new Error('Missing bearer token');
  }

  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ['RS256']
  });

  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('Dynamic token subject is missing');
  }

  if (
    typeof payload.environment_id === 'string' &&
    payload.environment_id !== environmentId
  ) {
    throw new Error('Dynamic token environment does not match');
  }

  const scope =
    typeof payload.scope === 'string'
      ? payload.scope.split(/\s+/).filter(Boolean)
      : [];

  if (!scope.includes('user:basic')) {
    throw new Error('Dynamic token does not include user:basic scope');
  }

  return {
    dynamicUserId: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    scope
  };
}
