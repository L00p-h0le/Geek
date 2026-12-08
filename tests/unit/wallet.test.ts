import { mnemonicToSeedSync } from '@scure/bip39';
import { base58, hex } from '@scure/base';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { Connection, PublicKey, Transaction as SolanaTransaction } from '@solana/web3.js';
import { Address, OutScript, TEST_NETWORK, Transaction } from '@scure/btc-signer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitcoin, dustThreshold, selectCoins } from '../../src/wallet/bitcoin';
import { evm } from '../../src/wallet/evm';
import { formatAmount, makeAccount, parseAmount } from '../../src/wallet/model';
import { assetsFor, networks } from '../../src/wallet/networks';
import { solana } from '../../src/wallet/solana';

const seed = mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('account identity and recovery', () => {
  it('preserves the second EVM signer after removing the first row', () => {
    const accounts = [0, 1].map(index => makeAccount('evm', index, evm.address(seed, index, 'standard'), 'standard'));
    const [remaining] = accounts.slice(1);
    expect(remaining.index).toBe(1);
    expect(remaining.address).toBe(evm.address(seed, 1, 'standard'));
    expect(remaining.address).not.toBe(evm.address(seed, 0, 'standard'));
  });

  it('reproduces both legacy and standard Solana addresses', () => {
    expect(solana.address(seed, 0, 'standard')).toBe('HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');
    expect(solana.address(seed, 0, 'legacy')).toBe('4ehapimEbjyDxdfsg3uFeSJg5oknTkzLSTQV7RGPuLKu');
  });

  it('uses Testnet4 native SegWit addresses', () => {
    expect(bitcoin.address(seed, 0, 'standard')).toBe('tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl');
  });
});

describe('amounts and coin selection', () => {
  it('keeps base-unit precision and rejects excess decimals', () => {
    expect(parseAmount('123456789.123456', 6)).toBe(123456789123456n);
    expect(formatAmount(123456789123456n, 6)).toBe('123456789.123456');
    expect(() => parseAmount('0.0000001', 6)).toThrow();
    expect(() => parseAmount('1e3', 6)).toThrow();
    expect(() => parseAmount('0', 8)).toThrow();
  });

  it('computes dust thresholds and produces non-dust change', () => {
    expect(dustThreshold(OutScript.encode(Address(TEST_NETWORK).decode(bitcoin.address(seed, 0, 'standard'))))).toBe(294n);
    expect(selectCoins([{ amount: 30000n }], 10000n, 2n, 31)).toMatchObject({ change: 19716n, fee: 284n });
    expect(selectCoins([{ amount: 10250n }], 10000n, 2n, 31)).toMatchObject({ change: 0n, fee: 250n });
    expect(() => selectCoins([{ amount: 10000n }], 10000n, 2n, 31)).toThrow(/Insufficient/);
  });

  it('has unique USDC deployments on exactly five test networks', () => {
    const ids = networks.flatMap(assetsFor).filter(asset => asset.symbol === 'USDC').map(asset => asset.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });
});

it('discovers a funded Bitcoin address and signs a reviewed payment with change', async () => {
  const network = { ...networks.find(item => item.id === 'bitcoin')!, rpc: 'https://btc-test.invalid' };
  const sender = bitcoin.address(seed, 0, 'standard');
  const account = makeAccount('bitcoin', 0, sender, 'standard');
  const recipient = bitcoin.address(seed, 1, 'standard');
  const funding = new Transaction();
  funding.addInput({ txid: '01'.repeat(32), index: 0 });
  funding.addOutputAddress(sender, 30000n, TEST_NETWORK);
  const fundingHex = hex.encode(funding.toBytes(true, true));
  const blank = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
  let output: Transaction | undefined;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/block-height/0') return new Response('00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043');
    if (path.endsWith('/utxo')) return Response.json([{ txid: funding.id, vout: 0, value: 30000, status: { confirmed: true } }]);
    if (path.startsWith('/address/')) return Response.json({
      chain_stats: path.endsWith(sender) ? { ...blank, tx_count: 1, funded_txo_sum: 30000 } : blank,
      mempool_stats: blank,
    });
    if (path === '/v1/fees/recommended') return Response.json({ halfHourFee: 2 });
    if (path.endsWith('/outspend/0')) return Response.json({ spent: false });
    if (path.endsWith('/hex')) return new Response(fundingHex);
    if (path === '/tx' && init?.method === 'POST') {
      output = Transaction.fromRaw(hex.decode(init.body as string));
      return new Response(output.id);
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  expect(await bitcoin.receive(network, account, seed)).not.toBe(sender);
  expect(await bitcoin.balance(network, account, assetsFor(network)[0], seed)).toMatchObject({ available: 30000n });
  const review = await bitcoin.prepare({ network, account, asset: assetsFor(network)[0], recipient, amount: 10000n }, seed);
  const signed = await review.sign(seed);
  await signed.broadcast();
  expect(output?.id).toBe(signed.hash);
  expect(output?.getOutput(0).amount).toBe(10000n);
  expect(output?.getOutput(1).amount).toBe(review.change);
  expect(output?.getInput(0).finalScriptWitness).toHaveLength(2);
}, 15000);


it('quotes the Solana USDC account deposit, signs locally, and broadcasts the reviewed transfer', async () => {
  const network = networks.find(item => item.id === 'solana')!;
  const owner = solana.address(seed, 0, 'standard');
  const recipient = solana.address(seed, 1, 'standard');
  const account = makeAccount('solana', 0, owner, 'standard');
  const asset = assetsFor(network)[1];
  const ata = getAssociatedTokenAddressSync(new PublicKey(asset.token!), new PublicKey(owner));
  vi.spyOn(Connection.prototype, 'getGenesisHash').mockResolvedValue('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG');
  vi.spyOn(Connection.prototype, 'getLatestBlockhash').mockImplementation(async function (this: Connection) {
    this.getBlockHeight = async () => 100;
    return { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 999 };
  });
  vi.spyOn(Connection.prototype, 'getAccountInfo').mockResolvedValue(null);
  vi.spyOn(Connection.prototype, 'getMinimumBalanceForRentExemption').mockResolvedValue(2_039_280);
  vi.spyOn(Connection.prototype, 'getFeeForMessage').mockResolvedValue({ context: { slot: 1 }, value: 5000 });
  vi.spyOn(Connection.prototype, 'getBalance').mockResolvedValue(1_000_000_000);
  vi.spyOn(Connection.prototype, 'getParsedTokenAccountsByOwner').mockResolvedValue({
    context: { slot: 1 },
    value: [{ pubkey: ata, account: {
      executable: false, owner: TOKEN_PROGRAM_ID, lamports: 2_039_280,
      data: { parsed: { info: { tokenAmount: { amount: '1000000' } } }, program: 'spl-token', space: 165 },
    } }],
  });
  const send = vi.spyOn(Connection.prototype, 'sendRawTransaction').mockImplementation(async raw => {
    const transaction = SolanaTransaction.from(raw);
    expect(transaction.verifySignatures()).toBe(true);
    expect(transaction.feePayer?.toBase58()).toBe(owner);
    expect(transaction.instructions).toHaveLength(2);
    return base58.encode(transaction.signature!);
  });

  const review = await solana.prepare({ network, account, asset, recipient, amount: 50_000n }, seed);
  expect(review.fee).toBe(2_044_280n);
  const signed = await review.sign(seed);
  await signed.broadcast();
  expect(await send.mock.results[0].value).toBe(signed.hash);
});
