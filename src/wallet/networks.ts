import type { Asset, Family, Network } from './model';

const circle = 'https://faucet.circle.com/';
const networks: Network[] = [
  { id: 'ethereum', family: 'evm', name: 'Ethereum Sepolia', symbol: 'ETH', decimals: 18, chainId: 11155111,
    rpc: 'https://ethereum-sepolia.publicnode.com', usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', faucet: circle,
    explorer: (hash) => `https://sepolia.etherscan.io/tx/${hash}`, color: '#a99cfc' },
  { id: 'base', family: 'evm', name: 'Base Sepolia', symbol: 'ETH', decimals: 18, chainId: 84532,
    rpc: 'https://sepolia.base.org', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', faucet: circle,
    explorer: (hash) => `https://sepolia.basescan.org/tx/${hash}`, color: '#7ba2ff' },
  { id: 'arbitrum', family: 'evm', name: 'Arbitrum Sepolia', symbol: 'ETH', decimals: 18, chainId: 421614,
    rpc: 'https://sepolia-rollup.arbitrum.io/rpc', usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', faucet: circle,
    explorer: (hash) => `https://sepolia.arbiscan.io/tx/${hash}`, color: '#6dc6fe' },
  { id: 'polygon', family: 'evm', name: 'Polygon Amoy', symbol: 'POL', decimals: 18, chainId: 80002,
    rpc: 'https://polygon-amoy-bor-rpc.publicnode.com', usdc: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', faucet: circle,
    explorer: (hash) => `https://amoy.polygonscan.com/tx/${hash}`, color: '#d39aff' },
  { id: 'solana', family: 'solana', name: 'Solana Devnet', symbol: 'SOL', decimals: 9,
    rpc: 'https://api.devnet.solana.com', usdc: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', faucet: 'https://faucet.solana.com/',
    explorer: (hash) => `https://explorer.solana.com/tx/${hash}?cluster=devnet`, color: '#6ce6b9' },
  { id: 'bitcoin', family: 'bitcoin', name: 'Bitcoin Testnet4', symbol: 'BTC', decimals: 8,
    rpc: 'https://mempool.emzy.de/testnet4/api',
    explorer: (hash) => `https://mempool.space/testnet4/tx/${hash}`, color: '#ffbc74' },
];

export { networks };

function buildAssets(network: Network): Asset[] {
  const native = { id: `${network.id}:native`, name: network.symbol, symbol: network.symbol, decimals: network.decimals };
  if (!network.usdc) return [native];
  return [native, { id: `${network.id}:${network.usdc}`, name: 'USD Coin', symbol: 'USDC', decimals: 6, token: network.usdc }];
}

const assetRegistry = new Map(networks.map(network => [network.id, buildAssets(network)]));
export const assetsFor = (network: Network) => assetRegistry.get(network.id)!;

export const loadAdapter = (family: Family) => {
  switch (family) {
    case 'evm': return import('./evm').then(module => module.evm);
    case 'solana': return import('./solana').then(module => module.solana);
    case 'bitcoin': return import('./bitcoin').then(module => module.bitcoin);
  }
};
