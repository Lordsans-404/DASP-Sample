export const INDORAXX_CONFIG = {
  network: {
    name: 'OP Sepolia',
    chainId: 11155420,
    usdcContractAddress: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',
    explorerBaseUrl: 'https://sepolia-optimism.etherscan.io'
  },
  conversion: {
    idrPerUsdc: 18_000,
    feeRate: 0
  },
  initialBalances: {
    userIdr: 100_000,
    ownerIdr: 100_000_000
  },
  token: {
    symbol: 'USDC',
    decimals: 6
  }
} as const;

export type ConversionDirection = 'IDR_TO_USDC' | 'USDC_TO_IDR';

export type ConversionStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

export interface AccountSummary {
  id: string;
  dynamicUserId: string;
  role: 'OWNER' | 'USER';
  email: string | null;
  walletAddress: string;
}

export interface WalletSummary {
  idrAvailable: number;
  idrReserved: number;
  usdcAtomic: string;
  walletAddress: string;
}

export interface ConversionRecord {
  id: string;
  accountId: string;
  direction: ConversionDirection;
  idrAmount: number;
  usdcAtomic: string;
  rateSnapshot: number;
  feeAmount: number;
  status: ConversionStatus;
  transactionHash: string | null;
  failureReason: string | null;
  createdAt: string;
  completedAt: string | null;
}
