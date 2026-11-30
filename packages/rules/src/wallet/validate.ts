// What a wallet operation must pass (D44): a top-up, a payment taken from the wallet and a
// cash-out to the member's own Mobile Money number. Integers only, no clock: `now` is an argument.

import { isFcfa, type Fcfa } from '../money';
import type { Refusal } from '../result';
import { activeHold, type HoldReason } from '../time';
import { WALLET_CASH_OUT_MIN, WALLET_TOP_UP_MIN, WALLET_TX_LIMIT } from './limits';

const wholeAndPositive = (amount: unknown): amount is Fcfa => isFcfa(amount) && amount > 0;

/** D44: a top-up is a whole number of FCFA from 25 to 1 000 000. */
export function validateTopUp(input: {
  amount: number;
}):
  | { ok: true; amount: Fcfa }
  | Refusal<'INVALID_AMOUNT'>
  | Refusal<'BELOW_MINIMUM', { minimum: Fcfa }>
  | Refusal<'ABOVE_LIMIT', { limit: Fcfa }> {
  const { amount } = input;
  if (!wholeAndPositive(amount)) return { ok: false, code: 'INVALID_AMOUNT' };
  if (amount < WALLET_TOP_UP_MIN) {
    return { ok: false, code: 'BELOW_MINIMUM', minimum: WALLET_TOP_UP_MIN };
  }
  if (amount > WALLET_TX_LIMIT) return { ok: false, code: 'ABOVE_LIMIT', limit: WALLET_TX_LIMIT };
  return { ok: true, amount };
}

/**
 * D44: a payment taken from the wallet (GROUP_PAYMENT) needs the balance to cover it, to the franc.
 * The refusal carries the shortfall so the app can offer a top-up of exactly that.
 */
export function validateWalletDebit(input: {
  balance: Fcfa;
  amount: number;
}):
  | { ok: true }
  | Refusal<'INVALID_AMOUNT'>
  | Refusal<'INSUFFICIENT_BALANCE', { balance: Fcfa; shortfall: Fcfa }> {
  if (!wholeAndPositive(input.amount) || !isFcfa(input.balance)) {
    return { ok: false, code: 'INVALID_AMOUNT' };
  }
  if (input.balance < input.amount) {
    return {
      ok: false,
      code: 'INSUFFICIENT_BALANCE',
      balance: input.balance,
      shortfall: input.amount - input.balance,
    };
  }
  return { ok: true };
}

/** The member's state a cash-out depends on. */
export interface CashOutState {
  balance: Fcfa;
  /** R13.5, D13.5: the hold after a payment-number change or a PIN reset (activeHold). */
  numberChangedAt: Date | null;
  pinResetAt: Date | null;
  holdHours: number;
  now: Date;
  /** The latest daily wallet check; ALERT pauses every cash-out (like R5.5). */
  checkStatus: 'OK' | 'ALERT' | null;
  /** A cash-out is still being sent: one at a time. */
  cashOutInProgress: boolean;
  hasActivePaymentNumber: boolean;
}

type Gate =
  | Refusal<'CASH_OUT_PAUSED'>
  | Refusal<'HOLD_ACTIVE', { reason: HoldReason; until: Date }>
  | Refusal<'NO_ACTIVE_PAYMENT_NUMBER'>
  | Refusal<'CASH_OUT_IN_PROGRESS'>;

/** The checks that do not depend on the amount, in the order they are reported. */
function gate(state: CashOutState): Gate | null {
  if (state.checkStatus === 'ALERT') return { ok: false, code: 'CASH_OUT_PAUSED' };
  const hold = activeHold({
    numberChangedAt: state.numberChangedAt,
    pinResetAt: state.pinResetAt,
    holdHours: state.holdHours,
    now: state.now,
  });
  if (hold) return { ok: false, code: 'HOLD_ACTIVE', reason: hold.reason, until: hold.until };
  if (!state.hasActivePaymentNumber) return { ok: false, code: 'NO_ACTIVE_PAYMENT_NUMBER' };
  if (state.cashOutInProgress) return { ok: false, code: 'CASH_OUT_IN_PROGRESS' };
  return null;
}

export type CashOutRefusal =
  | Gate
  | Refusal<'INVALID_AMOUNT'>
  | Refusal<'BELOW_MINIMUM', { minimum: Fcfa }>
  | Refusal<'ABOVE_LIMIT', { limit: Fcfa }>
  | Refusal<'ABOVE_BALANCE', { balance: Fcfa; shortfall: Fcfa }>
  | Refusal<'BALANCE_TOO_LOW', { balance: Fcfa; minimum: Fcfa; shortfall: Fcfa }>;

/**
 * D44, R5.4: a cash-out to the member's own number is 100 to 1 000 000 FCFA and at most the balance.
 * `ALL` cashes out the balance, never more than the per-operation limit. Not while the daily wallet
 * check is in ALERT, during the number-change hold, without an active number, or with another
 * cash-out in progress.
 */
export function validateCashOut(
  input: CashOutState & { amount: number | 'ALL' },
): { ok: true; amount: Fcfa } | CashOutRefusal {
  const blocked = gate(input);
  if (blocked) return blocked;
  if (!isFcfa(input.balance) || input.balance < 0) return { ok: false, code: 'INVALID_AMOUNT' };
  if (input.amount === 'ALL') {
    if (input.balance < WALLET_CASH_OUT_MIN) {
      return {
        ok: false,
        code: 'BALANCE_TOO_LOW',
        balance: input.balance,
        minimum: WALLET_CASH_OUT_MIN,
        shortfall: WALLET_CASH_OUT_MIN - input.balance,
      };
    }
    return { ok: true, amount: Math.min(input.balance, WALLET_TX_LIMIT) };
  }
  const { amount } = input;
  if (!wholeAndPositive(amount)) return { ok: false, code: 'INVALID_AMOUNT' };
  if (amount < WALLET_CASH_OUT_MIN) {
    return { ok: false, code: 'BELOW_MINIMUM', minimum: WALLET_CASH_OUT_MIN };
  }
  if (amount > WALLET_TX_LIMIT) return { ok: false, code: 'ABOVE_LIMIT', limit: WALLET_TX_LIMIT };
  if (amount > input.balance) {
    return {
      ok: false,
      code: 'ABOVE_BALANCE',
      balance: input.balance,
      shortfall: amount - input.balance,
    };
  }
  return { ok: true, amount };
}

export type CashOutBlockCode =
  'CHECK_ALERT' | 'HOLD_ACTIVE' | 'NO_PAYMENT_NUMBER' | 'CASH_OUT_IN_PROGRESS' | 'BALANCE_TOO_LOW';

/**
 * D44: what the wallet screen shows. `max` is what `ALL` would cash out (min(balance, limit)), 0
 * when something blocks; `block` says why, null when the member can cash out.
 */
export function cashOutAvailability(state: CashOutState): {
  block: { code: CashOutBlockCode; until: Date | null } | null;
  max: Fcfa;
} {
  const blocked = gate(state);
  if (blocked) {
    const code: CashOutBlockCode =
      blocked.code === 'CASH_OUT_PAUSED'
        ? 'CHECK_ALERT'
        : blocked.code === 'NO_ACTIVE_PAYMENT_NUMBER'
          ? 'NO_PAYMENT_NUMBER'
          : blocked.code;
    return {
      block: { code, until: blocked.code === 'HOLD_ACTIVE' ? blocked.until : null },
      max: 0,
    };
  }
  if (state.balance < WALLET_CASH_OUT_MIN) {
    return { block: { code: 'BALANCE_TOO_LOW', until: null }, max: 0 };
  }
  return { block: null, max: Math.min(state.balance, WALLET_TX_LIMIT) };
}

/** The hold when a member has no group: the usual 48 hours (R13.5, D13.5). */
export const DEFAULT_CASH_OUT_HOLD_HOURS = 48;

/**
 * R13.5, D13.5: a cash-out waits as long as the longest number-change hold of the member's groups.
 * A member with no group gets the default 48 hours; a largest value of 0 means no hold at all.
 */
export function cashOutHoldHours(groupHoldHours: readonly number[]): number {
  return groupHoldHours.length === 0
    ? DEFAULT_CASH_OUT_HOLD_HOURS
    : groupHoldHours.reduce((most, hours) => Math.max(most, hours), 0);
}
