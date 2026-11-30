// A disbursement the provider reported FAILED (returned) and later SUCCESSFUL is booked again
// under a second in-flight account `<id>-late` (owner decision, 29 Nov). That send and its
// completion record what the provider really did, not a decision of the group, so the checks that
// guard decisions (reserved money lent, M1) and the one that forbids cash below zero do not
// refuse them: the money already left, and a refusal would only hide it. The daily check still
// raises the coverage gap (D16.2) so a person sees it.

import { completionType } from './disbursement-postings';
import { parseAccount } from './accounts';
import type { LedgerTransaction } from './types';

export const LATE_SUFFIX = '-late';

/** The in-flight account id of the late send of disbursement `id`. */
export const lateOperationId = (id: string): string => `${id}${LATE_SUFFIX}`;

const COMPLETIONS = new Set<string>([
  completionType('WITHDRAWAL'),
  completionType('LOAN'),
  completionType('SOLIDARITY'),
]);

/**
 * True for the send and the completion that record a late success: `refId` is the disbursement,
 * the in-flight account is `<refId>-late`, and a send also says `metadata.lateSuccessOf` = refId.
 */
export function isLateSuccessEntry(
  tx: Pick<LedgerTransaction, 'type' | 'refId' | 'metadata' | 'postings'>,
): boolean {
  const isSend = tx.type === 'DISBURSEMENT_SENT';
  if (!isSend && !COMPLETIONS.has(tx.type)) return false;
  if (typeof tx.refId !== 'string' || tx.refId === '') return false;
  if (isSend && tx.metadata?.lateSuccessOf !== tx.refId) return false;
  const inFlight = tx.postings
    .map((p) => parseAccount(p.account))
    .filter((a) => a?.kind === 'IN_FLIGHT');
  return inFlight.length === 1 && inFlight[0]!.id === lateOperationId(tx.refId);
}
