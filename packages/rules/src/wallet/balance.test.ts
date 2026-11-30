import { describe, expect, it } from 'vitest';
import { walletBalance, walletBalanceFromPostings, walletCashTotal } from './balance';
import { walletAccount, walletPostings } from './postings';

const USER = 'u-1';

describe('walletBalance (D44)', () => {
  it('is zero for a wallet without entries', () => {
    expect(walletBalance([])).toBe(0);
  });

  it('adds money in and takes money out', () => {
    expect(
      walletBalance([
        { type: 'TOPUP', amount: 50_000 },
        { type: 'GROUP_PAYMENT', amount: 10_000 },
        { type: 'CASHOUT_SENT', amount: 5_000 },
        { type: 'CASHOUT_RETURNED', amount: 5_000 },
        { type: 'GROUP_PAYOUT', amount: 2_500 },
      ]),
    ).toBe(42_500);
  });

  it('can be read from the postings on the wallet account, and both ways agree', () => {
    const entries = [
      { type: 'TOPUP', amount: 1_000_000 },
      { type: 'GROUP_PAYMENT', amount: 333_333 },
      { type: 'CASHOUT_SENT', amount: 100 },
    ] as const;
    const postings = entries.flatMap((e) =>
      walletPostings({ type: e.type, userId: USER, amount: e.amount }),
    );
    expect(walletBalanceFromPostings(USER, postings)).toBe(666_567);
    expect(walletBalance(entries)).toBe(666_567);
  });

  it('ignores postings of other accounts and other wallets', () => {
    const other = walletPostings({ type: 'TOPUP', userId: 'u-2', amount: 9_999 });
    expect(walletBalanceFromPostings(USER, other)).toBe(0);
    expect(walletAccount(USER)).toBe('wallet:user:u-1');
  });

  it('refuses amounts that are not whole FCFA', () => {
    expect(() => walletBalance([{ type: 'TOPUP', amount: 1.5 }])).toThrow(RangeError);
  });
});

describe('walletCashTotal: cash:operator over wallets', () => {
  it('equals the sum of the balances, because every entry sums to zero', () => {
    const a = [
      { type: 'TOPUP', amount: 40_000 },
      { type: 'GROUP_PAYMENT', amount: 15_000 },
    ] as const;
    const b = [
      { type: 'TOPUP', amount: 1_000 },
      { type: 'GROUP_PAYOUT', amount: 500 },
    ] as const;
    const postings = [
      ...a.flatMap((e) => walletPostings({ type: e.type, userId: 'a', amount: e.amount })),
      ...b.flatMap((e) => walletPostings({ type: e.type, userId: 'b', amount: e.amount })),
    ];
    expect(walletCashTotal(postings)).toBe(walletBalance([...a]) + walletBalance([...b]));
  });
});
