export type OrderSide = 'buy' | 'sell';
export type OrderType = 'limit' | 'market' | 'stop_limit';
export type CandleInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
export type DataSourceKind = 'binance' | 'fx_derived' | 'simulated' | 'stale' | 'unavailable';
export type CandleSourceKind = 'binance' | 'simulated' | 'stale' | 'unavailable';

export interface TickerSnapshot {
  pairId: string;
  tickerId: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: 'IDR' | 'USDT';
  name: string;
  category: 'Layer 1' | 'DeFi' | 'AI & Infra' | 'Meme' | 'Gaming' | 'Stablecoin' | 'Exchange';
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
  dataSource?: DataSourceKind;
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

export interface TradeRecord {
  id: string;
  pairId: string;
  price: number;
  amount: number;
  quoteVolume: number;
  side: OrderSide;
  fee: number;
  createdAt: number;
}

export interface CandleRecord {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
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
  quoteSpent: number;
  fee: number;
  status: 'open' | 'partial' | 'filled' | 'cancelled';
  createdAt: number;
  updatedAt: number;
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

export interface WalletAsset {
  asset: string;
  name: string;
  color: string;
  available: number;
  locked: number;
  staked: number;
  total: number;
  priceIdr: number | null;
  valueIdr: number | null;
  priceUnavailable?: boolean;
  changePercent24h: number;
  networks: {
    id: string;
    name: string;
    withdrawFee: number;
    minWithdraw: number;
    confirmations: number;
  }[];
}

export interface WalletResponse {
  summary: {
    totalIdr: number;
    totalBtc: number | null;
    availableIdr: number;
    hasUnavailablePrices?: boolean;
    unavailableAssets?: string[];
  };
  assets: WalletAsset[];
}

export interface TransactionRecord {
  id: string;
  type: string;
  asset: string;
  amount: number;
  fee: number;
  netAmount: number;
  channel: string;
  destination: string;
  referenceCode: string;
  status: string;
  createdAt: number;
}

export interface EarnProduct {
  id: string;
  asset: string;
  name: string;
  apy: number;
  lockDays: number;
  minStake: number;
  tag: string;
  accentColor: string;
  priceIdr?: number | null;
}

export interface StakingPosition {
  id: string;
  productId: string;
  asset: string;
  amount: number;
  apy: number;
  lockDays: number;
  accruedReward: number;
  valueIdr: number | null;
  priceUnavailable?: boolean;
  status: 'active' | 'redeemed';
  startedAt: number;
  unlocksAt: number;
}

export interface PriceAlarm {
  id: string;
  pairId: string;
  targetPrice: number;
  direction: 'above' | 'below';
  triggered: boolean;
  createdAt: number;
  triggeredAt: number | null;
}

export interface LiveFeedStatus {
  enabled: boolean;
  mode: 'live' | 'fallback' | 'disabled';
  fxStatus?: 'live' | 'stale' | 'fallback' | 'error' | 'disabled';
  cryptoSource: string;
  fxSource: string;
  usdIdrRate: number;
  fxDate: string | null;
  syncedSymbols: number;
  staleSymbols?: number;
  totalMappedSymbols: number;
  lastTickerSyncAt: number | null;
  lastFxSyncAt: number | null;
  fxError?: string | null;
  tickerError?: string | null;
  lastError: string | null;
}
