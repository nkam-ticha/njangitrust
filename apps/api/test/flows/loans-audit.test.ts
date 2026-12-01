// Loans and the general fund, audited per group (D47): money promised to an approved loan is never
// promised twice; installments count from the day the money is sent; an admin's loan vote that passes
// when the loan can no longer be granted still closes; a loan caught up is no longer shown as late.
// On the real services, ledger and mock operator.
import { checkLedger, fineAssessedPostings } from '@njangi/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { settleBackground } from '../../src/jobs/dispatch';
import { clock, resetTestClock } from '../../src/lib/clock';
import { getPrisma } from '../../src/lib/prisma';
import { disburseApprovedLoan } from '../../src/modules/loans/loans.disbursement';
import { pollPaymentIntent } from '../../src/modules/payments';
import { pollDisbursement } from '../../src/modules/payouts/withdrawals.service';
import { MOCK_CONFIRMATION_MS } from '../../src/modules/providers/mock-provider';
import { readChain } from '../../src/modules/statements/ledger-read';
import { api } from '../helpers/client';
import { goTo, payRound, relogin, seedGeneralFund } from '../helpers/cycle-flows';
import { addMember, confirm, createGroup, signUp } from '../helpers/factories';
import { vote, type Member } from '../helpers/governance';
import { appendLedger, entryOf } from '../helpers/ledger-seed';

afterEach(() => resetTestClock());

/** An admin and two members, first cycle started through the API, 5 000 FCFA paid into the fund. */
async function loanGroup() {
  const user = await signUp();
  const created = await createGroup(user);
  const groupId = created.groupId;
  await getPrisma().group.update({
    where: { id: groupId },
    data: { providerAccount: `test-${groupId}` },
  });
  const admin: Member = { ...user, membershipId: created.adminMembershipId };
  const members = [await addMember(admin, groupId), await addMember(admin, groupId)];
  const card = await api(admin).post(`/v1/groups/${groupId}/cycles/start`);
  expect((await confirm(admin, card.body.action.id)).status).toBe(200);
  await seedGeneralFund(groupId, admin.membershipId, 5_000);
  return { groupId, admin, members };
}

/** The member asks for a loan (card confirmed); returns the loan row, stamped with the test clock. */
async function ask(groupId: string, member: Member, amount: number, months: number) {
  const card = await api(member).post(`/v1/groups/${groupId}/loans`, { amount, months });
  expect(card.status, JSON.stringify(card.body)).toBe(201);
  expect((await confirm(member, card.body.action.id)).status).toBe(200);
  const loan = await getPrisma().loan.findFirstOrThrow({
    where: { groupId, membershipId: member.membershipId, status: 'REQUESTED' },
  });
  return getPrisma().loan.update({ where: { id: loan.id }, data: { createdAt: clock.now() } });
}

/** The admin approves; returns the decision card's HTTP status (201 when it could be prepared). */
async function approve(admin: Member, loanId: string): Promise<number> {
  const card = await api(admin).post(`/v1/loans/${loanId}/decision`, {
    decision: 'approve',
    reason: 'Bon payeur',
  });
  if (card.status !== 201) return card.status;
  expect((await confirm(admin, card.body.action.id)).status).toBe(200);
  return card.status;
}

/** A PIN reset just now: R13.5's hold stops the send for 48 hours. */
const holdSends = (member: Member) =>
  getPrisma().user.update({ where: { id: member.id }, data: { pinResetAt: clock.now() } });

async function sendAndConfirm(loanId: string): Promise<{ sentAt: Date }> {
  // The test clock at the send (rows are stamped by the database's own clock).
  const sentAt = clock.now();
  await disburseApprovedLoan(loanId);
  await settleBackground();
  const sent = await getPrisma().disbursement.findFirstOrThrow({
    where: { purpose: 'LOAN', loan: { id: loanId } },
  });
  goTo(new Date(clock.now().getTime() + MOCK_CONFIRMATION_MS + 1_000));
  await pollDisbursement(sent.id);
  await pollDisbursement(sent.id);
  await settleBackground();
  const row = await getPrisma().disbursement.findUniqueOrThrow({ where: { id: sent.id } });
  expect(
    (await getPrisma().loan.findUniqueOrThrow({ where: { id: loanId } })).status,
    `send ${row.status}`,
  ).toBe('DISBURSED');
  return { sentAt };
}

async function soundLedger(groupId: string) {
  expect(checkLedger(groupId, await readChain(getPrisma(), groupId))).toEqual([]);
}

describe('an approved loan keeps its money until it is sent (D47)', () => {
  it('refuses a second approval over money already promised, then sends the first', async () => {
    const { groupId, admin, members } = await loanGroup();
    const [first, second] = members as [Member, Member];
    await payRound(groupId, first, 1);
    await payRound(groupId, second, 1);
    const firstNow = await relogin(first);
    const secondNow = await relogin(second);
    const adminNow = await relogin(admin);
    const one = await ask(groupId, firstNow, 3_000, 1);
    const two = await ask(groupId, secondNow, 3_000, 1);

    // The first borrower reset their PIN: their loan is approved but waits for the hold.
    await holdSends(first);
    expect(await approve(adminNow, one.id)).toBe(201);
    const promised = await getPrisma().loan.findUniqueOrThrow({ where: { id: one.id } });
    expect(promised.status).toBe('APPROVED');
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(0);

    // The admin's reason is for the borrower and the admins, not for the other members (the list
    // itself is scanned for any other member's phone number by the test client).
    const reasonSeenBy = async (who: Member) =>
      (
        (await api(who).get(`/v1/groups/${groupId}/loans`)).body.loans as {
          id: string;
          decisionReason: string | null;
        }[]
      ).find((l) => l.id === one.id)?.decisionReason;
    expect(await reasonSeenBy(firstNow)).toBe('Bon payeur');
    expect(await reasonSeenBy(adminNow)).toBe('Bon payeur');
    expect(await reasonSeenBy(secondNow)).toBeNull();

    // What can still be lent no longer counts the promised money.
    const funds = (await api(adminNow).get(`/v1/groups/${groupId}/funds`)).body.funds;
    expect(funds.availableForLoans).toBe(5_000 - 3_000 - promised.feeEstimated);
    // So the second loan of 3 000 cannot be approved over the same francs.
    expect(await approve(adminNow, two.id)).toBeGreaterThanOrEqual(400);
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: two.id } })).status).toBe(
      'REQUESTED',
    );

    // The hold ends: the first loan is sent with the money kept for it.
    await getPrisma().user.update({ where: { id: first.id }, data: { pinResetAt: null } });
    await sendAndConfirm(one.id);
    await soundLedger(groupId);
  });
});

describe('two approvals confirmed at the same moment (D47)', () => {
  it('lets only one of them promise the same francs', async () => {
    const { groupId, admin, members } = await loanGroup();
    const [first, second] = members as [Member, Member];
    await payRound(groupId, first, 1);
    await payRound(groupId, second, 1);
    const one = await ask(groupId, await relogin(first), 3_000, 1);
    const two = await ask(groupId, await relogin(second), 3_000, 1);
    // Both borrowers are on hold, so neither loan leaves: only the promise is under test.
    await holdSends(first);
    await holdSends(second);
    const adminNow = await relogin(admin);
    const cards = await Promise.all(
      [one, two].map((loan) =>
        api(adminNow).post(`/v1/loans/${loan.id}/decision`, {
          decision: 'approve',
          reason: 'Bon payeur',
        }),
      ),
    );
    expect(cards.map((c) => c.status)).toEqual([201, 201]);
    await Promise.all(
      cards.map((card) =>
        api(adminNow).post(`/v1/pending-actions/${card.body.action.id}/confirm`, {}),
      ),
    );
    await settleBackground();
    const statuses = (
      await getPrisma().loan.findMany({ where: { id: { in: [one.id, two.id] } } })
    ).map((loan) => loan.status);
    expect(statuses.filter((s) => s === 'APPROVED')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'REQUESTED')).toHaveLength(1);
  });
});

describe('an approved loan between two cycles (D47)', () => {
  it('is not sent until a cycle runs, then counts from that day', async () => {
    const { groupId, admin, members } = await loanGroup();
    const borrower = members[0]!;
    await payRound(groupId, borrower, 1);
    const loan = await ask(groupId, await relogin(borrower), 2_000, 1);
    await holdSends(borrower);
    expect(await approve(await relogin(admin), loan.id)).toBe(201);
    await getPrisma().user.update({ where: { id: borrower.id }, data: { pinResetAt: null } });

    // The cycle closed while the loan waited: nothing is sent between cycles.
    const { currentCycleId } = await getPrisma().group.findUniqueOrThrow({
      where: { id: groupId },
      select: { currentCycleId: true },
    });
    await getPrisma().group.update({ where: { id: groupId }, data: { currentCycleId: null } });
    await disburseApprovedLoan(loan.id);
    await settleBackground();
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(0);
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'APPROVED',
    );

    // A cycle runs again: the loan is sent, its installment dated after the send.
    await getPrisma().group.update({ where: { id: groupId }, data: { currentCycleId } });
    const { sentAt } = await sendAndConfirm(loan.id);
    const [installment] = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
    });
    expect(installment!.dueAt.getTime()).toBeGreaterThan(sentAt.getTime());
    await soundLedger(groupId);
  });
});

describe('installments count from the day the money is sent (D47)', () => {
  it('moves the dates of a loan sent late, so nothing falls due before the money arrived', async () => {
    const { groupId, admin, members } = await loanGroup();
    const borrower = members[0]!;
    await payRound(groupId, borrower, 1);
    const loan = await ask(groupId, await relogin(borrower), 2_000, 2);
    await holdSends(borrower);
    expect(await approve(await relogin(admin), loan.id)).toBe(201);
    const planned = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
      orderBy: { dueAt: 'asc' },
    });
    expect(planned).toHaveLength(2);

    // The send waited until after the first planned date (a hold renewed, a paused check...).
    goTo(new Date(planned[0]!.dueAt.getTime() + 86_400_000));
    await getPrisma().user.update({ where: { id: borrower.id }, data: { pinResetAt: null } });
    const { sentAt } = await sendAndConfirm(loan.id);

    const now = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
      orderBy: { dueAt: 'asc' },
    });
    expect(now).toHaveLength(2);
    for (const installment of now) {
      expect(installment.status).toBe('DUE');
      expect(installment.dueAt.getTime()).toBeGreaterThan(sentAt.getTime());
    }
    // Same amounts, same total due.
    expect(now.map((i) => i.amount)).toEqual(planned.map((i) => i.amount));
    // Nothing is due yet, so the borrower is not late and owes no fine for this loan.
    expect(await getPrisma().obligation.count({ where: { loanId: loan.id, kind: 'FINE' } })).toBe(
      0,
    );
    await soundLedger(groupId);
  });
});

describe('an admin’s own loan decided by vote (R7.4)', () => {
  it('closes the vote even when the loan can no longer be granted, and sends nothing', async () => {
    const { groupId, admin, members } = await loanGroup();
    await payRound(groupId, admin, 1);
    const adminNow = await relogin(admin);
    const card = await api(adminNow).post(`/v1/groups/${groupId}/loans`, {
      amount: 2_000,
      months: 1,
    });
    expect(card.status).toBe(201);
    expect((await confirm(adminNow, card.body.action.id)).status).toBe(200);
    const proposal = await getPrisma().proposal.findFirstOrThrow({
      where: { groupId, type: 'ADMIN_LOAN', status: 'OPEN' },
    });

    // While the vote runs, the admin falls behind: an unpaid fine already due (R7.1).
    const fine = await getPrisma().obligation.create({
      data: {
        groupId,
        membershipId: admin.membershipId,
        kind: 'FINE',
        amount: 500,
        dueAt: new Date(clock.now().getTime() - 60_000),
      },
    });
    await appendLedger(groupId, [
      entryOf(
        'FINE_ASSESSED',
        fineAssessedPostings({ membershipId: admin.membershipId, amount: 500 }),
        { membershipId: admin.membershipId, refType: 'Obligation', refId: fine.id },
      ),
    ]);

    for (const member of members) await vote(await relogin(member), proposal.id, 'YES');
    await settleBackground();

    const closed = await getPrisma().proposal.findUniqueOrThrow({ where: { id: proposal.id } });
    expect(closed.status).toBe('PASSED');
    const loan = await getPrisma().loan.findFirstOrThrow({
      where: { groupId, membershipId: admin.membershipId },
    });
    expect(loan).toMatchObject({
      status: 'REJECTED',
      decisionReason: 'ADMIN_LOAN_VOTE_UNAVAILABLE',
    });
    expect(
      await getPrisma().obligation.count({ where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' } }),
    ).toBe(0);
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(0);
    await soundLedger(groupId);
  });
});

describe('a late loan that is caught up', () => {
  it('is no longer shown as late once the late installment is paid', async () => {
    const { groupId, admin, members } = await loanGroup();
    const borrower = members[0]!;
    await payRound(groupId, borrower, 1);
    const loan = await ask(groupId, await relogin(borrower), 2_000, 2);
    expect(await approve(await relogin(admin), loan.id)).toBe(201);
    await sendAndConfirm(loan.id);
    const [firstDue] = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
      orderBy: { dueAt: 'asc' },
    });
    // The first installment's date passes unpaid; the fine scan marks the loan late (R6.2).
    goTo(new Date(firstDue!.dueAt.getTime() + 60_000));
    await getPrisma().loan.update({ where: { id: loan.id }, data: { status: 'OVERDUE' } });

    // The borrower pays the late installment; the second one is not due yet.
    const borrowerNow = await relogin(borrower);
    const repay = await api(borrowerNow).post(`/v1/loans/${loan.id}/repayments`, {});
    expect(repay.status).toBe(201);
    const done = await confirm(borrowerNow, repay.body.action.id);
    expect(done.status).toBe(200);
    goTo(new Date(clock.now().getTime() + MOCK_CONFIRMATION_MS + 1_000));
    await pollPaymentIntent(String(done.body.action.result.ref));
    await settleBackground();

    expect(
      (await getPrisma().obligation.findUniqueOrThrow({ where: { id: firstDue!.id } })).status,
    ).toBe('PAID');
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'DISBURSED',
    );
    await soundLedger(groupId);
  });
});
