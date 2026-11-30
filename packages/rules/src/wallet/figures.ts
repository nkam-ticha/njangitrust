// The wallet's sums (rule 2): every addition and subtraction of wallet money lives here, so the
// services only load facts and call these. Whole FCFA, BigInt-safe sums, no clock, no I/O.

import { assertFcfa, sumFcfa, type Fcfa } from '../money';
import { walletDelta, type WalletEntryType } from './postings';

interface TypedAmount {
  type: WalletEntryType;
  amount: Fcfa;
}

/** D44: the wallet is a liability, so its balance is minus the sum of its postings (never -0). */
export function balanceFromPostingSum(total: number): Fcfa {
  assertFcfa(total, 'postings');
  return total === 0 ? 0 : -total;
}

/** D44: the balance after one entry. */
export function applyEntry(balance: Fcfa, type: WalletEntryType, amount: Fcfa): Fcfa {
  return sumFcfa([balance, walletDelta(type, amount)]);
}

/**
 * D44: what the groups hold of wallet money: payments less the payments given back (H1) less the
 * payouts paid into wallets.
 */
export function groupHeldTotal(entries: readonly TypedAmount[]): Fcfa {
  return sumFcfa(
    entries.map((entry) =>
      entry.type === 'GROUP_PAYMENT'
        ? entry.amount
        : entry.type === 'GROUP_PAYMENT_REVERSED' || entry.type === 'GROUP_PAYOUT'
          ? -entry.amount
          : 0,
    ),
  );
}

/** D44: the figures of the daily wallet check over every entry of every wallet. */
export function checkFigures(entries: readonly TypedAmount[]): {
  balancesTotal: Fcfa;
  heldByGroups: Fcfa;
} {
  return {
    balancesTotal: sumFcfa(entries.map((entry) => walletDelta(entry.type, entry.amount))),
    heldByGroups: groupHeldTotal(entries),
  };
}

/** D44: the check's totals over several wallets, each measured on its own so one bad one is isolated. */
export function sumCheckFigures(parts: readonly { balancesTotal: Fcfa; heldByGroups: Fcfa }[]): {
  balancesTotal: Fcfa;
  heldByGroups: Fcfa;
} {
  return {
    balancesTotal: sumFcfa(parts.map((part) => part.balancesTotal)),
    heldByGroups: sumFcfa(parts.map((part) => part.heldByGroups)),
  };
}

/** D44: what the Mobile Money edge holds: settled top-ups less settled cash-outs. */
export function edgeBalance(input: { topUps: Fcfa; cashOuts: Fcfa }): Fcfa {
  assertFcfa(input.topUps, 'topUps');
  assertFcfa(input.cashOuts, 'cashOuts');
  return sumFcfa([input.topUps, -input.cashOuts]);
}

/**
 * D44, M3: what the money records say the groups of one provider account hold, whatever the
 * configuration: the wallet ledger's payments less reversals less payouts, plus the settled rows
 * of every other provider (collections net of their fee, less sends and their fee).
 */
export function groupProviderBalance(input: {
  walletPayments: Fcfa;
  walletReversals: Fcfa;
  walletPayouts: Fcfa;
  otherCollected: Fcfa;
  otherCollectedFees: Fcfa;
  otherSent: Fcfa;
  otherSentFees: Fcfa;
}): Fcfa {
  return sumFcfa([
    input.walletPayments,
    -input.walletReversals,
    -input.walletPayouts,
    input.otherCollected,
    -input.otherCollectedFees,
    -input.otherSent,
    -input.otherSentFees,
  ]);
}

/**
 * D44: a page of the wallet history, newest first: each entry's signed amount (money in positive)
 * and the balance right after it. It starts from the current balance less everything that came
 * after the page (`newer`).
 */
export function pageBalances(input: {
  currentBalance: Fcfa;
  newer: readonly TypedAmount[];
  page: readonly TypedAmount[];
}): { amount: Fcfa; balanceAfter: Fcfa }[] {
  let running = sumFcfa([
    input.currentBalance,
    ...input.newer.map((entry) => -walletDelta(entry.type, entry.amount)),
  ]);
  return input.page.map((entry) => {
    const amount = walletDelta(entry.type, entry.amount);
    const balanceAfter = running;
    running = sumFcfa([running, -amount]);
    return { amount, balanceAfter };
  });
}
