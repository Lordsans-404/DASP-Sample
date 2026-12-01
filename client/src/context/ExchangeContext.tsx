import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, getStoredToken, setStoredToken } from '../lib/api';
import { createOrderToastTracker } from '../lib/uiLogic';
import {
  CandleInterval,
  CandleRecord,
  CandleSourceKind,
  LiveFeedStatus,
  OrderBookSnapshot,
  OrderRecord,
  TickerSnapshot,
  TradeRecord,
  UserPublic,
  WalletResponse,
} from '../types';

export interface ToastItem {
  id: string;
  kind: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
}

export interface PairStreamPayload {
  pairId: string;
  ticker?: TickerSnapshot;
  book?: OrderBookSnapshot;
  trade?: TradeRecord;
  trades?: TradeRecord[];
  candles?: Record<CandleInterval, CandleRecord>;
  newBars?: Partial<Record<CandleInterval, CandleRecord[]>>;
  candleSources?: Record<CandleInterval, CandleSourceKind>;
}

export interface UserEventPayload {
  userId?: string;
  kind: string;
  message: string;
  clientOrderId?: string;
  order?: OrderRecord;
  alarm?: {
    id: string;
    pairId: string;
    targetPrice: number;
    direction: string;
    currentPrice: number;
  };
}

interface ExchangeContextValue {
  user: UserPublic | null;
  authLoading: boolean;
  token: string | null;
  wsConnected: boolean;
  wsReconnectSeq: number;
  feedStatus: LiveFeedStatus | null;
  markets: TickerSnapshot[];
  marketMap: Map<string, TickerSnapshot>;
  favorites: Set<string>;
  wallet: WalletResponse | null;
  toasts: ToastItem[];
  toggleFavorite: (tickerId: string) => void;
  pushToast: (kind: ToastItem['kind'], title: string, detail?: string) => void;
  dismissToast: (id: string) => void;
  beginLocalOrderRequest: () => string;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    email: string;
    username: string;
    password: string;
    fullName?: string;
  }) => Promise<void>;
  loginDemo: () => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshWallet: () => Promise<void>;
  subscribePair: (pairId: string, listener: (event: PairStreamPayload) => void) => () => void;
  subscribeUserEvent: (listener: (event: UserEventPayload) => void) => () => void;
}

const ExchangeContext = createContext<ExchangeContextValue | null>(null);

const FAV_KEY = 'indoraxx_favorites';

export const ExchangeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserPublic | null>(null);
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [authLoading, setAuthLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnectSeq, setWsReconnectSeq] = useState(0);
  const [feedStatus, setFeedStatus] = useState<LiveFeedStatus | null>(null);
  const [markets, setMarkets] = useState<TickerSnapshot[]>([]);
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FAV_KEY) || '["btc_idr","eth_idr","sol_idr","usdt_idr"]');
      return new Set<string>(Array.isArray(saved) ? saved : ['btc_idr', 'eth_idr', 'sol_idr']);
    } catch {
      return new Set(['btc_idr', 'eth_idr', 'sol_idr', 'usdt_idr']);
    }
  });

  const wsRef = useRef<WebSocket | null>(null);
  const hasConnectedOnceRef = useRef(false);
  const activePairRef = useRef<string | null>(null);
  const pairListenersRef = useRef<Map<string, Set<(ev: PairStreamPayload) => void>>>(new Map());
  const userEventListenersRef = useRef<Set<(ev: UserEventPayload) => void>>(new Set());
  const orderToastTrackerRef = useRef(createOrderToastTracker());

  const pushToast = useCallback((kind: ToastItem['kind'], title: string, detail?: string) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-4), { id, kind, title, detail }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const beginLocalOrderRequest = useCallback(() => {
    const clientOrderId = `cid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    orderToastTrackerRef.current.markLocalOrder(clientOrderId);
    return clientOrderId;
  }, []);

  const toggleFavorite = useCallback((tickerId: string) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(tickerId)) next.delete(tickerId);
      else next.add(tickerId);
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify([...next]));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const refreshWallet = useCallback(async () => {
    if (!getStoredToken()) {
      setWallet(null);
      return;
    }
    try {
      const data = await apiRequest<WalletResponse>('/api/wallets');
      setWallet(data);
    } catch {
      // ignore if logged out
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiRequest<{ user: UserPublic }>('/api/auth/me');
      setUser(data.user);
      await refreshWallet();
    } catch {
      setUser(null);
      setWallet(null);
    } finally {
      setAuthLoading(false);
    }
  }, [refreshWallet]);

  // Initial markets + feed status + auth check
  useEffect(() => {
    apiRequest<{ markets: TickerSnapshot[] }>('/api/summaries')
      .then((res) => setMarkets(res.markets))
      .catch(() => {});
    apiRequest<LiveFeedStatus>('/api/feed/status')
      .then((res) => setFeedStatus(res))
      .catch(() => {});
    refreshUser();
  }, [refreshUser]);

  // WebSocket connection with automatic reconnect
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        const curToken = getStoredToken();
        if (curToken) {
          ws.send(JSON.stringify({ action: 'auth', token: curToken }));
        }
        if (activePairRef.current) {
          ws.send(JSON.stringify({ action: 'subscribe_pair', pair: activePairRef.current }));
        }
        if (hasConnectedOnceRef.current) {
          setWsReconnectSeq((n) => n + 1);
          refreshWallet();
        }
        hasConnectedOnceRef.current = true;
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; data: unknown };
          if (msg.type === 'summaries' && Array.isArray(msg.data)) {
            setMarkets(msg.data as TickerSnapshot[]);
          } else if (msg.type === 'feed_status' && msg.data) {
            setFeedStatus(msg.data as LiveFeedStatus);
          } else if (
            msg.type === 'pair_snapshot' ||
            msg.type === 'pair_tick' ||
            msg.type === 'depth' ||
            msg.type === 'trades' ||
            msg.type === 'candle'
          ) {
            const payload = msg.data as PairStreamPayload;
            const set = pairListenersRef.current.get(payload.pairId);
            if (set) {
              for (const fn of set) fn(payload);
            }
          } else if (msg.type === 'user_event' && msg.data) {
            const evData = msg.data as UserEventPayload;
            for (const fn of userEventListenersRef.current) {
              fn(evData);
            }
            if (evData.kind === 'order_placed' && evData.clientOrderId) {
              orderToastTrackerRef.current.shouldShowWsOrderToast({
                orderId: evData.order?.id,
                clientOrderId: evData.clientOrderId,
              });
            } else if (
              evData.kind === 'order_filled' ||
              evData.kind === 'order_partial' ||
              evData.kind === 'stop_triggered' ||
              evData.kind === 'alarm_triggered'
            ) {
              if (
                evData.kind === 'alarm_triggered' ||
                evData.kind === 'stop_triggered' ||
                orderToastTrackerRef.current.shouldShowWsOrderToast({
                  orderId: evData.order?.id,
                  clientOrderId: evData.clientOrderId,
                })
              ) {
                pushToast(
                  'info',
                  evData.kind === 'alarm_triggered' ? 'Price Alarm Triggered' : 'Order Update',
                  evData.message
                );
              }
              refreshWallet();
            }
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [pushToast, refreshWallet]);

  // Sync auth token with active WebSocket (and de-auth when token clears)
  useEffect(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      if (token) {
        wsRef.current.send(JSON.stringify({ action: 'auth', token }));
      } else {
        wsRef.current.send(JSON.stringify({ action: 'logout' }));
      }
    }
  }, [token]);

  const subscribePair = useCallback((pairId: string, listener: (event: PairStreamPayload) => void) => {
    const norm = pairId.toLowerCase();
    let set = pairListenersRef.current.get(norm);
    if (!set) {
      set = new Set();
      pairListenersRef.current.set(norm, set);
    }
    set.add(listener);
    activePairRef.current = norm;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ action: 'subscribe_pair', pair: norm }));
    }
    return () => {
      const currentSet = pairListenersRef.current.get(norm);
      currentSet?.delete(listener);
      if (currentSet && currentSet.size === 0) {
        pairListenersRef.current.delete(norm);
        if (activePairRef.current === norm) {
          activePairRef.current = null;
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ action: 'unsubscribe_pair', pair: norm }));
          }
        }
      }
    };
  }, []);

  const subscribeUserEvent = useCallback((listener: (event: UserEventPayload) => void) => {
    userEventListenersRef.current.add(listener);
    return () => {
      userEventListenersRef.current.delete(listener);
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const data = await apiRequest<{ token: string; user: UserPublic }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setStoredToken(data.token);
      setToken(data.token);
      setUser(data.user);
      await refreshWallet();
      pushToast('success', 'Signed in', `Welcome back, ${data.user.username}`);
    },
    [pushToast, refreshWallet]
  );

  const register = useCallback(
    async (payload: { email: string; username: string; password: string; fullName?: string }) => {
      const data = await apiRequest<{ token: string; user: UserPublic }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setStoredToken(data.token);
      setToken(data.token);
      setUser(data.user);
      await refreshWallet();
      pushToast('success', 'Demo Account Created', 'Virtual (fake) Rp 250.000.000 demo balance added');
    },
    [pushToast, refreshWallet]
  );

  const loginDemo = useCallback(async () => {
    const data = await apiRequest<{ token: string; user: UserPublic }>('/api/auth/demo', { method: 'POST' });
    setStoredToken(data.token);
    setToken(data.token);
    setUser(data.user);
    await refreshWallet();
    pushToast('success', 'Shared Demo Account Active', 'Virtual demo balances loaded (no real money)');
  }, [pushToast, refreshWallet]);

  const logout = useCallback(async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setWallet(null);
    // B8: Explicitly de-authenticate and reconnect WebSocket on logout
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ action: 'logout' }));
      }
      wsRef.current.close();
    }
    pushToast('info', 'Signed out');
  }, [pushToast]);

  const marketMap = useMemo(() => {
    const m = new Map<string, TickerSnapshot>();
    for (const item of markets) m.set(item.tickerId, item);
    return m;
  }, [markets]);

  return (
    <ExchangeContext.Provider
      value={{
        user,
        authLoading,
        token,
        wsConnected,
        wsReconnectSeq,
        feedStatus,
        markets,
        marketMap,
        favorites,
        wallet,
        toasts,
        toggleFavorite,
        pushToast,
        dismissToast,
        beginLocalOrderRequest,
        login,
        register,
        loginDemo,
        logout,
        refreshUser,
        refreshWallet,
        subscribePair,
        subscribeUserEvent,
      }}
    >
      {children}
    </ExchangeContext.Provider>
  );
};

export function useExchange(): ExchangeContextValue {
  const ctx = useContext(ExchangeContext);
  if (!ctx) throw new Error('useExchange must be used within ExchangeProvider');
  return ctx;
}
