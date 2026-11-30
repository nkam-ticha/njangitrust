// What a beneficiary's payout breakdown shows, read back from the ledger (CAI-03, FEE-03), and the
// payout a borrower has locked for one round (R6.2). Pure: the service passes the group's ledger
// entries and the ids of the round's contribution obligations; every amount is a whole number of
// FCFA taken from what the ledger recorded, so the screen and the ledger cannot disagree.
import { sumFcfa, type Fcfa } from '../money';
import type { SettleableDebt } from './auto-settlement';
import { lockedPayoutCredits, reversedSeqsOf, type CreditLedgerEntry } from './credits';

/** A ledger entry with what the breakdown needs to place it. */
export interface RoundFigureEntry extends CreditLedgerEntry {
  seq: number;
  membershipId: string | null;
  refId: string | null;
  /** ISO 8601 UTC. */
  occurredAt: string;
}

const DEBT_KINDS: readonly SettleableDebt['kind'][] = [
  'BID',
  'FINE',
  'CORRECTION',
  'LOAN_INSTALLMENT',
];

const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * CAI-03, FEE-03: the three lists of `payoutBreakdown` for the beneficiary's round.
 * - contributions: every CONTRIBUTION part of a payment that paid one of the round's obligations,
 *   whichever round the payment's entry is tagged with (one request can pay several rounds), with
 *   its amount and fee share as recorded. A payment a REVERSAL cancelled is left out.
 * - deductions: the debts auto-settlement took from the beneficiary (R5.3) after this round's first
 *   credit, in order, whatever round the entry is tagged with: a settlement after a returned
 *   withdrawal, a shortfall credit or an exit carries no round.
 * - withdrawals: the beneficiary's withdrawals sent at or after the round's payout time that were
 *   not returned (failed) or refunded by the operator: a completed one with its actual fee, one
 *   still on its way with its estimated fee (it has already left the payable, D18.1).
 * The payable also holds money from elsewhere (an earlier balance, a fund share), so a deduction
 * or a withdrawal that this round's credits cannot cover is that other money's and is not shown:
 * together they never add up to more than the round credited, so `payoutBreakdown` always gets
 * consistent figures.
 */
export function roundPayoutFigures(input: {
  membershipId: string;
  roundId: string;
  payoutAt: Date;
  /** The ids of the round's CONTRIBUTION obligations. */
  contributionObligationIds: ReadonlySet<string>;
  entries: readonly RoundFigureEntry[];
}): {
  contributions: { amount: Fcfa; feeShare: Fcfa }[];
  deductions: { kind: SettleableDebt['kind']; amount: Fcfa }[];
  withdrawals: { amount: Fcfa; fee: Fcfa }[];
} {
  const entries = [...input.entries].sort((a, b) => a.seq - b.seq);
  const reversed = reversedSeqsOf(entries);

  const contributions: { amount: Fcfa; feeShare: Fcfa }[] = [];
  // The seq of the first payment that credited this round: what auto-settlement took from the
  // payable after it may be taken from this round's money.
  let firstCreditSeq: number | null = null;
  for (const entry of entries) {
    if (entry.type !== 'PAYMENT_RECEIVED' || reversed.has(entry.seq)) continue;
    const parts = object(entry.metadata)?.parts;
    if (!Array.isArray(parts)) continue;
    for (const raw of parts) {
      const part = object(raw);
      if (
        !part ||
        part.kind !== 'CONTRIBUTION' ||
        typeof part.obligationId !== 'string' ||
        !input.contributionObligationIds.has(part.obligationId) ||
        !isWhole(part.amount)
      )
        continue;
      firstCreditSeq ??= entry.seq;
      contributions.push({
        amount: part.amount,
        feeShare: isWhole(part.feeShare) ? part.feeShare : 0,
      });
    }
  }
  let left = sumFcfa(contributions.map((c) => Math.max(0, c.amount - c.feeShare)));

  const deductions: { kind: SettleableDebt['kind']; amount: Fcfa }[] = [];
  for (const entry of entries) {
    if (
      entry.type !== 'AUTO_SETTLEMENT' ||
      entry.membershipId !== input.membershipId ||
      firstCreditSeq === null ||
      entry.seq < firstCreditSeq ||
      reversed.has(entry.seq)
    )
      continue;
    const debts = object(entry.metadata)?.debts;
    if (!Array.isArray(debts)) continue;
    for (const raw of debts) {
      const debt = object(raw);
      if (!debt || !isWhole(debt.amount) || debt.amount < 0) continue;
      const kind = DEBT_KINDS.find((k) => k === debt.kind);
      if (!kind || debt.amount > left) continue;
      deductions.push({ kind, amount: debt.amount });
      left -= debt.amount;
    }
  }

  const returnedSends = new Set<number>();
  const refundedCompletions = new Set<number>();
  const completions = new Map<string, RoundFigureEntry>();
  for (const entry of entries) {
    const metadata = object(entry.metadata);
    if (entry.type === 'DISBURSEMENT_RETURNED' && isWhole(metadata?.sentSeq))
      returnedSends.add(metadata.sentSeq);
    if (entry.type === 'DISBURSEMENT_REFUNDED' && isWhole(metadata?.completedSeq))
      refundedCompletions.add(metadata.completedSeq);
    if (entry.type === 'WITHDRAWAL_COMPLETED' && entry.refId) completions.set(entry.refId, entry);
  }
  const withdrawals: { amount: Fcfa; fee: Fcfa }[] = [];
  const payoutAt = input.payoutAt.getTime();
  for (const entry of entries) {
    if (
      entry.type !== 'DISBURSEMENT_SENT' ||
      entry.membershipId !== input.membershipId ||
      returnedSends.has(entry.seq) ||
      Date.parse(entry.occurredAt) < payoutAt
    )
      continue;
    const sent = object(entry.metadata);
    if (sent?.purpose !== 'WITHDRAWAL' || !isWhole(sent.amount)) continue;
    const completed = entry.refId ? completions.get(entry.refId) : undefined;
    if (completed && refundedCompletions.has(completed.seq)) continue;
    const feeActual = object(completed?.metadata)?.feeActual;
    const fee = isWhole(feeActual) ? feeActual : isWhole(sent.feeEstimated) ? sent.feeEstimated : 0;
    if (sent.amount + fee > left) continue;
    withdrawals.push({ amount: sent.amount, fee });
    left -= sent.amount + fee;
  }
  return { contributions, deductions, withdrawals };
}

/**
 * R6.2, R5.2: the payout a borrower has locked for ONE round: what that round's contributions (and
 * its assigned pot) credited to their payable, never more than the payable still holds. The
 * credits are found by the round's obligation ids, not by the round tag of the payment's entry, so
 * a request that paid several rounds counts each one for its own round.
 */
export function lockedPayoutOfRound(input: {
  /** `payable:member:<id>` of the borrower. */
  payable: string;
  /** What the payable holds now, as people read it. */
  payableBalance: Fcfa;
  roundId: string;
  payoutAt: Date;
  contributionObligationIds: ReadonlySet<string>;
  entries: readonly CreditLedgerEntry[];
}): Fcfa {
  const unlockAt = new Map<string, Date>();
  for (const id of input.contributionObligationIds) unlockAt.set(id, input.payoutAt);
  const credits = lockedPayoutCredits({
    payable: input.payable,
    entries: input.entries,
    contributionUnlockAt: unlockAt,
    potUnlockAt: new Map([[input.roundId, input.payoutAt]]),
  });
  return Math.min(
    sumFcfa(credits.map((credit) => credit.amount)),
    Math.max(0, input.payableBalance),
  );
}
