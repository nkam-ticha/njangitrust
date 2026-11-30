// A late success the books refuse is never lost silently (M1, L2): the row stays as it was, a
// person is pointed to it by one audit line with the problem codes, once. `checkLedger` is wrapped
// so a test can make the books refuse one booking; everything else is the real code.
import { checkLedger as realCheckLedger } from '@njangi/rules';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { advanceTestClock, resetTestClock } from '../../src/lib/clock';
import { getPrisma } from '../../src/lib/prisma';
import { openPayout } from '../../src/modules/payouts';
import { pollDisbursement } from '../../src/modules/payouts/withdrawals.service';
import {
  type PaymentProvider,
  resetPaymentProviderForTests,
  setPaymentProviderForTests,
} from '../../src/modules/providers';
import { api } from '../helpers/client';
import { relogin } from '../helpers/cycle-flows';
import { confirm } from '../helpers/factories';
import { expectSoundLedger, payRoundOne, realGroup } from '../helpers/money-flows';

vi.mock('@njangi/rules', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, checkLedger: vi.fn(real.checkLedger as typeof realCheckLedger) };
});

const checkLedger = vi.mocked(realCheckLedger);

afterEach(() => {
  resetTestClock();
  resetPaymentProviderForTests();
  checkLedger.mockClear();
});

describe('a late success the books refuse', () => {
  it('leaves the row FAILED, points a person to it once, with the codes, and books it when asked again', async () => {
    const group = await realGroup();
    for (const member of group.everyone) await payRoundOne(group.groupId, member);
    const round = group.rounds[0]!;
    advanceTestClock(round.payoutAt.getTime() - Date.now() + 60_000);
    expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
    const beneficiary = await relogin(
      group.everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!,
    );
    let status: 'PENDING' | 'FAILED' | 'SUCCESSFUL' = 'PENDING';
    setPaymentProviderForTests({
      disburse: ({ externalRef }: { externalRef: string }) =>
        Promise.resolve({ providerRef: `LATE-${externalRef}`, status: 'PENDING' as const }),
      getDisbursementStatus: () => Promise.resolve({ status, fee: 0 }),
      getBalance: () => Promise.resolve({ total: 0 }),
    } as unknown as PaymentProvider);

    const card = await api(beneficiary).post(`/v1/groups/${group.groupId}/withdrawals`, {
      amount: 2_000,
    });
    const done = await confirm(beneficiary, card.body.action.id);
    const id = String(done.body.action.result.ref);
    status = 'FAILED';
    await pollDisbursement(id);

    status = 'SUCCESSFUL';
    const refuse = () =>
      checkLedger.mockReturnValueOnce([
        { seq: 9, code: 'NEGATIVE_BALANCE', detail: 'account is below zero' },
      ]);
    refuse();
    await pollDisbursement(id);
    refuse();
    await pollDisbursement(id);
    expect((await getPrisma().disbursement.findUniqueOrThrow({ where: { id } })).status).toBe(
      'FAILED',
    );
    const lines = await getPrisma().auditLog.findMany({
      where: { action: 'payout.disbursement.late_success_manual', target: `Disbursement:${id}` },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.details).toMatchObject({
      reason: 'BOOKS_REFUSE_IT',
      codes: ['NEGATIVE_BALANCE'],
    });

    // The books accept it later: it is booked, and nothing was lost meanwhile.
    await pollDisbursement(id);
    expect((await getPrisma().disbursement.findUniqueOrThrow({ where: { id } })).status).toBe(
      'SUCCESSFUL',
    );
    await expectSoundLedger(group.groupId);
  });

  it('writes one line when two attempts are refused at the same time (LOW-5)', async () => {
    const group = await realGroup();
    for (const member of group.everyone) await payRoundOne(group.groupId, member);
    const round = group.rounds[0]!;
    advanceTestClock(round.payoutAt.getTime() - Date.now() + 60_000);
    expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
    const beneficiary = await relogin(
      group.everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!,
    );
    let status: 'PENDING' | 'FAILED' | 'SUCCESSFUL' = 'PENDING';
    setPaymentProviderForTests({
      disburse: ({ externalRef }: { externalRef: string }) =>
        Promise.resolve({ providerRef: `LATE-${externalRef}`, status: 'PENDING' as const }),
      getDisbursementStatus: () => Promise.resolve({ status, fee: 0 }),
      getBalance: () => Promise.resolve({ total: 0 }),
    } as unknown as PaymentProvider);
    const card = await api(beneficiary).post(`/v1/groups/${group.groupId}/withdrawals`, {
      amount: 2_000,
    });
    const id = String((await confirm(beneficiary, card.body.action.id)).body.action.result.ref);
    status = 'FAILED';
    await pollDisbursement(id);
    status = 'SUCCESSFUL';
    for (let i = 0; i < 3; i += 1)
      checkLedger.mockReturnValueOnce([{ seq: 9, code: 'NEGATIVE_BALANCE', detail: 'below zero' }]);
    await Promise.all([pollDisbursement(id), pollDisbursement(id), pollDisbursement(id)]);
    expect(
      await getPrisma().auditLog.count({
        where: { action: 'payout.disbursement.late_success_manual', target: `Disbursement:${id}` },
      }),
    ).toBe(1);
  });
});
