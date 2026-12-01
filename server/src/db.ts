import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(__dirname, '../data/indoraxx.db');

export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { hash, salt: actualSalt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function initDatabase(dbPath: string = process.env.INDORAXX_DB_PATH ?? DEFAULT_DB_PATH): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      kyc_level INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      available REAL NOT NULL DEFAULT 0,
      locked REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, asset),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      pair_id TEXT NOT NULL,
      side TEXT NOT NULL,
      type TEXT NOT NULL,
      price REAL NOT NULL,
      stop_price REAL,
      stop_triggered INTEGER NOT NULL DEFAULT 0,
      amount REAL NOT NULL,
      filled REAL NOT NULL DEFAULT 0,
      remaining REAL NOT NULL,
      locked_remaining REAL NOT NULL DEFAULT 0,
      quote_spent REAL NOT NULL DEFAULT 0,
      fee REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_orders_user_status ON orders(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_orders_pair_status ON orders(pair_id, status);

    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      pair_id TEXT NOT NULL,
      price REAL NOT NULL,
      amount REAL NOT NULL,
      quote_volume REAL NOT NULL,
      side TEXT NOT NULL,
      buyer_order_id TEXT,
      seller_order_id TEXT,
      buyer_user_id TEXT,
      seller_user_id TEXT,
      fee REAL NOT NULL DEFAULT 0,
      buyer_fee REAL NOT NULL DEFAULT 0,
      seller_fee REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trades_pair_time ON trades(pair_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      asset TEXT NOT NULL,
      amount REAL NOT NULL,
      fee REAL NOT NULL DEFAULT 0,
      net_amount REAL NOT NULL,
      value_idr REAL,
      channel TEXT NOT NULL,
      destination TEXT NOT NULL DEFAULT '',
      reference_code TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_tx_user_time ON transactions(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS staking_positions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      amount REAL NOT NULL,
      apy REAL NOT NULL,
      lock_days INTEGER NOT NULL,
      accrued_reward REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      unlocks_at INTEGER NOT NULL,
      last_accrued_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS price_alarms (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      pair_id TEXT NOT NULL,
      target_price REAL NOT NULL,
      direction TEXT NOT NULL,
      triggered INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      triggered_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  runMigrations(db);
  purgeExpiredSessions(db);
  seedDemoAccount(db);
  return db;
}

function runMigrations(db: DatabaseSync): void {
  const orderCols = (db.prepare(`PRAGMA table_info(orders)`).all() as { name: string }[]).map((c) => c.name);
  if (!orderCols.includes('locked_remaining')) {
    db.exec(`ALTER TABLE orders ADD COLUMN locked_remaining REAL NOT NULL DEFAULT 0`);
    db.exec(`
      UPDATE orders
      SET locked_remaining = CASE
        WHEN status IN ('open', 'partial') THEN
          CASE WHEN side = 'buy' THEN remaining * price ELSE remaining END
        ELSE 0
      END
    `);
  }

  const tradeCols = (db.prepare(`PRAGMA table_info(trades)`).all() as { name: string }[]).map((c) => c.name);
  if (!tradeCols.includes('buyer_fee')) {
    db.exec(`ALTER TABLE trades ADD COLUMN buyer_fee REAL NOT NULL DEFAULT 0`);
  }
  if (!tradeCols.includes('seller_fee')) {
    db.exec(`ALTER TABLE trades ADD COLUMN seller_fee REAL NOT NULL DEFAULT 0`);
  }
  // Backfill legacy rows that only had `fee`
  db.exec(`
    UPDATE trades
    SET
      buyer_fee = CASE WHEN buyer_user_id IS NOT NULL AND buyer_fee = 0 THEN fee ELSE buyer_fee END,
      seller_fee = CASE WHEN seller_user_id IS NOT NULL AND seller_fee = 0 THEN fee ELSE seller_fee END
    WHERE fee > 0 AND buyer_fee = 0 AND seller_fee = 0
  `);

  const txCols = (db.prepare(`PRAGMA table_info(transactions)`).all() as { name: string }[]).map((c) => c.name);
  if (!txCols.includes('value_idr')) {
    db.exec(`ALTER TABLE transactions ADD COLUMN value_idr REAL`);
    db.exec(`UPDATE transactions SET value_idr = amount WHERE asset = 'IDR' AND value_idr IS NULL`);
  }
}

export function purgeExpiredSessions(db: DatabaseSync, now: number = Date.now()): number {
  const info = db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(now);
  return Number(info.changes ?? 0);
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function ensureWalletRow(db: DatabaseSync, userId: string, asset: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO wallets (user_id, asset, available, locked) VALUES (?, ?, 0, 0)`
  ).run(userId, asset.toUpperCase());
}

export function creditWallet(db: DatabaseSync, userId: string, asset: string, amount: number): void {
  const sym = asset.toUpperCase();
  ensureWalletRow(db, userId, sym);
  db.prepare(`UPDATE wallets SET available = available + ? WHERE user_id = ? AND asset = ?`).run(
    amount,
    userId,
    sym
  );
}

export function seedStarterBalances(db: DatabaseSync, userId: string): void {
  const starter: [string, number][] = [
    ['IDR', 250_000_000],
    ['BTC', 0.045],
    ['ETH', 1.25],
    ['USDT', 2500],
    ['SOL', 18],
    ['XRP', 1200],
    ['DOGE', 8500],
    ['SUI', 350],
  ];
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO wallets (user_id, asset, available, locked) VALUES (?, ?, ?, 0)`
  );
  for (const [asset, amt] of starter) {
    stmt.run(userId, asset, amt);
  }
}

function seedDemoAccount(db: DatabaseSync): void {
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get('demo@indoraxx.com') as
    | { id: string }
    | undefined;
  if (existing) return;

  const userId = 'usr_demo_operator';
  const { hash, salt } = hashPassword('DemoPass123!');
  const now = Date.now();

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO users (id, email, username, password_hash, salt, full_name, phone, kyc_level, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, 'demo@indoraxx.com', 'operator_id', hash, salt, 'Shared Demo Account', '', 2, now);

    seedStarterBalances(db, userId);

    db.prepare(
      `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, value_idr, channel, destination, reference_code, status, created_at)
       VALUES (?, ?, 'deposit', 'IDR', 250000000, 0, 250000000, 250000000, 'DEMO_BANK_A', 'DEMO-NO-REAL-DESTINATION', 'DEMO-IDR-INIT01', 'simulated', ?)`
    ).run(`tx_${crypto.randomBytes(6).toString('hex')}`, userId, now - 3600_000);
  });
}
