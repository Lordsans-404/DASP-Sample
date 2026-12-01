import crypto from 'node:crypto';
import { Router, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import {
  ASSET_META,
  EARN_PRODUCTS,
  IDR_PAYMENT_CHANNELS,
  IDR_WITHDRAW_BANKS,
} from '../data/markets.js';
import { creditWallet, ensureWalletRow, runInTransaction } from '../db.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import { AuthedRequest } from '../middleware/auth.js';

const MAX_DEMO_DEPOSIT_IDR = 10_000_000_000; // Rp 10B virtual cap per demo deposit request
const MAX_DEMO_DEPOSIT_24H_IDR = 50_000_000_000; // Rp 50B cumulative virtual cap per 24h per user (P3-6)
const DAY_MS = 24 * 60 * 60 * 1000;

function asBodyObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function parsePositiveNumber(val: unknown): number | null {
  if (typeof val !== 'number' && (typeof val !== 'string' || val.trim() === '')) return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function computeAccruedReward(amount: number, apy: number, elapsedMs: number): number {
  const yearMs = 365 * 24 * 60 * 60 * 1000;
  return amount * (apy / 100) * (elapsedMs / yearMs);
}

export function createWalletRouter(
  db: DatabaseSync,
  engine: MatchingEngine,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void
): Router {
  const router = Router();

  router.get('/wallets', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`SELECT asset, available, locked FROM wallets WHERE user_id = ?`)
      .all(req.user!.id) as { asset: string; available: number; locked: number }[];

    const balMap = new Map<string, { available: number; locked: number }>();
    for (const r of rows) {
      balMap.set(r.asset.toUpperCase(), { available: Number(r.available), locked: Number(r.locked) });
    }

    const stakedRows = db
      .prepare(
        `SELECT asset, SUM(amount) AS total FROM staking_positions WHERE user_id = ? AND status = 'active' GROUP BY asset`
      )
      .all(req.user!.id) as { asset: string; total: number }[];
    const stakedMap = new Map<string, number>();
    for (const sr of stakedRows) {
      stakedMap.set(sr.asset.toUpperCase(), Number(sr.total));
    }

    const btcIdr = engine.getAssetPriceInIdrOrNull('BTC');
    let totalIdr = 0;
    let availableIdr = 0;
    const unavailableAssets: string[] = [];

    const assets = [...ASSET_META.entries()].map(([symbol, meta]) => {
      const bal = balMap.get(symbol) ?? { available: 0, locked: 0 };
      const staked = stakedMap.get(symbol) ?? 0;
      const total = bal.available + bal.locked + staked;
      const priceIdr = engine.getAssetPriceInIdrOrNull(symbol);
      const priceUnavailable = priceIdr === null;
      const valueIdr = priceIdr !== null ? total * priceIdr : null;
      if (valueIdr !== null) {
        totalIdr += valueIdr;
      } else if (total > 0) {
        unavailableAssets.push(symbol);
      }
      if (symbol === 'IDR') availableIdr = bal.available;

      const ticker = symbol === 'IDR' ? null : engine.getTicker(`${symbol.toLowerCase()}_idr`);

      return {
        asset: symbol,
        name: meta.name,
        color: meta.color,
        available: bal.available,
        locked: bal.locked,
        staked,
        total,
        priceIdr,
        valueIdr,
        priceUnavailable,
        changePercent24h: ticker && ticker.dataSource !== 'unavailable' ? ticker.changePercent24h : 0,
        networks: meta.networks,
      };
    });

    assets.sort((a, b) => {
      if (a.asset === 'IDR') return -1;
      if (b.asset === 'IDR') return 1;
      return (b.valueIdr ?? -1) - (a.valueIdr ?? -1);
    });

    res.json({
      simulated: true,
      summary: {
        totalIdr,
        totalBtc: btcIdr !== null && btcIdr > 0 ? totalIdr / btcIdr : null,
        availableIdr,
        hasUnavailablePrices: unavailableAssets.length > 0,
        unavailableAssets,
      },
      assets,
    });
  });

  // Simulated demo deposit (virtual faucet with per-request + 24h cumulative cap — no real transfer)
  router.post('/wallets/deposit', requireAuth, (req: AuthedRequest, res) => {
    const body = asBodyObject(req.body);
    const { asset, amount, channel } = body;
    if (asset !== undefined && typeof asset !== 'string') {
      res.status(400).json({ error: 'asset must be a string' });
      return;
    }
    if (channel !== undefined && typeof channel !== 'string') {
      res.status(400).json({ error: 'channel must be a string' });
      return;
    }

    const sym = (asset ?? 'IDR').trim().toUpperCase();
    const numAmt = parsePositiveNumber(amount);

    if (!ASSET_META.has(sym)) {
      res.status(400).json({ error: `Unsupported asset: ${sym}` });
      return;
    }
    if (numAmt === null) {
      res.status(400).json({ error: 'Valid virtual deposit amount is required' });
      return;
    }

    // Per-request faucet cap (A4 + R2-4)
    const priceIdr = engine.getAssetPriceInIdrOrNull(sym);
    if (priceIdr === null) {
      res.status(400).json({
        error: `Reference price for ${sym} is currently unavailable; virtual deposit paused until feed recovers`,
      });
      return;
    }
    const estValueIdr = numAmt * priceIdr;
    if (estValueIdr > MAX_DEMO_DEPOSIT_IDR) {
      const maxAssetAmt = Number((MAX_DEMO_DEPOSIT_IDR / priceIdr).toPrecision(4));
      res.status(400).json({
        error: `Demo deposit exceeds per-request maximum (Rp ${MAX_DEMO_DEPOSIT_IDR.toLocaleString('id-ID')} equivalent / ~${maxAssetAmt} ${sym})`,
      });
      return;
    }

    // P3-6 & R3-5: Cumulative 24h demo faucet cap per user using persisted deposit IDR valuation (never fallback to || 1)
    const recentDeposits = db
      .prepare(
        `SELECT asset, amount, value_idr FROM transactions WHERE user_id = ? AND type = 'deposit' AND channel != 'DEMO_STARTER' AND created_at > ?`
      )
      .all(req.user!.id, Date.now() - DAY_MS) as { asset: string; amount: number; value_idr: number | null }[];
    let used24hIdr = 0;
    for (const d of recentDeposits) {
      if (d.value_idr !== null && d.value_idr !== undefined && Number.isFinite(Number(d.value_idr)) && Number(d.value_idr) >= 0) {
        used24hIdr += Number(d.value_idr);
        continue;
      }
      const p = engine.getAssetPriceInIdrOrNull(String(d.asset));
      if (p === null) {
        res.status(409).json({
          error: `Cannot verify 24h virtual faucet cap while reference price for earlier ${String(d.asset)} deposit is unavailable; virtual deposit paused until feed recovers`,
        });
        return;
      }
      used24hIdr += Number(d.amount) * p;
    }
    if (used24hIdr + estValueIdr > MAX_DEMO_DEPOSIT_24H_IDR) {
      res.status(400).json({
        error: `Demo deposit exceeds 24h cumulative virtual faucet cap (Rp ${MAX_DEMO_DEPOSIT_24H_IDR.toLocaleString('id-ID')} equivalent)`,
      });
      return;
    }

    let fee = 0;
    let channelId = channel ?? (sym === 'IDR' ? 'DEMO_BANK_A' : 'DEMO_NET');

    if (sym === 'IDR') {
      const ch = IDR_PAYMENT_CHANNELS.find((c) => c.id === channelId);
      if (!ch) {
        res.status(400).json({ error: 'Invalid demo deposit channel' });
        return;
      }
      if (numAmt < ch.minDeposit) {
        res.status(400).json({ error: `Minimum virtual IDR deposit is Rp ${ch.minDeposit.toLocaleString('id-ID')}` });
        return;
      }
      fee = ch.fee > 0 && ch.fee < 1 ? Math.round(numAmt * ch.fee) : ch.fee;
    } else {
      const meta = ASSET_META.get(sym)!;
      if (channel && !meta.networks.some((n) => n.id === channel)) {
        res.status(400).json({ error: `Invalid simulated network "${channel}" for ${sym}` });
        return;
      }
      channelId = channel ?? meta.networks[0]?.id ?? 'DEMO_NET';
    }

    // Never store anything resembling a real bank VA or 0x address (A3)
    const destination = 'DEMO-NO-REAL-DESTINATION';
    const netAmount = Math.max(0, numAmt - fee);
    const txId = `tx_${crypto.randomBytes(7).toString('hex')}`;
    const refCode = `DEMO-DEP-${sym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = Date.now();

    runInTransaction(db, () => {
      creditWallet(db, req.user!.id, sym, netAmount);
      db.prepare(
        `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, value_idr, channel, destination, reference_code, status, created_at)
         VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, 'simulated', ?)`
      ).run(txId, req.user!.id, sym, numAmt, fee, netAmount, estValueIdr, channelId, destination, refCode, now);
    });

    res.status(201).json({
      simulated: true,
      transaction: {
        id: txId,
        type: 'deposit',
        asset: sym,
        amount: numAmt,
        fee,
        netAmount,
        channel: channelId,
        destination,
        referenceCode: refCode,
        status: 'simulated',
        createdAt: now,
      },
    });
  });

  // Simulated demo withdrawal (no real bank or blockchain transfer)
  router.post('/wallets/withdraw', requireAuth, (req: AuthedRequest, res) => {
    const body = asBodyObject(req.body);
    const { asset, amount, channel } = body;
    if (asset !== undefined && typeof asset !== 'string') {
      res.status(400).json({ error: 'asset must be a string' });
      return;
    }
    if (channel !== undefined && typeof channel !== 'string') {
      res.status(400).json({ error: 'channel must be a string' });
      return;
    }

    const sym = (asset ?? 'IDR').trim().toUpperCase();
    const numAmt = parsePositiveNumber(amount);

    if (!ASSET_META.has(sym)) {
      res.status(400).json({ error: `Unsupported asset: ${sym}` });
      return;
    }
    if (numAmt === null) {
      res.status(400).json({ error: 'Valid simulated withdrawal amount is required' });
      return;
    }

    let fee = 0;
    const channelId = (channel ?? '').trim();

    if (sym === 'IDR') {
      const bank = IDR_WITHDRAW_BANKS.find((b) => b.id === channelId);
      if (!bank) {
        res.status(400).json({ error: 'Select a valid demo bank channel' });
        return;
      }
      if (numAmt < 100_000) {
        res.status(400).json({ error: 'Minimum simulated IDR withdrawal is Rp 100.000' });
        return;
      }
      fee = bank.fee;
    } else {
      // C1: reject invalid or missing withdrawal network with HTTP 400 (never silently fall back)
      const meta = ASSET_META.get(sym)!;
      const net = meta.networks.find((n) => n.id === channelId);
      if (!net) {
        res.status(400).json({
          error: `Invalid withdrawal network "${channelId || '(empty)'}" for ${sym}. Allowed: ${meta.networks
            .map((n) => n.id)
            .join(', ')}`,
        });
        return;
      }
      if (numAmt < net.minWithdraw) {
        res.status(400).json({ error: `Minimum simulated withdrawal is ${net.minWithdraw} ${sym}` });
        return;
      }
      fee = net.withdrawFee;
    }

    if (numAmt <= fee) {
      res.status(400).json({ error: `Amount must exceed simulated fee (${fee} ${sym})` });
      return;
    }

    // Store safe fixed demo destination — never persist potentially real user bank/wallet details
    const safeDestination = 'DEMO-NO-REAL-DESTINATION';
    const netAmount = numAmt - fee;
    const txId = `tx_${crypto.randomBytes(7).toString('hex')}`;
    const refCode = `DEMO-WD-${sym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = Date.now();

    try {
      runInTransaction(db, () => {
        ensureWalletRow(db, req.user!.id, sym);
        const bal = db
          .prepare(`SELECT available FROM wallets WHERE user_id = ? AND asset = ?`)
          .get(req.user!.id, sym) as { available: number };
        if (bal.available + 1e-10 < numAmt) {
          throw new Error(`Insufficient virtual ${sym} available balance`);
        }
        db.prepare(`UPDATE wallets SET available = available - ? WHERE user_id = ? AND asset = ?`).run(
          numAmt,
          req.user!.id,
          sym
        );
        db.prepare(
          `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
           VALUES (?, ?, 'withdraw', ?, ?, ?, ?, ?, ?, ?, 'simulated', ?)`
        ).run(txId, req.user!.id, sym, numAmt, fee, netAmount, channelId, safeDestination, refCode, now);
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Simulated withdrawal failed' });
      return;
    }

    res.status(201).json({
      simulated: true,
      transaction: {
        id: txId,
        type: 'withdraw',
        asset: sym,
        amount: numAmt,
        fee,
        netAmount,
        channel: channelId,
        destination: safeDestination,
        referenceCode: refCode,
        status: 'simulated',
        createdAt: now,
      },
    });
  });

  router.get('/wallets/transactions', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`)
      .all(req.user!.id) as Record<string, unknown>[];

    res.json({
      transactions: rows.map((r) => ({
        id: String(r.id),
        type: String(r.type),
        asset: String(r.asset),
        amount: Number(r.amount),
        fee: Number(r.fee),
        netAmount: Number(r.net_amount),
        channel: String(r.channel),
        destination: String(r.destination),
        referenceCode: String(r.reference_code),
        status: 'simulated',
        createdAt: Number(r.created_at),
      })),
    });
  });

  // Simulated Earn / Staking
  router.get('/earn/products', (_req, res) => {
    res.json({
      simulated: true,
      products: EARN_PRODUCTS.map((p) => ({
        ...p,
        priceIdr: engine.getAssetPriceInIdrOrNull(p.asset),
      })),
    });
  });

  router.get('/earn/positions', requireAuth, (req: AuthedRequest, res) => {
    const now = Date.now();
    const rows = db
      .prepare(`SELECT * FROM staking_positions WHERE user_id = ? ORDER BY status ASC, started_at DESC`)
      .all(req.user!.id) as Record<string, unknown>[];

    const positions = rows.map((r) => {
      const amount = Number(r.amount);
      const apy = Number(r.apy);
      const status = String(r.status);
      const lastAccrued = Number(r.last_accrued_at);
      const liveDelta = status === 'active' ? computeAccruedReward(amount, apy, Math.max(0, now - lastAccrued)) : 0;
      const totalAccrued = Number(r.accrued_reward) + liveDelta;
      const asset = String(r.asset);
      const priceIdr = engine.getAssetPriceInIdrOrNull(asset);
      const priceUnavailable = priceIdr === null;

      return {
        id: String(r.id),
        productId: String(r.product_id),
        asset,
        amount,
        apy,
        lockDays: Number(r.lock_days),
        accruedReward: totalAccrued,
        valueIdr: priceIdr !== null ? (amount + totalAccrued) * priceIdr : null,
        priceUnavailable,
        status,
        startedAt: Number(r.started_at),
        unlocksAt: Number(r.unlocks_at),
      };
    });

    res.json({ simulated: true, positions });
  });

  router.post('/earn/stake', requireAuth, (req: AuthedRequest, res) => {
    const body = asBodyObject(req.body);
    const { productId, amount } = body;
    if (typeof productId !== 'string') {
      res.status(400).json({ error: 'Invalid simulated Earn product' });
      return;
    }
    const product = EARN_PRODUCTS.find((p) => p.id === productId);
    if (!product) {
      res.status(400).json({ error: 'Invalid simulated Earn product' });
      return;
    }
    const numAmt = parsePositiveNumber(amount);
    if (numAmt === null || numAmt < product.minStake) {
      res.status(400).json({ error: `Minimum simulated stake is ${product.minStake} ${product.asset}` });
      return;
    }

    const posId = `stk_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const unlocksAt = product.lockDays > 0 ? now + product.lockDays * 86400_000 : now;

    try {
      runInTransaction(db, () => {
        ensureWalletRow(db, req.user!.id, product.asset);
        const bal = db
          .prepare(`SELECT available FROM wallets WHERE user_id = ? AND asset = ?`)
          .get(req.user!.id, product.asset) as { available: number };
        if (bal.available + 1e-10 < numAmt) {
          throw new Error(`Insufficient virtual ${product.asset} balance`);
        }
        db.prepare(`UPDATE wallets SET available = available - ? WHERE user_id = ? AND asset = ?`).run(
          numAmt,
          req.user!.id,
          product.asset
        );
        db.prepare(
          `INSERT INTO staking_positions (id, user_id, product_id, asset, amount, apy, lock_days, accrued_reward, status, started_at, unlocks_at, last_accrued_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?, ?)`
        ).run(posId, req.user!.id, product.id, product.asset, numAmt, product.apy, product.lockDays, now, unlocksAt, now);

        db.prepare(
          `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
           VALUES (?, ?, 'earn_stake', ?, ?, 0, ?, 'SIMULATED_EARN', 'DEMO-NO-REAL-DESTINATION', ?, 'simulated', ?)`
        ).run(
          `tx_${crypto.randomBytes(6).toString('hex')}`,
          req.user!.id,
          product.asset,
          numAmt,
          numAmt,
          `DEMO-STK-${product.asset}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          now
        );
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Simulated stake failed' });
      return;
    }

    res.status(201).json({
      simulated: true,
      position: {
        id: posId,
        productId: product.id,
        asset: product.asset,
        amount: numAmt,
        apy: product.apy,
        lockDays: product.lockDays,
        accruedReward: 0,
        status: 'active',
        startedAt: now,
        unlocksAt,
      },
    });
  });

  // B1: Enforce staking lock period inside the transaction
  router.post('/earn/redeem/:id', requireAuth, (req: AuthedRequest, res) => {
    const now = Date.now();
    try {
      const redeemed = runInTransaction(db, () => {
        const row = db
          .prepare(`SELECT * FROM staking_positions WHERE id = ? AND user_id = ?`)
          .get(String(req.params.id), req.user!.id) as Record<string, unknown> | undefined;
        if (!row) throw new Error('Staking position not found');
        if (String(row.status) !== 'active') throw new Error('Position already redeemed');

        const lockDays = Number(row.lock_days);
        const unlocksAt = Number(row.unlocks_at);
        if (lockDays > 0 && now < unlocksAt) {
          throw new Error(`Position is locked until ${new Date(unlocksAt).toISOString()}`);
        }

        const asset = String(row.asset);
        const amount = Number(row.amount);
        const apy = Number(row.apy);
        const lastAccrued = Number(row.last_accrued_at);
        const reward = Number(row.accrued_reward) + computeAccruedReward(amount, apy, Math.max(0, now - lastAccrued));
        const totalReturn = amount + reward;

        db.prepare(
          `UPDATE staking_positions SET status = 'redeemed', accrued_reward = ?, last_accrued_at = ? WHERE id = ?`
        ).run(reward, now, String(row.id));

        creditWallet(db, req.user!.id, asset, totalReturn);

        db.prepare(
          `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
           VALUES (?, ?, 'earn_redeem', ?, ?, 0, ?, 'SIMULATED_EARN', 'DEMO-NO-REAL-DESTINATION', ?, 'simulated', ?)`
        ).run(
          `tx_${crypto.randomBytes(6).toString('hex')}`,
          req.user!.id,
          asset,
          totalReturn,
          totalReturn,
          `DEMO-RDM-${asset}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          now
        );

        return { id: String(row.id), asset, principal: amount, reward, totalReturn };
      });
      res.json({ simulated: true, redeemed });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Redeem failed' });
    }
  });

  return router;
}
