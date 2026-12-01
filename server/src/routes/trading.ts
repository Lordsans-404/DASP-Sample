import crypto from 'node:crypto';
import { Router, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { resolveMarket } from '../data/markets.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import { AuthedRequest } from '../middleware/auth.js';
import { OrderSide, OrderType } from '../types.js';

export function createTradingRouter(
  db: DatabaseSync,
  engine: MatchingEngine,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void
): Router {
  const router = Router();

  // Place Spot Order (Limit, Market, Stop-Limit)
  router.post('/orders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const { pair, side, type, price, stopPrice, amount, quoteAmount } = req.body as {
        pair?: string;
        side?: OrderSide;
        type?: OrderType;
        price?: number;
        stopPrice?: number;
        amount?: number;
        quoteAmount?: number;
      };
      if (!pair || !side || !type) {
        res.status(400).json({ error: 'pair, side, and type are required' });
        return;
      }

      const result = engine.placeOrder({
        userId: req.user!.id,
        pair,
        side,
        type,
        price: price !== undefined ? Number(price) : undefined,
        stopPrice: stopPrice !== undefined ? Number(stopPrice) : undefined,
        amount: amount !== undefined ? Number(amount) : undefined,
        quoteAmount: quoteAmount !== undefined ? Number(quoteAmount) : undefined,
      });

      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to place order';
      res.status(400).json({ error: msg });
    }
  });

  // List User Orders (optionally filtered by pair or status=open|history)
  router.get('/orders', requireAuth, (req: AuthedRequest, res) => {
    const pairParam = req.query.pair ? String(req.query.pair) : null;
    const scope = req.query.scope ? String(req.query.scope) : 'all';

    let sql = `SELECT * FROM orders WHERE user_id = ?`;
    const params: (string | number)[] = [req.user!.id];

    if (pairParam) {
      const m = resolveMarket(pairParam);
      if (m) {
        sql += ` AND pair_id = ?`;
        params.push(m.tickerId);
      }
    }
    if (scope === 'open') {
      sql += ` AND status IN ('open', 'partial')`;
    } else if (scope === 'history') {
      sql += ` AND status IN ('filled', 'cancelled')`;
    }
    sql += ` ORDER BY created_at DESC LIMIT 100`;

    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    res.json({
      orders: rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        pairId: String(r.pair_id),
        side: String(r.side),
        type: String(r.type),
        price: Number(r.price),
        stopPrice: r.stop_price === null ? null : Number(r.stop_price),
        stopTriggered: Number(r.stop_triggered ?? 0),
        amount: Number(r.amount),
        filled: Number(r.filled),
        remaining: Number(r.remaining),
        quoteSpent: Number(r.quote_spent),
        fee: Number(r.fee),
        status: String(r.status),
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
      })),
    });
  });

  // Cancel Open Order
  router.delete('/orders/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const cancelled = engine.cancelOrder(req.user!.id, String(req.params.id));
      res.json({ order: cancelled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to cancel order';
      res.status(400).json({ error: msg });
    }
  });

  // User Trade History
  router.get('/trades/me', requireAuth, (req: AuthedRequest, res) => {
    const pairParam = req.query.pair ? String(req.query.pair) : null;
    let sql = `SELECT * FROM trades WHERE (buyer_user_id = ? OR seller_user_id = ?)`;
    const params: (string | number)[] = [req.user!.id, req.user!.id];
    if (pairParam) {
      const m = resolveMarket(pairParam);
      if (m) {
        sql += ` AND pair_id = ?`;
        params.push(m.tickerId);
      }
    }
    sql += ` ORDER BY created_at DESC LIMIT 100`;
    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];

    res.json({
      trades: rows.map((r) => ({
        id: String(r.id),
        pairId: String(r.pair_id),
        price: Number(r.price),
        amount: Number(r.amount),
        quoteVolume: Number(r.quote_volume),
        side: String(r.buyer_user_id) === req.user!.id ? 'buy' : 'sell',
        fee: Number(r.fee),
        createdAt: Number(r.created_at),
      })),
    });
  });

  // Price Alarms (Indodax Alarm Feature)
  router.get('/alarms', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`SELECT * FROM price_alarms WHERE user_id = ? ORDER BY triggered ASC, created_at DESC`)
      .all(req.user!.id) as Record<string, unknown>[];
    res.json({
      alarms: rows.map((r) => ({
        id: String(r.id),
        pairId: String(r.pair_id),
        targetPrice: Number(r.target_price),
        direction: String(r.direction),
        triggered: Number(r.triggered) === 1,
        createdAt: Number(r.created_at),
        triggeredAt: r.triggered_at ? Number(r.triggered_at) : null,
      })),
    });
  });

  router.post('/alarms', requireAuth, (req: AuthedRequest, res) => {
    const { pair, targetPrice } = req.body as { pair?: string; targetPrice?: number };
    const market = pair ? resolveMarket(pair) : undefined;
    if (!market) {
      res.status(400).json({ error: 'Valid trading pair is required' });
      return;
    }
    const target = Number(targetPrice);
    if (!Number.isFinite(target) || target <= 0) {
      res.status(400).json({ error: 'Valid target price is required' });
      return;
    }
    const ticker = engine.getTicker(market.tickerId)!;
    const direction = target >= ticker.last ? 'above' : 'below';
    const id = `alm_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();

    db.prepare(
      `INSERT INTO price_alarms (id, user_id, pair_id, target_price, direction, triggered, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(id, req.user!.id, market.tickerId, target, direction, now);

    res.status(201).json({
      alarm: { id, pairId: market.tickerId, targetPrice: target, direction, triggered: false, createdAt: now },
    });
  });

  router.delete('/alarms/:id', requireAuth, (req: AuthedRequest, res) => {
    const info = db
      .prepare(`DELETE FROM price_alarms WHERE id = ? AND user_id = ?`)
      .run(String(req.params.id), req.user!.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
