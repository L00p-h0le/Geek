import { mnemonicToSeedSync } from '@scure/bip39';
import { Connection, SendTransactionError } from '@solana/web3.js';
import { HDNodeWallet, JsonRpcProvider, Transaction } from 'ethers';
import type { JsonRpcError, JsonRpcPayload, JsonRpcResult } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitRaw } from '../../src/wallet/bitcoin';
import { settle } from '../../src/wallet/broadcast';
import { sendRaw as sendEvm } from '../../src/wallet/evm';
import { BroadcastRejected } from '../../src/wallet/model';
import type { ChainStatus } from '../../src/wallet/model';
import { networks } from '../../src/wallet/networks';
import { sendRaw as sendSolana } from '../../src/wallet/solana';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const reject = (reason: string) => () => Promise.reject(new BroadcastRejected(reason));
const status = (value: ChainStatus) => () => Promise.resolve(value);

describe('settle', () => {
  it('records an accepted broadcast as pending', async () => {
    expect(await settle(() => Promise.resolve(), status('unknown'))).toEqual({ status: 'pending' });
  });

  it('fails a definitive rejection for a transaction the chain does not know, keeping the reason', async () => {
    expect(await settle(reject('insufficient funds'), status('unknown'))).toEqual({ status: 'failed', reason: 'insufficient funds' });
  });

  it('trusts the chain over a rejection, because a retry is refused once the first copy lands', async () => {
    expect(await settle(reject('nonce too low'), status('pending'))).toEqual({ status: 'pending' });
    expect(await settle(reject('nonce too low'), status('confirmed'))).toEqual({ status: 'confirmed' });
  });

  it('keeps an unclear failure retryable, even when the status lookup also fails', async () => {
    const timeout = () => Promise.reject(new Error('timeout'));
    expect(await settle(timeout, status('unknown'))).toEqual({ status: 'unknown' });
    expect(await settle(timeout, () => Promise.reject(new Error('rate limited')))).toEqual({ status: 'unknown' });
    expect(await settle(reject('underpriced'), () => Promise.reject(new Error('rate limited'))))
      .toEqual({ status: 'failed', reason: 'underpriced' });
  });
});

describe('EVM broadcast classification', () => {
  class FakeRpc extends JsonRpcProvider {
    reply: (method: string) => Pick<JsonRpcError, 'error'> | Pick<JsonRpcResult, 'result'>;
    constructor(reply: FakeRpc['reply']) {
      super('http://rpc.invalid', 11155111, { staticNetwork: true, batchMaxCount: 1 });
      this.reply = reply;
    }
    async _send(payload: JsonRpcPayload | JsonRpcPayload[]) {
      return [payload].flat().map(item => ({ id: item.id, ...this.reply(item.method) }) as JsonRpcResult | JsonRpcError);
    }
  }

  async function signedRaw() {
    const seed = mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    return HDNodeWallet.fromSeed(seed).derivePath("m/44'/60'/0'/0/0").signTransaction({
      to: '0x0000000000000000000000000000000000000001', value: 1n, chainId: 11155111, nonce: 0, gasLimit: 21000, gasPrice: 1n,
    });
  }

  function node(message: string, code = -32000) {
    return new FakeRpc(method => method === 'eth_blockNumber' ? { result: '0x1' } : { error: { code, message } });
  }

  it('accepts a successful send and a transaction the node already holds', async () => {
    const raw = await signedRaw();
    const hash = Transaction.from(raw).hash;
    await expect(sendEvm(new FakeRpc(method => ({ result: method === 'eth_blockNumber' ? '0x1' : hash })), raw)).resolves.toBeUndefined();
    await expect(sendEvm(node('already known'), raw)).resolves.toBeUndefined();
  });

  it.each([
    'insufficient funds for gas * price + value: balance 0, tx cost 21001',
    'nonce too low: next nonce 4, tx nonce 0',
    'transaction underpriced',
    'max fee per gas less than block base fee',
    'intrinsic gas too low',
  ])('rejects "%s" with the node message', async reason => {
    const error = await sendEvm(node(reason), await signedRaw()).catch(cause => cause);
    expect(error).toBeInstanceOf(BroadcastRejected);
    expect(error.message).toBe(reason);
  });

  it.each([
    ['header not found', -32000],
    ['rate limit exceeded', -32005],
    ['internal error', -32603],
  ])('leaves "%s" uncertain', async (reason, code) => {
    const error = await sendEvm(node(reason, code), await signedRaw()).catch(cause => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BroadcastRejected);
  });
});

describe('Bitcoin broadcast classification', () => {
  const network = { ...networks.find(item => item.id === 'bitcoin')!, rpc: 'https://btc-test.invalid' };
  const hash = 'ab'.repeat(32);
  const reply = (body: string, status = 200) => vi.stubGlobal('fetch', async () => new Response(body, { status }));

  it('accepts the matching ID and transactions Bitcoin Core already has', async () => {
    reply(hash);
    await expect(submitRaw(network, '00', hash)).resolves.toBeUndefined();
    reply('sendrawtransaction RPC error: {"code":-27,"message":"Transaction outputs already in utxo set"}', 400);
    await expect(submitRaw(network, '00', hash)).resolves.toBeUndefined();
    reply('sendrawtransaction RPC error: {"code":-26,"message":"txn-already-in-mempool"}', 400);
    await expect(submitRaw(network, '00', hash)).resolves.toBeUndefined();
  });

  it('rejects a Bitcoin Core refusal with its message', async () => {
    reply('sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}', 400);
    const error = await submitRaw(network, '00', hash).catch(cause => cause);
    expect(error).toBeInstanceOf(BroadcastRejected);
    expect(error.message).toBe('min relay fee not met, 100 < 141');
  });

  it.each([[503, 'unavailable'], [429, 'slow down']])('leaves HTTP %i uncertain', async (code, body) => {
    reply(body, code);
    const error = await submitRaw(network, '00', hash).catch(cause => cause);
    expect(error).not.toBeInstanceOf(BroadcastRejected);
  });
});

describe('Solana broadcast classification', () => {
  const rpc = new Connection('https://solana.invalid');
  const fail = (error: Error) => vi.spyOn(Connection.prototype, 'sendRawTransaction').mockRejectedValue(error);
  const simulation = (transactionMessage: string) => new SendTransactionError({ action: 'simulate', signature: '', transactionMessage });

  it('rejects a failed preflight with the readable reason', async () => {
    fail(simulation('Transaction simulation failed: Transaction results in an account (1) with insufficient funds for rent'));
    const error = await sendSolana(rpc, new Uint8Array()).catch(cause => cause);
    expect(error).toBeInstanceOf(BroadcastRejected);
    expect(error.message).toBe('Transaction results in an account (1) with insufficient funds for rent');
  });

  it('accepts a transaction the cluster already processed', async () => {
    fail(simulation('Transaction simulation failed: This transaction has already been processed'));
    await expect(sendSolana(rpc, new Uint8Array())).resolves.toBeUndefined();
  });

  it('leaves node health and transport errors uncertain', async () => {
    fail(simulation('Node is behind by 120 slots'));
    expect(await sendSolana(rpc, new Uint8Array()).catch(cause => cause)).not.toBeInstanceOf(BroadcastRejected);
    fail(new TypeError('Failed to fetch'));
    expect(await sendSolana(rpc, new Uint8Array()).catch(cause => cause)).not.toBeInstanceOf(BroadcastRejected);
  });
});
