// Second round of the funding and debts audit, each proved on the real services and ledger:
//   1. the payout breakdown deducts a debt settled with no round tag (a returned withdrawal);
//   2. the fine scan skips rounds that cannot yield a fine, pages past the rest, and leaves closed
//      cycles and long-settled late payments alone;
//   3. a collection of a closed group is not recovered (rule 8, D28).
import { fineAssessedPostings } from '@njangi/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceTestClock, resetTestClock, setTestClock } from '../../src/lib/clock';
import { settleBackground } from '../../src/jobs/dispatch';
import { getPrisma } from '../../src/lib/prisma';
import { assessDueRoundFines, dueFineRoundIds } from '../../src/modules/fines';
import { appendLedgerEntry } from '../../src/modules/ledger';
import { recoverUnsentPayments } from '../../src/modules/payments/payments.service';
import { openPayout } from '../../src/modules/payouts';
import { pollDisbursement } from '../../src/modules/payouts/withdrawals.service';
import { MOCK_CONFIRMATION_MS } from '../../src/modules/providers/mock-provider';
import { api } from '../helpers/client';
import { confirm } from '../helpers/factories';
import type { Member } from '../helpers/governance';
import { expectSoundLedger, ledgerOf, payRoundOne, realGroup } from '../helpers/money-flows';

afterEach(() => resetTestClock());

type World = Awaited<ReturnType<typeof realGroup>>;
const DAY = 86_400_000;

async function loginAgain(member: Member): Promise<Member> {
  const res = await api(null, { ownPhones: [member.phone, member.paymentNumber] }).post(
    '/v1/auth/login',
    { phone: member.phone, pin: member.pin },
  );
  expect(res.status).toBe(200);
  return { ...member, accessToken: res.body.session.accessToken as string };
}

describe('the breakdown deducts a debt settled after a returned withdrawal (R5.3, CAI-03)', () => {
  it('shows the fine that auto-settlement took when the failed withdrawal came back', async () => {
    const world = await realGroup();
    const round = world.rounds[0]!;
    const beneficiary = world.everyone.find(
      (m) => m.membershipId === round.beneficiaryMembershipId,
    )!;
    for (const member of world.everyone) await payRoundOne(world.groupId, member);
    const payoutNow = new Date(round.payoutAt.getTime() + 60_000);
    setTestClock(payoutNow);
    expect(await openPayout(round.id, payoutNow)).toBe(true);
    const me = await loginAgain(beneficiary);
    // The mock operator refuses numbers ending in 000: the withdrawal will fail and come back.
    const active = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: me.id, activeTo: null },
    });
    await getPrisma().paymentNumber.update({
      where: { id: active.id },
      data: { number: `${active.number.slice(0, -3)}000` },
    });
    const card = await api(me).post(`/v1/groups/${world.groupId}/withdrawals`, { amount: 'ALL' });
    expect(card.status).toBe(201);
    const sent = await confirm(me, card.body.action.id);
    const disbursementId = String(sent.body.action.result.ref);
    const before = await api(me).get(`/v1/groups/${world.groupId}/rounds/1/payout-breakdown`);
    const credited = before.body.breakdown.credited as number;

    // While it is on its way a fine falls due (the debt and its ledger entry).
    const dueAt = new Date(payoutNow.getTime() + 1_000);
    await getPrisma().$transaction(async (tx) => {
      const debt = await tx.obligation.create({
        data: {
          groupId: world.groupId,
          membershipId: me.membershipId,
          kind: 'FINE',
          amount: 1_000,
          dueAt,
        },
      });
      await appendLedgerEntry(tx, world.groupId, {
        type: 'FINE_ASSESSED',
        occurredAt: dueAt.toISOString(),
        roundId: null,
        membershipId: me.membershipId,
        refType: 'Obligation',
        refId: debt.id,
        descriptionFr: 'Amende',
        descriptionEn: 'Fine',
        metadata: { obligationId: debt.id, reason: 'ROUND_LATE' },
        postings: fineAssessedPostings({ membershipId: me.membershipId, amount: 1_000 }),
      });
    });
    advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
    await pollDisbursement(disbursementId);
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: disbursementId } })).status,
    ).toBe('FAILED');
    // The returned money paid the fine: a settlement that carries no round.
    const settlement = (await ledgerOf(world.groupId)).find(
      (entry) => entry.type === 'AUTO_SETTLEMENT' && entry.membershipId === me.membershipId,
    );
    expect(settlement?.roundId).toBeNull();

    const after = await api(me).get(`/v1/groups/${world.groupId}/rounds/1/payout-breakdown`);
    expect(after.body.breakdown.deductionsTotal).toBe(1_000);
    expect(after.body.breakdown.withdrawn).toBe(0);
    expect(after.body.breakdown.remaining).toBe(credited - 1_000);
    const money = await api(me).get(`/v1/groups/${world.groupId}/me/money`);
    expect(after.body.breakdown.nextWithdrawal?.maxAmount ?? 0).toBe(money.body.money.available);
    await expectSoundLedger(world.groupId);
  });
});

describe('the fine scan skips what cannot yield a fine and leaves old rounds alone (R6.1)', () => {
  /** Moves the group's first round, and what is owed on it, to `at`. */
  async function dueAt(world: World, at: Date) {
    const round = world.rounds[0]!;
    await getPrisma().round.update({
      where: { id: round.id },
      data: { dueAt: at, payoutAt: new Date(at.getTime() + DAY) },
    });
    await getPrisma().obligation.updateMany({ where: { roundId: round.id }, data: { dueAt: at } });
    return round;
  }
  const scan = async (now: Date) =>
    (await dueFineRoundIds(getPrisma(), now, { limit: 5_000 })).map((row) => row.id);

  it('skips a round whose late members all have a payment in progress, even an expired one', async () => {
    const world = await realGroup();
    const at = new Date(Date.UTC(2019, 5, 1, 12));
    const round = await dueAt(world, at);
    const now = new Date(at.getTime() + 60_000);
    expect(await scan(now)).toContain(round.id);
    const ids = (
      await getPrisma().obligation.findMany({
        where: { roundId: round.id, kind: { in: ['CONTRIBUTION', 'SOLIDARITY'] } },
        select: { id: true },
      })
    ).map((o) => o.id);
    const number = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: world.admin.id, activeTo: null },
    });
    // Asked before dueAt and never answered: the members are protected (R3.5), no fine will come.
    const intent = await getPrisma().paymentIntent.create({
      data: {
        groupId: world.groupId,
        membershipId: world.admin.membershipId,
        obligationIds: ids,
        parts: [],
        amount: 1,
        phoneSnapshot: number.number,
        provider: 'mock',
        status: 'EXPIRED',
        createdAt: new Date(at.getTime() - 3_600_000),
      },
    });
    expect(await scan(now)).not.toContain(round.id);
    // Once it fails the round is looked at again.
    await getPrisma().paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'FAILED' },
    });
    expect(await scan(now)).toContain(round.id);
  });

  it('leaves the rounds of a closed cycle alone', async () => {
    const world = await realGroup();
    const at = new Date(Date.UTC(2019, 7, 1, 12));
    const round = await dueAt(world, at);
    const now = new Date(at.getTime() + 60_000);
    expect(await scan(now)).toContain(round.id);
    await getPrisma().cycle.update({ where: { id: round.cycleId }, data: { closedAt: at } });
    expect(await scan(now)).not.toContain(round.id);
  });

  it('fines a payment made late only while it is recent (7 days), never retroactively', async () => {
    const world = await realGroup();
    const at = new Date(Date.UTC(2019, 9, 1, 12));
    const round = await dueAt(world, at);
    await getPrisma().obligation.updateMany({
      where: { roundId: round.id },
      data: { status: 'PAID', onTime: false, paidAt: new Date(at.getTime() + 60_000) },
    });
    expect(await scan(new Date(at.getTime() + 2 * DAY))).toContain(round.id);
    expect(await scan(new Date(at.getTime() + 10 * DAY))).not.toContain(round.id);
  });

  it('pages through the candidates, so a small page still reaches every round', async () => {
    const [one, two] = [await realGroup(), await realGroup()];
    const first = await dueAt(one, new Date(Date.UTC(2018, 0, 1, 12)));
    const second = await dueAt(two, new Date(Date.UTC(2018, 0, 2, 12)));
    const now = new Date(Date.UTC(2018, 0, 3));
    expect(await assessDueRoundFines(now, { pageSize: 1 })).toBeGreaterThanOrEqual(8);
    for (const round of [first, second])
      expect(
        await getPrisma().obligation.count({ where: { roundId: round.id, kind: 'FINE' } }),
      ).toBe(4);
  });
});

describe('recovering collections leaves a closed group alone (rule 8, D28)', () => {
  it('does not ask the operator for a collection of a closed group', async () => {
    const world = await realGroup();
    const payer = world.members[0]!;
    const obligation = await getPrisma().obligation.findFirstOrThrow({
      where: { groupId: world.groupId, membershipId: payer.membershipId, kind: 'CONTRIBUTION' },
    });
    const number = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: payer.id, activeTo: null },
    });
    const intent = await getPrisma().paymentIntent.create({
      data: {
        groupId: world.groupId,
        membershipId: payer.membershipId,
        obligationIds: [obligation.id],
        parts: [{ ref: obligation.id, amount: obligation.amount }],
        amount: obligation.amount,
        phoneSnapshot: number.number,
        provider: 'mock',
        status: 'CREATED',
        createdAt: new Date(Date.now() - 10 * 60_000),
      },
    });
    await getPrisma().group.update({ where: { id: world.groupId }, data: { status: 'CLOSED' } });
    expect(await recoverUnsentPayments(new Date(), { groupId: world.groupId })).toBe(0);
    expect(
      await getPrisma().paymentIntent.findUniqueOrThrow({ where: { id: intent.id } }),
    ).toMatchObject({
      status: 'CREATED',
      providerRef: null,
    });
  });
});
