import { Buffer } from 'buffer';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

/*
 * The three SPL Token pieces the wallet needs, so it doesn't pull in @solana/spl-token and its
 * unmaintained bigint-buffer dependency. Layouts follow the on-chain programs:
 * https://github.com/solana-program/token and https://github.com/solana-program/associated-token-account
 */

export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
/** Size in bytes of an SPL Token account, which sets its rent-exempt deposit. */
export const ACCOUNT_SIZE = 165;

/** The owner's associated token account for a mint. Owners must be wallet addresses, not program-derived ones. */
export function associatedTokenAddress(mint: PublicKey, owner: PublicKey) {
  if (!PublicKey.isOnCurve(owner.toBytes())) throw new Error('Token accounts here belong to wallet addresses only.');
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
}

/** Creates the associated token account, or does nothing if it already exists (instruction 1, CreateIdempotent). */
export function createAssociatedTokenAccountIdempotent(payer: PublicKey, account: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** Token instruction 12, TransferChecked: [12, amount as u64 little-endian, decimals]. */
export function createTransferChecked(
  source: PublicKey, mint: PublicKey, destination: PublicKey, owner: PublicKey, amount: bigint, decimals: number,
) {
  if (amount < 0n || amount > 0xffff_ffff_ffff_ffffn) throw new Error('Token amount is out of range.');
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new Error('Token decimals are out of range.');
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0);
  data.writeBigUInt64LE(amount, 1);
  data.writeUInt8(decimals, 9);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}
