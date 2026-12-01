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

function computeAccruedReward(amount: number, apy: number, elapsedMs: number): number {
  const yearMs = 365 * 24 * 60 * 60 * 1000;
  // Accelerated slightly for demo visibility? Keep real APY math + minimum visible accrual per minute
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

    // Active staked amounts per asset
    const stakedRows = db
      .prepare(`SELECT asset, SUM(amount) AS total FROM staking_positions WHERE user_id = ? AND status = 'active' GROUP BY asset`)
      .all(req.user!.id) as { asset: string; total: number }[];
    const stakedMap = new Map<string, number>();
    for (const sr of stakedRows) {
      stakedMap.set(sr.asset.toUpperCase(), Number(sr.total));
    }

    const btcIdr = engine.getAssetPriceInIdr('BTC') || 1_548_500_000;
    let totalIdr = 0;
    let availableIdr = 0;

    const assets = [...ASSET_META.entries()].map(([symbol, meta]) => {
      const bal = balMap.get(symbol) ?? { available: 0, locked: 0 };
      const staked = stakedMap.get(symbol) ?? 0;
      const total = bal.available + bal.locked + staked;
      const priceIdr = engine.getAssetPriceInIdr(symbol);
      const valueIdr = total * priceIdr;
      totalIdr += valueIdr;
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
        changePercent24h: ticker?.changePercent24h ?? 0,
        networks: meta.networks,
      };
    });

    assets.sort((a, b) => {
      if (a.asset === 'IDR') return -1;
      if (b.asset === 'IDR') return 1;
      return b.valueIdr - a.valueIdr;
    });

    res.json({
      summary: {
        totalIdr,
        totalBtc: btcIdr > 0 ? totalIdr / btcIdr : 0,
        availableIdr,
      },
      assets,
    });
  });

  // Deposit IDR (BCA/Mandiri/BNI/BRI VA, QRIS, GoPay, OVO, DANA) or Crypto Network
  router.post('/wallets/deposit', requireAuth, (req: AuthedRequest, res) => {
    const { asset, amount, channel } = req.body as {
      asset?: string;
      amount?: number;
      channel?: string;
    };
    const sym = (asset ?? 'IDR').toUpperCase();
    const numAmt = Number(amount);

    if (!ASSET_META.has(sym)) {
      res.status(400).json({ error: `Unsupported asset: ${sym}` });
      return;
    }
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      res.status(400).json({ error: 'Valid deposit amount is required' });
      return;
    }

    let fee = 0;
    let channelId = channel ?? (sym === 'IDR' ? 'VA_BCA' : 'MAINNET');
    let destination = '';

    if (sym === 'IDR') {
      const ch = IDR_PAYMENT_CHANNELS.find((c) => c.id === channelId);
      if (!ch) {
        res.status(400).json({ error: 'Invalid IDR deposit channel' });
        return;
      }
      if (numAmt < ch.minDeposit) {
        res.status(400).json({ error: `Minimum IDR deposit is Rp ${ch.minDeposit.toLocaleString('id-ID')}` });
        return;
      }
      fee = ch.fee > 0 && ch.fee < 1 ? Math.round(numAmt * ch.fee) : ch.fee;
      destination = `${ch.vaPrefix}${req.user!.id.slice(-8).toUpperCase()}`;
    } else {
      destination = `0xINDX${crypto.createHash('sha256').update(`${req.user!.id}:${sym}:${channelId}`).digest('hex').slice(0, 34)}`;
    }

    const netAmount = Math.max(0, numAmt - fee);
    const txId = `tx_${crypto.randomBytes(7).toString('hex')}`;
    const refCode = `DEP-${sym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = Date.now();

    runInTransaction(db, () => {
      creditWallet(db, req.user!.id, sym, netAmount);
      db.prepare(
        `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
         VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`
      ).run(txId, req.user!.id, sym, numAmt, fee, netAmount, channelId, destination, refCode, now);
    });

    res.status(201).json({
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
        status: 'completed',
        createdAt: now,
      },
    });
  });

  // Withdraw IDR to Indonesian Bank or Crypto to External Address
  router.post('/wallets/withdraw', requireAuth, (req: AuthedRequest, res) => {
    const { asset, amount, channel, destination } = req.body as {
      asset?: string;
      amount?: number;
      channel?: string;
      destination?: string;
    };

    const sym = (asset ?? 'IDR').toUpperCase();
    const numAmt = Number(amount);
    const dest = (destination ?? '').trim();

    if (!ASSET_META.has(sym)) {
      res.status(400).json({ error: `Unsupported asset: ${sym}` });
      return;
    }
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      res.status(400).json({ error: 'Valid withdrawal amount is required' });
      return;
    }
    if (!dest || dest.length < 6) {
      res.status(400).json({ error: 'Valid destination account/wallet address is required' });
      return;
    }

    let fee = 0;
    let channelId = channel ?? '';

    if (sym === 'IDR') {
      const bank = IDR_WITHDRAW_BANKS.find((b) => b.id === channelId);
      if (!bank) {
        res.status(400).json({ error: 'Select a valid Indonesian bank' });
        return;
      }
      if (numAmt < 100_000) {
        res.status(400).json({ error: 'Minimum IDR withdrawal is Rp 100.000' });
        return;
      }
      fee = bank.fee;
    } else {
      const meta = ASSET_META.get(sym)!;
      const net = meta.networks.find((n) => n.id === channelId) ?? meta.networks[0];
      if (!net) {
        res.status(400).json({ error: 'No withdrawal network available for this asset' });
        return;
      }
      channelId = net.id;
      if (numAmt < net.minWithdraw) {
        res.status(400).json({ error: `Minimum withdrawal is ${net.minWithdraw} ${sym}` });
        return;
      }
      fee = net.withdrawFee;
    }

    if (numAmt <= fee) {
      res.status(400).json({ error: `Amount must exceed network/bank fee (${fee} ${sym})` });
      return;
    }

    const netAmount = numAmt - fee;
    const txId = `tx_${crypto.randomBytes(7).toString('hex')}`;
    const refCode = `WD-${sym}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = Date.now();

    try {
      runInTransaction(db, () => {
        ensureWalletRow(db, req.user!.id, sym);
        const bal = db
          .prepare(`SELECT available FROM wallets WHERE user_id = ? AND asset = ?`)
          .get(req.user!.id, sym) as { available: number };
        if (bal.available + 1e-10 < numAmt) {
          throw new Error(`Insufficient ${sym} available balance`);
        }
        db.prepare(`UPDATE wallets SET available = available - ? WHERE user_id = ? AND asset = ?`).run(
          numAmt,
          req.user!.id,
          sym
        );
        db.prepare(
          `INSERT INTO transactions (id, user_id, type, asset, amount, fee, net_amount, channel, destination, reference_code, status, created_at)
           VALUES (?, ?, 'withdraw', ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`
        ).run(txId, req.user!.id, sym, numAmt, fee, netAmount, channelId, dest, refCode, now);
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Withdrawal failed' });
      return;
    }

    res.status(201).json({
      transaction: {
        id: txId,
        type: 'withdraw',
        asset: sym,
        amount: numAmt,
        fee,
        netAmount,
        channel: channelId,
        destination: dest,
        referenceCode: refCode,
        status: 'completed',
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
        status: String(r.status),
        createdAt: Number(r.created_at),
      })),
    });
  });

  // Indoraxx Earn / Staking
  router.get('/earn/products', (_req, res) => {
    res.json({
      products: EARN_PRODUCTS.map((p) => ({
        ...p,
        priceIdr: engine.getAssetPriceInIdr(p.asset),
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
      const priceIdr = engine.getAssetPriceInIdr(asset);

      return {
        id: String(r.id),
        productId: String(r.product_id),
        asset,
        amount,
        apy,
        lockDays: Number(r.lock_days),
        accruedReward: totalAccrued,
        valueIdr: (amount + totalAccrued) * priceIdr,
        status,
        startedAt: Number(r.started_at),
        unlocksAt: Number(r.unlocks_at),
      };
    });

    res.json({ positions });
  });

  router.post('/earn/stake', requireAuth, (req: AuthedRequest, res) => {
    const { productId, amount } = req.body as { productId?: string; amount?: number };
    const product = EARN_PRODUCTS.find((p) => p.id === productId);
    if (!product) {
      res.status(400).json({ error: 'Invalid Earn product' });
      return;
    }
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt < product.minStake) {
      res.status(400).json({ error: `Minimum stake is ${product.minStake} ${product.asset}` });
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
          throw new Error(`Insufficient ${product.asset} balance`);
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
           VALUES (?, ?, 'earn_stake', ?, ?, 0, ?, 'EARN', ?, ?, 'completed', ?)`
        ).run(
          `tx_${crypto.randomBytes(6).toString('hex')}`,
          req.user!.id,
          product.asset,
          numAmt,
          numAmt,
          product.name,
          `STK-${product.asset}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          now
        );
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Stake failed' });
      return;
    }

    res.status(201).json({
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

  router.post('/earn/redeem/:id', requireAuth, (req: AuthedRequest, res) => {
    const now = Date.now();
    try {
      const redeemed = runInTransaction(db, () => {
        const row = db
          .prepare(`SELECT * FROM staking_positions WHERE id = ? AND user_id = ?`)
          .get(String(req.params.id), req.user!.id) as Record<string, unknown> | undefined;
        if (!row) throw new Error('Staking position not found');
        if (String(row.status) !== 'active') throw new Error('Position already redeemed');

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
           VALUES (?, ?, 'earn_redeem', ?, ?, 0, ?, 'EARN', 'Spot Wallet', ?, 'completed', ?)`
        ).run(
          `tx_${crypto.randomBytes(6).toString('hex')}`,
          req.user!.id,
          asset,
          totalReturn,
          totalReturn,
          `RDM-${asset}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          now
        );

        return { id: String(row.id), asset, principal: amount, reward, totalReturn };
      });
      res.json({ redeemed });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Redeem failed' });
    }
  });

  return router;
}
