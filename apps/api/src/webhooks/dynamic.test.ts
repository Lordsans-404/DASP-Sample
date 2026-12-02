import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  afterEach,
  beforeEach,
  test
} from 'node:test';
import { Hono } from 'hono';

process.env.DATABASE_URL ??=
  'postgresql://test:test@127.0.0.1:5432/test';

const { handleDynamicWebhook } =
  await import('./dynamic.js');

const app = new Hono();

app.post(
  '/api/webhooks/dynamic',
  handleDynamicWebhook
);

const originalEnvironmentId =
  process.env.DYNAMIC_ENVIRONMENT_ID;
const originalWebhookSecret =
  process.env.DYNAMIC_WEBHOOK_SECRET;

beforeEach(() => {
  process.env.DYNAMIC_ENVIRONMENT_ID =
    'test-dynamic-environment';
  delete process.env.DYNAMIC_WEBHOOK_SECRET;
});

afterEach(() => {
  if (originalEnvironmentId === undefined) {
    delete process.env.DYNAMIC_ENVIRONMENT_ID;
  } else {
    process.env.DYNAMIC_ENVIRONMENT_ID =
      originalEnvironmentId;
  }

  if (originalWebhookSecret === undefined) {
    delete process.env.DYNAMIC_WEBHOOK_SECRET;
  } else {
    process.env.DYNAMIC_WEBHOOK_SECRET =
      originalWebhookSecret;
  }
});

test('acknowledges Dynamic ping without a signature', async () => {
  const response = await app.request(
    '/api/webhooks/dynamic',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        eventName: 'ping',
        environmentId:
          'test-dynamic-environment'
      })
    }
  );

  assert.equal(response.status, 200);
});

test('rejects a Dynamic ping for another environment', async () => {
  const response = await app.request(
    '/api/webhooks/dynamic',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        eventName: 'ping',
        environmentId: 'another-environment'
      })
    }
  );

  assert.equal(response.status, 400);
});

test('continues requiring signatures for non-ping events', async () => {
  const response = await app.request(
    '/api/webhooks/dynamic',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        eventName: 'wallet.delegation.created'
      })
    }
  );

  assert.equal(response.status, 401);
});

test('acknowledges the subscribed offline recovery event after signature verification', async () => {
  const secret = 'test-dynamic-webhook-secret';
  const body = JSON.stringify({
    eventName: 'wallet.offlineRecovery.created',
    environmentId:
      'test-dynamic-environment'
  });
  const signature =
    'sha256=' +
    createHmac('sha256', secret)
      .update(body, 'utf8')
      .digest('hex');

  process.env.DYNAMIC_WEBHOOK_SECRET = secret;

  const response = await app.request(
    '/api/webhooks/dynamic',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-dynamic-signature-256': signature
      },
      body
    }
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true,
    ignored: true
  });
});
