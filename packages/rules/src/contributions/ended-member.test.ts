import { describe, expect, it } from 'vitest';
import { ENDED_MEMBER_PAYABLE_KINDS, endedMemberMayPay } from './ended-member';
import type { ObligationKind } from './obligations';

const mine = (over: Partial<Parameters<typeof endedMemberMayPay>[0]['obligation']> = {}) => ({
  id: 'o1',
  membershipId: 'M6',
  groupId: 'G',
  kind: 'CONTRIBUTION' as ObligationKind,
  status: 'DUE' as const,
  ...over,
});
const ask = (obligation = mine()) =>
  endedMemberMayPay({ membershipId: 'M6', groupId: 'G', obligation });

describe('what a former member may pay (R12.3, R12.4)', () => {
  it('lets them pay their own due obligations of every kind a member can owe', () => {
    for (const kind of ENDED_MEMBER_PAYABLE_KINDS)
      expect(ask(mine({ kind })), kind).toEqual({ ok: true });
    expect([...ENDED_MEMBER_PAYABLE_KINDS].sort()).toEqual(
      [
        'BID',
        'CONTRIBUTION',
        'CORRECTION',
        'FINE',
        'LOAN_INSTALLMENT',
        'SHORTFALL_SHARE',
        'SOLIDARITY',
      ].sort(),
    );
  });

  it('refuses another member’s obligation, another group’s, and one no longer due', () => {
    expect(ask(mine({ membershipId: 'M7' }))).toEqual({
      ok: false,
      code: 'NOT_YOUR_OBLIGATION',
      obligationId: 'o1',
    });
    expect(ask(mine({ groupId: 'H' }))).toEqual({
      ok: false,
      code: 'OTHER_GROUP',
      obligationId: 'o1',
    });
    for (const status of ['PAID', 'SETTLED', 'CANCELLED'] as const)
      expect(ask(mine({ status }))).toEqual({
        ok: false,
        code: 'OBLIGATION_NOT_DUE',
        obligationId: 'o1',
        status,
      });
  });

  it('refuses a kind a member cannot owe', () => {
    expect(ask(mine({ kind: 'UNKNOWN' as ObligationKind }))).toMatchObject({
      ok: false,
      code: 'KIND_NOT_PAYABLE',
    });
  });
});
