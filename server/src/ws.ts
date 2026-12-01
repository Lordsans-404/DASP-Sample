import { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { DatabaseSync } from 'node:sqlite';
import { MatchingEngine } from './engine/matchingEngine.js';

interface ClientMeta {
  ws: WebSocket;
  subscribedPair: string | null;
  subscribedSummaries: boolean;
  userId: string | null;
}

export function attachWebSocketServer(server: HttpServer, engine: MatchingEngine, db: DatabaseSync): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Set<ClientMeta>();

  const sendSafe = (ws: WebSocket, payload: unknown): void => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  wss.on('connection', (ws) => {
    const meta: ClientMeta = {
      ws,
      subscribedPair: null,
      subscribedSummaries: true,
      userId: null,
    };
    clients.add(meta);

    // Send initial market summaries & feed status immediately
    sendSafe(ws, { type: 'summaries', data: engine.getAllTickers() });
    sendSafe(ws, { type: 'feed_status', data: engine.getFeedStatus() });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          action?: string;
          pair?: string;
          token?: string;
          summaries?: boolean;
        };

        if (msg.action === 'subscribe_pair' && msg.pair) {
          const ticker = engine.getTicker(msg.pair);
          if (ticker) {
            if (meta.subscribedPair && meta.subscribedPair !== ticker.tickerId) {
              engine.untrackActivePair(meta.subscribedPair);
            }
            if (meta.subscribedPair !== ticker.tickerId) {
              engine.trackActivePair(ticker.tickerId);
            }
            meta.subscribedPair = ticker.tickerId;
            void Promise.all([
              engine.ensureLiveDepth(ticker.tickerId, 18, meta.userId ?? undefined),
              engine.ensureLiveTrades(ticker.tickerId, 40),
            ]).then(([book, trades]) => {
              sendSafe(ws, {
                type: 'pair_snapshot',
                data: {
                  pairId: ticker.tickerId,
                  ticker: engine.getTicker(ticker.tickerId) ?? ticker,
                  book,
                  trades,
                },
              });
            });
          }
        } else if (msg.action === 'auth' && msg.token) {
          const row = db
            .prepare(`SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?`)
            .get(msg.token, Date.now()) as { user_id: string } | undefined;
          meta.userId = row?.user_id ?? null;
          sendSafe(ws, { type: 'auth_ack', authenticated: Boolean(meta.userId) });
        } else if (msg.action === 'subscribe_summaries') {
          meta.subscribedSummaries = msg.summaries !== false;
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (meta.subscribedPair) {
        engine.untrackActivePair(meta.subscribedPair);
      }
      clients.delete(meta);
    });
  });

  engine.on('feed_status', (status) => {
    for (const c of clients) {
      sendSafe(c.ws, { type: 'feed_status', data: status });
    }
  });

  engine.on('summaries', (tickers) => {
    for (const c of clients) {
      if (c.subscribedSummaries) {
        sendSafe(c.ws, { type: 'summaries', data: tickers });
      }
    }
  });

  engine.on('pair_tick', (payload: { pairId: string; ticker: unknown; book: unknown; trade: unknown; candles: unknown }) => {
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        const userBook = c.userId ? engine.getOrderBook(payload.pairId, 18, c.userId) : payload.book;
        sendSafe(c.ws, {
          type: 'pair_tick',
          data: { ...payload, book: userBook },
        });
      }
    }
  });

  engine.on('depth', (payload: { pairId: string; book: unknown }) => {
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        const userBook = c.userId ? engine.getOrderBook(payload.pairId, 18, c.userId) : payload.book;
        sendSafe(c.ws, { type: 'depth', data: { pairId: payload.pairId, book: userBook } });
      }
    }
  });

  engine.on('trades', (payload: { pairId: string; trades: unknown }) => {
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        sendSafe(c.ws, { type: 'trades', data: payload });
      }
    }
  });

  engine.on('candle', (payload: { pairId: string; candles: unknown }) => {
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        sendSafe(c.ws, { type: 'candle', data: payload });
      }
    }
  });

  engine.on('user_event', (payload: { userId: string; kind: string; message: string; [key: string]: unknown }) => {
    for (const c of clients) {
      if (c.userId && c.userId === payload.userId) {
        sendSafe(c.ws, { type: 'user_event', data: payload });
      }
    }
  });

  return wss;
}
