# INDORAXX — Crypto Paper-Trading Demo Simulator (IDR)

> **DEMO / SIMULATOR. No real money or crypto.**
> All balances, deposits, withdrawals, identity checks, and rewards in this application are simulated. There is **no blockchain or Web3 integration**, no real custody, no bank or payment gateway integration, and no real KYC provider. Do not send real funds, do not enter real personal or banking data, and do not reuse real passwords. Not a licensed exchange. Not affiliated with any bank, payment provider, or exchange.

## Overview

INDORAXX is a local full-stack paper-trading simulator built with React 19, Vite, Tailwind CSS v4, `lightweight-charts` v5, Express 5, `ws`, and Node.js 24 native `node:sqlite`.

### Implemented Features
- Local account auth (register, login, logout, `scrypt` password hashing, session cookies/Bearer tokens, login/register rate limiting)
- Public shared demo account (`demo@indoraxx.com` / `DemoPass123!` — password is in source code for local testing only)
- Local spot matching simulator (Limit, Market, Stop-Limit) with atomic SQLite balance locking and liquidity checks
- Optional external reference market feed (`data-api.binance.vision` USD(T) prices/klines/depth + `api.frankfurter.dev` ECB USD/IDR FX rate), with automatic fallback to local simulation (`INDORAXX_LIVE_FEED=false` to disable)
- Simulated virtual deposits (with per-request faucet cap), simulated withdrawals, simulated Earn positions (with lock-period enforcement), and server-side price alarms

## Running Locally

```bash
npm install && npm --prefix server install && npm --prefix client install
npm run dev       # API on http://127.0.0.1:4000, client on http://localhost:5173
npm run build     # Build server + client production bundles
npm start         # Serve built app on http://127.0.0.1:4000
npm test          # Run server test suite
```

### Environment Variables
- `HOST` (default `127.0.0.1`): Server bind address
- `PORT` (default `4000`): Server HTTP/WS port
- `CORS_ORIGINS`: Comma-separated allowlist (default: localhost/127.0.0.1 ports 5173 & 4000)
- `INDORAXX_LIVE_FEED` (default `true`): Set to `false` for pure offline simulation
- `INDORAXX_DB_PATH`: SQLite path (default `server/data/indoraxx.db`)

## Known Limitations
- **Simulator only / no Web3 or blockchain:** No on-chain wallets, smart contracts, private keys, or real transfers exist anywhere in this codebase.
- **Floating-point storage:** Balances, prices, and fees are stored as SQLite floating-point `REAL` rather than fixed-precision integer/decimal accounting; minor floating-point rounding drift is possible over very large trade counts.
- **Client bundle size:** The production JS bundle is ~585 kB (single chunk without route-level code splitting).
- **Simulated liquidity:** When external reference depth refreshes, resting book liquidity is replaced from the external snapshot, so demo orders do not have lasting market impact.
- **API keys disabled:** Programmatic API keys are not implemented in this demo (`POST /api/keys` returns `501`).
- **Shared demo account:** `demo@indoraxx.com` is a public shared test account with hardcoded credentials in [db.ts](server/src/db.ts); do not deploy publicly with sensitive data.
