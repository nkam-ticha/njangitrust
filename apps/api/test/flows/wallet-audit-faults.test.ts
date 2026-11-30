// Wallet money under faults (ledger audit of D44: H1, M1). A payment taken from the wallet that
// cannot be settled in its group is given back; a failure after the commit never leaves a top-up
// without its safety poll. The ledger writer and the result step are wrapped so a test can make
// one call fail; everything else is the real code.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { advanceTestClock, resetTestClock } from '../../src/lib/clock';
import { settleBackground, useJobScheduler } from '../../src/jobs/dispatch';
import { getPrisma } from '../../src/lib/prisma';
import { appendLedgerEntry } from '../../src/modules/ledger';
import { pollPaymentIntent } from '../../src/modules/payments';
import {
  recoverUnsentPayments,
  settleSuccessfulPayment,
} from '../../src/modules/payments/payments.service';
import { sendClaim } from '../../src/modules/providers';
import { reverseWalletPayment } from '../../src/modules/wallet';
import { finishOperation } from '../../src/modules/wallet/wallet.results';
import { takePaymentFromWallet } from '../../src/modules/wallet/wallet.group-money';
import { api } from '../helpers/client';
import { confirm, signUp } from '../helpers/factories';
import { expectSoundLedger, ledgerOf } from '../helpers/money-flows';
import { useWalletMode } from '../helpers/wallet-env';
import {
  duesOf,
  intentOf,
  recordedWalletPayment,
  storedChain,
  walletGroup,
  walletOf,
  walletProblems,
} from '../helpers/wallet-flows';

vi.mock('../../src/modules/ledger', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, appendLedgerEntry: vi.fn(real.appendLedgerEntry as typeof appendLedgerEntry) };
});
vi.mock('../../src/modules/wallet/wallet.results', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, finishOperation: vi.fn(real.finishOperation as typeof finishOperation) };
});

useWalletMode();

afterEach(() => {
  resetTestClock();
  useJobScheduler(null);
});

const typesOf = async (userId: string) => {
  const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId } });
  return (await storedChain(wallet.id, userId)).map((e) => e.type);
};

describe('H1: a wallet payment that cannot settle is given back', () => {
  it('fails the card with a wallet text and credits the wallet back, once, when the group ledger refuses it', async () => {
    const { groupId, admin } = await walletGroup();
    const dues = await duesOf(groupId, admin);
    const total = dues.reduce((sum, d) => sum + d.amount, 0);
    const before = (await walletOf(admin)).balance;
    vi.mocked(appendLedgerEntry).mockRejectedValueOnce(
      new RangeError('invalid ledger entry: test'),
    );

    const card = await api(admin).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    const done = await confirm(admin, card.body.action.id);
    expect(done.status).toBe(200);

    const intentId = String(done.body.action.result.ref);
    expect(await intentOf(intentId)).toMatchObject({ provider: 'wallet', status: 'FAILED' });
    const shown = (await api(admin).get(`/v1/pending-actions/${done.body.action.id}`)).body.action;
    expect(shown.status).toBe('FAILED');
    expect(shown.failure.code).toBe('WALLET_PAYMENT_REVERSED');
    expect(shown.failure.messageEn).toBe('Payment cancelled, your wallet has been credited back');
    expect(shown.failure.messageFr).toBe('Paiement annulé, ton portefeuille est recrédité');

    expect((await walletOf(admin)).balance).toBe(before);
    expect((await typesOf(admin.id)).slice(-2)).toEqual([
      'GROUP_PAYMENT',
      'GROUP_PAYMENT_REVERSED',
    ]);
    expect(await walletProblems(admin.id)).toEqual([]);
    const obligations = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(obligations.every((o) => o.status === 'DUE')).toBe(true);
    await expectSoundLedger(groupId);

    // A second poll, a recovery scan: the reversal is booked once and nothing else moves.
    await pollPaymentIntent(intentId);
    advanceTestClock(10 * 60_000);
    await recoverUnsentPayments(undefined, { groupId });
    await settleBackground();
    expect((await walletOf(admin)).balance).toBe(before);
    expect(
      await getPrisma().walletEntry.count({
        where: { type: 'GROUP_PAYMENT_REVERSED', refId: intentId },
      }),
    ).toBe(1);
    // And the member can pay again, now that the money is back.
    const again = await api(admin).post(`/v1/groups/${groupId}/payments`, {
      obligationIds: dues.map((d) => d.id),
    });
    expect(again.status).toBe(201);
    expect(again.body.action.preview.total).toBe(total);
  });

  it('gives back the payment when an obligation was settled another way before it could be booked', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[0]!;
    const { intent, dues } = await recordedWalletPayment(groupId, member);
    const before = (await walletOf(member)).balance;
    await getPrisma().obligation.update({
      where: { id: dues[0]!.id },
      data: { status: 'CANCELLED' },
    });
    const { submitPaymentIntent } = await import('../../src/modules/payments/payments.service');
    await submitPaymentIntent(intent.id);
    await settleBackground();
    expect((await intentOf(intent.id)).status).toBe('FAILED');
    expect((await walletOf(member)).balance).toBe(before);
    expect((await typesOf(member.id)).slice(-2)).toEqual([
      'GROUP_PAYMENT',
      'GROUP_PAYMENT_REVERSED',
    ]);
    expect(await walletProblems(member.id)).toEqual([]);
  });

  it('gives back any wallet payment that ends FAILED or EXPIRED with its debit booked', async () => {
    const { groupId, members } = await walletGroup();
    for (const [member, status] of [
      [members[1]!, 'FAILED'],
      [members[2]!, 'EXPIRED'],
    ] as const) {
      const { intent } = await recordedWalletPayment(groupId, member);
      const before = (await walletOf(member)).balance;
      await takePaymentFromWallet(intent.id, intent.amount);
      await getPrisma().paymentIntent.update({ where: { id: intent.id }, data: { status } });
      advanceTestClock(10 * 60_000);
      await recoverUnsentPayments(undefined, { groupId });
      await recoverUnsentPayments(undefined, { groupId });
      expect((await walletOf(member)).balance).toBe(before);
      expect(
        await getPrisma().walletEntry.count({
          where: { type: 'GROUP_PAYMENT_REVERSED', refId: intent.id },
        }),
      ).toBe(1);
      expect((await intentOf(intent.id)).status).toBe('FAILED');
      expect(await walletProblems(member.id)).toEqual([]);
      // The next member's session is a fresh one: no clock left running from this round.
      resetTestClock();
    }
  });

  it('still resolves a wallet payment of a group that was closed meanwhile', async () => {
    const { groupId, admin } = await walletGroup();
    const { intent } = await recordedWalletPayment(groupId, admin);
    const before = (await walletOf(admin)).balance;
    await takePaymentFromWallet(intent.id, intent.amount);
    await getPrisma().paymentIntent.update({
      where: { id: intent.id },
      data: { providerRef: sendClaim() },
    });
    await getPrisma().group.update({ where: { id: groupId }, data: { status: 'CLOSED' } });
    advanceTestClock(10 * 60_000);
    await recoverUnsentPayments(undefined, { groupId });
    await settleBackground();
    // The money moved already: the payment settles (or is given back), it is never left half done.
    const row = await intentOf(intent.id);
    expect(['SUCCESSFUL', 'FAILED']).toContain(row.status);
    const balance = (await walletOf(admin)).balance;
    expect(balance).toBe(row.status === 'SUCCESSFUL' ? before - intent.amount : before);
  });
});

describe('H1: a stale poll never books a payment that was given back', () => {
  it('leaves the group untouched when the settle path runs after the reversal', async () => {
    const { groupId, admin } = await walletGroup();
    const { intent, dues } = await recordedWalletPayment(groupId, admin);
    const before = (await walletOf(admin)).balance;
    const groupBefore = (await ledgerOf(groupId)).length;
    await takePaymentFromWallet(intent.id, intent.amount);
    expect(await reverseWalletPayment(intent.id)).toBe(true);

    // A poll that read the row before the reversal now reaches the settlement.
    await settleSuccessfulPayment(intent.id, { fee: 0 });
    await pollPaymentIntent(intent.id);

    expect((await intentOf(intent.id)).status).toBe('FAILED');
    expect((await walletOf(admin)).balance).toBe(before);
    const ledger = await expectSoundLedger(groupId);
    expect(ledger).toHaveLength(groupBefore);
    expect(ledger.some((t) => t.type === 'PAYMENT_RECEIVED' && t.refId === intent.id)).toBe(false);
    const obligations = await getPrisma().obligation.findMany({
      where: { id: { in: dues.map((d) => d.id) } },
    });
    expect(obligations.every((o) => o.status === 'DUE')).toBe(true);
    expect(await walletProblems(admin.id)).toEqual([]);
    expect((await typesOf(admin.id)).slice(-2)).toEqual([
      'GROUP_PAYMENT',
      'GROUP_PAYMENT_REVERSED',
    ]);
  });
});

describe('M1: a failure after the commit never leaves a top-up without its safety poll', () => {
  it('schedules the safety poll before the in-request check, and the request does not fail', async () => {
    const user = await signUp();
    const scheduled: string[] = [];
    useJobScheduler((name) => {
      scheduled.push(name);
      return Promise.resolve();
    });
    vi.mocked(finishOperation).mockRejectedValueOnce(new Error('result step failed'));
    const card = await api(user).post('/v1/me/wallet/top-ups', { amount: 5_000 });
    const done = await confirm(user, card.body.action.id);
    expect(done.status).toBe(200);
    expect(scheduled).toContain('wallets.topUpPoll');
    // The money is in the wallet: only the card's last step failed.
    expect((await walletOf(user)).balance).toBe(5_000);
  });
});
