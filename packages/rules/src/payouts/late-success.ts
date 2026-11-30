// A disbursement the provider reported FAILED, whose money we returned to its source, and which
// the provider LATER reports SUCCESSFUL (D22 family, owner decision of 2026-11-29): the recipient
// really received it, so the late success is the truth and the group takes the money back out of
// the source it was returned to. Pure arithmetic, integer FCFA only.
import { assertNonNegativeFcfa, assertFcfa, type Fcfa } from '../money';
import type { DisbursementPurpose } from '../ledger';

/**
 * D18.1, R4.3: what a late success takes back, and what becomes a debt.
 * - `total` is what the send took out of its source: the amount that reached the recipient plus
 *   the estimated fee (a withdrawal's payable, a solidarity payout's fund share) or, for a loan,
 *   the principal plus the estimated fee.
 * - WITHDRAWAL and SOLIDARITY: `fromSource` is what the source (the member's payable, the
 *   solidarity fund) still holds of it, at most `sourceBalance`; the rest, `debt`, is owed by the
 *   recipient (they withdrew the returned money again, D16.1, D17.1: the clawback into their
 *   receivable). Balances never go below zero.
 * - LOAN: the send creates the borrower's receivable, which no balance limits: `fromSource` is the
 *   whole `total` and `debt` is 0 (the loan is booked as disbursed again, its schedule restored).
 * Always `fromSource + debt === total`.
 */
export function lateSuccessRetake(input: {
  purpose: DisbursementPurpose;
  /** What reached the recipient (the loan's principal for a loan). */
  amount: Fcfa;
  feeEstimated: Fcfa;
  /** What the source holds now, as people read it (payable or solidarity fund); ignored for a loan. */
  sourceBalance: Fcfa;
}): { total: Fcfa; fromSource: Fcfa; debt: Fcfa } {
  assertFcfa(input.amount, 'amount');
  if (input.amount <= 0) throw new RangeError('amount must be above zero');
  assertNonNegativeFcfa(input.feeEstimated, 'feeEstimated');
  assertNonNegativeFcfa(input.sourceBalance, 'sourceBalance');
  const total = input.amount + input.feeEstimated;
  if (input.purpose === 'LOAN') return { total, fromSource: total, debt: 0 };
  const fromSource = Math.min(total, input.sourceBalance);
  return { total, fromSource, debt: total - fromSource };
}
