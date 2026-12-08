import { Contract, HDNodeWallet, Interface, JsonRpcProvider, Transaction, getAddress, keccak256 } from 'ethers';
import type { TransactionRequest } from 'ethers';
import { BroadcastRejected } from './model';
import type { Adapter, Network, Review, Transfer } from './model';

const abi = new Interface([
  'function balanceOf(address owner) view returns (uint256)',
  'function transfer(address to, uint256 value) returns (bool)',
]);
const gasOracleAbi = ['function getL1FeeUpperBound(uint256 unsignedTxSize) view returns (uint256)'];
const providers = new Map<string, JsonRpcProvider>();

function wallet(seed: Uint8Array, index: number) {
  return HDNodeWallet.fromSeed(seed).derivePath(`m/44'/60'/0'/0/${index}`);
}

async function provider(network: Network) {
  let rpc = providers.get(network.id);
  if (!rpc) {
    rpc = new JsonRpcProvider(network.rpc, network.chainId);
    providers.set(network.id, rpc);
  }
  if ((await rpc.getNetwork()).chainId !== BigInt(network.chainId!)) {
    throw new Error('The RPC is connected to the wrong network.');
  }
  return rpc;
}

// Node replies meaning the transaction is already in the mempool.
const alreadyAccepted = /already known|known transaction|already imported|already exists/i;
// Node replies that refuse this exact transaction. Gateway, rate-limit and internal errors are deliberately absent.
const refused = new RegExp([
  'insufficient funds', 'nonce too low', 'underpriced', 'fee cap', 'max fee per gas less than',
  'base fee exceeds gas limit', 'intrinsic gas too low', 'exceeds block gas limit', 'invalid sender',
  'tx type not supported', 'oversized data', 'exceeds the configured cap',
].join('|'), 'i');

function nodeMessage(error: unknown): string | undefined {
  // ethers keeps the JSON-RPC error at info.error for mapped codes and at error for UNKNOWN_ERROR.
  const shape = error as { info?: { error?: { message?: unknown } }; error?: { message?: unknown } } | null;
  const text = shape?.info?.error?.message ?? shape?.error?.message;
  return typeof text === 'string' ? text : undefined;
}

export async function sendRaw(rpc: JsonRpcProvider, raw: string) {
  try {
    await rpc.broadcastTransaction(raw);
  } catch (error) {
    const reason = nodeMessage(error);
    if (reason && alreadyAccepted.test(reason)) return;
    if (reason && refused.test(reason)) throw new BroadcastRejected(reason);
    throw error;
  }
}

async function prepare(transfer: Transfer): Promise<Review> {
  const { network, account, asset, amount } = transfer;
  const rpc = await provider(network);
  const recipient = getAddress(transfer.recipient.trim());
  if (/^0x0{40}$/i.test(recipient)) throw new Error('Enter a recipient other than the zero address.');
  if (asset.token && recipient === getAddress(asset.token)) {
    throw new Error(`That’s the ${asset.symbol} contract address. Enter the recipient’s wallet address.`);
  }
  const request: TransactionRequest = asset.token
    ? { to: asset.token, data: abi.encodeFunctionData('transfer', [recipient, amount]), value: 0n }
    : { to: recipient, value: amount };
  const debit = asset.token ? 0n : amount;
  const balance = await rpc.getBalance(account.address, 'pending');
  if (balance <= debit) throw new Error(`Insufficient ${network.symbol} for the amount and fee.`);
  // Check the token balance before estimating gas, which would otherwise fail first with a raw revert.
  if (asset.token && await new Contract(asset.token, abi, rpc).balanceOf(account.address) < amount) {
    throw new Error(`Insufficient ${asset.symbol} balance.`);
  }
  const [gasLimit, pricing, nonce] = await Promise.all([
    rpc.estimateGas({ ...request, from: account.address }), rpc.getFeeData(),
    rpc.getTransactionCount(account.address, 'pending'),
  ]);
  if (asset.token) {
    const result = await rpc.call({ ...request, from: account.address });
    if (result === '0x' || !abi.decodeFunctionResult('transfer', result)[0]) {
      throw new Error('The token transfer did not pass simulation.');
    }
  }
  const gasPrice = pricing.maxFeePerGas ?? pricing.gasPrice;
  if (gasPrice === null) throw new Error('The network did not return a gas price.');
  const fees = pricing.maxFeePerGas !== null && pricing.maxPriorityFeePerGas !== null
    ? { type: 2, maxFeePerGas: pricing.maxFeePerGas, maxPriorityFeePerGas: pricing.maxPriorityFeePerGas }
    : { type: 0, gasPrice };
  const unsigned = Transaction.from({
    ...fees, to: request.to as string, data: request.data, value: request.value,
    chainId: network.chainId, nonce, gasLimit,
  });
  async function l1Fee(): Promise<bigint> {
    if (network.id !== 'base') return 0n;
    const oracle = new Contract('0x420000000000000000000000000000000000000F', gasOracleAbi, rpc);
    return oracle.getL1FeeUpperBound((unsigned.unsignedSerialized.length - 2) / 2);
  }
  const fee = gasLimit * gasPrice + await l1Fee();
  if (balance < fee + debit) throw new Error(`Insufficient ${network.symbol} for the amount and fee.`);
  return {
    transfer, recipient, fee, feeLabel: network.id === 'base' ? 'Fee estimate (includes Base L1 data fee)' : 'Maximum gas fee',
    async sign(seed) {
      const signer = wallet(seed, account.index);
      if (signer.address !== account.address) throw new Error('The signer does not match the selected account.');
      await provider(network);
      const [nextNonce, nextBalance, nextL1] = await Promise.all([
        rpc.getTransactionCount(account.address, 'pending'), rpc.getBalance(account.address, 'pending'), l1Fee(),
      ]);
      if (nextNonce !== nonce || gasLimit * gasPrice + nextL1 > fee || nextBalance < debit + fee) {
        throw new Error('The account or fee changed. Reopen the review before sending.');
      }
      const raw = await signer.signTransaction(unsigned);
      return { hash: keccak256(raw), broadcast: () => sendRaw(rpc, raw) };
    },
  };
}

export const evm: Adapter = {
  address: (seed, index) => wallet(seed, index).address,
  async balance(network, account, asset) {
    const rpc = await provider(network);
    const available: bigint = asset.token ? await new Contract(asset.token, abi, rpc).balanceOf(account.address)
      : await rpc.getBalance(account.address);
    return { available };
  },
  receive: async (_network, account) => account.address,
  prepare,
  async status(network, hash) {
    const rpc = await provider(network);
    const receipt = await rpc.getTransactionReceipt(hash);
    if (receipt) return receipt.status === 1 ? 'confirmed' : 'failed';
    return await rpc.getTransaction(hash) ? 'pending' : 'unknown';
  },
};
