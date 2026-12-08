import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { Address, OutScript, p2wpkh, TEST_NETWORK, Transaction } from '@scure/btc-signer';
import { BroadcastRejected } from './model';
import type { Account, Adapter, Network, Review, Transfer } from './model';

const GENESIS = '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043';
const GAP = 20;
const CHANGE_DUST = 294n;

interface Stats {
  tx_count: number;
  funded_txo_sum: number;
  spent_txo_sum: number;
}

interface AddressStats {
  chain_stats: Stats;
  mempool_stats: Stats;
}

interface Utxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean };
}

interface DerivedAddress {
  branch: number;
  index: number;
  address: string;
  script: Uint8Array;
}

interface UsedAddress extends DerivedAddress {
  stats: AddressStats;
}

interface Coin extends Utxo {
  owner: DerivedAddress;
  amount: bigint;
}

const discovery = new WeakMap<Account, { until: number; result: Promise<{ used: UsedAddress[]; receive: DerivedAddress; change: DerivedAddress }> }>();
const verified = new Map<string, Promise<void>>();

async function request(network: Network, path: string, init?: RequestInit) {
  const response = await fetch(network.rpc + path, { ...init, signal: AbortSignal.timeout(12000) });
  if (response.status === 429) throw new Error('The Bitcoin testnet API is rate limited. Wait briefly and try again.');
  return response;
}

async function read(network: Network, path: string, init?: RequestInit) {
  const response = await request(network, path, init);
  if (!response.ok) throw new Error(`Bitcoin testnet request failed (HTTP ${response.status}).`);
  return response;
}

async function requireTestnet(network: Network) {
  let check = verified.get(network.rpc);
  if (!check) {
    check = (async () => {
      if ((await (await read(network, '/block-height/0')).text()).trim() !== GENESIS) {
        throw new Error('The Bitcoin endpoint is connected to the wrong network.');
      }
    })().catch(error => { verified.delete(network.rpc); throw error; });
    verified.set(network.rpc, check);
  }
  return check;
}

function root(seed: Uint8Array, account: number) {
  return HDKey.fromMasterSeed(seed).derive(`m/84'/1'/${account}'`);
}

function addressAt(parent: HDKey, branch: number, index: number): DerivedAddress {
  const key = parent.deriveChild(index);
  const payment = p2wpkh(key.publicKey!, TEST_NETWORK);
  return { branch, index, address: payment.address, script: payment.script };
}

function scan(network: Network, account: Account, seed: Uint8Array) {
  const cached = discovery.get(account);
  if (cached && cached.until > Date.now()) return cached.result;

  const result = (async () => {
    await requireTestnet(network);
    const identity = root(seed, account.index);
    const publicRoot = HDKey.fromExtendedKey(identity.publicExtendedKey);
    const used: UsedAddress[] = [];
    async function branchScan(branch: number) {
      const parent = publicRoot.deriveChild(branch);
      let gap = 0;
      for (let start = 0; start < 1000; start += 5) {
        const batch = Array.from({ length: 5 }, (_, offset) => addressAt(parent, branch, start + offset));
        const stats = await Promise.all(batch.map(async owner =>
          (await read(network, `/address/${owner.address}`)).json() as Promise<AddressStats>));
        for (let offset = 0; offset < batch.length; offset++) {
          const owner = batch[offset];
          const item = stats[offset];
          if (item.chain_stats.tx_count || item.mempool_stats.tx_count) {
            used.push({ ...owner, stats: item });
            gap = 0;
          } else {
            gap++;
            if (gap === GAP) return addressAt(parent, branch, owner.index + 1 - GAP);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      throw new Error('Bitcoin address discovery reached its scan limit.');
    }
    const receive = await branchScan(0);
    const change = await branchScan(1);
    return { used, receive, change };
  })().catch(error => { discovery.delete(account); throw error; });
  discovery.set(account, { until: Date.now() + 15000, result });
  return result;
}

export function dustThreshold(script: Uint8Array): bigint {
  const witness = script.length >= 4 && (script[0] === 0 || (script[0] >= 0x51 && script[0] <= 0x60));
  return 3n * BigInt(9 + script.length + (witness ? 67 : 148));
}

export function selectCoins<T extends { amount: bigint }>(coins: T[], amount: bigint, rate: bigint, recipientSize: number) {
  const selected: T[] = [];
  let total = 0n;
  for (const coin of [...coins].sort((a, b) => a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1)) {
    if (coin.amount <= rate * 69n) continue;
    selected.push(coin);
    total += coin.amount;
    const base = BigInt(11 + 69 * selected.length + recipientSize);
    const withChange = total - amount - rate * (base + 31n);
    if (withChange >= CHANGE_DUST) return { selected, change: withChange, fee: rate * (base + 31n) };
    if (total >= amount + rate * base) return { selected, change: 0n, fee: total - amount };
  }
  throw new Error('Insufficient confirmed BTC for the amount and fee.');
}

// Bitcoin Core replies meaning this transaction is already in the mempool or a block.
const alreadyAccepted = /txn-already-in-mempool|txn-already-known|already in (?:the )?block ?chain|outputs already in utxo set/i;

/** Esplora answers HTTP 400 when Bitcoin Core refuses the transaction. Other failures leave the outcome unclear. */
export async function submitRaw(network: Network, raw: string, hash: string) {
  const response = await request(network, '/tx', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: raw });
  const body = (await response.text()).trim();
  if (response.ok) {
    if (body !== hash) throw new Error('The Bitcoin API did not acknowledge this transaction ID.');
    return;
  }
  if (response.status !== 400) throw new Error(`Bitcoin testnet request failed (HTTP ${response.status}).`);
  if (alreadyAccepted.test(body)) return;
  throw new BroadcastRejected(/"message"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? (body || 'The Bitcoin network rejected this transaction.'));
}

async function prepare(transfer: Transfer, seed: Uint8Array): Promise<Review> {
  const { network, account, amount } = transfer;
  const recipient = transfer.recipient.trim();
  const decoded = Address(TEST_NETWORK).decode(recipient);
  const script = OutScript.encode(decoded);
  if (amount < dustThreshold(script)) throw new Error('This amount is below the dust limit for the recipient address.');
  if (amount > 2_100_000_000_000_000n) throw new Error('Amount exceeds the Bitcoin supply.');
  const { used, change } = await scan(network, account, seed);
  const coins: Coin[] = [];
  for (const owner of used) {
    const list: Utxo[] = await (await read(network, `/address/${owner.address}/utxo`)).json();
    for (const utxo of list) if (utxo.status.confirmed) coins.push({ ...utxo, owner, amount: BigInt(utxo.value) });
  }
  const rates: { halfHourFee: number } = await (await read(network, '/v1/fees/recommended')).json();
  if (!Number.isFinite(rates.halfHourFee) || rates.halfHourFee <= 0) throw new Error('Couldn’t estimate the Bitcoin fee.');
  const rate = BigInt(Math.max(1, Math.ceil(rates.halfHourFee)));
  const selection = selectCoins(coins, amount, rate, 9 + script.length);

  return {
    transfer, recipient, fee: selection.fee, feeLabel: 'Miner fee', change: selection.change,
    detail: `Built for at least ${rate} sat/vB from confirmed outputs.`,
    async sign(signingSeed) {
      await requireTestnet(network);
      const signer = root(signingSeed, account.index);
      if (addressAt(signer.deriveChild(0), 0, 0).address !== account.address) {
        throw new Error('The signer does not match the selected account.');
      }

      const unsigned = new Transaction();
      for (const coin of selection.selected) {
        const [outspend, funding] = await Promise.all([
          read(network, `/tx/${coin.txid}/outspend/${coin.vout}`).then(response => response.json()),
          read(network, `/tx/${coin.txid}/hex`).then(response => response.text()),
        ]);
        if (outspend.spent) throw new Error('A Bitcoin input was already spent. Reopen the review.');
        const previous = Transaction.fromRaw(hex.decode(funding.trim()), { allowUnknownOutputs: true });
        const output = previous.getOutput(coin.vout);
        if (previous.id !== coin.txid || output.amount !== coin.amount || !output.script
          || hex.encode(output.script) !== hex.encode(coin.owner.script)) {
          throw new Error('Couldn’t verify a Bitcoin funding output.');
        }
        unsigned.addInput({
          txid: coin.txid, index: coin.vout, sequence: 0xfffffffd,
          witnessUtxo: { script: coin.owner.script, amount: coin.amount },
        });
      }
      unsigned.addOutput({ script, amount });
      if (selection.change) unsigned.addOutput({ script: change.script, amount: selection.change });
      const psbt = Transaction.fromPSBT(unsigned.toPSBT());
      selection.selected.forEach((coin, index) => {
        const key = signer.deriveChild(coin.owner.branch).deriveChild(coin.owner.index);
        psbt.signIdx(key.privateKey!, index);
      });
      psbt.finalize();
      if (psbt.fee !== selection.fee || psbt.fee < BigInt(psbt.vsize) * rate) {
        throw new Error('The Bitcoin transaction no longer matches the fee review.');
      }
      const raw = hex.encode(psbt.extract());
      const hash = psbt.id;
      return { hash, broadcast: async () => {
        await submitRaw(network, raw, hash);
        discovery.delete(account);
      } };
    },
  };
}

export const bitcoin: Adapter = {
  address: (seed, index) => addressAt(root(seed, index).deriveChild(0), 0, 0).address,
  async receive(network, account, seed) { return (await scan(network, account, seed)).receive.address; },
  async balance(network, account, _asset, seed) {
    const { used } = await scan(network, account, seed);
    // Esplora's UTXO list already leaves out outputs spent in the mempool, so unconfirmed entries are incoming only.
    let available = 0n;
    let pending = 0n;
    for (const owner of used) {
      const list: Utxo[] = await (await read(network, `/address/${owner.address}/utxo`)).json();
      for (const item of list) {
        if (item.status.confirmed) available += BigInt(item.value);
        else pending += BigInt(item.value);
      }
    }
    return { available, pending };
  },
  prepare,
  async status(network, hash) {
    const response = await request(network, `/tx/${hash}/status`);
    if (response.status === 404) return 'unknown';
    if (!response.ok) throw new Error('Bitcoin transaction status is unavailable.');
    const status: { confirmed: boolean } = await response.json();
    return status.confirmed ? 'confirmed' : 'pending';
  },
};
