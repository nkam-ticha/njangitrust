// D47: the money promised to approved loans that are not sent yet, read once for every place that
// decides what the general fund can still lend (quotes and approvals, sends, the funds screen, the
// close of a cycle). Reads only; the figure itself is the rules' (lendableAfterApprovals).
import {
  availableForLoans,
  lendableAfterApprovals,
  type ApprovedLoanNotSent,
  type BalanceSummary,
} from '@njangi/rules';
import type { Db } from '../../lib/prisma';

/**
 * Approved loans of the group whose money is not in the ledger: never sent, or sent and returned by
 * the operator (FAILED; the return put the money back). A send in flight or completed is already in
 * the ledger as in-flight or lent money.
 */
export async function approvedLoansNotSent(
  db: Db,
  groupId: string,
): Promise<ApprovedLoanNotSent[]> {
  const loans = await db.loan.findMany({
    where: {
      groupId,
      status: 'APPROVED',
      OR: [{ disbursementId: null }, { disbursement: { status: 'FAILED' } }],
    },
    select: { id: true, principal: true, feeEstimated: true, decidedAt: true, createdAt: true },
  });
  return loans.map((loan) => ({
    id: loan.id,
    principal: loan.principal,
    feeEstimate: loan.feeEstimated,
    decidedAt: loan.decidedAt ?? loan.createdAt,
  }));
}

/**
 * 2.5, D46, D47: what the general fund can lend now: money paid into it and present in the cash, less
 * the money promised to approved loans not sent yet (all of them, or, while one is being sent, those
 * approved before it).
 */
export async function lendableNow(
  db: Db,
  groupId: string,
  summary: BalanceSummary,
  sending?: { id: string; decidedAt: Date },
): Promise<number> {
  return lendableAfterApprovals({
    availableForLoans: availableForLoans({ summary }),
    approved: await approvedLoansNotSent(db, groupId),
    sending,
  });
}
