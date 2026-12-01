import { EarnProduct, MarketConfig } from '../types.js';

interface RawAssetSeed {
  base: string;
  name: string;
  category: MarketConfig['category'];
  priceIdr: number;
  volBase: number;
  color: string;
  vol?: number;
  featured?: boolean;
  isNew?: boolean;
  networks?: MarketConfig['networks'];
}

const USDT_IDR_RATE = 16050;

function computePrecision(price: number): {
  tickSize: number;
  priceDecimals: number;
  stepSize: number;
  amountDecimals: number;
  minBaseOrder: number;
} {
  if (price >= 100_000_000) {
    return { tickSize: 1000, priceDecimals: 0, stepSize: 0.00001, amountDecimals: 5, minBaseOrder: 0.00005 };
  }
  if (price >= 10_000_000) {
    return { tickSize: 1000, priceDecimals: 0, stepSize: 0.0001, amountDecimals: 4, minBaseOrder: 0.0005 };
  }
  if (price >= 1_000_000) {
    return { tickSize: 500, priceDecimals: 0, stepSize: 0.001, amountDecimals: 3, minBaseOrder: 0.005 };
  }
  if (price >= 100_000) {
    return { tickSize: 100, priceDecimals: 0, stepSize: 0.01, amountDecimals: 2, minBaseOrder: 0.05 };
  }
  if (price >= 10_000) {
    return { tickSize: 10, priceDecimals: 0, stepSize: 0.1, amountDecimals: 1, minBaseOrder: 1 };
  }
  if (price >= 100) {
    return { tickSize: 1, priceDecimals: 0, stepSize: 1, amountDecimals: 0, minBaseOrder: 10 };
  }
  if (price >= 1) {
    return { tickSize: 0.01, priceDecimals: 2, stepSize: 10, amountDecimals: 0, minBaseOrder: 100 };
  }
  return { tickSize: 0.0001, priceDecimals: 4, stepSize: 1000, amountDecimals: 0, minBaseOrder: 10000 };
}

function defaultNetworks(base: string, priceIdr: number): MarketConfig['networks'] {
  const approxFeeBase = Number((25000 / Math.max(priceIdr, 0.0001)).toPrecision(3));
  const minW = Number((100000 / Math.max(priceIdr, 0.0001)).toPrecision(3));
  if (base === 'BTC') {
    return [
      { id: 'BTC', name: 'Bitcoin Mainnet', withdrawFee: 0.00025, minWithdraw: 0.0005, confirmations: 2 },
      { id: 'LIGHTNING', name: 'Lightning Network', withdrawFee: 0.00001, minWithdraw: 0.0001, confirmations: 1 },
    ];
  }
  if (base === 'ETH') {
    return [
      { id: 'ERC20', name: 'Ethereum (ERC20)', withdrawFee: 0.0025, minWithdraw: 0.01, confirmations: 12 },
      { id: 'ARB', name: 'Arbitrum One', withdrawFee: 0.0003, minWithdraw: 0.005, confirmations: 12 },
      { id: 'BASE', name: 'Base Network', withdrawFee: 0.0002, minWithdraw: 0.005, confirmations: 12 },
    ];
  }
  if (base === 'USDT' || base === 'USDC') {
    return [
      { id: 'TRC20', name: 'TRON (TRC20)', withdrawFee: 1, minWithdraw: 10, confirmations: 20 },
      { id: 'ERC20', name: 'Ethereum (ERC20)', withdrawFee: 5, minWithdraw: 20, confirmations: 12 },
      { id: 'BEP20', name: 'BNB Smart Chain (BEP20)', withdrawFee: 0.5, minWithdraw: 10, confirmations: 15 },
      { id: 'SOL', name: 'Solana (SPL)', withdrawFee: 0.8, minWithdraw: 10, confirmations: 32 },
    ];
  }
  if (base === 'SOL') {
    return [{ id: 'SOL', name: 'Solana Mainnet', withdrawFee: 0.008, minWithdraw: 0.05, confirmations: 32 }];
  }
  return [
    { id: `${base}_MAIN`, name: `${base} Native / ERC20`, withdrawFee: approxFeeBase, minWithdraw: minW, confirmations: 12 },
    { id: 'BEP20', name: 'BNB Smart Chain (BEP20)', withdrawFee: Number((approxFeeBase * 0.4).toPrecision(3)), minWithdraw: minW, confirmations: 15 },
  ];
}

const IDR_SEEDS: RawAssetSeed[] = [
  { base: 'BTC', name: 'Bitcoin', category: 'Layer 1', priceIdr: 1_548_500_000, volBase: 142.8, color: '#F7931A', vol: 0.0014, featured: true },
  { base: 'ETH', name: 'Ethereum', category: 'Layer 1', priceIdr: 54_320_000, volBase: 1840.5, color: '#627EEA', vol: 0.0018, featured: true },
  { base: 'USDT', name: 'Tether USD', category: 'Stablecoin', priceIdr: 16_050, volBase: 4_850_000, color: '#26A17B', vol: 0.0002, featured: true },
  { base: 'SOL', name: 'Solana', category: 'Layer 1', priceIdr: 3_415_000, volBase: 28_400, color: '#14F195', vol: 0.0024, featured: true },
  { base: 'BNB', name: 'BNB', category: 'Exchange', priceIdr: 10_880_000, volBase: 4_920, color: '#F3BA2F', vol: 0.0017, featured: true },
  { base: 'XRP', name: 'XRP', category: 'Layer 1', priceIdr: 22_950, volBase: 2_650_000, color: '#00AAE4', vol: 0.0025, featured: true },
  { base: 'DOGE', name: 'Dogecoin', category: 'Meme', priceIdr: 6_280, volBase: 9_120_000, color: '#C2A633', vol: 0.0031, featured: true },
  { base: 'ADA', name: 'Cardano', category: 'Layer 1', priceIdr: 14_650, volBase: 3_420_000, color: '#0033AD', vol: 0.0023, featured: true },
  { base: 'SUI', name: 'Sui', category: 'Layer 1', priceIdr: 56_800, volBase: 820_000, color: '#4DA2FF', vol: 0.0028, featured: true, isNew: true },
  { base: 'TON', name: 'Toncoin', category: 'Layer 1', priceIdr: 92_400, volBase: 510_000, color: '#0098EA', vol: 0.0022 },
  { base: 'AVAX', name: 'Avalanche', category: 'Layer 1', priceIdr: 682_000, volBase: 64_000, color: '#E84142', vol: 0.0025 },
  { base: 'TRX', name: 'TRON', category: 'Layer 1', priceIdr: 3_360, volBase: 11_400_000, color: '#FF060A', vol: 0.0016 },
  { base: 'DOT', name: 'Polkadot', category: 'Layer 1', priceIdr: 128_500, volBase: 295_000, color: '#E6007A', vol: 0.0022 },
  { base: 'LINK', name: 'Chainlink', category: 'DeFi', priceIdr: 296_000, volBase: 185_000, color: '#375BD2', vol: 0.0023 },
  { base: 'POL', name: 'Polygon', category: 'Layer 1', priceIdr: 8_420, volBase: 4_100_000, color: '#8247E5', vol: 0.0024 },
  { base: 'SHIB', name: 'Shiba Inu', category: 'Meme', priceIdr: 0.425, volBase: 68_000_000_000, color: '#FFA409', vol: 0.0036 },
  { base: 'PEPE', name: 'Pepe', category: 'Meme', priceIdr: 0.342, volBase: 92_000_000_000, color: '#4CAF50', vol: 0.0042, featured: true },
  { base: 'USDC', name: 'USD Coin', category: 'Stablecoin', priceIdr: 16_040, volBase: 1_950_000, color: '#2775CA', vol: 0.00018 },
  { base: 'IDRT', name: 'Rupiah Token', category: 'Stablecoin', priceIdr: 1.0, volBase: 42_000_000_000, color: '#DC2626', vol: 0.00008 },
  { base: 'XAUT', name: 'Tether Gold', category: 'Stablecoin', priceIdr: 43_250_000, volBase: 310, color: '#D4AF37', vol: 0.0007 },
  { base: 'LTC', name: 'Litecoin', category: 'Layer 1', priceIdr: 1_625_000, volBase: 18_500, color: '#345D9D', vol: 0.0019 },
  { base: 'BCH', name: 'Bitcoin Cash', category: 'Layer 1', priceIdr: 7_860_000, volBase: 3_800, color: '#0AC18E', vol: 0.0022 },
  { base: 'NEAR', name: 'NEAR Protocol', category: 'AI & Infra', priceIdr: 102_500, volBase: 380_000, color: '#00EC97', vol: 0.0027 },
  { base: 'UNI', name: 'Uniswap', category: 'DeFi', priceIdr: 198_500, volBase: 210_000, color: '#FF007A', vol: 0.0024 },
  { base: 'AAVE', name: 'Aave', category: 'DeFi', priceIdr: 3_160_000, volBase: 14_200, color: '#B6509E', vol: 0.0025 },
  { base: 'MKR', name: 'Maker', category: 'DeFi', priceIdr: 28_450_000, volBase: 980, color: '#1AAB9B', vol: 0.0021 },
  { base: 'LDO', name: 'Lido DAO', category: 'DeFi', priceIdr: 29_900, volBase: 640_000, color: '#00A3FF', vol: 0.0028 },
  { base: 'ENA', name: 'Ethena', category: 'DeFi', priceIdr: 11_450, volBase: 2_300_000, color: '#E2E8F0', vol: 0.0033, isNew: true },
  { base: 'JUP', name: 'Jupiter', category: 'DeFi', priceIdr: 17_850, volBase: 1_750_000, color: '#22C55E', vol: 0.0030, isNew: true },
  { base: 'INJ', name: 'Injective', category: 'DeFi', priceIdr: 436_000, volBase: 72_000, color: '#00F2FE', vol: 0.0028 },
  { base: 'ARB', name: 'Arbitrum', category: 'Layer 1', priceIdr: 14_250, volBase: 2_900_000, color: '#28A0F0', vol: 0.0026 },
  { base: 'OP', name: 'Optimism', category: 'Layer 1', priceIdr: 36_450, volBase: 910_000, color: '#FF0420', vol: 0.0026 },
  { base: 'APT', name: 'Aptos', category: 'Layer 1', priceIdr: 195_500, volBase: 225_000, color: '#38BDF8', vol: 0.0027 },
  { base: 'ATOM', name: 'Cosmos', category: 'Layer 1', priceIdr: 132_000, volBase: 260_000, color: '#6F7390', vol: 0.0022 },
  { base: 'SEI', name: 'Sei', category: 'Layer 1', priceIdr: 9_620, volBase: 3_150_000, color: '#9B1C1C', vol: 0.0031 },
  { base: 'TIA', name: 'Celestia', category: 'AI & Infra', priceIdr: 118_500, volBase: 340_000, color: '#7B2BF9', vol: 0.0032 },
  { base: 'STX', name: 'Stacks', category: 'Layer 1', priceIdr: 34_600, volBase: 890_000, color: '#FC6432', vol: 0.0028 },
  { base: 'RENDER', name: 'Render', category: 'AI & Infra', priceIdr: 135_500, volBase: 410_000, color: '#FFFFFF', vol: 0.0031, featured: true },
  { base: 'FET', name: 'Artificial Superintelligence', category: 'AI & Infra', priceIdr: 24_600, volBase: 1_900_000, color: '#06B6D4', vol: 0.0033 },
  { base: 'TAO', name: 'Bittensor', category: 'AI & Infra', priceIdr: 8_960_000, volBase: 2_950, color: '#E5E7EB', vol: 0.0034, isNew: true },
  { base: 'FIL', name: 'Filecoin', category: 'AI & Infra', priceIdr: 94_200, volBase: 440_000, color: '#0090FF', vol: 0.0025 },
  { base: 'PYTH', name: 'Pyth Network', category: 'AI & Infra', priceIdr: 7_220, volBase: 3_600_000, color: '#A855F7', vol: 0.0030 },
  { base: 'WIF', name: 'dogwifhat', category: 'Meme', priceIdr: 48_200, volBase: 1_120_000, color: '#D97706', vol: 0.0044, isNew: true },
  { base: 'BONK', name: 'Bonk', category: 'Meme', priceIdr: 0.685, volBase: 55_000_000_000, color: '#F59E0B', vol: 0.0041 },
  { base: 'FLOKI', name: 'FLOKI', category: 'Meme', priceIdr: 3.96, volBase: 9_800_000_000, color: '#F97316', vol: 0.0039 },
  { base: 'IMX', name: 'Immutable', category: 'Gaming', priceIdr: 28_300, volBase: 950_000, color: '#00C2FF', vol: 0.0029 },
  { base: 'GALA', name: 'Gala', category: 'Gaming', priceIdr: 622, volBase: 42_000_000, color: '#3B82F6', vol: 0.0035 },
  { base: 'SAND', name: 'The Sandbox', category: 'Gaming', priceIdr: 9_420, volBase: 2_850_000, color: '#00ADEF', vol: 0.0029 },
  { base: 'MANA', name: 'Decentraland', category: 'Gaming', priceIdr: 8_840, volBase: 2_600_000, color: '#FF2D55', vol: 0.0028 },
  { base: 'AXS', name: 'Axie Infinity', category: 'Gaming', priceIdr: 115_500, volBase: 245_000, color: '#0055D5', vol: 0.0027 },
  { base: 'TEN', name: 'Tokenomy', category: 'Exchange', priceIdr: 186, volBase: 18_500_000, color: '#0EA5E9', vol: 0.0024 },
];

const USDT_PAIR_BASES = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'SUI', 'PEPE'];

export const MARKETS: MarketConfig[] = [
  ...IDR_SEEDS.map((s): MarketConfig => {
    const p = computePrecision(s.priceIdr);
    const id = `${s.base.toLowerCase()}idr`;
    const tickerId = `${s.base.toLowerCase()}_idr`;
    return {
      id,
      tickerId,
      symbol: `${s.base}IDR`,
      baseAsset: s.base,
      quoteAsset: 'IDR',
      name: s.name,
      category: s.category,
      initialPrice: s.priceIdr,
      tickSize: p.tickSize,
      stepSize: p.stepSize,
      priceDecimals: p.priceDecimals,
      amountDecimals: p.amountDecimals,
      minQuoteOrder: 10_000, // Rp 10.000 minimum just like Indodax
      minBaseOrder: p.minBaseOrder,
      volatility: s.vol ?? 0.0022,
      baseVolume24h: s.volBase,
      accentColor: s.color,
      featured: s.featured,
      isNew: s.isNew,
      networks: s.networks ?? defaultNetworks(s.base, s.priceIdr),
    };
  }),
  ...USDT_PAIR_BASES.map((base): MarketConfig => {
    const seed = IDR_SEEDS.find((s) => s.base === base)!;
    const priceUsdt = Number((seed.priceIdr / USDT_IDR_RATE).toPrecision(5));
    const priceDecimals = priceUsdt >= 100 ? 2 : priceUsdt >= 1 ? 4 : priceUsdt >= 0.01 ? 5 : 8;
    const tickSize = Number((10 ** -priceDecimals).toFixed(priceDecimals));
    const amountDecimals = priceUsdt >= 1000 ? 5 : priceUsdt >= 10 ? 3 : priceUsdt >= 0.1 ? 1 : 0;
    const stepSize = Number((10 ** -amountDecimals).toFixed(amountDecimals));
    return {
      id: `${base.toLowerCase()}usdt`,
      tickerId: `${base.toLowerCase()}_usdt`,
      symbol: `${base}USDT`,
      baseAsset: base,
      quoteAsset: 'USDT',
      name: seed.name,
      category: seed.category,
      initialPrice: priceUsdt,
      tickSize,
      stepSize,
      priceDecimals,
      amountDecimals,
      minQuoteOrder: 5, // 5 USDT
      minBaseOrder: Number((5 / priceUsdt).toPrecision(2)),
      volatility: seed.vol ?? 0.0022,
      baseVolume24h: Number((seed.volBase * 0.32).toFixed(2)),
      accentColor: seed.color,
      featured: base === 'BTC' || base === 'ETH' || base === 'SOL',
      networks: defaultNetworks(base, seed.priceIdr),
    };
  }),
];

export const MARKET_BY_ID = new Map<string, MarketConfig>();
export const MARKET_BY_TICKER = new Map<string, MarketConfig>();
export const ASSET_META = new Map<string, { name: string; color: string; networks: MarketConfig['networks'] }>();

ASSET_META.set('IDR', {
  name: 'Indonesian Rupiah',
  color: '#00A8F3',
  networks: [],
});

for (const m of MARKETS) {
  MARKET_BY_ID.set(m.id, m);
  MARKET_BY_TICKER.set(m.tickerId, m);
  if (!ASSET_META.has(m.baseAsset)) {
    ASSET_META.set(m.baseAsset, {
      name: m.name,
      color: m.accentColor,
      networks: m.networks,
    });
  }
}

export function resolveMarket(pairParam: string): MarketConfig | undefined {
  const norm = pairParam.toLowerCase().trim();
  return MARKET_BY_TICKER.get(norm) ?? MARKET_BY_ID.get(norm.replace(/[_/-]/g, ''));
}

export const IDR_PAYMENT_CHANNELS = [
  { id: 'VA_BCA', name: 'BCA Virtual Account', type: 'Virtual Account', fee: 0, minDeposit: 10_000, eta: 'Instant', vaPrefix: '39012' },
  { id: 'VA_MANDIRI', name: 'Mandiri Virtual Account', type: 'Virtual Account', fee: 0, minDeposit: 10_000, eta: 'Instant', vaPrefix: '88795' },
  { id: 'VA_BNI', name: 'BNI Virtual Account', type: 'Virtual Account', fee: 0, minDeposit: 10_000, eta: 'Instant', vaPrefix: '82770' },
  { id: 'VA_BRI', name: 'BRI Virtual Account', type: 'Virtual Account', fee: 0, minDeposit: 10_000, eta: 'Instant', vaPrefix: '12883' },
  { id: 'VA_PERMATA', name: 'Permata Virtual Account', type: 'Virtual Account', fee: 0, minDeposit: 10_000, eta: 'Instant', vaPrefix: '85280' },
  { id: 'QRIS', name: 'QRIS (All Banks & E-Wallets)', type: 'QRIS', fee: 0.007, minDeposit: 10_000, eta: 'Instant', vaPrefix: 'QRIS' },
  { id: 'GOPAY', name: 'GoPay', type: 'E-Wallet', fee: 0.015, minDeposit: 10_000, eta: 'Instant', vaPrefix: 'GOPAY' },
  { id: 'OVO', name: 'OVO', type: 'E-Wallet', fee: 0.015, minDeposit: 10_000, eta: 'Instant', vaPrefix: 'OVO' },
  { id: 'DANA', name: 'DANA', type: 'E-Wallet', fee: 0.015, minDeposit: 10_000, eta: 'Instant', vaPrefix: 'DANA' },
];

export const IDR_WITHDRAW_BANKS = [
  { id: 'BCA', name: 'Bank Central Asia (BCA)', fee: 12_500 },
  { id: 'MANDIRI', name: 'Bank Mandiri', fee: 12_500 },
  { id: 'BNI', name: 'Bank Negara Indonesia (BNI)', fee: 12_500 },
  { id: 'BRI', name: 'Bank Rakyat Indonesia (BRI)', fee: 12_500 },
  { id: 'CIMB', name: 'CIMB Niaga', fee: 12_500 },
  { id: 'PERMATA', name: 'Bank Permata', fee: 12_500 },
  { id: 'JAGO', name: 'Bank Jago', fee: 12_500 },
  { id: 'SEABANK', name: 'SeaBank Indonesia', fee: 12_500 },
];

export const EARN_PRODUCTS: EarnProduct[] = [
  { id: 'earn-usdt-flex', asset: 'USDT', name: 'USDT Flexible Earn', apy: 6.8, lockDays: 0, minStake: 10, tag: 'Flexible', accentColor: '#26A17B' },
  { id: 'earn-sol-30', asset: 'SOL', name: 'Solana Validator Staking', apy: 7.4, lockDays: 30, minStake: 0.5, tag: 'Popular', accentColor: '#14F195' },
  { id: 'earn-eth-flex', asset: 'ETH', name: 'Ethereum Liquid Staking', apy: 4.1, lockDays: 0, minStake: 0.02, tag: 'Flexible', accentColor: '#627EEA' },
  { id: 'earn-btc-60', asset: 'BTC', name: 'Bitcoin Vault Yield', apy: 2.8, lockDays: 60, minStake: 0.001, tag: 'Bluechip', accentColor: '#F7931A' },
  { id: 'earn-dot-30', asset: 'DOT', name: 'Polkadot Nominator Pool', apy: 11.6, lockDays: 30, minStake: 5, tag: 'High APY', accentColor: '#E6007A' },
  { id: 'earn-atom-30', asset: 'ATOM', name: 'Cosmos Hub Staking', apy: 13.2, lockDays: 30, minStake: 5, tag: 'High APY', accentColor: '#6F7390' },
  { id: 'earn-sui-14', asset: 'SUI', name: 'Sui Delegated Staking', apy: 5.5, lockDays: 14, minStake: 20, tag: 'New', accentColor: '#4DA2FF' },
  { id: 'earn-ada-flex', asset: 'ADA', name: 'Cardano Ouroboros Pool', apy: 3.9, lockDays: 0, minStake: 50, tag: 'Flexible', accentColor: '#0033AD' },
  { id: 'earn-ton-30', asset: 'TON', name: 'TON Nominator Staking', apy: 5.2, lockDays: 30, minStake: 10, tag: 'Popular', accentColor: '#0098EA' },
  { id: 'earn-near-30', asset: 'NEAR', name: 'NEAR Protocol Staking', apy: 8.9, lockDays: 30, minStake: 10, tag: 'High APY', accentColor: '#00EC97' },
];
