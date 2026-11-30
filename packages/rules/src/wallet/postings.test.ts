import { describe, expect, it } from 'vitest';
import {
  CASH_OPERATOR,
  WALLET_ENTRY_TYPES,
  walletAccount,
  walletDelta,
  walletPostings,
} from './postings';

const USER = 'u-1';
const WALLET = `wallet:user:${USER}`;

describe('wallet accounts (D44)', () => {
  it('names the member liability and the operator cash account', () => {
    expect(walletAccount(USER)).toBe(WALLET);
    expect(CASH_OPERATOR).toBe('cash:operator');
  });

  it('refuses a user id that would break the account name', () => {
    expect(() => walletAccount('a:b')).toThrow(RangeError);
    expect(() => walletAccount('a b')).toThrow(RangeError);
    expect(() => walletAccount('')).toThrow(RangeError);
  });
});

describe('wallet postings per entry type (D44), debit positive', () => {
  const amount = 12_500;
  const post = (type: (typeof WALLET_ENTRY_TYPES)[number]) =>
    walletPostings({ type, userId: USER, amount });

  it('TOPUP: cash in, the wallet owes the member more', () => {
    expect(post('TOPUP')).toEqual([
      { account: CASH_OPERATOR, amount },
      { account: WALLET, amount: -amount },
    ]);
  });

  it('CASHOUT_SENT: the wallet owes less, cash leaves', () => {
    expect(post('CASHOUT_SENT')).toEqual([
      { account: WALLET, amount },
      { account: CASH_OPERATOR, amount: -amount },
    ]);
  });

  it('CASHOUT_RETURNED: exactly the negation of the send', () => {
    const sent = post('CASHOUT_SENT');
    expect(post('CASHOUT_RETURNED')).toEqual(
      sent.map((p) => ({ account: p.account, amount: -p.amount })),
    );
  });

  it('GROUP_PAYMENT: the wallet pays a group', () => {
    expect(post('GROUP_PAYMENT')).toEqual([
      { account: WALLET, amount },
      { account: CASH_OPERATOR, amount: -amount },
    ]);
  });

  it('GROUP_PAYOUT: a group pays the wallet', () => {
    expect(post('GROUP_PAYOUT')).toEqual([
      { account: CASH_OPERATOR, amount },
      { account: WALLET, amount: -amount },
    ]);
  });

  it('GROUP_PAYMENT_REVERSED: exactly the negation of the payment, the wallet is credited back', () => {
    expect(post('GROUP_PAYMENT_REVERSED')).toEqual([
      { account: WALLET, amount: -amount },
      { account: CASH_OPERATOR, amount },
    ]);
    const payment = post('GROUP_PAYMENT');
    expect(post('GROUP_PAYMENT_REVERSED')).toEqual(
      [...payment].map((p) => ({ account: p.account, amount: -p.amount })),
    );
  });

  it('every type sums to zero and touches exactly two accounts', () => {
    for (const type of WALLET_ENTRY_TYPES) {
      const postings = post(type);
      expect(postings.reduce((sum, p) => sum + p.amount, 0)).toBe(0);
      expect(postings).toHaveLength(2);
      expect(postings.map((p) => p.account).sort()).toEqual([CASH_OPERATOR, WALLET].sort());
    }
  });

  it('refuses amounts that are not a positive whole number of FCFA', () => {
    for (const bad of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => walletPostings({ type: 'TOPUP', userId: USER, amount: bad })).toThrow(
        RangeError,
      );
    }
  });

  it('refuses an unknown type', () => {
    expect(() => walletPostings({ type: 'GIFT' as never, userId: USER, amount: 100 })).toThrow(
      RangeError,
    );
  });
});

describe('walletDelta: what an entry does to the member balance', () => {
  it('is positive for money in and negative for money out', () => {
    expect(walletDelta('TOPUP', 700)).toBe(700);
    expect(walletDelta('CASHOUT_RETURNED', 700)).toBe(700);
    expect(walletDelta('GROUP_PAYOUT', 700)).toBe(700);
    expect(walletDelta('GROUP_PAYMENT_REVERSED', 700)).toBe(700);
    expect(walletDelta('CASHOUT_SENT', 700)).toBe(-700);
    expect(walletDelta('GROUP_PAYMENT', 700)).toBe(-700);
  });

  it('equals minus the posting on the wallet account', () => {
    for (const type of WALLET_ENTRY_TYPES) {
      const onWallet = walletPostings({ type, userId: USER, amount: 900 }).find(
        (p) => p.account === WALLET,
      )!;
      expect(walletDelta(type, 900)).toBe(-onWallet.amount);
    }
  });
});
