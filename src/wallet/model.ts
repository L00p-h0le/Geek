export type Family = 'evm' | 'solana' | 'bitcoin';
export type SolanaMode = 'standard' | 'legacy';
export type NetworkId = 'ethereum' | 'base' | 'arbitrum' | 'polygon' | 'solana' | 'bitcoin';

export interface Network {
  id: NetworkId;
  family: Family;
  name: string;
  symbol: string;
  decimals: number;
  rpc: string;
  chainId?: number;
  usdc?: string;
  faucet?: string;
  explorer: (hash: string) => string;
  color: string;
}

export interface Account {
  id: string;
  family: Family;
  index: number;
  address: string;
  mode: SolanaMode;
}

export interface Asset {
  id: string;
  name: string;
  symbol: string;
  decimals: number;
  token?: string;
}

export interface Balance {
  available: bigint;
  pending?: bigint;
}

export interface Transfer {
  network: Network;
  account: Account;
  asset: Asset;
  recipient: string;
  amount: bigint;
}

/**
 * The network definitively refused a transaction, so resending the same bytes cannot succeed.
 * Every other broadcast error leaves the outcome uncertain.
 */
export class BroadcastRejected extends Error {
  constructor(reason: string) {
    super(reason.length > 240 ? `${reason.slice(0, 237)}…` : reason);
    this.name = 'BroadcastRejected';
  }
}

export interface SignedTransfer {
  hash: string;
  /**
   * Resolves once the network accepts the transaction, including when it already knows it.
   * Rejects with BroadcastRejected on a definitive refusal, or any other error when the outcome is unclear.
   */
  broadcast: () => Promise<void>;
  expiresAtBlock?: number;
}

export interface Review {
  transfer: Transfer;
  recipient: string;
  fee: bigint;
  feeLabel: string;
  detail?: string;
  change?: bigint;
  sign: (seed: Uint8Array) => Promise<SignedTransfer>;
}

export type ChainStatus = 'pending' | 'confirmed' | 'failed' | 'unknown';

export interface Adapter {
  address: (seed: Uint8Array, index: number, mode: SolanaMode) => string;
  balance: (network: Network, account: Account, asset: Asset, seed: Uint8Array) => Promise<Balance>;
  receive: (network: Network, account: Account, seed: Uint8Array) => Promise<string>;
  prepare: (transfer: Transfer, seed: Uint8Array) => Promise<Review>;
  status: (network: Network, hash: string, expiresAtBlock?: number) => Promise<ChainStatus>;
}

export function makeAccount(family: Family, index: number, address: string, mode: SolanaMode): Account {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) {
    throw new Error('Enter an account index between 0 and 2147483647.');
  }
  return { id: `${family}:${family === 'solana' ? mode : 'standard'}:${index}`, family, index, address, mode };
}

export function parseAmount(value: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || value.length > 80 || (match[2]?.length ?? 0) > decimals) {
    throw new Error(`Enter a positive amount with at most ${decimals} decimal places.`);
  }
  const units = BigInt(match[1] + (match[2] ?? '').padEnd(decimals, '0'));
  if (units <= 0n) throw new Error('Enter an amount greater than zero.');
  return units;
}

export function formatAmount(units: bigint, decimals: number): string {
  const sign = units < 0n ? '-' : '';
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, '0');
  if (!decimals) return sign + digits;
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return sign + digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Try again.';
}
