// Wallet money after the ledger audit of D44 (M1 to M6, L2, L3, L7). H1 and the fault tests are in
// wallet-audit-faults.test.ts.
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../../src/config/env';
import { advanceTestClock, clock, resetTestClock } from '../../src/lib/clock';
import { settleBackground } from '../../src/jobs/dispatch';
import { getJobDefinition } from '../../src/jobs/registry';
import { getPrisma } from '../../src/lib/prisma';
import { registerJobs } from '../../src/modules/register';
import { deleteAccountAsDeveloper } from '../../src/modules/account';
import { recoverUnsentPayments } from '../../src/modules/payments/payments.service';
import { openPayout } from '../../src/modules/payouts';
import {
  createWithdrawal,
  pollDisbursement,
  recoverUnsentDisbursements,
  returnFailedDisbursement,
} from '../../src/modules/payouts/withdrawals.service';
import {
  getProviderFor,
  resetPaymentProviderForTests,
  sendClaim,
} from '../../src/modules/providers';
import { runDailyReconciliation } from '../../src/modules/reconciliation/reconciliation.service';
import {
  createCashOut,
  createTopUp,
  pollCashOut,
  pollTopUp,
  returnStuckCashOut,
  runWalletCheck,
  sweepWalletOperations,
} from '../../src/modules/wallet';
import {
  payIntoWallet,
  takePaymentFromWallet,
  walletPaymentRef,
  walletPayoutRef,
} from '../../src/modules/wallet';
import { testApp } from '../helpers/app';
import { api } from '../helpers/client';
import { confirm, freshPhone, signUp, TEST_PIN } from '../helpers/factories';
import { relogin } from '../helpers/cycle-flows';
import { expectSoundLedger, ledgerOf } from '../helpers/money-flows';
import { inOperatorMode, useWalletMode } from '../helpers/wallet-env';
import {
  duesOf,
  fundedUser,
  intentOf,
  payFromWallet,
  recordedWalletPayment,
  storedChain,
  walletGroup,
  walletOf,
  walletProblems,
} from '../helpers/wallet-flows';

useWalletMode();

afterEach(() => resetTestClock());

async function chainTypes(userId: string) {
  const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId } });
  return (await storedChain(wallet.id, userId)).map((e) => e.type);
}

describe('M1: a stuck top-up or cash-out is swept up', () => {
  it('settles a PENDING top-up that nobody polled, once', async () => {
    const user = await signUp();
    const row = await getPrisma().$transaction((tx) =>
      createTopUp(tx, { userId: user.id, amount: 4_000, phone: user.paymentNumber }),
    );
    const started = await getProviderFor('simulator').requestPayment({
      amount: 4_000,
      phone: user.paymentNumber,
      externalRef: row.id,
      description: 'test',
    });
    await getPrisma().walletTopUp.update({
      where: { id: row.id },
      data: { providerRef: started.providerRef, status: 'PENDING' },
    });
    expect((await walletOf(user)).balance).toBe(0);
    advanceTestClock(10 * 60_000);
    await sweepWalletOperations();
    await sweepWalletOperations();
    expect((await walletOf(user)).balance).toBe(4_000);
    expect(
      (await getPrisma().walletTopUp.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('SUCCESSFUL');
    expect(await chainTypes(user.id)).toEqual(['TOPUP']);
  });

  it('completes a PENDING cash-out that nobody polled, and unblocks the wallet', async () => {
    const user = await fundedUser(10_000);
    const row = await getPrisma().$transaction((tx) =>
      createCashOut(tx, { userId: user.id, amount: 3_000, phone: user.paymentNumber }),
    );
    const started = await getProviderFor('simulator').disburse({
      amount: 3_000,
      phone: user.paymentNumber,
      externalRef: row.id,
      description: 'test',
    });
    await getPrisma().walletCashOut.update({
      where: { id: row.id },
      data: { providerRef: started.providerRef, status: 'PENDING' },
    });
    expect((await walletOf(user)).cashOutBlock?.code).toBe('CASH_OUT_IN_PROGRESS');
    advanceTestClock(10 * 60_000);
    await sweepWalletOperations();
    expect(
      (await getPrisma().walletCashOut.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('SUCCESSFUL');
    const wallet = await walletOf(user);
    expect(wallet).toMatchObject({ balance: 7_000, cashOutBlock: null });
  });
});

describe('M2: a top-up or cash-out left with a claim', () => {
  it('is resolved once for the stateless simulator: top-up credited, cash-out completed', async () => {
    const user = await fundedUser(20_000);
    const up = await getPrisma().$transaction((tx) =>
      createTopUp(tx, { userId: user.id, amount: 1_500, phone: user.paymentNumber }),
    );
    const out = await getPrisma().$transaction((tx) =>
      createCashOut(tx, { userId: user.id, amount: 2_500, phone: user.paymentNumber }),
    );
    await getPrisma().walletTopUp.update({
      where: { id: up.id },
      data: { providerRef: sendClaim() },
    });
    await getPrisma().walletCashOut.update({
      where: { id: out.id },
      data: { providerRef: sendClaim() },
    });
    // Inside the grace the sender may still be running.
    await pollTopUp(up.id);
    await pollCashOut(out.id);
    expect((await getPrisma().walletTopUp.findUniqueOrThrow({ where: { id: up.id } })).status).toBe(
      'CREATED',
    );
    advanceTestClock(120_000);
    await Promise.all([
      pollTopUp(up.id),
      pollTopUp(up.id),
      pollCashOut(out.id),
      pollCashOut(out.id),
    ]);
    await settleBackground();
    expect((await getPrisma().walletTopUp.findUniqueOrThrow({ where: { id: up.id } })).status).toBe(
      'SUCCESSFUL',
    );
    expect(
      (await getPrisma().walletCashOut.findUniqueOrThrow({ where: { id: out.id } })).status,
    ).toBe('SUCCESSFUL');
    expect((await walletOf(user)).balance).toBe(20_000 + 1_500 - 2_500);
    expect(await chainTypes(user.id)).toEqual(['TOPUP', 'CASHOUT_SENT', 'TOPUP']);
    expect(await walletProblems(user.id)).toEqual([]);
  });

  it('gives a way out for a cash-out whose answer was lost at another edge: returned once', async () => {
    const user = await fundedUser(9_000);
    const out = await getPrisma().$transaction((tx) =>
      createCashOut(tx, { userId: user.id, amount: 4_000, phone: user.paymentNumber }),
    );
    // A real operator: the cash-out is left EXPIRED with its claim, never resolved by itself.
    await getPrisma().walletCashOut.update({
      where: { id: out.id },
      data: { provider: 'campay', providerRef: sendClaim(), status: 'EXPIRED' },
    });
    expect((await walletOf(user)).cashOutBlock?.code).toBe('CASH_OUT_IN_PROGRESS');
    await expect(returnStuckCashOut(out.id)).resolves.toBe(true);
    await expect(returnStuckCashOut(out.id)).resolves.toBe(false);
    expect(await walletOf(user)).toMatchObject({ balance: 9_000, cashOutBlock: null });
    expect(await chainTypes(user.id)).toEqual(['TOPUP', 'CASHOUT_SENT', 'CASHOUT_RETURNED']);
    expect(
      (await getPrisma().walletCashOut.findUniqueOrThrow({ where: { id: out.id } })).status,
    ).toBe('FAILED');
    // A cash-out the operator confirmed is never returned.
    const done = await getPrisma().$transaction((tx) =>
      createCashOut(tx, { userId: user.id, amount: 1_000, phone: user.paymentNumber }),
    );
    await getPrisma().walletCashOut.update({
      where: { id: done.id },
      data: { status: 'SUCCESSFUL' },
    });
    await expect(returnStuckCashOut(done.id)).resolves.toBe(false);
    expect((await walletOf(user)).balance).toBe(8_000);
  });
});

describe('M3: the group reconciliation reads the rows, not the configuration', () => {
  it('stays OK in operator mode for a group paid through wallets (a rollback is not an alert)', async () => {
    const { groupId, everyone } = await walletGroup();
    for (const member of everyone) {
      const dues = await duesOf(groupId, member);
      await payFromWallet(
        groupId,
        member,
        dues.map((d) => d.id),
      );
    }
    const account = `test-${groupId}`;
    expect((await runDailyReconciliation(account)).status).toBe('OK');
    const operator = await inOperatorMode(() => runDailyReconciliation(account));
    expect(operator.status).toBe('OK');
    expect(operator.difference).toBe(0);
    expect(operator.providerBalance).toBeGreaterThan(0);
  });
});

describe('M4: a disbursement is retried and swept', () => {
  it('gives the disbursement poll the same retries as the payment poll', () => {
    registerJobs();
    expect(getJobDefinition('disbursements.poll')?.attempts).toBeGreaterThan(1);
    expect(getJobDefinition('payments.poll')?.attempts).toBeGreaterThan(1);
  });

  it('completes a wallet payout that was credited and left PENDING, and a payment left PENDING, once', async () => {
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
    await payIntoWallet(row.id, 1_000);
    await getPrisma().disbursement.update({
      where: { id: row.id },
      data: { providerRef: walletPayoutRef(row.id), status: 'PENDING' },
    });
    advanceTestClock(10 * 60_000);
    await recoverUnsentDisbursements(undefined, { groupId });
    await recoverUnsentDisbursements(undefined, { groupId });
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('SUCCESSFUL');
    expect((await walletOf(beneficiary)).balance).toBe(start + 1_000);
  });

  it('settles a wallet payment that was taken and left PENDING', async () => {
    const { groupId, admin } = await walletGroup();
    const { intent } = await recordedWalletPayment(groupId, admin);
    const before = (await walletOf(admin)).balance;
    await takePaymentFromWallet(intent.id, intent.amount);
    await getPrisma().paymentIntent.update({
      where: { id: intent.id },
      data: { providerRef: walletPaymentRef(intent.id), status: 'PENDING' },
    });
    advanceTestClock(10 * 60_000);
    await recoverUnsentPayments(undefined, { groupId });
    await settleBackground();
    expect((await intentOf(intent.id)).status).toBe('SUCCESSFUL');
    expect((await walletOf(admin)).balance).toBe(before - intent.amount);
  });
});

describe('M6: a stalled sender debits or credits nothing once the operation is over', () => {
  it('refuses to take a payment whose intent already failed, and a payout whose send was returned', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[0]!;
    const { intent } = await recordedWalletPayment(groupId, member);
    const before = (await walletOf(member)).balance;
    await getPrisma().paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'FAILED' },
    });
    const refused = await takePaymentFromWallet(intent.id, intent.amount).catch((e: unknown) => e);
    expect((refused as { refused?: boolean }).refused).toBe(true);
    expect((await walletOf(member)).balance).toBe(before);
    expect(
      await getPrisma().walletEntry.count({ where: { type: 'GROUP_PAYMENT', refId: intent.id } }),
    ).toBe(0);

    // A settled payment asked for again changes nothing and does not fail.
    const paid = await recordedWalletPayment(groupId, members[1]!);
    await takePaymentFromWallet(paid.intent.id, paid.intent.amount);
    await getPrisma().paymentIntent.update({
      where: { id: paid.intent.id },
      data: { status: 'SUCCESSFUL' },
    });
    const balance = (await walletOf(members[1]!)).balance;
    await takePaymentFromWallet(paid.intent.id, paid.intent.amount);
    expect((await walletOf(members[1]!)).balance).toBe(balance);
  });
});

describe('M6: a stale failure never returns a payout that was credited to the wallet', () => {
  it('keeps the credit and the group ledger as they are, then completes the payout once', async () => {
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
    await payIntoWallet(row.id, 1_000);
    await getPrisma().disbursement.update({
      where: { id: row.id },
      data: { providerRef: walletPayoutRef(row.id), status: 'PENDING' },
    });
    // A poll that saw "not credited" a moment earlier now reports the failure.
    await returnFailedDisbursement(row.id);
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('PENDING');
    expect((await ledgerOf(groupId)).some((t) => t.type === 'DISBURSEMENT_RETURNED')).toBe(false);
    expect((await walletOf(beneficiary)).balance).toBe(start + 1_000);
    await pollDisbursement(row.id);
    await settleBackground();
    expect(
      (await getPrisma().disbursement.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('SUCCESSFUL');
    await expectSoundLedger(groupId);
    expect((await walletOf(beneficiary)).balance).toBe(start + 1_000);
  });
});

describe('L2: deleting an account erases the numbers kept on its wallet operations', () => {
  it('replaces phoneSnapshot on top-ups and cash-outs', async () => {
    const user = await fundedUser(5_000);
    const out = await api(user).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    await confirm(user, out.body.action.id);
    const phone = user.paymentNumber;
    const card = await api(user).post('/v1/me/account-deletion');
    expect(card.status).toBe(201);
    expect((await confirm(user, card.body.action.id, TEST_PIN)).status).toBe(200);
    const rows = [
      ...(await getPrisma().walletTopUp.findMany({ where: { wallet: { userId: user.id } } })),
      ...(await getPrisma().walletCashOut.findMany({ where: { wallet: { userId: user.id } } })),
    ];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.phoneSnapshot).not.toBe(phone);
    expect(rows.every((r) => r.phoneSnapshot === 'deleted')).toBe(true);
    void deleteAccountAsDeveloper;
  });
});

describe('L3: a hold of 0 hours means no hold', () => {
  it('does not apply the 48 hour default to a group whose rule says 0', async () => {
    const { groupId, members } = await walletGroup();
    const member = members[0]!;
    const ruleSet = await getPrisma().ruleSet.findFirstOrThrow({
      where: { groupId },
      orderBy: { version: 'desc' },
    });
    await getPrisma().ruleSet.update({
      where: { id: ruleSet.id },
      data: { params: { ...(ruleSet.params as object), numberChangeHoldHours: 0 } },
    });
    const old = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: member.id, activeTo: null },
    });
    const now = clock.now();
    await getPrisma().paymentNumber.update({ where: { id: old.id }, data: { activeTo: now } });
    await getPrisma().paymentNumber.create({
      data: { userId: member.id, number: await freshPhone(), operator: 'MTN', activeFrom: now },
    });
    expect((await walletOf(member)).cashOutBlock).toBeNull();
  });
});

describe('L7: wallet top-ups and cash-outs are refused with a real operator (fees not modelled)', () => {
  it('answers WALLET_NOT_AVAILABLE when the edge is CamPay', async () => {
    const user = await fundedUser(5_000);
    const saved = {
      funds: process.env.GROUP_FUNDS,
      edge: process.env.PAYMENT_PROVIDER,
      token: process.env.CAMPAY_ACCESS_TOKEN,
    };
    process.env.GROUP_FUNDS = 'operator';
    process.env.PAYMENT_PROVIDER = 'campay';
    process.env.CAMPAY_ACCESS_TOKEN = 'token-for-tests';
    resetEnvCache();
    resetPaymentProviderForTests();
    try {
      const up = await api(user).post('/v1/me/wallet/top-ups', { amount: 1_000 });
      expect(up.status).toBe(409);
      expect(up.body.code).toBe('WALLET_NOT_AVAILABLE');
      const out = await api(user).post('/v1/me/wallet/cash-outs', { amount: 1_000 });
      expect(out.body.code).toBe('WALLET_NOT_AVAILABLE');
    } finally {
      process.env.GROUP_FUNDS = saved.funds;
      process.env.PAYMENT_PROVIDER = saved.edge;
      if (saved.token === undefined) delete process.env.CAMPAY_ACCESS_TOKEN;
      else process.env.CAMPAY_ACCESS_TOKEN = saved.token;
      resetEnvCache();
      resetPaymentProviderForTests();
    }
  });
});

describe('P1: the operator route returns a stuck cash-out with its own secret and leaves a line', () => {
  const OPS = 'o'.repeat(40);

  async function stuck() {
    const user = await fundedUser(9_000);
    const out = await getPrisma().$transaction((tx) =>
      createCashOut(tx, { userId: user.id, amount: 4_000, phone: user.paymentNumber }),
    );
    await getPrisma().walletCashOut.update({
      where: { id: out.id },
      data: { provider: 'campay', providerRef: sendClaim(), status: 'EXPIRED' },
    });
    return { user, out };
  }

  async function withOps<T>(secret: string | undefined, fn: () => Promise<T>): Promise<T> {
    const before = {
      ops: process.env.WALLET_OPS_SECRET,
      refund: process.env.DISBURSEMENT_REFUND_SECRET,
    };
    if (secret === undefined) delete process.env.WALLET_OPS_SECRET;
    else process.env.WALLET_OPS_SECRET = secret;
    process.env.DISBURSEMENT_REFUND_SECRET = 'refund-secret-for-tests-0123456789-abcdef';
    resetEnvCache();
    try {
      return await fn();
    } finally {
      if (before.ops === undefined) delete process.env.WALLET_OPS_SECRET;
      else process.env.WALLET_OPS_SECRET = before.ops;
      if (before.refund === undefined) delete process.env.DISBURSEMENT_REFUND_SECRET;
      else process.env.DISBURSEMENT_REFUND_SECRET = before.refund;
      resetEnvCache();
    }
  }

  const post = (id: string, secret?: string) => {
    const req = request(testApp()).post(`/ops/wallet/cash-outs/${id}/return`);
    return secret ? req.set('Authorization', `Bearer ${secret}`) : req;
  };

  it('does not exist while no operator secret is set', async () => {
    const { out } = await stuck();
    await withOps(undefined, async () => {
      expect((await post(out.id, OPS)).status).toBe(404);
    });
  });

  it('refuses another secret, the refund callback’s included, and the wrong one', async () => {
    const { out } = await stuck();
    await withOps(OPS, async () => {
      expect((await post(out.id)).status).toBe(401);
      expect((await post(out.id, 'x'.repeat(40))).status).toBe(401);
      expect((await post(out.id, 'refund-secret-for-tests-0123456789-abcdef')).status).toBe(401);
    });
    expect(
      (await getPrisma().walletCashOut.findUniqueOrThrow({ where: { id: out.id } })).status,
    ).toBe('EXPIRED');
  });

  it('returns the money once and writes one audit line with ids only', async () => {
    const { user, out } = await stuck();
    await withOps(OPS, async () => {
      expect((await post(out.id, OPS)).status).toBe(201);
      expect((await post(out.id, OPS)).status).toBe(200);
    });
    expect((await walletOf(user)).balance).toBe(9_000);
    const lines = await getPrisma().auditLog.findMany({
      where: { action: 'wallet.cashout.returned_by_operator', target: `WalletCashOut:${out.id}` },
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.actorUserId).toBeNull();
    expect(JSON.stringify(lines[0]!.details)).not.toContain(user.paymentNumber);
  });
});

describe('P3: a deleted account is not told about the wallet check', () => {
  it('notifies the owners of live wallets only, once, when the check turns ALERT', async () => {
    const live = await fundedUser(2_000);
    const gone = await signUp();
    const goneWallet = await getPrisma().wallet.create({ data: { userId: gone.id } });
    await getPrisma().user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    expect((await runWalletCheck()).status).toBe('OK');
    const stray = await getPrisma().walletTopUp.create({
      data: {
        walletId: goneWallet.id,
        amount: 333,
        phoneSnapshot: 'deleted',
        provider: 'simulator',
        status: 'SUCCESSFUL',
      },
    });
    try {
      expect((await runWalletCheck()).status).toBe('ALERT');
      const told = (userId: string) =>
        getPrisma().notification.count({
          where: { userId, category: 'SECURITY', titleEn: 'Wallet check' },
        });
      expect(await told(live.id)).toBe(1);
      expect(await told(gone.id)).toBe(0);
    } finally {
      await getPrisma().walletTopUp.update({ where: { id: stray.id }, data: { status: 'FAILED' } });
    }
    expect((await runWalletCheck()).status).toBe('OK');
    // Each check reads every wallet of the test database, which grows run after run.
  }, 120_000);
});
