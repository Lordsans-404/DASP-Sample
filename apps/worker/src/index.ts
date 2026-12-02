import { INDORAXX_CONFIG } from '@indoraxx/shared';

const requiredEnvironment = [
  'DATABASE_URL',
  'DYNAMIC_ENVIRONMENT_ID',
  'OP_SEPOLIA_RPC_URL'
] as const;

const missingEnvironment = requiredEnvironment.filter(
  (name) => !process.env[name]?.trim()
);

if (missingEnvironment.length > 0) {
  console.error(
    `[indoraxx-worker] missing environment variables: ${missingEnvironment.join(', ')}`
  );
  process.exit(1);
}

console.log(
  `[indoraxx-worker] ready for ${INDORAXX_CONFIG.network.name} conversion processing`
);

const heartbeat = setInterval(() => {
  console.log(`[indoraxx-worker] heartbeat ${new Date().toISOString()}`);
}, 60_000);

function shutdown(signal: string): void {
  console.log(`[indoraxx-worker] received ${signal}`);
  clearInterval(heartbeat);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
