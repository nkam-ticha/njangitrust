import { describe, expect, it } from 'vitest';
import {
  applyEntry,
  balanceFromPostingSum,
  checkFigures,
  edgeBalance,
  groupHeldTotal,
  groupProviderBalance,
  pageBalances,
  sumCheckFigures,
} from './figures';

const none = {
  walletPayments: 0,
  walletReversals: 0,
  walletPayouts: 0,
  otherCollected: 0,
  otherCollectedFees: 0,
  otherSent: 0,
  otherSentFees: 0,
};

describe('balanceFromPostingSum: the wallet is a liability, its balance is minus its postings', () => {
  it('flips the sign and never returns -0', () => {
    expect(balanceFromPostingSum(-42_000)).toBe(42_000);
    expect(balanceFromPostingSum(0)).toBe(0);
    expect(Object.is(balanceFromPostingSum(0), -0)).toBe(false);
  });

  it('refuses a figure that is not whole FCFA', () => {
    expect(() => balanceFromPostingSum(1.5)).toThrow(RangeError);
  });
});

describe('applyEntry: the balance after one entry', () => {
  it('adds money in and takes money out', () => {
    expect(applyEntry(10_000, 'TOPUP', 500)).toBe(10_500);
    expect(applyEntry(10_000, 'GROUP_PAYMENT', 500)).toBe(9_500);
    expect(applyEntry(10_000, 'GROUP_PAYMENT_REVERSED', 500)).toBe(10_500);
  });
});

describe('groupHeldTotal: what groups hold of wallet money', () => {
  it('is payments less reversals less payouts', () => {
    expect(
      groupHeldTotal([
        { type: 'GROUP_PAYMENT', amount: 10_000 },
        { type: 'GROUP_PAYMENT', amount: 4_000 },
        { type: 'GROUP_PAYMENT_REVERSED', amount: 4_000 },
        { type: 'GROUP_PAYOUT', amount: 2_500 },
        { type: 'TOPUP', amount: 99_999 },
        { type: 'CASHOUT_SENT', amount: 1_000 },
      ]),
    ).toBe(7_500);
    expect(groupHeldTotal([])).toBe(0);
  });
});

describe('checkFigures: the totals of the daily wallet check', () => {
  it('gives the sum of the balances and what the groups hold, over all wallets', () => {
    expect(
      checkFigures([
        { type: 'TOPUP', amount: 60_000 },
        { type: 'GROUP_PAYMENT', amount: 25_000 },
        { type: 'GROUP_PAYMENT', amount: 5_000 },
        { type: 'GROUP_PAYMENT_REVERSED', amount: 5_000 },
        { type: 'CASHOUT_SENT', amount: 1_000 },
      ]),
    ).toEqual({ balancesTotal: 34_000, heldByGroups: 25_000 });
  });

  it('keeps the identity with a reversed payment: edge = balances + held + in flight', () => {
    const { balancesTotal, heldByGroups } = checkFigures([
      { type: 'TOPUP', amount: 40_000 },
      { type: 'GROUP_PAYMENT', amount: 15_000 },
      { type: 'GROUP_PAYMENT_REVERSED', amount: 15_000 },
      { type: 'CASHOUT_SENT', amount: 2_000 },
    ]);
    expect(balancesTotal + heldByGroups + 2_000).toBe(edgeBalance({ topUps: 40_000, cashOuts: 0 }));
  });
});

describe('sumCheckFigures: the totals over many wallets, one wallet at a time', () => {
  it('adds the figures of each wallet', () => {
    expect(
      sumCheckFigures([
        { balancesTotal: 10_000, heldByGroups: 2_000 },
        { balancesTotal: 500, heldByGroups: -100 },
      ]),
    ).toEqual({ balancesTotal: 10_500, heldByGroups: 1_900 });
    expect(sumCheckFigures([])).toEqual({ balancesTotal: 0, heldByGroups: 0 });
  });
});

describe('edgeBalance: settled top-ups less settled cash-outs', () => {
  it('subtracts, in whole francs', () => {
    expect(edgeBalance({ topUps: 90_000, cashOuts: 35_000 })).toBe(55_000);
    expect(() => edgeBalance({ topUps: 1.5, cashOuts: 0 })).toThrow(RangeError);
  });
});

describe('groupProviderBalance: what the wallets say the groups of one account hold', () => {
  it('is payments less reversals less payouts, plus the settled rows of other providers', () => {
    expect(
      groupProviderBalance({
        walletPayments: 30_000,
        walletReversals: 5_000,
        walletPayouts: 8_000,
        otherCollected: 12_000,
        otherCollectedFees: 240,
        otherSent: 4_000,
        otherSentFees: 60,
      }),
    ).toBe(30_000 - 5_000 - 8_000 + 12_000 - 240 - 4_000 - 60);
  });

  it('is 0 with nothing and refuses a fraction of a franc', () => {
    expect(groupProviderBalance(none)).toBe(0);
    expect(() => groupProviderBalance({ ...none, walletPayments: 0.5 })).toThrow(RangeError);
  });
});

describe('pageBalances: the history page with signed amounts and the balance after each entry', () => {
  it('starts from the current balance less what came after the page', () => {
    expect(
      pageBalances({
        currentBalance: 6_000,
        newer: [
          { type: 'TOPUP', amount: 2_000 },
          { type: 'TOPUP', amount: 3_000 },
        ],
        page: [{ type: 'TOPUP', amount: 1_000 }],
      }),
    ).toEqual([{ amount: 1_000, balanceAfter: 1_000 }]);
  });

  it('walks back one entry at a time, newest first', () => {
    expect(
      pageBalances({
        currentBalance: 70_000,
        newer: [],
        page: [
          { type: 'CASHOUT_SENT', amount: 30_000 },
          { type: 'GROUP_PAYMENT', amount: 5_000 },
          { type: 'TOPUP', amount: 105_000 },
        ],
      }),
    ).toEqual([
      { amount: -30_000, balanceAfter: 70_000 },
      { amount: -5_000, balanceAfter: 100_000 },
      { amount: 105_000, balanceAfter: 105_000 },
    ]);
  });
});
