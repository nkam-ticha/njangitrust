// A cash-out: Mobile Money out, to the member's own number (D44). The money leaves the wallet first
// (CASHOUT_SENT, in the confirm transaction), then the edge provider pays; a refusal puts it back
// (CASHOUT_RETURNED). Rule 8: sent once (claim first), status always re-checked before a retry.
import { randomUUID } from 'node:crypto';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { getEnv } from '../../config/env';
import { clock } from '../../lib/clock';
import { componentLogger } from '../../lib/logger';
import { getPrisma, type Prisma } from '../../lib/prisma';
import { audit } from '../audit';
import {
  getProviderFor,
  isSendClaim,
  providerRefused,
  sendClaim,
  settlesAtOnce,
} from '../providers';
import { appendWalletEntry, lockWallet } from './wallet.ledger';
import { finishOperation } from './wallet.results';
import { claimIsStale, pollDelayMs, scheduleCashOutPoll } from './wallet.schedule';

const log = componentLogger('wallet');
const OPEN = ['CREATED', 'PENDING', 'EXPIRED'] as const;
const REF_TYPE = 'WalletCashOut';

/**
 * Inside the confirm transaction: the operation row and the CASHOUT_SENT entry, so the money has
 * left the wallet before the provider is asked. Throws InsufficientWalletError when short.
 */
export async function createCashOut(
  tx: Prisma.TransactionClient,
  input: { userId: string; amount: number; phone: string },
) {
  const wallet = await lockWallet(tx, input.userId);
  const row = await tx.walletCashOut.create({
    data: {
      id: randomUUID(),
      walletId: wallet.id,
      amount: input.amount,
      phoneSnapshot: input.phone,
      provider: getEnv().PAYMENT_PROVIDER,
      status: 'CREATED',
    },
  });
  await appendWalletEntry(tx, input.userId, {
    type: 'CASHOUT_SENT',
    amount: input.amount,
    refType: REF_TYPE,
    refId: row.id,
    descriptionFr: walletTexts.entryCashOutSent.fr,
    descriptionEn: walletTexts.entryCashOutSent.en,
  });
  return row;
}

export async function submitCashOut(id: string): Promise<void> {
  const db = getPrisma();
  const row = await db.walletCashOut.findUnique({ where: { id } });
  if (!row || row.status !== 'CREATED' || row.providerRef) return;
  const claim = sendClaim();
  const claimed = await db.walletCashOut.updateMany({
    where: { id, status: 'CREATED', providerRef: null },
    data: { providerRef: claim },
  });
  if (claimed.count !== 1) return;
  try {
    const started = await getProviderFor(row.provider).disburse({
      amount: row.amount,
      phone: row.phoneSnapshot,
      externalRef: row.id,
      description: `NjangiTrust cash-out ${row.id}`,
    });
    await db.walletCashOut.updateMany({
      where: { id, providerRef: claim },
      data: { providerRef: started.providerRef, status: 'PENDING' },
    });
  } catch (error) {
    if (providerRefused(error)) {
      // The operator said no before sending anything: the money goes back to the wallet.
      await returnCashOut(id);
      return;
    }
    log.error(
      { cashOutId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'cash-out sent but its answer was lost; not sent again, needs a check with the operator',
    );
    await scheduleCashOutPoll(id, 10 * 60_000);
    return;
  }
  // M1: the safety poll first, then the in-request check (see wallet.topups.ts).
  await scheduleCashOutPoll(id, 60_000);
  if (settlesAtOnce(row.provider)) {
    try {
      await pollCashOut(id);
    } catch (error) {
      log.error(
        { cashOutId: id, errorName: error instanceof Error ? error.name : 'Error' },
        'in-request cash-out check failed; the safety poll will retry',
      );
    }
  }
}

export async function pollCashOut(id: string): Promise<void> {
  const db = getPrisma();
  const row = await db.walletCashOut.findUnique({ where: { id } });
  if (!row || !(OPEN as readonly string[]).includes(row.status)) return;
  if (!row.providerRef) {
    await submitCashOut(id);
    return;
  }
  if (isSendClaim(row.providerRef)) {
    // The simulator keeps nothing and always succeeds: the claim is released and the same call is
    // made again (M2); the money was taken at the send, so nothing is booked twice. A real
    // operator's lost answer is never sent twice: the money stays taken until `returnStuckCashOut`.
    if (row.provider === 'simulator') {
      if (!claimIsStale(row)) return;
      const released = await db.walletCashOut.updateMany({
        where: { id, status: 'CREATED', providerRef: row.providerRef },
        data: { providerRef: null },
      });
      if (released.count === 1) await submitCashOut(id);
      return;
    }
    await db.walletCashOut.updateMany({
      where: { id, status: 'CREATED' },
      data: { status: 'EXPIRED' },
    });
    return;
  }
  let status: Awaited<ReturnType<ReturnType<typeof getProviderFor>['getDisbursementStatus']>>;
  try {
    status = await getProviderFor(row.provider).getDisbursementStatus(row.providerRef);
  } catch (error) {
    log.warn(
      { cashOutId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'cash-out status check failed; retrying',
    );
    await scheduleCashOutPoll(id, 60_000);
    return;
  }
  const age = clock.nowMs() - row.createdAt.getTime();
  if (status.status === 'PENDING') {
    if (age >= 10 * 60_000)
      await db.walletCashOut.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
    await scheduleCashOutPoll(id, age >= 10 * 60_000 ? 60 * 60_000 : pollDelayMs(age));
    return;
  }
  if (status.status === 'FAILED') {
    await returnCashOut(id);
    return;
  }
  await settleCashOut(id);
}

async function settleCashOut(id: string): Promise<void> {
  const db = getPrisma();
  const settled = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "WalletCashOut" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.walletCashOut.findUnique({
      where: { id },
      include: { wallet: { select: { userId: true } } },
    });
    if (!row || row.status === 'SUCCESSFUL' || row.status === 'FAILED') return null;
    await tx.walletCashOut.update({
      where: { id },
      data: { status: 'SUCCESSFUL', settledAt: clock.now() },
    });
    return { userId: row.wallet.userId, amount: row.amount };
  });
  if (settled) await finishOperation(id, { status: 'DONE', kind: 'CASH_OUT', ...settled });
}

/** The operator refused: the sent amount goes back (CASHOUT_RETURNED), once. */
async function returnCashOut(id: string): Promise<boolean> {
  const db = getPrisma();
  const returned = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "WalletCashOut" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.walletCashOut.findUnique({
      where: { id },
      include: { wallet: { select: { userId: true } } },
    });
    if (!row || !(OPEN as readonly string[]).includes(row.status)) return false;
    await appendWalletEntry(tx, row.wallet.userId, {
      type: 'CASHOUT_RETURNED',
      amount: row.amount,
      refType: REF_TYPE,
      refId: id,
      descriptionFr: walletTexts.entryCashOutReturned.fr,
      descriptionEn: walletTexts.entryCashOutReturned.en,
    });
    await tx.walletCashOut.update({
      where: { id },
      data: { status: 'FAILED', settledAt: clock.now() },
    });
    return true;
  });
  if (returned) await finishOperation(id, { status: 'FAILED', kind: 'CASH_OUT' });
  return returned;
}

/**
 * The way out for a cash-out whose answer was lost at a real operator (EXPIRED): an operator who
 * checked that nothing was sent returns the money, once (CASHOUT_RETURNED). Anything else is left.
 */
export async function returnStuckCashOut(id: string): Promise<boolean> {
  const row = await getPrisma().walletCashOut.findUnique({
    where: { id },
    select: { status: true },
  });
  if (!row || row.status !== 'EXPIRED') return false;
  const returned = await returnCashOut(id);
  // P1: a person with the operator's secret moved a member's money back: one line, ids only.
  if (returned)
    await audit({
      action: 'wallet.cashout.returned_by_operator',
      target: `WalletCashOut:${id}`,
      system: true,
    });
  return returned;
}

/** A cash-out recorded and never handed to the operator (the server stopped after the commit). */
export async function recoverUnsentCashOuts(now: Date = clock.now(), limit = 50): Promise<number> {
  const stale = await getPrisma().walletCashOut.findMany({
    where: {
      status: 'CREATED',
      providerRef: null,
      createdAt: { lt: new Date(now.getTime() - 2 * 60_000) },
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  for (const id of stale.map((row) => row.id)) await submitCashOut(id);
  return stale.length;
}
