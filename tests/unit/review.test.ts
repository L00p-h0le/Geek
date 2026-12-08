import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { p2wpkh, TEST_NETWORK } from '@scure/btc-signer';
import { Connection, PublicKey, SystemProgram } from '@solana/web3.js';
import { JsonRpcProvider } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitcoin } from '../../src/wallet/bitcoin';
import { evm } from '../../src/wallet/evm';
import { makeAccount } from '../../src/wallet/model';
import { assetsFor, networks } from '../../src/wallet/networks';
import { solana } from '../../src/wallet/solana';

const seed = mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
const network = (id: string) => networks.find(item => item.id === id)!;

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Bitcoin balance', () => {
  it('shows incoming change as pending without subtracting the spent coin twice', async () => {
    const btc = { ...network('bitcoin'), rpc: 'https://btc-test.invalid' };
    const sender = bitcoin.address(seed, 0, 'standard');
    const change = p2wpkh(HDKey.fromMasterSeed(seed).derive("m/84'/1'/0'/1/0").publicKey!, TEST_NETWORK).address!;
    const blank = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
    // Confirmed: 30,000 sat received. Mempool: that coin spent, paying 10,000 sat away and 19,716 sat change.
    const stats: Record<string, object> = {
      [sender]: { chain_stats: { ...blank, tx_count: 1, funded_txo_sum: 30000 }, mempool_stats: { ...blank, tx_count: 1, spent_txo_sum: 30000 } },
      [change]: { chain_stats: blank, mempool_stats: { ...blank, tx_count: 1, funded_txo_sum: 19716 } },
    };
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/block-height/0') return new Response('00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043');
      const address = path.split('/')[2];
      if (path.endsWith('/utxo')) {
        return Response.json(address === change ? [{ txid: 'ab'.repeat(32), vout: 1, value: 19716, status: { confirmed: false } }] : []);
      }
      return Response.json(stats[address] ?? { chain_stats: blank, mempool_stats: blank });
    });

    const balance = await bitcoin.balance(btc, makeAccount('bitcoin', 0, sender, 'standard'), assetsFor(btc)[0], seed);
    expect(balance).toEqual({ available: 0n, pending: 19716n });
  }, 15000);
});

describe('EVM transfer review', () => {
  const sepolia = network('ethereum');
  const usdc = assetsFor(sepolia)[1];
  const account = makeAccount('evm', 0, evm.address(seed, 0, 'standard'), 'standard');
  const word = (value: bigint) => '0x' + value.toString(16).padStart(64, '0');

  // A Sepolia node holding 1 ETH and 1 USDC. Gas estimation reverts, as it does for an underfunded token transfer.
  function fakeNode() {
    const methods: string[] = [];
    vi.spyOn(JsonRpcProvider.prototype, '_send').mockImplementation(async payload => [payload].flat().map(({ id, method }) => {
      methods.push(method);
      const result = { eth_chainId: '0xaa36a7', eth_getBalance: word(10n ** 18n), eth_call: word(1_000_000n) }[method];
      return result === undefined
        ? { id, error: { code: 3, message: 'execution reverted: ERC20: transfer amount exceeds balance', data: '0x' } }
        : { id, result };
    }));
    return methods;
  }

  it('reports a short token balance before estimating gas', async () => {
    const methods = fakeNode();
    const transfer = { network: sepolia, account, asset: usdc, recipient: '0x0000000000000000000000000000000000000001', amount: 2_000_000n };
    await expect(evm.prepare(transfer, seed)).rejects.toThrow('Insufficient USDC balance.');
    expect(methods).not.toContain('eth_estimateGas');
  });

  it('blocks sending tokens to the token contract itself', async () => {
    fakeNode();
    const transfer = { network: sepolia, account, asset: usdc, recipient: usdc.token!.toLowerCase(), amount: 1n };
    await expect(evm.prepare(transfer, seed)).rejects.toThrow('That’s the USDC contract address');
  });
});

describe('Solana transfer review', () => {
  const devnet = network('solana');
  const [sol, usdc] = assetsFor(devnet);
  const owner = solana.address(seed, 0, 'standard');
  const account = makeAccount('solana', 0, owner, 'standard');
  const recipient = solana.address(seed, 1, 'standard');
  const existing = { executable: false, owner: SystemProgram.programId, lamports: 5_000_000, data: Buffer.alloc(0) };

  // Rent-exempt minimum 890,880 lamports for a plain account, fee 5,000 lamports.
  function cluster({ balance, recipientExists }: { balance: number; recipientExists: boolean }) {
    vi.spyOn(Connection.prototype, 'getGenesisHash').mockResolvedValue('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
    vi.spyOn(Connection.prototype, 'getLatestBlockhash').mockResolvedValue({ blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 999 });
    vi.spyOn(Connection.prototype, 'getMinimumBalanceForRentExemption').mockImplementation(async size => size === 0 ? 890_880 : 2_039_280);
    vi.spyOn(Connection.prototype, 'getAccountInfo').mockImplementation(async (key: PublicKey) =>
      recipientExists && key.toBase58() === recipient ? existing : null);
    vi.spyOn(Connection.prototype, 'getFeeForMessage').mockResolvedValue({ context: { slot: 1 }, value: 5000 });
    vi.spyOn(Connection.prototype, 'getBalance').mockResolvedValue(balance);
  }
  const send = (amount: bigint, asset = sol, to = recipient) => solana.prepare({ network: devnet, account, asset, recipient: to, amount }, seed);

  it('requires a new address to receive at least the rent-exempt minimum', async () => {
    cluster({ balance: 1_000_000_000, recipientExists: false });
    await expect(send(500_000n)).rejects.toThrow('Send at least 0.00089088 SOL');
    await expect(send(890_880n)).resolves.toMatchObject({ fee: 5000n });
  });

  it('allows any amount to an address that already exists', async () => {
    cluster({ balance: 1_000_000_000, recipientExists: true });
    await expect(send(1n)).resolves.toMatchObject({ fee: 5000n });
  });

  it('refuses to leave the sender below the minimum, but allows emptying the account', async () => {
    cluster({ balance: 1_000_000, recipientExists: true });
    await expect(send(500_000n)).rejects.toThrow('This would leave 0.000495 SOL, below the 0.00089088 SOL minimum');
    await expect(send(995_000n)).resolves.toMatchObject({ fee: 5000n });
  });

  it('blocks sending tokens to the mint itself', async () => {
    cluster({ balance: 1_000_000_000, recipientExists: true });
    await expect(send(1n, usdc, usdc.token!)).rejects.toThrow('That’s the USDC mint address');
  });
});
