// A top-up: Mobile Money in (D44). The member confirms the card, the edge provider collects, and
// the TOPUP entry is booked when the provider confirms. Rule 8: the request is sent once (the row
// takes a claim first), and a status is always re-checked before anything is retried. The simulator
// confirms at once, so the status check runs in the same request.
import { randomUUID } from 'node:crypto';
import { getEnv } from '../../config/env';
import { clock } from '../../lib/clock';
import { componentLogger } from '../../lib/logger';
import { getPrisma, type Prisma } from '../../lib/prisma';
import {
  getProviderFor,
  isSendClaim,
  providerRefused,
  sendClaim,
  settlesAtOnce,
} from '../providers';
import { appendWalletEntry, lockWallet } from './wallet.ledger';
import { finishOperation } from './wallet.results';
import { claimIsStale, pollDelayMs, scheduleTopUpPoll } from './wallet.schedule';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';

const log = componentLogger('wallet');
const OPEN = ['CREATED', 'PENDING', 'EXPIRED'] as const;

/** Inside the confirm transaction: the operation row, to be handed to the provider after commit. */
export async function createTopUp(
  tx: Prisma.TransactionClient,
  input: { userId: string; amount: number; phone: string },
) {
  const wallet = await lockWallet(tx, input.userId);
  return tx.walletTopUp.create({
    data: {
      id: randomUUID(),
      walletId: wallet.id,
      amount: input.amount,
      phoneSnapshot: input.phone,
      provider: getEnv().PAYMENT_PROVIDER,
      status: 'CREATED',
    },
  });
}

export async function submitTopUp(id: string): Promise<void> {
  const db = getPrisma();
  const row = await db.walletTopUp.findUnique({ where: { id } });
  if (!row || row.status !== 'CREATED' || row.providerRef) return;
  // Rule 8: claimed first, so a second run never reaches the operator.
  const claim = sendClaim();
  const claimed = await db.walletTopUp.updateMany({
    where: { id, status: 'CREATED', providerRef: null },
    data: { providerRef: claim },
  });
  if (claimed.count !== 1) return;
  try {
    const started = await getProviderFor(row.provider).requestPayment({
      amount: row.amount,
      phone: row.phoneSnapshot,
      externalRef: row.id,
      description: `NjangiTrust top-up ${row.id}`,
    });
    await db.walletTopUp.updateMany({
      where: { id, providerRef: claim },
      data: { providerRef: started.providerRef, status: 'PENDING' },
    });
  } catch (error) {
    if (providerRefused(error)) {
      await failTopUp(id);
      return;
    }
    log.error(
      { topUpId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'top-up requested but its answer was lost; not sent again, needs a check with the operator',
    );
    await scheduleTopUpPoll(id, 10 * 60_000);
    return;
  }
  // M1: the safety poll first, then the in-request check: a failure of the check (after the commit,
  // or in the result step) can no longer leave the row without its poll.
  await scheduleTopUpPoll(id, 60_000);
  if (settlesAtOnce(row.provider)) {
    try {
      await pollTopUp(id);
    } catch (error) {
      log.error(
        { topUpId: id, errorName: error instanceof Error ? error.name : 'Error' },
        'in-request top-up check failed; the safety poll will retry',
      );
    }
  }
}

async function failTopUp(id: string): Promise<void> {
  const changed = await getPrisma().walletTopUp.updateMany({
    where: { id, status: { in: [...OPEN] } },
    data: { status: 'FAILED', settledAt: clock.now() },
  });
  if (changed.count === 1) await finishOperation(id, { status: 'FAILED', kind: 'TOP_UP' });
}

export async function pollTopUp(id: string): Promise<void> {
  const db = getPrisma();
  const row = await db.walletTopUp.findUnique({ where: { id } });
  if (!row || !(OPEN as readonly string[]).includes(row.status)) return;
  if (!row.providerRef) {
    await submitTopUp(id);
    return;
  }
  if (isSendClaim(row.providerRef)) {
    // The simulator keeps nothing and always succeeds: nothing can have been taken, so the claim is
    // released and the same call is made again (M2). A real operator's lost answer is never asked
    // twice: it is marked for a manual check.
    if (row.provider === 'simulator') {
      if (!claimIsStale(row)) return;
      const released = await db.walletTopUp.updateMany({
        where: { id, status: 'CREATED', providerRef: row.providerRef },
        data: { providerRef: null },
      });
      if (released.count === 1) await submitTopUp(id);
      return;
    }
    await db.walletTopUp.updateMany({
      where: { id, status: 'CREATED' },
      data: { status: 'EXPIRED' },
    });
    return;
  }
  let status: Awaited<ReturnType<ReturnType<typeof getProviderFor>['getPaymentStatus']>>;
  try {
    status = await getProviderFor(row.provider).getPaymentStatus(row.providerRef);
  } catch (error) {
    log.warn(
      { topUpId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'top-up status check failed; retrying',
    );
    await scheduleTopUpPoll(id, 60_000);
    return;
  }
  const age = clock.nowMs() - row.createdAt.getTime();
  if (status.status === 'PENDING') {
    if (age >= 10 * 60_000)
      await db.walletTopUp.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
    await scheduleTopUpPoll(id, age >= 10 * 60_000 ? 60 * 60_000 : pollDelayMs(age));
    return;
  }
  if (status.status === 'FAILED') {
    await failTopUp(id);
    return;
  }
  await settleTopUp(id, status);
}

async function settleTopUp(
  id: string,
  result: { operator?: 'MTN' | 'ORANGE'; operatorRef?: string },
): Promise<void> {
  const db = getPrisma();
  const settled = await db.$transaction(async (tx) => {
    // Two checks can arrive together: the row lock makes the second one see SUCCESSFUL and stop.
    await tx.$queryRaw`SELECT "id" FROM "WalletTopUp" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.walletTopUp.findUnique({
      where: { id },
      include: { wallet: { select: { userId: true } } },
    });
    if (!row || row.status === 'SUCCESSFUL' || row.status === 'FAILED') return null;
    await appendWalletEntry(tx, row.wallet.userId, {
      type: 'TOPUP',
      amount: row.amount,
      refType: 'WalletTopUp',
      refId: id,
      descriptionFr: walletTexts.entryTopUp.fr,
      descriptionEn: walletTexts.entryTopUp.en,
    });
    await tx.walletTopUp.update({
      where: { id },
      data: {
        status: 'SUCCESSFUL',
        settledAt: clock.now(),
        ...(result.operator ? { operator: result.operator } : {}),
        ...(result.operatorRef ? { operatorRef: result.operatorRef } : {}),
      },
    });
    return { userId: row.wallet.userId, amount: row.amount };
  });
  if (settled) await finishOperation(id, { status: 'DONE', kind: 'TOP_UP', ...settled });
}

/** A top-up recorded and never handed to the operator (the server stopped after the commit). */
export async function recoverUnsentTopUps(now: Date = clock.now(), limit = 50): Promise<number> {
  const stale = await getPrisma().walletTopUp.findMany({
    where: {
      status: 'CREATED',
      providerRef: null,
      createdAt: { lt: new Date(now.getTime() - 2 * 60_000) },
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  for (const { id } of stale) await submitTopUp(id);
  return stale.length;
}
