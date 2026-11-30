// The member's personal wallet (D44): one per user, shared by all their groups. It is topped up by
// Mobile Money (simulated), pays the member's njangi obligations, receives their payouts, and can
// be cashed out to their own payment number. Amounts are integer FCFA. Everything here is the
// caller's own data: no other member, no phone number (the card shows the masked own number).
import { z } from 'zod';
import { bilingualSchema, fcfaSchema, instantSchema, uuidSchema } from './common';

/** Largest amount of one Mobile Money operation: a top-up or a cash-out (owner, 2026-11-28). */
export const WALLET_TX_LIMIT = 1_000_000;
/** Smallest top-up: the smallest contribution a group can set (D23). */
export const WALLET_TOP_UP_MIN = 25;
/** Smallest cash-out to Mobile Money: 100 FCFA (D44; a group withdrawal to the wallet is 25, D46). */
export const WALLET_CASH_OUT_MIN = 100;

export const walletEntryTypeSchema = z.enum([
  /** Money added from Mobile Money. */
  'TOPUP',
  /** Money sent to Mobile Money (leaves the wallet when sent). */
  'CASHOUT_SENT',
  /** A cash-out the operator refused: the money is back. */
  'CASHOUT_RETURNED',
  /** A payment to one of the member's groups (contributions, fines, installments...). */
  'GROUP_PAYMENT',
  /** Money from one of the member's groups (a payout withdrawn, a loan, a solidarity payout). */
  'GROUP_PAYOUT',
  /** A payment taken from the wallet that could not be settled in the group: the money is back. */
  'GROUP_PAYMENT_REVERSED',
]);
export type WalletEntryType = z.infer<typeof walletEntryTypeSchema>;

/** Why the member cannot cash out right now; null when they can. */
export const cashOutBlockSchema = z
  .strictObject({
    code: z.enum([
      /** Payment number changed or PIN reset less than the hold ago (R13.5, D13.5). */
      'HOLD_ACTIVE',
      /** The latest daily wallet check failed: every cash-out waits (like R5.5). */
      'CHECK_ALERT',
      /** A cash-out is still being sent: one at a time. */
      'CASH_OUT_IN_PROGRESS',
      /** Less than the cash-out minimum in the wallet. */
      'BALANCE_TOO_LOW',
      /** No active payment number to send to (and none to top up from). */
      'NO_PAYMENT_NUMBER',
    ]),
    /** HOLD_ACTIVE only: when cash-outs open again. */
    until: instantSchema.nullable(),
  })
  .nullable();

export const walletSchema = z.strictObject({
  /** What the wallet holds now, available to pay or cash out. */
  balance: fcfaSchema,
  /** Top-ups confirmed by the member but not yet credited (normally 0: the simulator is instant). */
  pendingTopUps: fcfaSchema,
  /** Cash-outs sent and not yet confirmed (already taken from the balance). */
  pendingCashOuts: fcfaSchema,
  limits: z.strictObject({
    perTransactionMax: fcfaSchema,
    topUpMin: fcfaSchema,
    cashOutMin: fcfaSchema,
  }),
  /** Largest cash-out possible now: min(balance, perTransactionMax), 0 when blocked. */
  cashOutMax: fcfaSchema,
  cashOutBlock: cashOutBlockSchema,
  /** The member's own payment number, masked (6•• •• •7 89), and its operator. */
  paymentNumber: z
    .strictObject({ masked: z.string(), operator: z.enum(['MTN', 'ORANGE', 'UNKNOWN']) })
    .nullable(),
});
export type Wallet = z.infer<typeof walletSchema>;
export const walletResponseSchema = z.strictObject({ wallet: walletSchema });

export const walletEntrySchema = z.strictObject({
  id: uuidSchema,
  /** Position in the wallet's own chain, from 1 with no gaps. */
  seq: z.number().int().min(1),
  type: walletEntryTypeSchema,
  /** Signed for the member: positive when money came into the wallet, negative when it left. */
  amount: fcfaSchema,
  /** Balance right after this entry. */
  balanceAfter: fcfaSchema,
  occurredAt: instantSchema,
  description: bilingualSchema,
  /** For GROUP_PAYMENT and GROUP_PAYOUT: the member's own group. */
  group: z.strictObject({ id: uuidSchema, name: z.string() }).nullable(),
});
export type WalletEntry = z.infer<typeof walletEntrySchema>;

export const walletEntriesQuerySchema = z.strictObject({
  /** Entries with a smaller seq than this (paging backwards); newest page when absent. */
  before: z.coerce.number().int().min(2).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export const walletEntriesResponseSchema = z.strictObject({
  /** Newest first. */
  entries: z.array(walletEntrySchema),
  /** Pass as `before` for the next (older) page; null when there is none. */
  nextBefore: z.number().int().nullable(),
});
export type WalletEntriesResponse = z.infer<typeof walletEntriesResponseSchema>;

/** POST /v1/me/wallet/top-ups: prepares the WALLET_TOP_UP card (pendingActionCreatedSchema). */
export const topUpRequestSchema = z.strictObject({
  amount: fcfaSchema.min(WALLET_TOP_UP_MIN).max(WALLET_TX_LIMIT),
});
export type TopUpRequest = z.infer<typeof topUpRequestSchema>;

/** POST /v1/me/wallet/cash-outs: prepares the WALLET_CASH_OUT card (pendingActionCreatedSchema). */
export const cashOutRequestSchema = z.strictObject({
  amount: z.union([fcfaSchema.min(WALLET_CASH_OUT_MIN).max(WALLET_TX_LIMIT), z.literal('ALL')]),
});
export type CashOutRequest = z.infer<typeof cashOutRequestSchema>;

/**
 * Stable error codes of the wallet (API errors are { code, messageFr, messageEn }). A PAY card
 * refused for a short wallet answers WALLET_INSUFFICIENT with `details: { balance, shortfall }` so
 * the app can offer a top-up of exactly the shortfall.
 */
export const WALLET_ERROR_CODES = [
  'WALLET_INSUFFICIENT',
  'WALLET_AMOUNT_TOO_SMALL',
  'WALLET_LIMIT_EXCEEDED',
  'WALLET_CASH_OUT_HELD',
  'WALLET_CASH_OUT_PAUSED',
  'WALLET_CASH_OUT_IN_PROGRESS',
  'WALLET_PAYMENT_NUMBER_MISSING',
] as const;
export type WalletErrorCode = (typeof WALLET_ERROR_CODES)[number];
export const walletInsufficientDetailsSchema = z.strictObject({
  balance: fcfaSchema,
  shortfall: fcfaSchema,
});
