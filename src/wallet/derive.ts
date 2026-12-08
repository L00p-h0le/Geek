import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import type { SolanaMode } from './model';

export function solanaChild(seed: Uint8Array, index: number, mode: SolanaMode) {
  const master = new TextEncoder().encode('ed25519 seed');
  let node = hmac(sha512, master, mode === 'legacy' ? seed.subarray(0, 32) : seed);
  for (const number of [44, 501, index, 0]) {
    const input = new Uint8Array(37);
    input.set(node.subarray(0, 32), 1);
    new DataView(input.buffer).setUint32(33, number + 0x80000000);
    node = hmac(sha512, node.subarray(32), input);
  }
  return node.slice(0, 32);
}
