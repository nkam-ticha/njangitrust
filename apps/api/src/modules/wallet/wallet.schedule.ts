// Safety-net polls of top-ups and cash-outs (D44). The status check normally runs in the same
// request (the simulator and the wallet settle at once); these jobs catch what did not finish.
import { randomUUID } from 'node:crypto';
import { dispatchJob } from '../../jobs/dispatch';
import { clock } from '../../lib/clock';

/** How long a claim may sit before its sender is assumed gone (rule 8, M2). */
export const CLAIM_GRACE_MS = 60_000;

/** A row left with a claim for longer than the grace: its sender is no longer running. */
export const claimIsStale = (row: { updatedAt: Date }): boolean =>
  clock.nowMs() - row.updatedAt.getTime() >= CLAIM_GRACE_MS;

export function scheduleTopUpPoll(id: string, delayMs: number) {
  return dispatchJob(
    'wallets.topUpPoll',
    { topUpId: id },
    { jobId: `wallet-topup-poll-${id}-${randomUUID()}`, at: new Date(clock.nowMs() + delayMs) },
  );
}

export function scheduleCashOutPoll(id: string, delayMs: number) {
  return dispatchJob(
    'wallets.cashOutPoll',
    { cashOutId: id },
    { jobId: `wallet-cashout-poll-${id}-${randomUUID()}`, at: new Date(clock.nowMs() + delayMs) },
  );
}

/** The wait before the next check of an operation still pending, by its age (as payments do). */
export function pollDelayMs(ageMs: number): number {
  return ageMs < 5_000 ? 5_000 : ageMs < 15_000 ? 10_000 : ageMs < 35_000 ? 20_000 : 30_000;
}
