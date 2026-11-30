// Postings of the wallet ledger (D44): one double-entry ledger per member, separate from the
// groups' ledgers. Debit is positive, credit negative, as in 2.5. The wallet account is a
// liability (what the app owes the member), `cash:operator` an asset.

import type { Posting } from '../ledger/types';
import { assertFcfa } from '../money';

export const CASH_OPERATOR = 'cash:operator';

/**
 * TOPUP: money in from Mobile Money. CASHOUT_SENT: money out to Mobile Money, taken when sent.
 * CASHOUT_RETURNED: the operator refused, the exact negation of the send. GROUP_PAYMENT: a payment
 * to one of the member's groups. GROUP_PAYOUT: money from one of the member's groups.
 * GROUP_PAYMENT_REVERSED: a payment taken from the wallet that could not be settled in the group
 * (H1): the exact negation of the payment, so the member gets the money back.
 */
export const WALLET_ENTRY_TYPES = [
  'TOPUP',
  'CASHOUT_SENT',
  'CASHOUT_RETURNED',
  'GROUP_PAYMENT',
  'GROUP_PAYOUT',
  'GROUP_PAYMENT_REVERSED',
] as const;
export type WalletEntryType = (typeof WALLET_ENTRY_TYPES)[number];

const ID_PATTERN = /^[^:\s]+$/;

/** `wallet:user:<userId>`. */
export function walletAccount(userId: string): string {
  if (!ID_PATTERN.test(userId)) throw new RangeError('invalid user ID in an account name');
  return `wallet:user:${userId}`;
}

function checkAmount(amount: number): void {
  assertFcfa(amount);
  if (amount <= 0) throw new RangeError(`wallet amount must be above zero; got ${amount}`);
}

function checkType(type: string): asserts type is WalletEntryType {
  if (!(WALLET_ENTRY_TYPES as readonly string[]).includes(type)) {
    throw new RangeError(`unknown wallet entry type ${type}`);
  }
}

/** D44: the two postings of an entry, in the order of the plan's table. */
export function walletPostings(input: {
  type: WalletEntryType;
  userId: string;
  amount: number;
}): Posting[] {
  checkType(input.type);
  checkAmount(input.amount);
  const wallet = walletAccount(input.userId);
  const a = input.amount;
  switch (input.type) {
    case 'TOPUP':
    case 'GROUP_PAYOUT':
      return [
        { account: CASH_OPERATOR, amount: a },
        { account: wallet, amount: -a },
      ];
    case 'CASHOUT_SENT':
    case 'GROUP_PAYMENT':
      return [
        { account: wallet, amount: a },
        { account: CASH_OPERATOR, amount: -a },
      ];
    case 'CASHOUT_RETURNED':
    case 'GROUP_PAYMENT_REVERSED':
      return [
        { account: wallet, amount: -a },
        { account: CASH_OPERATOR, amount: a },
      ];
  }
}

/** D44: what an entry does to the member's balance: positive for money in, negative for money out. */
export function walletDelta(type: WalletEntryType, amount: number): number {
  checkType(type);
  checkAmount(amount);
  return type === 'TOPUP' ||
    type === 'CASHOUT_RETURNED' ||
    type === 'GROUP_PAYOUT' ||
    type === 'GROUP_PAYMENT_REVERSED'
    ? amount
    : -amount;
}
