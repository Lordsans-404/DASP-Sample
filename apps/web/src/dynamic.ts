import type { EvmNetwork } from '@dynamic-labs/sdk-react-core';

const environmentId = import.meta.env.VITE_DYNAMIC_ENVIRONMENT_ID?.trim();

if (!environmentId) {
  throw new Error(
    'VITE_DYNAMIC_ENVIRONMENT_ID is required. Add the Dynamic environment ID to the web deployment environment.'
  );
}

export const DYNAMIC_ENVIRONMENT_ID = environmentId;

export const OP_SEPOLIA_NETWORK: EvmNetwork = {
  blockExplorerUrls: ['https://sepolia-optimism.etherscan.io'],
  chainId: 11155420,
  chainName: 'OP Sepolia',
  iconUrls: [],
  name: 'OP Sepolia',
  nativeCurrency: {
    decimals: 18,
    name: 'Ether',
    symbol: 'ETH'
  },
  networkId: 11155420,
  rpcUrls: ['https://sepolia.optimism.io'],
  vanityName: 'OP Sepolia'
};
