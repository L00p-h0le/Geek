import { BroadcastRejected } from './model';
import type { ChainStatus } from './model';

export interface Settlement {
  status: ChainStatus;
  reason?: string;
}

/**
 * Broadcasts a signed transaction and decides what Activity should record.
 * When the broadcast fails, the chain is asked first: a refusal on retry can mean an earlier copy already landed.
 * Only a definitive refusal for a transaction the chain doesn't know becomes `failed`. Anything unclear stays `unknown`,
 * so the same signed transaction can be retried.
 */
export async function settle(broadcast: () => Promise<void>, check: () => Promise<ChainStatus>): Promise<Settlement> {
  try {
    await broadcast();
    return { status: 'pending' };
  } catch (error) {
    let known: ChainStatus = 'unknown';
    try {
      known = await check();
    } catch {
      // A failed status lookup says nothing about the transfer.
    }
    if (known !== 'unknown') return { status: known };
    if (error instanceof BroadcastRejected) return { status: 'failed', reason: error.message };
    return { status: 'unknown' };
  }
}
