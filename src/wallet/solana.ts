import { base58 } from '@scure/base';
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync, ACCOUNT_SIZE, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { Connection, Keypair, PublicKey, SendTransactionError, SystemProgram, Transaction } from '@solana/web3.js';
import { solanaChild } from './derive';
import { BroadcastRejected, formatAmount } from './model';
import type { Adapter, Network, Review, Transfer } from './model';

const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const connections = new Map<string, Connection>();

async function connect(network: Network) {
  let rpc = connections.get(network.rpc);
  if (!rpc) {
    rpc = new Connection(network.rpc, { commitment: 'confirmed', disableRetryOnRateLimit: true });
    connections.set(network.rpc, rpc);
  }
  return rpc;
}

async function requireDevnet(rpc: Connection) {
  if (await rpc.getGenesisHash() !== DEVNET_GENESIS) throw new Error('The Solana RPC is connected to the wrong cluster.');
}

async function tokenAccounts(rpc: Connection, owner: PublicKey, mint: PublicKey) {
  const result = await rpc.getParsedTokenAccountsByOwner(owner, { mint }, 'confirmed');
  return result.value.filter(item => item.account.owner.equals(TOKEN_PROGRAM_ID)).map(item => ({
    address: item.pubkey, amount: BigInt(item.account.data.parsed.info.tokenAmount.amount),
  })).sort((a, b) => a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1);
}

/**
 * A preflight failure means the RPC refused to forward the transaction. Node health, rate-limit and
 * network errors leave the outcome unclear.
 */
export async function sendRaw(rpc: Connection, raw: Parameters<Connection['sendRawTransaction']>[0]) {
  try {
    await rpc.sendRawTransaction(raw, { preflightCommitment: 'confirmed', maxRetries: 2 });
  } catch (error) {
    if (!(error instanceof SendTransactionError)) throw error;
    const reason = error.transactionError.message;
    if (/already been processed/i.test(reason)) return;
    if (/^Transaction simulation failed|signature verification fail|precompile verification fail/i.test(reason)) {
      throw new BroadcastRejected(reason.replace(/^Transaction simulation failed:\s*/i, ''));
    }
    throw error;
  }
}

async function prepare(transfer: Transfer): Promise<Review> {
  const { network, account, asset, amount } = transfer;
  const rpc = await connect(network);
  await requireDevnet(rpc);
  const from = new PublicKey(account.address);
  const recipient = new PublicKey(transfer.recipient.trim());
  if (!PublicKey.isOnCurve(recipient.toBytes())) throw new Error('Enter a Solana wallet address.');
  if (amount > (1n << 64n) - 1n) throw new Error('Amount exceeds the Solana transfer limit.');
  if (asset.token && recipient.equals(new PublicKey(asset.token))) {
    throw new Error(`That’s the ${asset.symbol} mint address. Enter the recipient’s wallet address.`);
  }
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: from, blockhash, lastValidBlockHeight });
  // Solana only keeps accounts that hold at least this rent-exempt minimum, or nothing at all.
  const minimum = BigInt(await rpc.getMinimumBalanceForRentExemption(0));
  const sol = (lamports: bigint) => `${formatAmount(lamports, network.decimals)} ${network.symbol}`;
  let rent = 0n;
  if (asset.token) {
    const mint = new PublicKey(asset.token);
    const destination = getAssociatedTokenAddressSync(mint, recipient);
    if (!(await rpc.getAccountInfo(destination, 'confirmed'))) {
      rent = BigInt(await rpc.getMinimumBalanceForRentExemption(ACCOUNT_SIZE));
      tx.add(createAssociatedTokenAccountIdempotentInstruction(from, destination, recipient, mint));
    }
    let remaining = amount;
    for (const source of await tokenAccounts(rpc, from, mint)) {
      if (remaining === 0n) break;
      if (source.amount === 0n) continue;
      const part = source.amount > remaining ? remaining : source.amount;
      tx.add(createTransferCheckedInstruction(source.address, mint, destination, from, part, asset.decimals));
      remaining -= part;
    }
    if (remaining !== 0n) throw new Error('Insufficient USDC.');
  } else {
    if (amount < minimum && !(await rpc.getAccountInfo(recipient, 'confirmed'))) {
      throw new Error(`This address has no SOL yet. Send at least ${sol(minimum)}, the minimum a new Solana account must hold.`);
    }
    tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: recipient, lamports: amount }));
  }

  const quoted = await rpc.getFeeForMessage(tx.compileMessage(), 'confirmed');
  if (quoted.value === null) throw new Error('Couldn’t estimate the Solana transaction fee.');
  const fee = BigInt(quoted.value) + rent;
  const debit = asset.token ? 0n : amount;
  const balance = BigInt(await rpc.getBalance(from, 'confirmed'));
  if (balance < debit + fee) {
    throw new Error('Insufficient SOL for the amount, fee, or recipient token account.');
  }
  const left = balance - debit - fee;
  if (left > 0n && left < minimum && !recipient.equals(from)) {
    throw new Error(`This would leave ${sol(left)}, below the ${sol(minimum)} minimum. Send less, or send everything except the fee.`);
  }

  return {
    transfer, recipient: recipient.toBase58(), fee, feeLabel: rent ? 'Network fee + token account deposit' : 'Network fee',
    detail: rent ? 'This recipient needs a USDC token account. The estimated one-time deposit is included.' : undefined,
    async sign(seed) {
      const signer = Keypair.fromSeed(solanaChild(seed, account.index, account.mode));
      if (!signer.publicKey.equals(from)) throw new Error('The signer does not match the selected account.');
      await requireDevnet(rpc);
      if (await rpc.getBlockHeight('confirmed') >= lastValidBlockHeight - 5) {
        throw new Error('This Solana review expired. Reopen it for a fresh fee estimate.');
      }
      tx.sign(signer);
      const raw = tx.serialize();
      const hash = base58.encode(tx.signature!);
      return { hash, expiresAtBlock: lastValidBlockHeight, broadcast: () => sendRaw(rpc, raw) };
    },
  };
}

export const solana: Adapter = {
  address: (seed, index, mode) => Keypair.fromSeed(solanaChild(seed, index, mode)).publicKey.toBase58(),
  async balance(network, account, asset) {
    const rpc = await connect(network);
    const owner = new PublicKey(account.address);
    const available = asset.token ? (await tokenAccounts(rpc, owner, new PublicKey(asset.token))).reduce((sum, item) => sum + item.amount, 0n)
      : BigInt(await rpc.getBalance(owner, 'confirmed'));
    return { available };
  },
  receive: async (_network, account) => account.address,
  prepare,
  async status(network, hash, expiresAtBlock) {
    const rpc = await connect(network);
    const [entry] = (await rpc.getSignatureStatuses([hash], { searchTransactionHistory: true })).value;
    if (entry?.err) return 'failed';
    if (entry?.confirmationStatus === 'confirmed' || entry?.confirmationStatus === 'finalized') return 'confirmed';
    if (entry) return 'pending';
    if (expiresAtBlock !== undefined && await rpc.getBlockHeight('finalized') > expiresAtBlock) return 'failed';
    return 'unknown';
  },
};
