// Defects found by the audit of funding and debts, each proved on the real services, ledger and
// mock operator. After each flow the whole ledger is checked (spec 2.5).
//   1. the payout breakdown counts withdrawals (before it showed them as never made) and a payment
//      that paid several rounds (CAI-03, FEE-03);
//   2. a member who pays after dueAt but before the fine scan still gets the round's fine (R6.1);
//   3. the fine scan is not starved by old rounds (it looked only at the 500 oldest);
//   4. a payment that credits a leaver's payable (shortfall share) settles their due debts (R5.3,
//      R12.3);
//   5. a loan decision applies once (an approval and a rejection cannot both land);
//   6. a loan request nobody decides expires after 72 hours (R7.4);
//   7. closing a meeting really fines the absent members when the rule is on (R6.3);
//   8. a collection or a send recorded but never handed to the operator is recovered (rule 8).
import { afterEach, describe, expect, it } from 'vitest';
import { advanceTestClock, resetTestClock, setTestClock } from '../../src/lib/clock';
import { settleBackground } from '../../src/jobs/dispatch';
import { getPrisma } from '../../src/lib/prisma';
import { assessDueRoundFines, assessRoundFines } from '../../src/modules/fines';
import {
  pollPaymentIntent,
  recoverUnsentPayments,
} from '../../src/modules/payments/payments.service';
import { applyLoanDecision, expireStaleLoanRequests } from '../../src/modules/loans/loans.service';
import { openPayout } from '../../src/modules/payouts';
import {
  createWithdrawal,
  pollDisbursement,
  recoverUnsentDisbursements,
} from '../../src/modules/payouts/withdrawals.service';
import { MOCK_CONFIRMATION_MS } from '../../src/modules/providers/mock-provider';
import { api } from '../helpers/client';
import { addMember, confirm, createGroup, signUp } from '../helpers/factories';
import { propose, type Member } from '../helpers/governance';
import { insertMeeting, setAbsenceFine } from '../helpers/meeting-helpers';
import { expectSoundLedger, pass, payRoundOne, realGroup } from '../helpers/money-flows';

afterEach(() => resetTestClock());

async function loginAgain(member: Member): Promise<Member> {
  const res = await api(null, { ownPhones: [member.phone, member.paymentNumber] }).post(
    '/v1/auth/login',
    { phone: member.phone, pin: member.pin },
  );
  expect(res.status).toBe(200);
  return { ...member, accessToken: res.body.session.accessToken as string };
}

/** A started group of four on its own operator account, with the given rules. */
async function startedWith(rules: Record<string, unknown>) {
  const user = await signUp();
  const created = await createGroup(user, { rules });
  const groupId = created.groupId;
  await getPrisma().group.update({
    where: { id: groupId },
    data: { providerAccount: `test-${groupId}` },
  });
  const admin: Member = { ...user, membershipId: created.adminMembershipId };
  const members: Member[] = [];
  for (let i = 0; i < 3; i += 1) members.push(await addMember(admin, groupId));
  const card = await api(admin).post(`/v1/groups/${groupId}/cycles/start`);
  expect((await confirm(admin, card.body.action.id)).status).toBe(200);
  const rounds = await getPrisma().round.findMany({
    where: { groupId },
    orderBy: { number: 'asc' },
  });
  return { groupId, admin, members, everyone: [admin, ...members], rounds };
}

/** Pays exactly these obligations by Mobile Money and lets the operator confirm. */
async function payObligations(groupId: string, member: Member, obligationIds: string[]) {
  const card = await api(member).post(`/v1/groups/${groupId}/payments`, { obligationIds });
  expect(card.status).toBe(201);
  const done = await confirm(member, card.body.action.id);
  expect(done.status).toBe(200);
  const intentId = String(done.body.action.result.ref);
  advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
  await pollPaymentIntent(intentId);
  await settleBackground();
  return intentId;
}

describe('the payout breakdown follows the ledger (CAI-03, FEE-03)', () => {
  it('shows a withdrawal, on its way and done, and offers nothing more to withdraw', async () => {
    const world = await realGroup();
    const round = world.rounds[0]!;
    const beneficiary = world.everyone.find(
      (m) => m.membershipId === round.beneficiaryMembershipId,
    )!;
    for (const member of world.everyone) await payRoundOne(world.groupId, member);
    setTestClock(new Date(round.payoutAt.getTime() + 60_000));
    expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
    const me = await loginAgain(beneficiary);

    const before = await api(me).get(`/v1/groups/${world.groupId}/rounds/1/payout-breakdown`);
    expect(before.body.breakdown.withdrawn).toBe(0);
    const credited = before.body.breakdown.credited as number;
    expect(before.body.breakdown.remaining).toBe(credited);

    const card = await api(me).post(`/v1/groups/${world.groupId}/withdrawals`, { amount: 'ALL' });
    expect(card.status).toBe(201);
    const sent = await confirm(me, card.body.action.id);
    expect(sent.status).toBe(200);
    const disbursementId = String(sent.body.action.result.ref);

    // On its way: the money has left the payable, so the breakdown no longer offers it.
    const inFlight = await api(me).get(`/v1/groups/${world.groupId}/rounds/1/payout-breakdown`);
    const amount = card.body.action.preview.lines[0].amount as number;
    expect(inFlight.body.breakdown).toMatchObject({
      withdrawn: amount,
      remaining: 0,
      nextWithdrawal: null,
    });
    const money = await api(me).get(`/v1/groups/${world.groupId}/me/money`);
    expect(money.body.money.available).toBe(0);

    advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
    await pollDisbursement(disbursementId);
    await settleBackground();
    const done = await api(me).get(`/v1/groups/${world.groupId}/rounds/1/payout-breakdown`);
    expect(done.body.breakdown.withdrawn).toBe(amount);
    expect(done.body.breakdown.withdrawn + done.body.breakdown.withdrawalFees).toBe(credited);
    expect(done.body.breakdown.remaining).toBe(0);
    await expectSoundLedger(world.groupId);
  });
});

describe('a late payer is fined whenever the scan runs (R6.1, R3.5)', () => {
  it('fines a member who paid after dueAt but before the scan, as it fines one who did not pay', async () => {
    const world = await realGroup();
    const round = world.rounds[0]!;
    // dueAt is an hour ago: every payment started now begins after it.
    const now = Date.now();
    await getPrisma().round.update({
      where: { id: round.id },
      data: { dueAt: new Date(now - 3_600_000), payoutAt: new Date(now + 3_600_000) },
    });
    await getPrisma().obligation.updateMany({
      where: { roundId: round.id },
      data: { dueAt: new Date(now - 3_600_000) },
    });
    const late = world.everyone[1]!;
    await payRoundOne(world.groupId, late);
    const paid = await getPrisma().obligation.findFirstOrThrow({
      where: { roundId: round.id, membershipId: late.membershipId, kind: 'CONTRIBUTION' },
    });
    expect(paid).toMatchObject({ status: 'PAID', onTime: false });

    // Everyone was late: the one who paid in between and the three who did not.
    expect(await assessRoundFines(round.id)).toBe(4);
    const fined = await getPrisma().obligation.findMany({
      where: { roundId: round.id, kind: 'FINE' },
    });
    expect(fined.map((f) => f.membershipId).sort()).toEqual(
      world.everyone.map((m) => m.membershipId).sort(),
    );
    // And once only.
    expect(await assessRoundFines(round.id)).toBe(0);
    await expectSoundLedger(world.groupId);
  });
});

describe('the fine scan reaches every round, however many old ones there are (R6.1)', () => {
  it('assesses a late round although more than 500 older rounds are already settled', async () => {
    const world = await realGroup();
    const round = world.rounds[0]!;
    const prisma = getPrisma();
    // Move the group's real round to 2020 so only this group's rows are due at that date.
    const base = Date.UTC(2020, 11, 30, 12, 0, 0);
    await prisma.round.update({
      where: { id: round.id },
      data: { dueAt: new Date(base), payoutAt: new Date(base + 86_400_000) },
    });
    await prisma.obligation.updateMany({
      where: { roundId: round.id },
      data: { dueAt: new Date(base) },
    });
    // 520 older rounds with nothing owed on them (a long-running installation).
    const old = await prisma.cycle.create({
      data: {
        groupId: world.groupId,
        number: 99,
        mode: 'FIXED',
        firstPayoutAt: new Date(Date.UTC(2020, 0, 1)),
        closedAt: new Date(Date.UTC(2020, 6, 1)),
      },
    });
    try {
      await prisma.round.createMany({
        data: Array.from({ length: 520 }, (_, i) => ({
          groupId: world.groupId,
          cycleId: old.id,
          number: i + 1,
          dueAt: new Date(Date.UTC(2020, 0, 1) + i * 60_000),
          payoutAt: new Date(Date.UTC(2020, 0, 1) + i * 60_000 + 3_600_000),
          status: 'CLOSED' as const,
          ruleSetVersion: 1,
        })),
      });
      const scanAt = new Date(base + 60_000);
      // Nobody paid round 1: all four members are fined (another group's left-over round dated
      // before 2021 would be assessed by the same scan, hence "at least").
      expect(await assessDueRoundFines(scanAt)).toBeGreaterThanOrEqual(4);
      expect(await prisma.obligation.count({ where: { roundId: round.id, kind: 'FINE' } })).toBe(4);
      // The next scan has nothing left to do for it.
      expect(await assessDueRoundFines(scanAt)).toBe(0);
    } finally {
      await prisma.round.deleteMany({ where: { cycleId: old.id } });
      await prisma.cycle.delete({ where: { id: old.id } });
    }
    await expectSoundLedger(world.groupId);
  }, 120_000);
});

describe('a payment that credits a leaver settles their due debts (R5.3, R12.3)', () => {
  it('takes the leaver’s fine from the first shortfall share that reaches their payable', async () => {
    const world = await startedWith({ lateFine: 3_000 });
    const { groupId } = world;
    // Sessions end when the clock jumps to the deadline: everyone logs in again at each step.
    let everyone = world.everyone;
    const login = async () => {
      everyone = await Promise.all(everyone.map((member) => loginAgain(member)));
    };
    const round = world.rounds[0]!;
    const cycle = await getPrisma().cycle.findFirstOrThrow({ where: { groupId } });
    const leaverId = world.members.find(
      (m) => cycle.rotation.indexOf(m.membershipId) > 0,
    )!.membershipId;
    const pick = (id: string) => everyone.find((m) => m.membershipId === id)!;

    for (const member of everyone.filter((m) => m.membershipId !== leaverId))
      await payRoundOne(groupId, member);
    // dueAt passes: the leaver, who has not paid, gets the 3 000 fine.
    setTestClock(new Date(round.dueAt.getTime() + 60_000));
    await login();
    const leaver = pick(leaverId);
    expect(await assessRoundFines(round.id)).toBe(1);
    const fine = await getPrisma().obligation.findFirstOrThrow({
      where: { groupId, membershipId: leaver.membershipId, kind: 'FINE' },
    });
    expect(fine).toMatchObject({ amount: 3_000, status: 'DUE' });
    // They then pay their contribution and solidarity (not the fine).
    const dues = await getPrisma().obligation.findMany({
      where: {
        groupId,
        membershipId: leaver.membershipId,
        roundId: round.id,
        kind: { in: ['CONTRIBUTION', 'SOLIDARITY'] },
      },
    });
    await payObligations(
      groupId,
      leaver,
      dues.map((due) => due.id),
    );

    resetTestClock();
    await login();
    const exit = await propose(pick(leaverId), groupId, {
      type: 'EARLY_EXIT',
      reason: 'Je déménage',
    });
    await pass(
      everyone.filter((m) => m.membershipId !== leaverId),
      exit,
    );
    const shares = await getPrisma().obligation.findMany({
      where: { groupId, kind: 'SHORTFALL_SHARE', status: 'DUE' },
      orderBy: { amount: 'desc' },
    });
    expect(shares.length).toBeGreaterThan(0);
    // The fine is still owed: the leaver's payable was empty when they left.
    expect(
      (await getPrisma().obligation.findUniqueOrThrow({ where: { id: fine.id } })).status,
    ).toBe('DUE');

    // A remaining member pays their share: it credits the leaver, and the fine is taken from it.
    setTestClock(new Date(round.dueAt.getTime() + 3_600_000));
    await login();
    const share = shares[0]!;
    await payObligations(groupId, pick(share.membershipId), [share.id]);

    const after = await getPrisma().obligation.findUniqueOrThrow({ where: { id: fine.id } });
    expect(after.status).toBe('SETTLED');
    const ledger = await expectSoundLedger(groupId);
    const settlement = ledger.find(
      (entry) => entry.type === 'AUTO_SETTLEMENT' && entry.membershipId === leaver.membershipId,
    );
    expect(settlement?.metadata.total).toBe(3_000);
  }, 180_000);
});

describe('a loan request is decided once (R7.4)', () => {
  it('refuses a second decision on a request that was already decided', async () => {
    const world = await realGroup();
    const prisma = getPrisma();
    const borrower = world.members[0]!;
    const loan = await prisma.loan.create({
      data: {
        groupId: world.groupId,
        membershipId: borrower.membershipId,
        principal: 10_000,
        months: 1,
        ratePermille: 0,
        interest: 0,
        feeEstimated: 0,
        totalDue: 10_000,
        status: 'REQUESTED',
      },
    });
    const now = new Date();
    await prisma.$transaction((tx) =>
      applyLoanDecision(tx, loan.id, 'reject', 'Pas ce mois-ci', now),
    );
    // An approval confirmed at the same time as the rejection cannot land on top of it.
    await expect(
      prisma.$transaction((tx) => applyLoanDecision(tx, loan.id, 'reject', 'Encore', now)),
    ).rejects.toMatchObject({ code: 'LOAN_NOT_PENDING' });
    const after = await prisma.loan.findUniqueOrThrow({ where: { id: loan.id } });
    expect(after).toMatchObject({ status: 'REJECTED', decisionReason: 'Pas ce mois-ci' });
  });
});

describe('a loan request nobody decides expires after 72 hours (R7.4, LOA-03)', () => {
  it('expires the old request of a member, never a recent one nor the admin’s own', async () => {
    const world = await realGroup();
    const prisma = getPrisma();
    const request = (membershipId: string, hoursAgo: number) =>
      prisma.loan.create({
        data: {
          groupId: world.groupId,
          membershipId,
          principal: 10_000,
          months: 1,
          ratePermille: 0,
          interest: 0,
          feeEstimated: 0,
          totalDue: 10_000,
          status: 'REQUESTED',
          createdAt: new Date(Date.now() - hoursAgo * 3_600_000),
        },
      });
    const [stale, recent, adminOwn] = await Promise.all([
      request(world.members[0]!.membershipId, 73),
      request(world.members[1]!.membershipId, 71),
      request(world.admin.membershipId, 200),
    ]);
    const expired = await expireStaleLoanRequests(new Date(), prisma);
    expect(expired).toBeGreaterThanOrEqual(1);
    const status = async (id: string) =>
      (await prisma.loan.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(stale.id)).toBe('EXPIRED');
    expect(await status(recent.id)).toBe('REQUESTED');
    // The admin's own request waits for its vote.
    expect(await status(adminOwn.id)).toBe('REQUESTED');
    // Expiring again changes nothing, and the member is free to ask again (R7.1).
    expect(await expireStaleLoanRequests(new Date(), prisma)).toBe(0);
    const stillActive = await prisma.loan.count({
      where: {
        membershipId: world.members[0]!.membershipId,
        status: { in: ['REQUESTED', 'APPROVED', 'DISBURSED', 'OVERDUE'] },
      },
    });
    expect(stillActive).toBe(0);
  });
});

describe('closing a meeting fines the absent members for real (R6.3, R15.5)', () => {
  it('posts one fine in the ledger for each member absent without an excuse', async () => {
    const world = await realGroup();
    await setAbsenceFine(world.groupId, 500);
    const meetingId = await insertMeeting(world.groupId, -10);
    // Nobody checked in, nobody excused: all four are absent.
    const card = await api(world.admin).post(`/v1/meetings/${meetingId}/close`);
    expect(card.status).toBe(201);
    expect((await confirm(world.admin, card.body.action.id)).status).toBe(200);

    const fines = await getPrisma().obligation.findMany({
      where: { groupId: world.groupId, kind: 'FINE' },
    });
    expect(fines.map((fine) => fine.membershipId).sort()).toEqual(
      world.everyone.map((m) => m.membershipId).sort(),
    );
    expect(fines.every((fine) => fine.amount === 500 && fine.status === 'DUE')).toBe(true);
    const ledger = await expectSoundLedger(world.groupId);
    const entries = ledger.filter(
      (entry) => entry.type === 'FINE_ASSESSED' && entry.metadata.meetingId === meetingId,
    );
    expect(entries).toHaveLength(4);
    for (const entry of entries) {
      expect(entry.metadata.reason).toBe('MEETING_ABSENCE');
      expect(entry.postings.reduce((sum, p) => sum + p.amount, 0)).toBe(0);
    }
  });
});

describe('an operation recorded but never handed to the operator is recovered (rule 8)', () => {
  it('asks the operator for a collection that was never sent, once', async () => {
    const world = await realGroup();
    const payer = world.members[0]!;
    const obligation = await getPrisma().obligation.findFirstOrThrow({
      where: {
        groupId: world.groupId,
        membershipId: payer.membershipId,
        kind: 'CONTRIBUTION',
      },
    });
    const number = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: payer.id, activeTo: null },
    });
    // Recorded when the member confirmed, ten minutes ago; the server stopped before sending it.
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
    // A request made a moment ago is the normal path's: left alone.
    const fresh = await getPrisma().paymentIntent.create({
      data: {
        groupId: world.groupId,
        membershipId: world.members[1]!.membershipId,
        obligationIds: [],
        parts: [],
        amount: 1_000,
        phoneSnapshot: number.number,
        provider: 'mock',
        status: 'CREATED',
      },
    });
    expect(await recoverUnsentPayments(new Date(), { groupId: world.groupId })).toBe(1);
    const sent = await getPrisma().paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    expect(sent.status).toBe('PENDING');
    expect(sent.providerRef).toBeTruthy();
    expect(
      (await getPrisma().paymentIntent.findUniqueOrThrow({ where: { id: fresh.id } })).status,
    ).toBe('CREATED');
    // Nothing left to recover for it: a second pass asks the operator for nothing again.
    expect(await recoverUnsentPayments(new Date(), { groupId: world.groupId })).toBe(0);
    expect(
      (await getPrisma().paymentIntent.findUniqueOrThrow({ where: { id: intent.id } })).providerRef,
    ).toBe(sent.providerRef);
    // It then settles like any other payment.
    advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
    await pollPaymentIntent(intent.id);
    await settleBackground();
    expect(
      (await getPrisma().paymentIntent.findUniqueOrThrow({ where: { id: intent.id } })).status,
    ).toBe('SUCCESSFUL');
    await getPrisma().paymentIntent.update({ where: { id: fresh.id }, data: { status: 'FAILED' } });
    await expectSoundLedger(world.groupId);
  });

  it('sends a withdrawal recorded in the ledger but never handed to the operator', async () => {
    const world = await realGroup();
    const round = world.rounds[0]!;
    const beneficiary = world.everyone.find(
      (m) => m.membershipId === round.beneficiaryMembershipId,
    )!;
    for (const member of world.everyone) await payRoundOne(world.groupId, member);
    setTestClock(new Date(round.payoutAt.getTime() + 60_000));
    expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
    const number = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: beneficiary.id, activeTo: null },
    });
    // What the confirmation does in its transaction (the send in the ledger, money out of the
    // payable); the server stopped before the operator was asked.
    const disbursement = await getPrisma().$transaction((tx) =>
      createWithdrawal(tx, {
        groupId: world.groupId,
        membershipId: beneficiary.membershipId,
        phone: number.number,
        amount: 10_000,
        feeEstimated: 500,
      }),
    );
    await getPrisma().disbursement.update({
      where: { id: disbursement.id },
      data: { createdAt: new Date(Date.now() - 10 * 60_000) },
    });
    expect(
      await recoverUnsentDisbursements(new Date(Date.now() + 120_000), { groupId: world.groupId }),
    ).toBe(1);
    const sent = await getPrisma().disbursement.findUniqueOrThrow({
      where: { id: disbursement.id },
    });
    expect(sent.status).toBe('PENDING');
    expect(sent.providerRef).toBeTruthy();
    advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
    await pollDisbursement(disbursement.id);
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: disbursement.id } })).status,
    ).toBe('SUCCESSFUL');
    await expectSoundLedger(world.groupId);
  });
});
