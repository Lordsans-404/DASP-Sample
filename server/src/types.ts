export type OrderSide = 'buy' | 'sell';
export type OrderType = 'limit' | 'market' | 'stop_limit';
export type OrderStatus = 'open' | 'partial' | 'filled' | 'cancelled';
export type CandleInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
export type DataSourceKind = 'binance' | 'fx_derived' | 'simulated' | 'stale' | 'unavailable';
export type CandleSourceKind = 'binance' | 'simulated' | 'stale' | 'unavailable';

export interface MarketConfig {
  id: string; // e.g. 'btcidr'
  tickerId: string; // e.g. 'btc_idr'
  symbol: string; // e.g. 'BTCIDR'
  baseAsset: string; // e.g. 'BTC'
  quoteAsset: 'IDR' | 'USDT';
  name: string; // e.g. 'Bitcoin'
  category: 'Layer 1' | 'DeFi' | 'AI & Infra' | 'Meme' | 'Gaming' | 'Stablecoin' | 'Exchange';
  initialPrice: number;
  tickSize: number;
  stepSize: number;
  priceDecimals: number;
  amountDecimals: number;
  minQuoteOrder: number;
  minBaseOrder: number;
  volatility: number; // per-tick volatility multiplier
  baseVolume24h: number;
  accentColor: string;
  featured?: boolean;
  isNew?: boolean;
  networks: {
    id: string;
    name: string;
    withdrawFee: number;
    minWithdraw: number;
    confirmations: number;
  }[];
}

export interface TickerSnapshot {
  pairId: string;
  tickerId: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: 'IDR' | 'USDT';
  name: string;
  category: MarketConfig['category'];
  accentColor: string;
  last: number;
  open24h: number;
  high24h: number;
  low24h: number;
  buy: number;
  sell: number;
  change24h: number;
  changePercent24h: number;
  volBase: number;
  volQuote: number;
  sparkline: number[];
  dataSource: DataSourceKind;
  featured?: boolean;
  isNew?: boolean;
  serverTime: number;
}

export interface OrderBookLevel {
  price: number;
  amount: number;
  total: number;
  hasUserOrder?: boolean;
}

export interface OrderBookSnapshot {
  pairId: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  spread: number;
  spreadPercent: number;
  timestamp: number;
}

export interface OrderRecord {
  id: string;
  userId: string;
  pairId: string;
  side: OrderSide;
  type: OrderType;
  price: number;
  stopPrice: number | null;
  stopTriggered: number;
  amount: number;
  filled: number;
  remaining: number;
  lockedRemaining: number;
  quoteSpent: number;
  fee: number;
  status: OrderStatus;
  createdAt: number;
  updatedAt: number;
}

export interface TradeRecord {
  id: string;
  pairId: string;
  price: number;
  amount: number;
  quoteVolume: number;
  side: OrderSide;
  buyerOrderId: string | null;
  sellerOrderId: string | null;
  buyerUserId: string | null;
  sellerUserId: string | null;
  fee: number;
  buyerFee?: number;
  sellerFee?: number;
  createdAt: number;
}

export interface PublicTradeRecord {
  id: string;
  pairId: string;
  price: number;
  amount: number;
  quoteVolume: number;
  side: OrderSide;
  createdAt: number;
}

export function toPublicTrade(t: TradeRecord): PublicTradeRecord {
  return {
    id: t.id,
    pairId: t.pairId,
    price: t.price,
    amount: t.amount,
    quoteVolume: t.quoteVolume,
    side: t.side,
    createdAt: t.createdAt,
  };
}

export interface CandleRecord {
  time: number; // unix seconds (UTCTimestamp for lightweight-charts v5)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface WalletBalance {
  asset: string;
  available: number;
  locked: number;
}

export interface UserPublic {
  id: string;
  email: string;
  username: string;
  fullName: string;
  phone: string;
  kycLevel: number;
  createdAt: number;
}

export interface EarnProduct {
  id: string;
  asset: string;
  name: string;
  apy: number;
  lockDays: number; // 0 = Flexible
  minStake: number;
  tag: string;
  accentColor: string;
}
