// What a wallet operation depends on (D44), read in one place for the wallet screen, the cards and
// the services: the balance, the payment number, the cash-out hold, the latest wallet check and
// whether a cash-out is in flight. The hold is the longest numberChangeHoldHours among the member's
// groups (48 hours without a group), as for every disbursement to a changed number (D13.5).
import { cashOutHoldHours, type CashOutState } from '@njangi/rules';
import { clock } from '../../lib/clock';
import type { Db } from '../../lib/prisma';
import { getCurrentParams } from '../rulesets';
import { walletBalanceOf } from './wallet.ledger';

/** A cash-out sent and not yet confirmed: still taken from the balance. */
export const CASH_OUT_IN_FLIGHT = ['CREATED', 'PENDING', 'EXPIRED'] as const;

/** The number-change hold of each of the member's groups; the rule (longest, 48 h by default) is in the rules. */
async function groupHoldHours(db: Db, userId: string): Promise<number[]> {
  const memberships = await db.membership.findMany({
    where: { userId, status: { in: ['ACTIVE', 'LEAVING'] } },
    select: { groupId: true },
  });
  const hours: number[] = [];
  for (const { groupId } of memberships) {
    hours.push((await getCurrentParams(groupId, db)).numberChangeHoldHours);
  }
  return hours;
}

export async function loadWalletState(db: Db, userId: string, now: Date = clock.now()) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      pinResetAt: true,
      paymentNumbers: { where: { activeTo: null }, take: 1 },
    },
  });
  const number = user.paymentNumbers[0] ?? null;
  const hadPrevious = number
    ? (await db.paymentNumber.count({
        where: { userId, activeTo: { not: null }, activeFrom: { lte: number.activeFrom } },
      })) > 0
    : false;
  const [balance, groupHours, lastCheck, inFlight, pendingTopUps] = await Promise.all([
    walletBalanceOf(db, userId),
    groupHoldHours(db, userId),
    db.walletCheckRun.findFirst({ orderBy: { ranAt: 'desc' }, select: { status: true } }),
    db.walletCashOut.aggregate({
      where: { wallet: { userId }, status: { in: [...CASH_OUT_IN_FLIGHT] } },
      _sum: { amount: true },
      _count: true,
    }),
    db.walletTopUp.aggregate({
      where: { wallet: { userId }, status: { in: ['CREATED', 'PENDING'] } },
      _sum: { amount: true },
    }),
  ]);
  const cashOut: CashOutState = {
    balance,
    numberChangedAt: hadPrevious ? (number?.activeFrom ?? null) : null,
    pinResetAt: user.pinResetAt,
    holdHours: cashOutHoldHours(groupHours),
    now,
    checkStatus: lastCheck?.status ?? null,
    cashOutInProgress: inFlight._count > 0,
    hasActivePaymentNumber: number !== null,
  };
  return {
    balance,
    number,
    cashOut,
    pendingTopUps: pendingTopUps._sum.amount ?? 0,
    pendingCashOuts: inFlight._sum.amount ?? 0,
  };
}
