// What a member who LEFT or was REMOVED may still pay (R12.3: "They remain as debts, reminders
// continue, and any payment goes to those beneficiaries"; R12.4: nothing else is theirs any more).
import type { Refusal } from '../result';
import type { ObligationKind, ObligationStatus } from './obligations';

/** Everything a former member can still owe and so pay (R12.3, R6, R7.8, D15 to D18). */
export const ENDED_MEMBER_PAYABLE_KINDS: readonly ObligationKind[] = [
  'CONTRIBUTION',
  'SOLIDARITY',
  'FINE',
  'LOAN_INSTALLMENT',
  'BID',
  'SHORTFALL_SHARE',
  'CORRECTION',
];

/**
 * R12.3, R12.4: a former member may pay an obligation only if it is theirs, in this group, still
 * due, and of a kind a member can owe. The first refusal is returned; a payment of several
 * obligations passes each one through.
 */
export function endedMemberMayPay(input: {
  membershipId: string;
  groupId: string;
  obligation: {
    id: string;
    membershipId: string;
    groupId: string;
    kind: ObligationKind;
    status: ObligationStatus;
  };
}):
  | { ok: true }
  | Refusal<'NOT_YOUR_OBLIGATION' | 'OTHER_GROUP' | 'KIND_NOT_PAYABLE', { obligationId: string }>
  | Refusal<'OBLIGATION_NOT_DUE', { obligationId: string; status: ObligationStatus }> {
  const o = input.obligation;
  if (o.membershipId !== input.membershipId)
    return { ok: false, code: 'NOT_YOUR_OBLIGATION', obligationId: o.id };
  if (o.groupId !== input.groupId) return { ok: false, code: 'OTHER_GROUP', obligationId: o.id };
  if (!ENDED_MEMBER_PAYABLE_KINDS.includes(o.kind))
    return { ok: false, code: 'KIND_NOT_PAYABLE', obligationId: o.id };
  if (o.status !== 'DUE')
    return { ok: false, code: 'OBLIGATION_NOT_DUE', obligationId: o.id, status: o.status };
  return { ok: true };
}
