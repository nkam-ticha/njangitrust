// Pure helpers for the wallet screens (D44): what an amount field accepts, how a shortfall becomes a
// top-up, and how a history entry is shown. Nothing here calculates money: every limit and balance
// is the server's, and these functions only compare an amount with them (rule 2). No React, no I/O.
import { formatClock, formatDateShort, pick, toDouala, type Lang } from '@njangi/shared';
import {
  WALLET_CASH_OUT_MIN,
  WALLET_TOP_UP_MIN,
  WALLET_TX_LIMIT,
  walletInsufficientDetailsSchema,
  type Wallet,
  type WalletEntry,
} from '@njangi/shared/contracts/wallet';

/** The quick amounts of the top-up sheet, in whole FCFA. */
export const TOP_UP_QUICK_AMOUNTS: readonly number[] = [5_000, 10_000, 25_000, 50_000];

export interface AmountBounds {
  min: number;
  max: number;
}

/** What one top-up may be: the server's limits once the wallet is read, the contract's before. */
export function topUpBounds(limits: Wallet['limits'] | undefined): AmountBounds {
  return {
    min: limits?.topUpMin ?? WALLET_TOP_UP_MIN,
    max: limits?.perTransactionMax ?? WALLET_TX_LIMIT,
  };
}

/** What one cash-out may be: at most the server's `cashOutMax` (0 while cash-outs are blocked). */
export function cashOutBounds(wallet: Wallet | undefined): AmountBounds {
  return {
    min: wallet?.limits.cashOutMin ?? WALLET_CASH_OUT_MIN,
    max: wallet ? Math.min(wallet.cashOutMax, wallet.limits.perTransactionMax) : 0,
  };
}

export type AmountCheck = 'EMPTY' | 'TOO_SMALL' | 'TOO_LARGE' | 'OK';

/** Whether a typed amount (whole FCFA, or empty) can be sent to the server. */
export function checkAmount(amount: number | null, bounds: AmountBounds): AmountCheck {
  if (amount === null) return 'EMPTY';
  if (!Number.isSafeInteger(amount) || amount < bounds.min) return 'TOO_SMALL';
  if (amount > bounds.max) return 'TOO_LARGE';
  return 'OK';
}

/**
 * The top-up that covers a payment's shortfall (a server figure): exactly the shortfall, raised to
 * the smallest top-up and capped at the largest one. When the cap applies, the member tops up again
 * after, and the payment shows the new shortfall.
 */
export function clampTopUp(shortfall: number, bounds: AmountBounds): number {
  return Math.min(Math.max(shortfall, bounds.min), bounds.max);
}

export interface WalletShortfall {
  balance: number;
  shortfall: number;
}

/** The `details` of a WALLET_INSUFFICIENT refusal, or null for any other error. */
export function readShortfall(error: unknown): WalletShortfall | null {
  const e = error as { code?: unknown; details?: unknown } | null;
  if (!e || e.code !== 'WALLET_INSUFFICIENT') return null;
  const parsed = walletInsufficientDetailsSchema.safeParse(e.details);
  return parsed.success ? parsed.data : null;
}

export type CashOutBlockKey =
  'holdActive' | 'checkAlert' | 'inProgress' | 'balanceTooLow' | 'noNumber';

const BLOCK_KEYS: Record<NonNullable<Wallet['cashOutBlock']>['code'], CashOutBlockKey> = {
  HOLD_ACTIVE: 'holdActive',
  CHECK_ALERT: 'checkAlert',
  CASH_OUT_IN_PROGRESS: 'inProgress',
  BALANCE_TOO_LOW: 'balanceTooLow',
  NO_PAYMENT_NUMBER: 'noNumber',
};

/**
 * Why cash-outs are closed (the reason's name); null when they are open. `noNumber` also closes
 * top-ups: the copy for it is `wallet.noNumber`, the others are under `wallet.block`.
 */
export function cashOutBlockKey(wallet: Wallet): CashOutBlockKey | null {
  if (wallet.cashOutBlock) return BLOCK_KEYS[wallet.cashOutBlock.code];
  return wallet.cashOutMax < wallet.limits.cashOutMin ? 'balanceTooLow' : null;
}

export interface EntryView {
  id: string;
  /** In the member's language, from the server. */
  description: string;
  groupName: string | null;
  /** "3 nov., 14:32" (Douala time), with the year when it is not this year. */
  when: string;
  incoming: boolean;
  amount: number;
}

/** One history row's words, ready to draw. `now` is passed in so the function stays pure. */
export function entryView(entry: WalletEntry, lang: Lang, now: Date): EntryView {
  const withYear = toDouala(entry.occurredAt).year !== toDouala(now.toISOString()).year;
  return {
    id: entry.id,
    description: pick(entry.description, lang),
    groupName: entry.group?.name ?? null,
    when: `${formatDateShort(entry.occurredAt, lang, { withYear })}, ${formatClock(entry.occurredAt, lang)}`,
    incoming: entry.amount > 0,
    amount: entry.amount,
  };
}

/** The pages of the history as one list, newest first, without a row shown twice. */
export function flattenEntries(
  pages: readonly { entries: readonly WalletEntry[] }[],
): WalletEntry[] {
  const seen = new Set<string>();
  const out: WalletEntry[] = [];
  for (const page of pages) {
    for (const entry of page.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
  }
  return out;
}
