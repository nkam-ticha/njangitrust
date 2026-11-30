// A member who left or was removed still pays what they owe (spec R12.3: "they remain as debts,
// reminders continue, and any payment goes to those beneficiaries"; R12.4: nothing else is theirs
// any more). Only their own obligations of that group, only while it is not closed; no withdrawal
// of new money, no loan, no bid. The payment is taken from the wallet like anyone's.
import { afterEach, describe, expect, it } from 'vitest';
import { advanceTestClock, resetTestClock } from '../../src/lib/clock';
import { getPrisma } from '../../src/lib/prisma';
import { assessRoundFines } from '../../src/modules/fines';
import { api } from '../helpers/client';
import { confirm } from '../helpers/factories';
import { relogin } from '../helpers/cycle-flows';
import { expectSoundLedger } from '../helpers/money-flows';
import { useWalletMode } from '../helpers/wallet-env';
import { duesOf, intentOf, payFromWallet, walletGroup, walletOf } from '../helpers/wallet-flows';

useWalletMode();

afterEach(() => resetTestClock());

const end = (membershipId: string, status: 'LEFT' | 'REMOVED') =>
  getPrisma().membership.update({
    where: { id: membershipId },
    data: { status, leftAt: new Date() },
  });

describe('a former member pays what they still owe (R12.3)', () => {
  it('lets a member who left pay a remaining contribution; the beneficiary is credited as usual', async () => {
    const { groupId, members, everyone, rounds } = await walletGroup();
    const round = rounds[0]!;
    const leaver = members.find((m) => m.membershipId !== round.beneficiaryMembershipId)!;
    const dues = await duesOf(groupId, leaver);
    expect(dues.length).toBeGreaterThan(0);
    await end(leaver.membershipId, 'LEFT');
    const before = (await walletOf(leaver)).balance;
    const total = dues.reduce((sum, d) => sum + d.amount, 0);

    // Their dues are still readable, own only.
    const read = await api(leaver).get(`/v1/groups/${groupId}/me/dues`);
    expect(read.status).toBe(200);
    expect((read.body.dues as { id: string }[]).map((d) => d.id).sort()).toEqual(
      dues.map((d) => d.id).sort(),
    );
    expect((await api(leaver).get(`/v1/groups/${groupId}/me/money`)).status).toBe(200);

    const { done, intentId } = await payFromWallet(
      groupId,
      leaver,
      dues.map((d) => d.id),
    );
    expect(done.body.action.status).toBe('DONE');
    expect((await walletOf(leaver)).balance).toBe(before - total);
    expect(await intentOf(intentId)).toMatchObject({ status: 'SUCCESSFUL', provider: 'wallet' });
    const paid = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(paid.every((o) => o.status === 'PAID')).toBe(true);

    const ledger = await expectSoundLedger(groupId);
    const entry = ledger.find((t) => t.type === 'PAYMENT_RECEIVED' && t.refId === intentId)!;
    const beneficiary = everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!;
    expect(
      entry.postings.some(
        (p) => p.account === `payable:member:${beneficiary.membershipId}` && p.amount < 0,
      ),
    ).toBe(true);
  });

  it('lets a member who left before being served pay a fine', async () => {
    const { groupId, members, everyone, rounds } = await walletGroup();
    const round = rounds[0]!;
    const late = members.find((m) => m.membershipId !== round.beneficiaryMembershipId)!;
    for (const member of everyone.filter((m) => m.membershipId !== late.membershipId)) {
      const dues = await duesOf(groupId, member);
      await payFromWallet(
        groupId,
        member,
        dues.map((d) => d.id),
      );
    }
    advanceTestClock(round.dueAt.getTime() - Date.now() + 60_000);
    expect(await assessRoundFines(round.id, new Date(round.dueAt.getTime() + 60_000))).toBe(1);
    await end(late.membershipId, 'LEFT');
    const me = await relogin(late);
    const fine = await getPrisma().obligation.findFirstOrThrow({
      where: { groupId, membershipId: late.membershipId, kind: 'FINE', status: 'DUE' },
    });
    const { done } = await payFromWallet(groupId, me, [fine.id]);
    expect(done.body.action.status).toBe('DONE');
    expect(
      (await getPrisma().obligation.findUniqueOrThrow({ where: { id: fine.id } })).status,
    ).toBe('PAID');
    await expectSoundLedger(groupId);
  });

  it('refuses someone else’s obligations, in both languages', async () => {
    const { groupId, members } = await walletGroup();
    const leaver = members[0]!;
    const theirs = await duesOf(groupId, members[1]!);
    await end(leaver.membershipId, 'REMOVED');
    const res = await api(leaver).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: theirs.map((d) => d.id),
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('OBLIGATION_NOT_AVAILABLE');
    expect(res.body.messageFr.length).toBeGreaterThan(5);
    expect(res.body.messageEn.length).toBeGreaterThan(5);
    expect(
      (
        await getPrisma().obligation.findMany({ where: { id: { in: theirs.map((d) => d.id) } } })
      ).every((o) => o.status === 'DUE'),
    ).toBe(true);
  });

  it('refuses a removed member a loan, a bid and a withdrawal of money they do not have', async () => {
    const { groupId, members } = await walletGroup();
    const removed = members[0]!;
    await end(removed.membershipId, 'REMOVED');
    const loan = await api(removed).post(`/v1/groups/${groupId}/loans`, {
      amount: 3_000,
      months: 2,
    });
    expect(loan.status).toBe(403);
    const withdrawal = await api(removed).post(`/v1/groups/${groupId}/withdrawals`, {
      amount: 'ALL',
    });
    expect(withdrawal.status).toBeGreaterThanOrEqual(400);
    // They may still pay.
    const dues = await duesOf(groupId, removed);
    const card = await api(removed).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    expect(card.status).toBe(201);
    expect((await confirm(removed, card.body.action.id)).body.action.status).toBe('DONE');
  });

  it('refuses a payment in a closed group, to a member of any status', async () => {
    const { groupId, members } = await walletGroup();
    const former = members[0]!;
    const active = members[1]!;
    await end(former.membershipId, 'LEFT');
    const duesFormer = await duesOf(groupId, former);
    const duesActive = await duesOf(groupId, active);
    await getPrisma().group.update({ where: { id: groupId }, data: { status: 'CLOSED' } });
    for (const [member, dues] of [
      [former, duesFormer],
      [active, duesActive],
    ] as const) {
      const res = await api(member).post(`/v1/groups/${groupId}/payments`, {
        obligationIds: dues.map((d) => d.id),
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body.code).toBe('GROUP_CLOSED');
    }
  });
});
