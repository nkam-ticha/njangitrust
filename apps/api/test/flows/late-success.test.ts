// A disbursement the provider reports FAILED (money returned) and LATER SUCCESSFUL (owner decision,
// 29 Nov): the late success is the truth. It is booked once, the money is taken back from where the
// return put it, what is no longer held becomes the member's debt, a loan is disbursed again, and
// a wallet payout is never credited twice. A scripted provider answers the status of each send.
import { accountBalance, payableAccount, receivableAccount, type Posting } from '@njangi/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceTestClock, resetTestClock } from '../../src/lib/clock';
import { settleBackground, useJobScheduler } from '../../src/jobs/dispatch';
import { getPrisma } from '../../src/lib/prisma';
import { disburseApprovedLoan } from '../../src/modules/loans';
import { openPayout } from '../../src/modules/payouts';
import {
  createWithdrawal,
  pollDisbursement,
  recordDisbursementRefund,
} from '../../src/modules/payouts/withdrawals.service';
import {
  type PaymentProvider,
  type ProviderStatus,
  resetPaymentProviderForTests,
  setPaymentProviderForTests,
} from '../../src/modules/providers';
import { payIntoWallet, walletPayoutRef } from '../../src/modules/wallet';
import { api, type TestUser } from '../helpers/client';
import { clock } from '../../src/lib/clock';
import { confirm } from '../helpers/factories';
import { relogin, seedGeneralFund } from '../helpers/cycle-flows';
import { expectSoundLedger, ledgerOf, pass, payRoundOne, realGroup } from '../helpers/money-flows';
import { inWalletMode } from '../helpers/wallet-env';
import { walletGroup, duesOf, payFromWallet, walletOf } from '../helpers/wallet-flows';

type Member = TestUser & { membershipId: string };

afterEach(() => {
  useJobScheduler(null);
  resetTestClock();
  resetPaymentProviderForTests();
});

/** A provider whose answer for each send is set by the test. */
function scripted() {
  const answers = new Map<string, ProviderStatus | 'THROW'>();
  const provider = {
    disburse: ({ externalRef }: { externalRef: string }) =>
      Promise.resolve({ providerRef: `LATE-${externalRef}`, status: 'PENDING' as const }),
    getDisbursementStatus: (ref: string) => {
      const answer = answers.get(ref) ?? 'PENDING';
      return answer === 'THROW'
        ? Promise.reject(new Error('provider unreachable'))
        : Promise.resolve({ status: answer, fee: 0 });
    },
  } as unknown as PaymentProvider;
  setPaymentProviderForTests(provider);
  return {
    answer: (disbursementId: string, status: ProviderStatus | 'THROW') =>
      answers.set(`LATE-${disbursementId}`, status),
  };
}

const postingsOf = async (groupId: string): Promise<Posting[]> =>
  (await ledgerOf(groupId)).flatMap((entry) => entry.postings);

const payableOf = async (groupId: string, membershipId: string) =>
  accountBalance(payableAccount(membershipId), await postingsOf(groupId));

const receivableOf = async (groupId: string, membershipId: string) =>
  accountBalance(receivableAccount(membershipId), await postingsOf(groupId));

/** A started group whose round 1 is paid and whose payout is open to its beneficiary. */
async function payoutOpen() {
  const group = await realGroup();
  for (const member of group.everyone) await payRoundOne(group.groupId, member);
  const round = group.rounds[0]!;
  advanceTestClock(round.payoutAt.getTime() - Date.now() + 60_000);
  expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
  const beneficiary = await relogin(
    group.everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!,
  );
  return { ...group, beneficiary: beneficiary };
}

async function withdraw(groupId: string, member: Member, amount: number | 'ALL') {
  const card = await api(member).post(`/v1/groups/${groupId}/withdrawals`, { amount });
  expect(card.status).toBe(201);
  const done = await confirm(member, card.body.action.id);
  expect(done.status).toBe(200);
  return String(done.body.action.result.ref);
}

describe('a withdrawal reported failed, then successful', () => {
  it('takes the money back once from the payable and leaves the ledger sound', async () => {
    const { groupId, beneficiary } = await payoutOpen();
    const script = scripted();
    const start = await payableOf(groupId, beneficiary.membershipId);
    const id = await withdraw(groupId, beneficiary, 2_000);
    const row = await getPrisma().disbursement.findUniqueOrThrow({ where: { id } });
    const total = row.amount + row.feeEstimated;
    expect(await payableOf(groupId, beneficiary.membershipId)).toBe(start - total);

    script.answer(id, 'FAILED');
    await pollDisbursement(id);
    expect((await getPrisma().disbursement.findUniqueOrThrow({ where: { id } })).status).toBe(
      'FAILED',
    );
    expect(await payableOf(groupId, beneficiary.membershipId)).toBe(start);

    script.answer(id, 'SUCCESSFUL');
    await pollDisbursement(id);
    await settleBackground();
    expect((await getPrisma().disbursement.findUniqueOrThrow({ where: { id } })).status).toBe(
      'SUCCESSFUL',
    );
    expect(await payableOf(groupId, beneficiary.membershipId)).toBe(start - total);
    expect(await receivableOf(groupId, beneficiary.membershipId)).toBe(0);
    const ledger = await expectSoundLedger(groupId);
    expect(ledger.filter((t) => t.type === 'WITHDRAWAL_COMPLETED' && t.refId === id)).toHaveLength(
      1,
    );

    // A second success, and a later failure, change nothing.
    const size = (await ledgerOf(groupId)).length;
    await pollDisbursement(id);
    script.answer(id, 'FAILED');
    await pollDisbursement(id);
    expect((await ledgerOf(groupId)).length).toBe(size);
    expect(await payableOf(groupId, beneficiary.membershipId)).toBe(start - total);
    const audit = await getPrisma().auditLog.count({
      where: { action: 'payout.disbursement.late_success', target: `Disbursement:${id}` },
    });
    expect(audit).toBe(1);
  });

  it('makes what the payable no longer holds the member’s debt, never a negative balance', async () => {
    const { groupId, beneficiary } = await payoutOpen();
    const script = scripted();
    const first = await withdraw(groupId, beneficiary, 2_000);
    script.answer(first, 'FAILED');
    await pollDisbursement(first);
    // The returned money is withdrawn again, all of it.
    const second = await withdraw(groupId, beneficiary, 'ALL');
    script.answer(second, 'SUCCESSFUL');
    await pollDisbursement(second);
    await settleBackground();
    const left = await payableOf(groupId, beneficiary.membershipId);

    script.answer(first, 'SUCCESSFUL');
    await pollDisbursement(first);
    await settleBackground();
    const row = await getPrisma().disbursement.findUniqueOrThrow({ where: { id: first } });
    expect(row.status).toBe('SUCCESSFUL');
    const total = row.amount + row.feeEstimated;
    const after = await payableOf(groupId, beneficiary.membershipId);
    const debt = await receivableOf(groupId, beneficiary.membershipId);
    expect(after).toBeGreaterThanOrEqual(0);
    expect(left - after + debt).toBe(total);
    expect(debt).toBeGreaterThan(0);
    const owed = await getPrisma().obligation.findFirstOrThrow({
      where: { groupId, membershipId: beneficiary.membershipId, kind: 'CORRECTION', status: 'DUE' },
    });
    expect(owed.amount).toBe(debt);
    // L1: a refund of a send that left a debt is refused (the debt is booked against the member).
    await expect(
      recordDisbursementRefund({ disbursementId: first, feeKept: 0, reason: 'Provider reversal' }),
    ).rejects.toMatchObject({ code: 'ACTION_NOT_AVAILABLE' });
    await expectSoundLedger(groupId);
  });

  it('books a late success even when it takes the group cash below zero: the money really left (M1)', async () => {
    const { groupId, beneficiary } = await payoutOpen();
    const script = scripted();
    const first = await withdraw(groupId, beneficiary, 'ALL');
    script.answer(first, 'FAILED');
    await pollDisbursement(first);
    // The group pays the same money out again, so no cash is left for the first one.
    const second = await withdraw(groupId, beneficiary, 'ALL');
    script.answer(second, 'SUCCESSFUL');
    await pollDisbursement(second);
    await settleBackground();
    script.answer(first, 'SUCCESSFUL');
    await pollDisbursement(first);
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: first } })).status,
    ).toBe('SUCCESSFUL');
    expect(accountBalance('cash:provider', await postingsOf(groupId))).toBeLessThan(0);
    expect(await payableOf(groupId, beneficiary.membershipId)).toBeGreaterThanOrEqual(0);
    expect(await receivableOf(groupId, beneficiary.membershipId)).toBeGreaterThan(0);
    await expectSoundLedger(groupId);
  });
});

async function approvedLoan() {
  const { groupId, admin, members, everyone } = await realGroup();
  for (const member of everyone) await payRoundOne(groupId, member);
  await seedGeneralFund(groupId, admin.membershipId, 120_000);
  // The payments are settled by the mock operator; from here the scripted provider answers.
  const script = scripted();
  const borrower = members[0]!;
  const asked = { amount: 3_000, months: 2 };
  const quote = await api(borrower).post(`/v1/groups/${groupId}/loans/quote`, asked);
  expect(quote.body.quote.ok, JSON.stringify(quote.body)).toBe(true);
  const card = await api(borrower).post(`/v1/groups/${groupId}/loans`, asked);
  expect((await confirm(borrower, card.body.action.id)).status).toBe(200);
  const loan = await getPrisma().loan.findFirstOrThrow({
    where: { groupId, membershipId: borrower.membershipId },
  });
  await getPrisma().loan.update({ where: { id: loan.id }, data: { createdAt: clock.now() } });
  const decision = await api(admin).post(`/v1/loans/${loan.id}/decision`, {
    decision: 'approve',
    reason: 'Historique de paiement correct',
  });
  expect((await confirm(admin, decision.body.action.id)).status).toBe(200);
  await settleBackground();
  const sent = await getPrisma().disbursement.findFirstOrThrow({
    where: { groupId, purpose: 'LOAN' },
  });
  return { groupId, loan, sent, borrower, script };
}

describe('a loan reported failed, then successful', () => {
  it('is disbursed again with its installments as they were', async () => {
    const { groupId, loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'APPROVED',
    );
    const installments = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
      orderBy: { dueAt: 'asc' },
    });
    script.answer(sent.id, 'SUCCESSFUL');
    await pollDisbursement(sent.id);
    await settleBackground();
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'DISBURSED',
    );
    const after = await getPrisma().obligation.findMany({
      where: { loanId: loan.id, kind: 'LOAN_INSTALLMENT' },
      orderBy: { dueAt: 'asc' },
    });
    expect(after.map((o) => [o.id, o.amount, o.dueAt.getTime(), o.status])).toEqual(
      installments.map((o) => [o.id, o.amount, o.dueAt.getTime(), o.status]),
    );
    const ledger = await expectSoundLedger(groupId);
    expect(ledger.filter((t) => t.type === 'LOAN_DISBURSED' && t.refId === sent.id)).toHaveLength(
      1,
    );
  });

  it('is never paid twice: a newer disbursement of the loan leaves the late success to a person', async () => {
    const { groupId, loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    // The hourly scan sends the approved loan again, as a new disbursement (once it is old enough).
    advanceTestClock(3 * 60 * 60_000);
    await disburseApprovedLoan(loan.id);
    await settleBackground();
    const newer = await getPrisma().disbursement.findFirstOrThrow({
      where: { groupId, purpose: 'LOAN', id: { not: sent.id } },
    });
    script.answer(sent.id, 'SUCCESSFUL');
    await pollDisbursement(sent.id);
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: sent.id } })).status,
    ).toBe('FAILED');
    expect(
      (await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).disbursementId,
    ).toBe(newer.id);
    expect(
      await getPrisma().auditLog.count({
        where: {
          action: 'payout.disbursement.late_success_manual',
          target: `Disbursement:${sent.id}`,
        },
      }),
    ).toBe(1);
    await expectSoundLedger(groupId);
  });
});

describe('a returned loan is asked about before it is sent again (M2, rule 8)', () => {
  it('waits while the provider does not answer, and books the late success instead of re-sending', async () => {
    const { groupId, loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    const count = () => getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } });

    advanceTestClock(3 * 60 * 60_000);
    script.answer(sent.id, 'PENDING');
    await disburseApprovedLoan(loan.id);
    script.answer(sent.id, 'THROW');
    await disburseApprovedLoan(loan.id);
    expect(await count()).toBe(1);

    script.answer(sent.id, 'SUCCESSFUL');
    await disburseApprovedLoan(loan.id);
    await settleBackground();
    expect(await count()).toBe(1);
    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'DISBURSED',
    );
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: sent.id } })).status,
    ).toBe('SUCCESSFUL');
    await expectSoundLedger(groupId);
  });

  it('sends the loan again once the provider says it failed', async () => {
    const { groupId, loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    advanceTestClock(3 * 60 * 60_000);
    await disburseApprovedLoan(loan.id);
    await settleBackground();
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(2);
  });
});

describe('a returned loan send is not sent again too soon, nor left for ever (LOW-3, LOW-4)', () => {
  const audits = (id: string, action: string) =>
    getPrisma().auditLog.findMany({ where: { action, target: `Disbursement:${id}` } });

  it('waits two hours from the return even when the provider says FAILED', async () => {
    const { groupId, loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    await disburseApprovedLoan(loan.id);
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(1);
    advanceTestClock(121 * 60_000);
    await disburseApprovedLoan(loan.id);
    await settleBackground();
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(2);
  });

  it('leaves the loan to a person once, after about 3 days of no answer', async () => {
    const { loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    script.answer(sent.id, 'PENDING');
    advanceTestClock(30 * 60 * 60_000);
    await disburseApprovedLoan(loan.id);
    expect(await audits(sent.id, 'payout.disbursement.late_success_manual')).toHaveLength(0);
    advanceTestClock(45 * 60 * 60_000);
    await disburseApprovedLoan(loan.id);
    await disburseApprovedLoan(loan.id);
    const lines = await audits(sent.id, 'payout.disbursement.late_success_manual');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.details).toMatchObject({ reason: 'RESEND_BLOCKED' });
  });

  it('names a loan that is no longer waiting (an exit expired it) apart from one taken over', async () => {
    const { loan, sent, script } = await approvedLoan();
    script.answer(sent.id, 'FAILED');
    await pollDisbursement(sent.id);
    await getPrisma().loan.update({ where: { id: loan.id }, data: { status: 'EXPIRED' } });
    script.answer(sent.id, 'SUCCESSFUL');
    await pollDisbursement(sent.id);
    const lines = await audits(sent.id, 'payout.disbursement.late_success_manual');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.details).toMatchObject({ reason: 'LOAN_NOT_WAITING' });
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: sent.id } })).status,
    ).toBe('FAILED');
  });
});

describe('the check of a returned send is repeated, then dropped (M3)', () => {
  it('asks again after 24 hours while the provider is silent or unsure, and gives up after about 3 days', async () => {
    const { groupId, beneficiary } = await payoutOpen();
    const script = scripted();
    const id = await withdraw(groupId, beneficiary, 2_000);
    script.answer(id, 'FAILED');
    const scheduled: { name: string; at: number }[] = [];
    useJobScheduler((name, _data, at) => {
      scheduled.push({ name, at: at.getTime() });
      return Promise.resolve();
    });
    await pollDisbursement(id);
    const first = scheduled.filter((job) => job.name === 'disbursements.poll');
    expect(first).toHaveLength(1);
    expect(first[0]!.at - clock.nowMs()).toBeGreaterThan(50 * 60_000);
    expect(first[0]!.at - clock.nowMs()).toBeLessThanOrEqual(61 * 60_000);

    // An hour on: still pending, then unreachable: each time it is scheduled again.
    scheduled.length = 0;
    advanceTestClock(61 * 60_000);
    script.answer(id, 'PENDING');
    await pollDisbursement(id);
    script.answer(id, 'THROW');
    await pollDisbursement(id);
    expect(scheduled.filter((job) => job.name === 'disbursements.poll')).toHaveLength(2);
    expect(scheduled[0]!.at - clock.nowMs()).toBeGreaterThan(23 * 60 * 60_000);

    // After about 3 days it stops asking by itself.
    scheduled.length = 0;
    advanceTestClock(73 * 60 * 60_000);
    await pollDisbursement(id);
    expect(scheduled.filter((job) => job.name === 'disbursements.poll')).toHaveLength(0);
    useJobScheduler(null);
  });

  it('measures from the row’s last change when the return has no date, and stops without any (LOW-6)', async () => {
    const { groupId, beneficiary } = await payoutOpen();
    const script = scripted();
    const id = await withdraw(groupId, beneficiary, 2_000);
    script.answer(id, 'FAILED');
    await pollDisbursement(id);
    await getPrisma().disbursement.update({ where: { id }, data: { settledAt: null } });
    // Rows are stamped by the database's own clock: bring the change date to the test clock.
    await getPrisma()
      .$executeRaw`UPDATE "Disbursement" SET "updatedAt" = ${clock.now()} WHERE "id" = ${id}::uuid`;
    const scheduled: string[] = [];
    useJobScheduler((name) => {
      scheduled.push(name);
      return Promise.resolve();
    });
    script.answer(id, 'PENDING');
    await pollDisbursement(id);
    expect(scheduled).toEqual(['disbursements.poll']);
    scheduled.length = 0;
    advanceTestClock(80 * 60 * 60_000);
    await pollDisbursement(id);
    expect(scheduled).toEqual([]);
    useJobScheduler(null);
  });
});

describe('a solidarity payout reported failed, then successful', () => {
  it('takes the money out of the fund again, once', async () => {
    const { groupId, everyone } = await realGroup();
    for (const member of everyone) await payRoundOne(groupId, member);
    const script = scripted();
    const fund = async () =>
      (await api(everyone[0]).get(`/v1/groups/${groupId}/solidarity`)).body.fundBalance as number;
    const before = await fund();
    const card = await api(everyone[2]).post(`/v1/groups/${groupId}/solidarity-requests`, {
      recipientMembershipId: everyone[1]!.membershipId,
      event: 'DEUIL',
      amount: 2_000,
    });
    expect(card.status).toBe(201);
    const opened = await confirm(everyone[2]!, card.body.action.id);
    await pass(everyone, String(opened.body.action.result.ref));
    await settleBackground();
    const request = await getPrisma().solidarityRequest.findFirstOrThrow({
      where: { proposalId: String(opened.body.action.result.ref) },
    });
    const id = request.disbursementId!;
    expect(await fund()).toBe(before - 2_000);

    script.answer(id, 'FAILED');
    await pollDisbursement(id);
    expect(await fund()).toBe(before);
    script.answer(id, 'SUCCESSFUL');
    await pollDisbursement(id);
    await pollDisbursement(id);
    await settleBackground();
    expect(await fund()).toBe(before - 2_000);
    expect(
      (await getPrisma().solidarityRequest.findUniqueOrThrow({ where: { id: request.id } })).status,
    ).toBe('PAID');
    const ledger = await expectSoundLedger(groupId);
    expect(ledger.filter((t) => t.type === 'SOLIDARITY_DISBURSED' && t.refId === id)).toHaveLength(
      1,
    );
  });

  it('makes the recipient the debtor when the fund no longer holds the late payout (L4, D18.3)', async () => {
    const { groupId, everyone } = await realGroup();
    for (const member of everyone) await payRoundOne(groupId, member);
    const script = scripted();
    const fund = async () =>
      (await api(everyone[0]).get(`/v1/groups/${groupId}/solidarity`)).body.fundBalance as number;
    const request = async (recipient: Member, amount: number) => {
      const card = await api(everyone[2]).post(`/v1/groups/${groupId}/solidarity-requests`, {
        recipientMembershipId: recipient.membershipId,
        event: 'DEUIL',
        amount,
      });
      expect(card.status).toBe(201);
      const opened = await confirm(everyone[2]!, card.body.action.id);
      const proposalId = String(opened.body.action.result.ref);
      await pass(everyone, proposalId);
      await settleBackground();
      const row = await getPrisma().solidarityRequest.findFirstOrThrow({ where: { proposalId } });
      return row.disbursementId!;
    };
    const start = await fund();
    const first = await request(everyone[1]!, 2_000);
    script.answer(first, 'FAILED');
    await pollDisbursement(first);
    // The fund is paid out to someone else, all of it.
    const second = await request(everyone[3]!, await fund());
    script.answer(second, 'SUCCESSFUL');
    await pollDisbursement(second);
    await settleBackground();
    expect(await fund()).toBe(0);

    script.answer(first, 'SUCCESSFUL');
    await pollDisbursement(first);
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: first } })).status,
    ).toBe('SUCCESSFUL');
    expect(await fund()).toBeGreaterThanOrEqual(0);
    expect(await receivableOf(groupId, everyone[1]!.membershipId)).toBeGreaterThan(0);
    expect(start).toBeGreaterThan(2_000);
    await expectSoundLedger(groupId);
  });
});

describe('a wallet payout is never credited twice', () => {
  it('never credits a payout that was returned, and a late answer changes nothing', async () => {
    await inWalletMode(async () => {
      const { groupId, everyone, rounds } = await walletGroup();
      for (const member of everyone) {
        const dues = await duesOf(groupId, member);
        await payFromWallet(
          groupId,
          member,
          dues.map((d) => d.id),
        );
      }
      const round = rounds[0]!;
      advanceTestClock(round.payoutAt.getTime() - Date.now() + 60_000);
      expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
      const beneficiary = await relogin(
        everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!,
      );
      const number = (
        await getPrisma().paymentNumber.findFirstOrThrow({
          where: { userId: beneficiary.id, activeTo: null },
        })
      ).number;
      const start = (await walletOf(beneficiary)).balance;
      const row = await getPrisma().$transaction((tx) =>
        createWithdrawal(tx, {
          groupId,
          membershipId: beneficiary.membershipId,
          phone: number,
          amount: 1_000,
          feeEstimated: 0,
        }),
      );
      // Sent to the wallet's provider, never credited: its status says FAILED, the send is returned.
      await getPrisma().disbursement.update({
        where: { id: row.id },
        data: { providerRef: walletPayoutRef(row.id), status: 'PENDING' },
      });
      await pollDisbursement(row.id);
      expect(
        (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: row.id } })).status,
      ).toBe('FAILED');
      // A stalled sender cannot credit it now, and polling a failed wallet row never completes it.
      await expect(payIntoWallet(row.id, 1_000)).rejects.toMatchObject({ refused: true });
      await pollDisbursement(row.id);
      await settleBackground();
      expect(
        (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: row.id } })).status,
      ).toBe('FAILED');
      expect((await walletOf(beneficiary)).balance).toBe(start);
      expect(
        await getPrisma().walletEntry.count({ where: { type: 'GROUP_PAYOUT', refId: row.id } }),
      ).toBe(0);
      await expectSoundLedger(groupId);
    });
  });
});
