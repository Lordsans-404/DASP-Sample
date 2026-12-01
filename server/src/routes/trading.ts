import crypto from 'node:crypto';
import { Router, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { resolveMarket } from '../data/markets.js';
import { MatchingEngine } from '../engine/matchingEngine.js';
import { AuthedRequest } from '../middleware/auth.js';
import { OrderSide, OrderType } from '../types.js';

function asBodyObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function parseOptionalNumber(val: unknown, fieldName: string): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' && (typeof val !== 'string' || val.trim() === '')) {
    throw new Error(`${fieldName} must be a valid number`);
  }
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new Error(`${fieldName} must be a finite number`);
  }
  return n;
}

export function createTradingRouter(
  db: DatabaseSync,
  engine: MatchingEngine,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void
): Router {
  const router = Router();

  // Place Spot Order (Limit, Market, Stop-Limit)
  router.post('/orders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = asBodyObject(req.body);
      const { pair, side, type, price, stopPrice, amount, quoteAmount, clientOrderId } = body;
      if (typeof pair !== 'string' || typeof side !== 'string' || typeof type !== 'string' || !pair.trim()) {
        res.status(400).json({ error: 'pair, side, and type must be non-empty strings' });
        return;
      }
      if (clientOrderId !== undefined && (typeof clientOrderId !== 'string' || clientOrderId.length > 128)) {
        res.status(400).json({ error: 'clientOrderId must be a string up to 128 characters' });
        return;
      }

      const result = engine.placeOrder({
        userId: req.user!.id,
        pair: pair.trim(),
        side: side as OrderSide,
        type: type as OrderType,
        price: parseOptionalNumber(price, 'price'),
        stopPrice: parseOptionalNumber(stopPrice, 'stopPrice'),
        amount: parseOptionalNumber(amount, 'amount'),
        quoteAmount: parseOptionalNumber(quoteAmount, 'quoteAmount'),
        clientOrderId: typeof clientOrderId === 'string' && clientOrderId.trim() ? clientOrderId.trim() : undefined,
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
      trades: rows.map((r) => {
        const isBuyer = String(r.buyer_user_id) === req.user!.id;
        const userFee = isBuyer ? Number(r.buyer_fee ?? r.fee) : Number(r.seller_fee ?? r.fee);
        return {
          id: String(r.id),
          pairId: String(r.pair_id),
          price: Number(r.price),
          amount: Number(r.amount),
          quoteVolume: Number(r.quote_volume),
          side: isBuyer ? 'buy' : 'sell',
          fee: userFee,
          createdAt: Number(r.created_at),
        };
      }),
    });
  });

  // Price Alarms (Demo Feature)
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
    const body = asBodyObject(req.body);
    const { pair, targetPrice } = body;
    if (typeof pair !== 'string' || !pair.trim()) {
      res.status(400).json({ error: 'Valid trading pair string is required' });
      return;
    }
    const market = resolveMarket(pair.trim());
    if (!market) {
      res.status(400).json({ error: 'Valid trading pair is required' });
      return;
    }
    if (typeof targetPrice !== 'number' && (typeof targetPrice !== 'string' || targetPrice.trim() === '')) {
      res.status(400).json({ error: 'Valid target price is required' });
      return;
    }
    const target = Number(targetPrice);
    if (!Number.isFinite(target) || target <= 0) {
      res.status(400).json({ error: 'Valid target price is required' });
      return;
    }
    const ticker = engine.getTicker(market.tickerId);
    if (!ticker || ticker.dataSource === 'unavailable' || ticker.last <= 0) {
      res.status(409).json({
        error: `Reference price for ${market.baseAsset}/${market.quoteAsset} is currently unavailable; price alarms cannot be created until live prices sync`,
      });
      return;
    }
    if (ticker.dataSource === 'stale') {
      res.status(409).json({
        error: `Reference price for ${market.baseAsset}/${market.quoteAsset} is currently stale; price alarms are paused until live feed recovers`,
      });
      return;
    }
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
