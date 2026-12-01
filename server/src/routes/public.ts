import { Router } from 'express';
import {
  EARN_PRODUCTS,
  IDR_PAYMENT_CHANNELS,
  IDR_WITHDRAW_BANKS,
  MARKETS,
  resolveMarket,
} from '../data/markets.js';
import { MatchingEngine, MAKER_FEE_RATE, TAKER_FEE_RATE } from '../engine/matchingEngine.js';
import { AuthedRequest } from '../middleware/auth.js';
import { CandleInterval, toPublicTrade } from '../types.js';

const VALID_CANDLE_INTERVALS = new Set<CandleInterval>(['1m', '5m', '15m', '1h', '4h', '1d']);

export function createPublicRouter(engine: MatchingEngine): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      mode: 'demo',
      simulator: true,
      name: 'INDORAXX Demo Simulator',
      pairsCount: MARKETS.length,
      serverTime: Math.floor(Date.now() / 1000),
      fees: { maker: MAKER_FEE_RATE, taker: TAKER_FEE_RATE },
      feed: engine.getFeedStatus(),
    });
  });

  router.get('/feed/status', (_req, res) => {
    res.json(engine.getFeedStatus());
  });

  router.get('/pairs', (_req, res) => {
    res.json(
      MARKETS.map((m) => ({
        id: m.id,
        symbol: m.symbol,
        base_currency: m.quoteAsset.toLowerCase(),
        traded_currency: m.baseAsset.toLowerCase(),
        traded_currency_unit: m.baseAsset,
        description: `${m.baseAsset}/${m.quoteAsset}`,
        ticker_id: m.tickerId,
        name: m.name,
        category: m.category,
        accent_color: m.accentColor,
        trade_min_base_currency: m.minQuoteOrder,
        trade_min_traded_currency: m.minBaseOrder,
        price_precision: m.priceDecimals,
        amount_precision: m.amountDecimals,
        tick_size: m.tickSize,
        step_size: m.stepSize,
        featured: Boolean(m.featured),
        is_new: Boolean(m.isNew),
      }))
    );
  });

  router.get('/summaries', (_req, res) => {
    const list = engine.getAllTickers();
    const tickers: Record<string, unknown> = {};
    const prices_24h: Record<string, string> = {};

    for (const t of list) {
      tickers[t.tickerId] = {
        high: String(t.high24h),
        low: String(t.low24h),
        [`vol_${t.baseAsset.toLowerCase()}`]: String(t.volBase),
        [`vol_${t.quoteAsset.toLowerCase()}`]: String(t.volQuote),
        last: String(t.last),
        buy: String(t.buy),
        sell: String(t.sell),
        server_time: t.serverTime,
        data_source: t.dataSource,
        name: `${t.name} (${t.baseAsset}/${t.quoteAsset})`,
      };
      prices_24h[t.pairId] = String(t.open24h);
    }

    res.json({
      mode: 'demo',
      tickers,
      prices_24h,
      markets: list,
    });
  });

  router.get('/meta/channels', (_req, res) => {
    res.json({
      mode: 'demo',
      depositChannels: IDR_PAYMENT_CHANNELS,
      withdrawBanks: IDR_WITHDRAW_BANKS,
      earnProducts: EARN_PRODUCTS,
      fees: {
        maker: MAKER_FEE_RATE,
        taker: TAKER_FEE_RATE,
      },
    });
  });

  router.get('/:pair/ticker', (req, res) => {
    const t = engine.getTicker(String(req.params.pair));
    if (!t) {
      res.status(404).json({ error: 'Trading pair not found' });
      return;
    }
    res.json({
      ticker: {
        high: String(t.high24h),
        low: String(t.low24h),
        [`vol_${t.baseAsset.toLowerCase()}`]: String(t.volBase),
        [`vol_${t.quoteAsset.toLowerCase()}`]: String(t.volQuote),
        last: String(t.last),
        buy: String(t.buy),
        sell: String(t.sell),
        server_time: t.serverTime,
        data_source: t.dataSource,
      },
      snapshot: t,
    });
  });

  router.get('/:pair/depth', async (req: AuthedRequest, res) => {
    const depth = Math.min(50, Math.max(5, Number(req.query.limit) || 18));
    const book = await engine.ensureLiveDepth(String(req.params.pair), depth, req.user?.id);
    if (!book) {
      res.status(404).json({ error: 'Trading pair not found' });
      return;
    }
    res.json({
      buy: book.bids.map((b) => [b.price, b.amount]),
      sell: book.asks.map((a) => [a.price, a.amount]),
      book,
    });
  });

  router.get('/:pair/trades', async (req, res) => {
    const market = resolveMarket(String(req.params.pair));
    if (!market) {
      res.status(404).json({ error: 'Trading pair not found' });
      return;
    }
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 40));
    const trades = await engine.ensureLiveTrades(market.tickerId, limit);
    res.json({
      pairId: market.tickerId,
      trades: trades.map(toPublicTrade),
    });
  });

  // B4 + P3-4: Include explicit per-response candle dataSource and reject invalid intervals with HTTP 400
  router.get('/:pair/candles', async (req, res) => {
    const market = resolveMarket(String(req.params.pair));
    if (!market) {
      res.status(404).json({ error: 'Trading pair not found' });
      return;
    }
    const rawInterval = req.query.interval !== undefined ? String(req.query.interval) : '15m';
    if (!VALID_CANDLE_INTERVALS.has(rawInterval as CandleInterval)) {
      res.status(400).json({
        error: `Invalid candle interval "${rawInterval}". Allowed: 1m, 5m, 15m, 1h, 4h, 1d`,
      });
      return;
    }
    const interval = rawInterval as CandleInterval;
    const limit = Math.min(300, Math.max(20, Number(req.query.limit) || 180));
    const { candles, dataSource } = await engine.ensureLiveCandlesWithSource(market.tickerId, interval, limit);
    res.json({
      pairId: market.tickerId,
      interval,
      dataSource,
      candles,
    });
  });

  return router;
}
