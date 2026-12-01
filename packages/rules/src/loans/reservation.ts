// Money promised to approved loans that are not sent yet (D47, R7.2, R7.5).

import { assertDate } from '../time';
import { assertNonNegativeFcfa, sumFcfa, type Fcfa } from '../money';

/** An approved loan whose money has not left yet (no send in the ledger, or its send came back). */
export interface ApprovedLoanNotSent {
  id: string;
  principal: Fcfa;
  feeEstimate: Fcfa;
  decidedAt: Date;
}

const before = (a: { id: string; decidedAt: Date }, b: { id: string; decidedAt: Date }) =>
  a.decidedAt.getTime() < b.decidedAt.getTime() ||
  (a.decidedAt.getTime() === b.decidedAt.getTime() && a.id < b.id);

/**
 * D47: what can still be lent once the money promised to approved loans is held back. An approved
 * loan is not in the ledger until it is sent (a hold on the borrower's number, a paused check), so
 * without this a second approval could promise the same francs and leave one loan waiting forever.
 * Each approved loan not sent yet holds back its principal and its estimated fee. When one of them
 * is being sent (`sending`), only the loans approved before it hold money back: the first approved
 * is sent first, and a loan never holds money back from itself. Floored at zero.
 */
export function lendableAfterApprovals(input: {
  availableForLoans: Fcfa;
  approved: readonly ApprovedLoanNotSent[];
  sending?: { id: string; decidedAt: Date };
}): Fcfa {
  assertNonNegativeFcfa(input.availableForLoans, 'availableForLoans');
  const sending = input.sending;
  const holding = input.approved.filter((loan) => {
    assertNonNegativeFcfa(loan.principal, 'principal');
    assertNonNegativeFcfa(loan.feeEstimate, 'feeEstimate');
    assertDate(loan.decidedAt, 'decidedAt');
    if (!sending) return true;
    return loan.id !== sending.id && before(loan, sending);
  });
  const promised = sumFcfa(holding.map((loan) => loan.principal + loan.feeEstimate));
  return Math.max(0, input.availableForLoans - promised);
}
