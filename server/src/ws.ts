import { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { DatabaseSync } from 'node:sqlite';
import { MatchingEngine } from './engine/matchingEngine.js';
import { toPublicTrade, TradeRecord } from './types.js';

interface ClientMeta {
  ws: WebSocket;
  subscribedPair: string | null;
  subscribedSummaries: boolean;
  userId: string | null;
  sessionToken: string | null;
  sessionExpiresAt: number;
}

export interface WebSocketHub {
  wss: WebSocketServer;
  revokeSessionToken: (token: string) => void;
  close: () => void;
}

export function attachWebSocketServer(
  server: HttpServer,
  engine: MatchingEngine,
  db: DatabaseSync
): WebSocketHub {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Set<ClientMeta>();

  const sendSafe = (ws: WebSocket, payload: unknown): void => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const clearAuth = (meta: ClientMeta, notify = false): void => {
    const wasAuthed = Boolean(meta.userId || meta.sessionToken);
    meta.userId = null;
    meta.sessionToken = null;
    meta.sessionExpiresAt = 0;
    if (notify && wasAuthed) {
      sendSafe(meta.ws, { type: 'auth_ack', authenticated: false });
    }
  };

  // B8: Verify stored session token is still present in DB and not expired
  const isClientSessionValid = (meta: ClientMeta): boolean => {
    if (!meta.userId || !meta.sessionToken) return false;
    const now = Date.now();
    if (meta.sessionExpiresAt > 0 && now >= meta.sessionExpiresAt) {
      clearAuth(meta, true);
      return false;
    }
    const row = db
      .prepare(`SELECT user_id, expires_at FROM sessions WHERE token = ? AND expires_at > ?`)
      .get(meta.sessionToken, now) as { user_id: string; expires_at: number } | undefined;
    if (!row || row.user_id !== meta.userId) {
      clearAuth(meta, true);
      return false;
    }
    meta.sessionExpiresAt = Number(row.expires_at);
    return true;
  };

  const revokeSessionToken = (token: string): void => {
    for (const c of clients) {
      if (c.sessionToken === token) {
        clearAuth(c, true);
      }
    }
  };

  wss.on('connection', (ws) => {
    const meta: ClientMeta = {
      ws,
      subscribedPair: null,
      subscribedSummaries: true,
      userId: null,
      sessionToken: null,
      sessionExpiresAt: 0,
    };
    clients.add(meta);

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
            const validUserId = isClientSessionValid(meta) ? meta.userId! : undefined;
            void Promise.all([
              engine.ensureLiveDepth(ticker.tickerId, 18, validUserId),
              engine.ensureLiveTrades(ticker.tickerId, 40),
            ]).then(([book, trades]) => {
              sendSafe(ws, {
                type: 'pair_snapshot',
                data: {
                  pairId: ticker.tickerId,
                  ticker: engine.getTicker(ticker.tickerId) ?? ticker,
                  book,
                  trades: trades.map(toPublicTrade),
                  candleSources: engine.getCandleSources(ticker.tickerId),
                },
              });
            });
          }
        } else if (msg.action === 'unsubscribe_pair') {
          if (meta.subscribedPair && (!msg.pair || meta.subscribedPair === msg.pair.toLowerCase())) {
            engine.untrackActivePair(meta.subscribedPair);
            meta.subscribedPair = null;
          }
        } else if (msg.action === 'auth') {
          if (!msg.token) {
            clearAuth(meta, true);
            return;
          }
          const row = db
            .prepare(`SELECT user_id, expires_at FROM sessions WHERE token = ? AND expires_at > ?`)
            .get(msg.token, Date.now()) as { user_id: string; expires_at: number } | undefined;
          if (row) {
            meta.userId = row.user_id;
            meta.sessionToken = msg.token;
            meta.sessionExpiresAt = Number(row.expires_at);
            sendSafe(ws, { type: 'auth_ack', authenticated: true });
          } else {
            clearAuth(meta, true);
          }
        } else if (msg.action === 'logout') {
          clearAuth(meta, true);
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

  engine.on(
    'pair_tick',
    (payload: {
      pairId: string;
      ticker: unknown;
      book: unknown;
      trade?: TradeRecord;
      candles: unknown;
      candleSources?: unknown;
    }) => {
      const publicTrade = payload.trade ? toPublicTrade(payload.trade) : undefined;
      for (const c of clients) {
        if (c.subscribedPair === payload.pairId) {
          const uid = isClientSessionValid(c) ? c.userId! : undefined;
          const userBook = uid ? engine.getOrderBook(payload.pairId, 18, uid) : payload.book;
          sendSafe(c.ws, {
            type: 'pair_tick',
            data: { ...payload, trade: publicTrade, book: userBook },
          });
        }
      }
    }
  );

  engine.on('depth', (payload: { pairId: string; book: unknown }) => {
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        const uid = isClientSessionValid(c) ? c.userId! : undefined;
        const userBook = uid ? engine.getOrderBook(payload.pairId, 18, uid) : payload.book;
        sendSafe(c.ws, { type: 'depth', data: { pairId: payload.pairId, book: userBook } });
      }
    }
  });

  engine.on('trades', (payload: { pairId: string; trades: TradeRecord[] }) => {
    const publicPayload = {
      pairId: payload.pairId,
      trades: payload.trades.map(toPublicTrade),
    };
    for (const c of clients) {
      if (c.subscribedPair === payload.pairId) {
        sendSafe(c.ws, { type: 'trades', data: publicPayload });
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

  // B8: Re-check session validity on server before sending any private user_event
  engine.on('user_event', (payload: { userId: string; kind: string; message: string; [key: string]: unknown }) => {
    for (const c of clients) {
      if (c.userId && c.userId === payload.userId && isClientSessionValid(c)) {
        sendSafe(c.ws, { type: 'user_event', data: payload });
      }
    }
  });

  const close = (): void => {
    for (const c of clients) {
      if (c.subscribedPair) {
        engine.untrackActivePair(c.subscribedPair);
        c.subscribedPair = null;
      }
      try {
        c.ws.terminate();
      } catch {
        // ignore
      }
    }
    clients.clear();
    wss.close();
  };

  return { wss, revokeSessionToken, close };
}
