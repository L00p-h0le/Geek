import { Buffer } from 'buffer';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, associatedTokenAddress, createAssociatedTokenAccountIdempotent, createTransferChecked,
} from '../../src/wallet/spl';

// Expected values were produced by @solana/spl-token 0.4.15, which src/wallet/spl.ts replaced after
// matching it on 200 random cases and every amount edge up to 2^64 - 1.
const mint = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const owner = new PublicKey('HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');
const ata = new PublicKey('Bjr2Shw9sy31UNdm8kYs5y72iTbnxB4JemK98vJqyQWm');
const keys = (list: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[]) =>
  list.map(key => [key.pubkey.toBase58(), key.isSigner, key.isWritable]);

describe('SPL Token instructions', () => {
  it('derives the associated token account and refuses program-derived owners', () => {
    expect(associatedTokenAddress(mint, owner).equals(ata)).toBe(true);
    expect(() => associatedTokenAddress(mint, ata)).toThrow(/wallet addresses/);
  });

  it('encodes CreateIdempotent with the program’s account order', () => {
    const ix = createAssociatedTokenAccountIdempotent(owner, ata, owner, mint);
    expect(ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(Buffer.from(ix.data).toString('hex')).toBe('01');
    expect(keys(ix.keys)).toEqual([
      [owner.toBase58(), true, true], [ata.toBase58(), false, true], [owner.toBase58(), false, false],
      [mint.toBase58(), false, false], [SystemProgram.programId.toBase58(), false, false], [TOKEN_PROGRAM_ID.toBase58(), false, false],
    ]);
  });

  it('encodes TransferChecked as tag 12, little-endian u64 amount and decimals', () => {
    const ix = createTransferChecked(ata, mint, ata, owner, 123_456_789n, 6);
    expect(ix.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(Buffer.from(ix.data).toString('hex')).toBe('0c15cd5b070000000006');
    expect(keys(ix.keys)).toEqual([
      [ata.toBase58(), false, true], [mint.toBase58(), false, false], [ata.toBase58(), false, true], [owner.toBase58(), true, false],
    ]);
    expect(Buffer.from(createTransferChecked(ata, mint, ata, owner, 2n ** 64n - 1n, 0).data).toString('hex')).toBe('0cffffffffffffffff00');
    expect(() => createTransferChecked(ata, mint, ata, owner, 2n ** 64n, 6)).toThrow(/out of range/);
  });
});
