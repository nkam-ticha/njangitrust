// Group money through the wallet (D44): a payment is taken from the member's wallet, a payout lands
// in it, the group ledger and the daily reconciliation stay exact to the franc, and a payment or
// payout left half done is resolved from the wallet ledger (rule 8). Wallet-only tests are in
// wallet.test.ts.
import { checkLedger } from '@njangi/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceTestClock, clock, resetTestClock } from '../../src/lib/clock';
import { settleBackground } from '../../src/jobs/dispatch';
import { getPrisma } from '../../src/lib/prisma';
import { pollPaymentIntent } from '../../src/modules/payments';
import { recoverUnsentPayments } from '../../src/modules/payments/payments.service';
import { openPayout } from '../../src/modules/payouts';
import {
  createWithdrawal,
  recordDisbursementRefund,
  recoverUnsentDisbursements,
} from '../../src/modules/payouts/withdrawals.service';
import { getProviderFor, sendClaim } from '../../src/modules/providers';
import { MOCK_CONFIRMATION_MS } from '../../src/modules/providers/mock-provider';
import { runDailyReconciliation } from '../../src/modules/reconciliation/reconciliation.service';
import { payIntoWallet, takePaymentFromWallet } from '../../src/modules/wallet/wallet.group-money';
import { appendWalletEntry } from '../../src/modules/wallet/wallet.ledger';
import { api } from '../helpers/client';
import { confirm } from '../helpers/factories';
import { relogin, seedGeneralFund } from '../helpers/cycle-flows';
import { expectSoundLedger, ledgerOf, pass } from '../helpers/money-flows';
import { inOperatorMode, useWalletMode } from '../helpers/wallet-env';
import {
  duesOf,
  intentOf,
  payFromWallet,
  recordedWalletPayment,
  topUp,
  walletGroup,
  walletOf,
  walletProblems,
} from '../helpers/wallet-flows';

useWalletMode();

afterEach(() => resetTestClock());

const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);

describe('paying a group from the wallet', () => {
  it('takes exactly the card from the wallet, books the payment and marks it on time, at once', async () => {
    const { groupId, admin } = await walletGroup();
    const dues = await duesOf(groupId, admin);
    const total = sum(dues.map((d) => d.amount));
    const before = (await walletOf(admin)).balance;
    const { card, done, intentId } = await payFromWallet(
      groupId,
      admin,
      dues.map((d) => d.id),
    );
    expect(card.body.action.preview.notes.map((n: { en: string }) => n.en)).toEqual([
      'Taken from your wallet',
    ]);
    expect(card.body.action.preview.total).toBe(total);
    expect(done.body.action.status).toBe('DONE');
    expect((await walletOf(admin)).balance).toBe(before - total);

    const intent = await intentOf(intentId);
    expect(intent).toMatchObject({
      provider: 'wallet',
      status: 'SUCCESSFUL',
      fee: 0,
      amount: total,
    });
    const obligations = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(obligations.every((o) => o.status === 'PAID' && o.onTime === true)).toBe(true);
    const ledger = await expectSoundLedger(groupId);
    expect(
      ledger.filter((t) => t.type === 'PAYMENT_RECEIVED' && t.refId === intentId),
    ).toHaveLength(1);

    const entries = (await api(admin).get('/v1/me/wallet/entries')).body.entries as {
      type: string;
      amount: number;
      group: { id: string; name: string } | null;
    }[];
    expect(entries[0]).toMatchObject({ type: 'GROUP_PAYMENT', amount: -total });
    expect(entries[0]!.group?.id).toBe(groupId);
    expect(await walletProblems(admin.id)).toEqual([]);
    // Paying again, or polling again, takes nothing more.
    await pollPaymentIntent(intentId);
    expect((await walletOf(admin)).balance).toBe(before - total);
  });

  it('refuses a short wallet with the shortfall, then pays once the member tops up exactly that', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[0]!;
    const dues = await duesOf(groupId, member);
    const total = sum(dues.map((d) => d.amount));
    const cash = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    await confirm(member, cash.body.action.id);
    expect((await walletOf(member)).balance).toBe(0);

    const refused = await api(member).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('WALLET_INSUFFICIENT');
    expect(refused.body.details).toEqual({ balance: 0, shortfall: total });
    expect(refused.body.messageFr).toMatch(/portefeuille/);
    expect(refused.body.messageEn).toMatch(/wallet/);

    await topUp(member, total);
    const { done } = await payFromWallet(
      groupId,
      member,
      dues.map((d) => d.id),
    );
    expect(done.body.action.status).toBe('DONE');
    expect((await walletOf(member)).balance).toBe(0);
    expect(await walletProblems(member.id)).toEqual([]);
  });

  it('fails cleanly, saying the wallet is short, when it emptied between the card and the send', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[1]!;
    const dues = await duesOf(groupId, member);
    const total = sum(dues.map((d) => d.amount));
    const cash = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    await confirm(member, cash.body.action.id);
    await topUp(member, total);
    const pay = await api(member).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    const out = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    // The wallet is emptied first; the payment card, confirmed afterwards, is refused at its check.
    await confirm(member, out.body.action.id);
    const late = await confirm(member, pay.body.action.id);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('WALLET_INSUFFICIENT');
    const obligations = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(obligations.every((o) => o.status === 'DUE')).toBe(true);
    expect((await walletOf(member)).balance).toBe(0);
  });

  it('lets exactly one of a payment and a cash-out take the last francs', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[2]!;
    const dues = await duesOf(groupId, member);
    const total = sum(dues.map((d) => d.amount));
    const emptied = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    await confirm(member, emptied.body.action.id);
    await topUp(member, total);
    const pay = await api(member).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    const out = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    expect([pay.status, out.status]).toEqual([201, 201]);

    await Promise.all([confirm(member, pay.body.action.id), confirm(member, out.body.action.id)]);
    await settleBackground();

    const paid = (
      await getPrisma().obligation.findMany({ where: { id: { in: dues.map((d) => d.id) } } })
    ).every((o) => o.status === 'PAID');
    const cashedOut = await getPrisma().walletCashOut.count({
      where: { wallet: { userId: member.id }, status: 'SUCCESSFUL', amount: total },
    });
    // Both would need the same money twice: never both, and the wallet is never below zero.
    expect(paid && cashedOut > 1).toBe(false);
    const balance = (await walletOf(member)).balance;
    expect(balance).toBe(0);
    expect(await walletProblems(member.id)).toEqual([]);
    const ledger = await ledgerOf(groupId);
    expect(checkLedger(groupId, ledger)).toEqual([]);
    const booked = ledger.filter(
      (t) => t.type === 'PAYMENT_RECEIVED' && t.membershipId === member.membershipId,
    );
    expect(booked.length === 1).toBe(paid);
  });

  it('two payments on one wallet with money for one: exactly one is taken, the books stay sound', async () => {
    const { groupId, members } = await walletGroup(10_000);
    const member = members[0]!;
    const cash = await api(member).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    await confirm(member, cash.body.action.id);
    await topUp(member, 7_000);
    const intents = await Promise.all(
      [1, 2].map(() =>
        getPrisma().paymentIntent.create({
          data: {
            groupId,
            membershipId: member.membershipId,
            obligationIds: [],
            amount: 7_000,
            phoneSnapshot: member.paymentNumber,
            provider: 'wallet',
            status: 'CREATED',
          },
        }),
      ),
    );
    const wallet = getProviderFor('wallet');
    const results = await Promise.allSettled(
      intents.map((intent) =>
        wallet.requestPayment({
          amount: 7_000,
          phone: member.paymentNumber,
          externalRef: intent.id,
          description: 'test',
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as { refused?: boolean }).refused).toBe(true);
    expect((await walletOf(member)).balance).toBe(0);
    expect(
      await getPrisma().walletEntry.count({
        where: { wallet: { userId: member.id }, type: 'GROUP_PAYMENT' },
      }),
    ).toBe(1);
    expect(await walletProblems(member.id)).toEqual([]);
    // Asking again for the one already taken changes nothing (idempotent on its reference).
    const taken = intents.find((_, i) => results[i]!.status === 'fulfilled')!;
    await takePaymentFromWallet(taken.id, 7_000);
    expect(
      await getPrisma().walletEntry.count({
        where: { wallet: { userId: member.id }, type: 'GROUP_PAYMENT' },
      }),
    ).toBe(1);
  });
});

describe('a payment or payout left half done is resolved from the wallet ledger (rule 8)', () => {
  const recordedPayment = recordedWalletPayment;

  const leaveClaim = (id: string) =>
    getPrisma().paymentIntent.update({ where: { id }, data: { providerRef: sendClaim() } });

  it('payment taken but its row not updated: the debit is kept, the payment settles once', async () => {
    const { groupId, admin } = await walletGroup();
    const { intent, dues } = await recordedPayment(groupId, admin);
    const before = (await walletOf(admin)).balance;
    await takePaymentFromWallet(intent.id, intent.amount);
    await leaveClaim(intent.id);
    // Within the grace the sender may still be running: nothing is touched.
    await pollPaymentIntent(intent.id);
    expect((await intentOf(intent.id)).status).toBe('CREATED');
    advanceTestClock(120_000);
    await recoverUnsentPayments(undefined, { groupId });
    await settleBackground();
    expect(await intentOf(intent.id)).toMatchObject({ status: 'SUCCESSFUL', provider: 'wallet' });
    expect((await walletOf(admin)).balance).toBe(before - intent.amount);
    const ledger = await expectSoundLedger(groupId);
    expect(
      ledger.filter((t) => t.type === 'PAYMENT_RECEIVED' && t.refId === intent.id),
    ).toHaveLength(1);
    const obligations = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(obligations.every((o) => o.status === 'PAID')).toBe(true);
    expect(await walletProblems(admin.id)).toEqual([]);
  });

  it('claim left before anything was taken: sent again through the same call, taken once', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[0]!;
    const { intent } = await recordedPayment(groupId, member);
    const before = (await walletOf(member)).balance;
    await leaveClaim(intent.id);
    advanceTestClock(120_000);
    await Promise.all([pollPaymentIntent(intent.id), pollPaymentIntent(intent.id)]);
    await settleBackground();
    expect((await intentOf(intent.id)).status).toBe('SUCCESSFUL');
    expect((await walletOf(member)).balance).toBe(before - intent.amount);
    expect(
      await getPrisma().walletEntry.count({
        where: { wallet: { userId: member.id }, type: 'GROUP_PAYMENT', refId: intent.id },
      }),
    ).toBe(1);
    const ledger = await expectSoundLedger(groupId);
    expect(
      ledger.filter((t) => t.type === 'PAYMENT_RECEIVED' && t.refId === intent.id),
    ).toHaveLength(1);
  });

  it('payout credited but its row not updated, and payout never credited: each lands once', async () => {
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

    const record = (amount: number) =>
      getPrisma().$transaction((tx) =>
        createWithdrawal(tx, {
          groupId,
          membershipId: beneficiary.membershipId,
          phone: number,
          amount,
          feeEstimated: 0,
        }),
      );
    // 1. credited, claim left.
    const booked = await record(1_000);
    await payIntoWallet(booked.id, 1_000);
    await getPrisma().disbursement.update({
      where: { id: booked.id },
      data: { providerRef: sendClaim() },
    });
    advanceTestClock(120_000);
    await recoverUnsentDisbursements(undefined, { groupId });
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: booked.id } })).status,
    ).toBe('SUCCESSFUL');
    expect((await walletOf(beneficiary)).balance).toBe(start + 1_000);

    // 2. nothing credited, claim left.
    const lost = await record(2_000);
    await getPrisma().disbursement.update({
      where: { id: lost.id },
      data: { providerRef: sendClaim() },
    });
    advanceTestClock(120_000);
    await recoverUnsentDisbursements(undefined, { groupId });
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: lost.id } })).status,
    ).toBe('SUCCESSFUL');
    expect((await walletOf(beneficiary)).balance).toBe(start + 3_000);

    const ledger = await expectSoundLedger(groupId);
    for (const id of [booked.id, lost.id]) {
      expect(
        ledger.filter((t) => t.type === 'WITHDRAWAL_COMPLETED' && t.refId === id),
      ).toHaveLength(1);
      expect(
        await getPrisma().walletEntry.count({ where: { type: 'GROUP_PAYOUT', refId: id } }),
      ).toBe(1);
    }
    expect(await walletProblems(beneficiary.id)).toEqual([]);
  });
});

describe('a payout lands in the wallet, and the books match to the franc', () => {
  it('pays a withdrawal into the wallet at once, reconciles OK, refuses an operator refund, then cashes out', async () => {
    const { groupId, everyone, rounds } = await walletGroup();
    const providerAccount = `test-${groupId}`;
    for (const member of everyone) {
      const dues = await duesOf(groupId, member);
      await payFromWallet(
        groupId,
        member,
        dues.map((d) => d.id),
      );
    }
    const afterPayments = await runDailyReconciliation(providerAccount);
    expect(afterPayments.status).toBe('OK');
    expect(afterPayments.difference).toBe(0);

    const round = rounds[0]!;
    advanceTestClock(round.payoutAt.getTime() - Date.now() + 60_000);
    expect(await openPayout(round.id, new Date(round.payoutAt.getTime() + 60_000))).toBe(true);
    const beneficiary = await relogin(
      everyone.find((m) => m.membershipId === round.beneficiaryMembershipId)!,
    );
    const before = (await walletOf(beneficiary)).balance;
    const card = await api(beneficiary).post(`/v1/groups/${groupId}/withdrawals`, {
      amount: 2_000,
    });
    expect(card.status).toBe(201);
    expect(card.body.action.preview.notes.map((n: { en: string }) => n.en)).toEqual([
      'To your wallet',
    ]);
    expect(card.body.action.preview.lines.map((l: { amount: number }) => l.amount)).toEqual([
      2_000, 0,
    ]);
    const done = await confirm(beneficiary, card.body.action.id);
    expect(done.body.action.status).toBe('DONE');
    expect((await walletOf(beneficiary)).balance).toBe(before + 2_000);

    const row = await getPrisma().disbursement.findFirstOrThrow({
      where: { groupId, purpose: 'WITHDRAWAL' },
    });
    expect(row).toMatchObject({
      provider: 'wallet',
      status: 'SUCCESSFUL',
      feeActual: 0,
      amount: 2_000,
    });
    const entry = await getPrisma().walletEntry.findFirstOrThrow({
      where: { type: 'GROUP_PAYOUT', refId: row.id },
    });
    expect(entry).toMatchObject({ groupId, amount: 2_000, metadata: { purpose: 'WITHDRAWAL' } });
    const ledger = await expectSoundLedger(groupId);
    expect(
      ledger.filter((t) => t.type === 'WITHDRAWAL_COMPLETED' && t.refId === row.id),
    ).toHaveLength(1);

    const afterPayout = await runDailyReconciliation(providerAccount);
    expect(afterPayout.status).toBe('OK');
    expect(afterPayout.difference).toBe(0);

    // The money is already in the wallet: an operator refund would book it a second time.
    await expect(
      recordDisbursementRefund({ disbursementId: row.id, feeKept: 0, reason: 'test' }),
    ).rejects.toMatchObject({ code: 'ACTION_NOT_AVAILABLE' });

    const out = await api(beneficiary).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    expect((await confirm(beneficiary, out.body.action.id)).body.action.status).toBe('DONE');
    expect((await walletOf(beneficiary)).balance).toBe(0);

    // A difference injected into the wallet ledger raises the alert and pauses withdrawals (R5.5).
    await getPrisma().$transaction((tx) =>
      appendWalletEntry(tx, everyone.find((m) => m.id !== beneficiary.id)!.id, {
        type: 'GROUP_PAYMENT',
        amount: 100,
        groupId,
        refType: 'Test',
        refId: row.id,
        descriptionFr: 'Écart',
        descriptionEn: 'Difference',
      }),
    );
    const alert = await runDailyReconciliation(providerAccount);
    expect(alert.status).toBe('ALERT');
    expect(alert.difference).toBe(100);
  });

  it('pays a voted solidarity request into the wallet', async () => {
    const { groupId, everyone } = await walletGroup();
    for (const member of everyone) {
      const dues = await duesOf(groupId, member);
      await payFromWallet(
        groupId,
        member,
        dues.map((d) => d.id),
      );
    }
    const recipient = everyone[1]!;
    const before = (await walletOf(recipient)).balance;
    const card = await api(everyone[2]).post(`/v1/groups/${groupId}/solidarity-requests`, {
      recipientMembershipId: recipient.membershipId,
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
    expect(request.status).toBe('PAID');
    const sent = await getPrisma().disbursement.findUniqueOrThrow({
      where: { id: request.disbursementId! },
    });
    expect(sent).toMatchObject({ provider: 'wallet', status: 'SUCCESSFUL', amount: 2_000 });
    expect((await walletOf(recipient)).balance).toBe(before + 2_000);
    await expectSoundLedger(groupId);
    expect((await runDailyReconciliation(`test-${groupId}`)).status).toBe('OK');
  });
});

describe('a loan lands in the wallet', () => {
  it('is sent at once into the borrower’s wallet when the admin approves it', async () => {
    const { groupId, admin, members, everyone } = await walletGroup();
    for (const member of everyone) {
      const dues = await duesOf(groupId, member);
      await payFromWallet(
        groupId,
        member,
        dues.map((d) => d.id),
      );
    }
    // The general fund only fills from fines and interest: give it collected money.
    await seedGeneralFund(groupId, admin.membershipId, 30_000);
    const borrower = members[0]!;
    const before = (await walletOf(borrower)).balance;
    const asked = { amount: 3_000, months: 2 };
    const quote = await api(borrower).post(`/v1/groups/${groupId}/loans/quote`, asked);
    expect(quote.body.quote.ok, JSON.stringify(quote.body)).toBe(true);
    expect(quote.body.quote.feeEstimate).toBe(0);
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
    expect(decision.status, JSON.stringify(decision.body)).toBe(201);
    expect((await confirm(admin, decision.body.action.id)).status).toBe(200);
    await settleBackground();

    expect((await getPrisma().loan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe(
      'DISBURSED',
    );
    const sent = await getPrisma().disbursement.findFirstOrThrow({
      where: { groupId, purpose: 'LOAN' },
    });
    expect(sent).toMatchObject({ provider: 'wallet', status: 'SUCCESSFUL', amount: 3_000 });
    expect((await walletOf(borrower)).balance).toBe(before + 3_000);
    const ledger = await expectSoundLedger(groupId);
    expect(ledger.filter((t) => t.type === 'LOAN_DISBURSED' && t.refId === sent.id)).toHaveLength(
      1,
    );
    expect(await getPrisma().disbursement.count({ where: { groupId, purpose: 'LOAN' } })).toBe(1);
  });
});

describe('a payment made before the switch keeps its own operator', () => {
  it('is still polled through the mock operator, and touches no wallet', async () => {
    const { groupId, admin } = await walletGroup();
    const dues = await duesOf(groupId, admin);
    const before = (await walletOf(admin)).balance;
    const intentId = await inOperatorMode(async () => {
      const card = await api(admin).post(`/v1/groups/${groupId}/payments`, {
        obligationIds: dues.map((d) => d.id),
      });
      expect(card.body.action.preview.notes[0].en).toMatch(/^Request to /);
      const done = await confirm(admin, card.body.action.id);
      expect(done.body.action.status).toBe('CONFIRMED');
      return String(done.body.action.result.ref);
    });
    expect(await intentOf(intentId)).toMatchObject({ provider: 'mock', status: 'PENDING' });
    advanceTestClock(MOCK_CONFIRMATION_MS + 1_000);
    await pollPaymentIntent(intentId);
    await settleBackground();
    expect((await intentOf(intentId)).status).toBe('SUCCESSFUL');
    expect((await walletOf(admin)).balance).toBe(before);
    await expectSoundLedger(groupId);
  });
});
