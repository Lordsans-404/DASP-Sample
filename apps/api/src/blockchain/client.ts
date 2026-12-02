import {
  createPublicClient,
  formatUnits,
  http,
  isAddress,
  parseAbi,
  type Address
} from 'viem';
import { optimismSepolia } from 'viem/chains';
import { INDORAXX_CONFIG } from '@indoraxx/shared';

const rpcUrl = process.env.OP_SEPOLIA_RPC_URL?.trim();

if (!rpcUrl) {
  throw new Error('OP_SEPOLIA_RPC_URL is required');
}

const usdcAddress =
  INDORAXX_CONFIG.network.usdcContractAddress as Address;

if (!isAddress(usdcAddress)) {
  throw new Error('Configured USDC contract address is invalid');
}

const erc20ReadAbi = parseAbi([
  'function balanceOf(address owner) view returns (uint256)'
]);

export const opSepoliaClient = createPublicClient({
  chain: optimismSepolia,
  transport: http(rpcUrl, {
    retryCount: 2,
    timeout: 10_000
  })
});

export interface OnchainBalances {
  walletAddress: Address;
  network: typeof INDORAXX_CONFIG.network.name;
  chainId: typeof INDORAXX_CONFIG.network.chainId;
  usdcContractAddress: Address;
  usdcAtomic: string;
  usdcFormatted: string;
  ethWei: string;
  ethFormatted: string;
  blockNumber: string;
}

export async function readOnchainBalances(
  rawWalletAddress: string
): Promise<OnchainBalances> {
  if (!isAddress(rawWalletAddress)) {
    throw new Error('Stored wallet address is invalid');
  }

  const walletAddress = rawWalletAddress as Address;

  const [usdcAtomic, ethWei, blockNumber] = await Promise.all([
    opSepoliaClient.readContract({
      address: usdcAddress,
      abi: erc20ReadAbi,
      functionName: 'balanceOf',
      args: [walletAddress]
    }),
    opSepoliaClient.getBalance({
      address: walletAddress
    }),
    opSepoliaClient.getBlockNumber()
  ]);

  return {
    walletAddress,
    network: INDORAXX_CONFIG.network.name,
    chainId: INDORAXX_CONFIG.network.chainId,
    usdcContractAddress: usdcAddress,
    usdcAtomic: usdcAtomic.toString(),
    usdcFormatted: formatUnits(
      usdcAtomic,
      INDORAXX_CONFIG.token.decimals
    ),
    ethWei: ethWei.toString(),
    ethFormatted: formatUnits(ethWei, 18),
    blockNumber: blockNumber.toString()
  };
}
