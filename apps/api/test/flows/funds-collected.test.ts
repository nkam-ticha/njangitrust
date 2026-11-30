// D46: the general fund counts only money that was paid and is in the cash. A fine assessed on a
// member who has not paid is shown apart as owed, and becomes fund money only once it is paid.
import { describe, expect, it } from 'vitest';
import { getPrisma } from '../../src/lib/prisma';
import { assessRoundFines } from '../../src/modules/fines';
import { api } from '../helpers/client';
import { expectSoundLedger, payRoundOne, realGroup } from '../helpers/money-flows';

type Funds = {
  cash: number;
  generalFund: number;
  generalFundOwed: number;
  solidarityFund: number;
  payables: number;
  pots: number;
  inFlight: number;
  availableForLoans: number;
};

describe('the general fund counts only money paid (D46)', () => {
  it('shows an unpaid fine as owed, not as fund money, and counts it once paid', async () => {
    const { groupId, admin, members, rounds } = await realGroup();
    const late = members[2]!;
    for (const payer of [admin, members[0]!, members[1]!]) await payRoundOne(groupId, payer);
    const round = rounds[0]!;
    expect(await assessRoundFines(round.id, new Date(round.dueAt.getTime() + 60_000))).toBe(1);
    const fine = await getPrisma().obligation.findFirstOrThrow({
      where: { groupId, membershipId: late.membershipId, kind: 'FINE', status: 'DUE' },
    });

    const funds = async (): Promise<Funds> => {
      const res = await api(admin).get(`/v1/groups/${groupId}/funds`);
      expect(res.status).toBe(200);
      return res.body.funds as Funds;
    };
    const before = await funds();
    expect(before.generalFund).toBe(0);
    expect(before.generalFundOwed).toBe(fine.amount);
    expect(before.availableForLoans).toBe(0);
    // Money not paid is never used: no loan can come out of the unpaid fine.
    const quote = await api(admin).post(`/v1/groups/${groupId}/loans/quote`, {
      amount: 500,
      months: 1,
    });
    expect(quote.status).toBe(200);
    expect(quote.body.quote.ok).toBe(false);
    // Nothing per member in the answer (allowlist).
    expect(Object.keys(before).sort()).toEqual(
      [
        'availableForLoans',
        'cash',
        'generalFund',
        'generalFundOwed',
        'inFlight',
        'payables',
        'pots',
        'receivables',
        'solidarityFund',
      ].sort(),
    );

    await payRoundOne(groupId, late);
    expect(
      (await getPrisma().obligation.findUniqueOrThrow({ where: { id: fine.id } })).status,
    ).toBe('PAID');
    const after = await funds();
    expect(after.generalFundOwed).toBe(0);
    // The fine is in the fund now, less the collection fee the fund bears on a debt (R4.2).
    expect(after.generalFund).toBeGreaterThan(0);
    expect(after.generalFund).toBeLessThanOrEqual(fine.amount);
    // Fund money is exactly what the cash holds beyond money reserved for others.
    expect(after.generalFund).toBe(
      after.cash - after.payables - after.pots - after.solidarityFund - after.inFlight,
    );
    expect(after.availableForLoans).toBe(after.generalFund);
    await expectSoundLedger(groupId);
  });
});
