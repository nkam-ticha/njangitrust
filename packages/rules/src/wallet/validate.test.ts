import { describe, expect, it } from 'vitest';
import { WALLET_CASH_OUT_MIN, WALLET_TOP_UP_MIN, WALLET_TX_LIMIT } from './limits';
import {
  cashOutAvailability,
  cashOutHoldHours,
  validateCashOut,
  validateTopUp,
  validateWalletDebit,
} from './validate';

const NOW = new Date('2026-11-28T10:00:00.000Z');

describe('wallet limits (D44)', () => {
  it('are the owner’s figures', () => {
    expect(WALLET_TX_LIMIT).toBe(1_000_000);
    expect(WALLET_TOP_UP_MIN).toBe(25);
    expect(WALLET_CASH_OUT_MIN).toBe(100);
  });
});

describe('validateTopUp (whole FCFA, 25 to 1 000 000)', () => {
  it('accepts the bounds and anything between', () => {
    for (const amount of [25, 26, 5_000, 999_999, 1_000_000]) {
      expect(validateTopUp({ amount })).toEqual({ ok: true, amount });
    }
  });

  it('refuses below the minimum', () => {
    expect(validateTopUp({ amount: 24 })).toEqual({
      ok: false,
      code: 'BELOW_MINIMUM',
      minimum: 25,
    });
    expect(validateTopUp({ amount: 1 })).toEqual({ ok: false, code: 'BELOW_MINIMUM', minimum: 25 });
  });

  it('refuses above the per-operation limit', () => {
    expect(validateTopUp({ amount: 1_000_001 })).toEqual({
      ok: false,
      code: 'ABOVE_LIMIT',
      limit: 1_000_000,
    });
  });

  it('refuses what is not a whole number of FCFA', () => {
    for (const amount of [0, -1, 100.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(validateTopUp({ amount })).toEqual({ ok: false, code: 'INVALID_AMOUNT' });
    }
  });
});

describe('validateWalletDebit (a payment from the wallet)', () => {
  it('accepts an amount the balance covers, to the franc', () => {
    expect(validateWalletDebit({ balance: 5_000, amount: 5_000 })).toEqual({ ok: true });
    expect(validateWalletDebit({ balance: 5_001, amount: 5_000 })).toEqual({ ok: true });
  });

  it('refuses a short wallet and says by how much', () => {
    expect(validateWalletDebit({ balance: 4_999, amount: 5_000 })).toEqual({
      ok: false,
      code: 'INSUFFICIENT_BALANCE',
      balance: 4_999,
      shortfall: 1,
    });
    expect(validateWalletDebit({ balance: 0, amount: 7_500 })).toMatchObject({ shortfall: 7_500 });
  });

  it('refuses an amount that is not a positive whole number', () => {
    for (const amount of [0, -3, 2.5]) {
      expect(validateWalletDebit({ balance: 10_000, amount })).toEqual({
        ok: false,
        code: 'INVALID_AMOUNT',
      });
    }
  });
});

const clear = {
  amount: 10_000 as number | 'ALL',
  balance: 50_000,
  numberChangedAt: null,
  pinResetAt: null,
  holdHours: 48,
  now: NOW,
  checkStatus: 'OK' as 'OK' | 'ALERT' | null,
  cashOutInProgress: false,
  hasActivePaymentNumber: true,
};

describe('validateCashOut (100 to 1 000 000, at most the balance)', () => {
  it('accepts an amount within the balance and the limits', () => {
    expect(validateCashOut(clear)).toEqual({ ok: true, amount: 10_000 });
    expect(validateCashOut({ ...clear, amount: 100 })).toEqual({ ok: true, amount: 100 });
    expect(validateCashOut({ ...clear, amount: 50_000 })).toEqual({ ok: true, amount: 50_000 });
  });

  it('accepts the very first daily check being absent', () => {
    expect(validateCashOut({ ...clear, checkStatus: null })).toEqual({ ok: true, amount: 10_000 });
  });

  it('cashes out the whole balance with ALL, never above the limit', () => {
    expect(validateCashOut({ ...clear, amount: 'ALL' })).toEqual({ ok: true, amount: 50_000 });
    expect(validateCashOut({ ...clear, amount: 'ALL', balance: 1_500_000 })).toEqual({
      ok: true,
      amount: 1_000_000,
    });
  });

  it('refuses below the minimum, above the limit and above the balance', () => {
    expect(validateCashOut({ ...clear, amount: 99 })).toEqual({
      ok: false,
      code: 'BELOW_MINIMUM',
      minimum: 100,
    });
    expect(validateCashOut({ ...clear, amount: 1_000_001, balance: 5_000_000 })).toEqual({
      ok: false,
      code: 'ABOVE_LIMIT',
      limit: 1_000_000,
    });
    expect(validateCashOut({ ...clear, amount: 50_001 })).toEqual({
      ok: false,
      code: 'ABOVE_BALANCE',
      balance: 50_000,
      shortfall: 1,
    });
  });

  it('refuses ALL when the wallet holds less than the minimum', () => {
    expect(validateCashOut({ ...clear, amount: 'ALL', balance: 99 })).toEqual({
      ok: false,
      code: 'BALANCE_TOO_LOW',
      balance: 99,
      minimum: 100,
      shortfall: 1,
    });
  });

  it('refuses what is not a whole number of FCFA', () => {
    for (const amount of [0, -100, 150.5, Number.NaN]) {
      expect(validateCashOut({ ...clear, amount })).toEqual({ ok: false, code: 'INVALID_AMOUNT' });
    }
  });

  it('waits while the latest wallet check is in ALERT', () => {
    expect(validateCashOut({ ...clear, checkStatus: 'ALERT' })).toEqual({
      ok: false,
      code: 'CASH_OUT_PAUSED',
    });
  });

  it('waits for the number-change or PIN-reset hold (activeHold, R13.5)', () => {
    const changed = new Date(NOW.getTime() - 2 * 3_600_000);
    expect(validateCashOut({ ...clear, numberChangedAt: changed })).toEqual({
      ok: false,
      code: 'HOLD_ACTIVE',
      reason: 'NUMBER_CHANGE',
      until: new Date(changed.getTime() + 48 * 3_600_000),
    });
    expect(validateCashOut({ ...clear, pinResetAt: changed, holdHours: 24 })).toMatchObject({
      code: 'HOLD_ACTIVE',
      reason: 'PIN_RESET',
    });
  });

  it('is free again once the hold has ended', () => {
    const changed = new Date(NOW.getTime() - 49 * 3_600_000);
    expect(validateCashOut({ ...clear, numberChangedAt: changed })).toEqual({
      ok: true,
      amount: 10_000,
    });
  });

  it('needs an active payment number', () => {
    expect(validateCashOut({ ...clear, hasActivePaymentNumber: false })).toEqual({
      ok: false,
      code: 'NO_ACTIVE_PAYMENT_NUMBER',
    });
  });

  it('allows one cash-out at a time', () => {
    expect(validateCashOut({ ...clear, cashOutInProgress: true })).toEqual({
      ok: false,
      code: 'CASH_OUT_IN_PROGRESS',
    });
  });

  it('reports the pause before the hold, the hold before the rest', () => {
    const changed = new Date(NOW.getTime() - 3_600_000);
    const all = {
      ...clear,
      checkStatus: 'ALERT' as const,
      numberChangedAt: changed,
      cashOutInProgress: true,
      hasActivePaymentNumber: false,
    };
    expect(validateCashOut(all)).toMatchObject({ code: 'CASH_OUT_PAUSED' });
    expect(validateCashOut({ ...all, checkStatus: 'OK' })).toMatchObject({ code: 'HOLD_ACTIVE' });
    expect(validateCashOut({ ...all, checkStatus: 'OK', numberChangedAt: null })).toMatchObject({
      code: 'NO_ACTIVE_PAYMENT_NUMBER',
    });
    expect(
      validateCashOut({
        ...all,
        checkStatus: 'OK',
        numberChangedAt: null,
        hasActivePaymentNumber: true,
      }),
    ).toMatchObject({ code: 'CASH_OUT_IN_PROGRESS' });
  });
});

describe('cashOutAvailability: what the wallet screen shows', () => {
  const { amount: _amount, ...state } = clear;
  void _amount;

  it('offers min(balance, limit) when nothing blocks', () => {
    expect(cashOutAvailability(state)).toEqual({ block: null, max: 50_000 });
    expect(cashOutAvailability({ ...state, balance: 2_500_000 })).toEqual({
      block: null,
      max: 1_000_000,
    });
  });

  it('is 0 with the reason when blocked', () => {
    expect(cashOutAvailability({ ...state, checkStatus: 'ALERT' })).toEqual({
      block: { code: 'CHECK_ALERT', until: null },
      max: 0,
    });
    const changed = new Date(NOW.getTime() - 3_600_000);
    expect(cashOutAvailability({ ...state, numberChangedAt: changed })).toEqual({
      block: { code: 'HOLD_ACTIVE', until: new Date(changed.getTime() + 48 * 3_600_000) },
      max: 0,
    });
    expect(cashOutAvailability({ ...state, cashOutInProgress: true })).toEqual({
      block: { code: 'CASH_OUT_IN_PROGRESS', until: null },
      max: 0,
    });
    expect(cashOutAvailability({ ...state, hasActivePaymentNumber: false })).toEqual({
      block: { code: 'NO_PAYMENT_NUMBER', until: null },
      max: 0,
    });
    expect(cashOutAvailability({ ...state, balance: 99 })).toEqual({
      block: { code: 'BALANCE_TOO_LOW', until: null },
      max: 0,
    });
  });

  it('agrees with validateCashOut: max is what ALL cashes out', () => {
    for (const balance of [0, 99, 100, 777, 999_999, 1_000_000, 3_000_000]) {
      const view = cashOutAvailability({ ...state, balance });
      const ruling = validateCashOut({ ...clear, amount: 'ALL', balance });
      expect(ruling.ok).toBe(view.block === null);
      if (ruling.ok) expect(ruling.amount).toBe(view.max);
    }
  });
});

describe('cashOutHoldHours (R13.5, D13.5): the longest number-change hold of the member’s groups', () => {
  it('is 48 hours for a member with no group', () => {
    expect(cashOutHoldHours([])).toBe(48);
  });

  it('is the largest value of the groups, even when it is below 48', () => {
    expect(cashOutHoldHours([24, 72, 48])).toBe(72);
    expect(cashOutHoldHours([24, 12])).toBe(24);
  });

  it('is 0 when every group has no hold: 0 means 0, not the default', () => {
    expect(cashOutHoldHours([0])).toBe(0);
    expect(cashOutHoldHours([0, 0])).toBe(0);
  });
});
