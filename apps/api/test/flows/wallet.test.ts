// The member wallet (D44): top-ups, cash-outs, limits, the hold and the pause, the wallet's own
// chain, the history, and the daily wallet check. Group money is in wallet-groups.test.ts.
import {
  WALLET_CASH_OUT_MIN as RULES_CASH_OUT_MIN,
  WALLET_TOP_UP_MIN as RULES_TOP_UP_MIN,
  WALLET_TX_LIMIT as RULES_TX_LIMIT,
  verifyWalletChain,
  walletBalance,
} from '@njangi/rules';
import {
  WALLET_CASH_OUT_MIN,
  WALLET_ERROR_CODES,
  WALLET_TOP_UP_MIN,
  WALLET_TX_LIMIT,
  walletEntriesResponseSchema,
  walletResponseSchema,
} from '@njangi/shared/contracts/wallet';
import { afterEach, describe, expect, it } from 'vitest';
import { clock } from '../../src/lib/clock';
import { settleBackground } from '../../src/jobs/dispatch';
import { isAppError } from '../../src/lib/errors';
import { getPrisma } from '../../src/lib/prisma';
import {
  type PaymentProvider,
  ProviderRefusal,
  resetPaymentProviderForTests,
  setPaymentProviderForTests,
} from '../../src/modules/providers';
import {
  pollCashOut,
  pollTopUp,
  requestCashOut,
  requestTopUp,
  runWalletCheck,
  submitTopUp,
} from '../../src/modules/wallet';
import { api } from '../helpers/client';
import { confirm, freshPhone, signUp } from '../helpers/factories';
import { fundedUser, storedChain, topUp, walletOf, walletProblems } from '../helpers/wallet-flows';
import { useWalletMode, withEdge } from '../helpers/wallet-env';

useWalletMode();

afterEach(() => resetPaymentProviderForTests());

const asker = (user: { id: string }) => ({ userId: user.id, lang: 'en' as const });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'NO_ERROR';
}

describe('the limits are one set of figures', () => {
  it('has the same constants in the rules and in the shared contract', () => {
    expect(RULES_TX_LIMIT).toBe(WALLET_TX_LIMIT);
    expect(RULES_TOP_UP_MIN).toBe(WALLET_TOP_UP_MIN);
    expect(RULES_CASH_OUT_MIN).toBe(WALLET_CASH_OUT_MIN);
    expect(WALLET_ERROR_CODES).toContain('WALLET_INSUFFICIENT');
  });
});

describe('topping up (always successful, at once)', () => {
  it('is credited when the confirm request returns, with a card that names no full number', async () => {
    const user = await signUp();
    const card = await api(user).post('/v1/me/wallet/top-ups', { amount: 50_000 });
    expect(card.status).toBe(201);
    expect(card.body.action).toMatchObject({ type: 'WALLET_TOP_UP', level: 'L1', groupId: null });
    expect(card.body.action.preview.total).toBe(50_000);
    expect(JSON.stringify(card.body)).not.toContain(user.paymentNumber);
    expect(await walletOf(user)).toMatchObject({ balance: 0 });

    const done = await confirm(user, card.body.action.id);
    expect(done.status).toBe(200);
    expect(done.body.action.status).toBe('DONE');
    const wallet = await walletOf(user);
    expect(wallet.balance).toBe(50_000);
    expect(walletResponseSchema.parse({ wallet })).toBeDefined();
    const row = await getPrisma().walletTopUp.findFirstOrThrow({
      where: { wallet: { userId: user.id } },
    });
    expect(row).toMatchObject({ status: 'SUCCESSFUL', provider: 'simulator', amount: 50_000 });
    expect(await walletProblems(user.id)).toEqual([]);
  });

  it('is booked once: a second confirm, a second submit and a second poll change nothing', async () => {
    const user = await signUp();
    const { card, done } = await topUp(user, 12_000);
    const again = await api(user).post(`/v1/pending-actions/${card.body.action.id}/confirm`, {});
    expect(again.status).toBeGreaterThanOrEqual(400);
    const id = String(done.body.action.result.ref);
    await submitTopUp(id);
    await pollTopUp(id);
    await settleBackground();
    expect((await walletOf(user)).balance).toBe(12_000);
    expect(
      await getPrisma().walletEntry.count({
        where: { wallet: { userId: user.id }, type: 'TOPUP' },
      }),
    ).toBe(1);
  });

  it('refuses 24, 1 000 001 and a fraction of a franc, on the route and in the service', async () => {
    const user = await signUp();
    for (const amount of [24, 1_000_001, 100.5, 0, -10]) {
      const res = await api(user).post('/v1/me/wallet/top-ups', { amount });
      expect(res.status).toBe(400);
    }
    expect(await codeOf(requestTopUp(asker(user), 24))).toBe('WALLET_AMOUNT_TOO_SMALL');
    expect(await codeOf(requestTopUp(asker(user), 1_000_001))).toBe('WALLET_LIMIT_EXCEEDED');
    expect(await codeOf(requestTopUp(asker(user), 100.5))).toBe('VALIDATION_FAILED');
    // The bounds themselves are fine.
    await expect(requestTopUp(asker(user), 25)).resolves.toBeDefined();
    await expect(requestTopUp(asker(user), 1_000_000)).resolves.toBeDefined();
  });

  it('refuses a top-up without a payment number, in both languages', async () => {
    const user = await signUp();
    await getPrisma().paymentNumber.updateMany({
      where: { userId: user.id, activeTo: null },
      data: { activeTo: new Date() },
    });
    const res = await api(user).post('/v1/me/wallet/top-ups', { amount: 1_000 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WALLET_PAYMENT_NUMBER_MISSING');
    expect(res.body.messageFr).toMatch(/numéro/);
    expect(res.body.messageEn).toMatch(/number/);
    const wallet = await walletOf(user);
    expect(wallet.paymentNumber).toBeNull();
    expect(wallet.cashOutBlock).toEqual({ code: 'NO_PAYMENT_NUMBER', until: null });
    expect(wallet.cashOutMax).toBe(0);
  });

  it('tells the member with a MONEY notification', async () => {
    const user = await signUp();
    await topUp(user, 3_000);
    const rows = await getPrisma().notification.findMany({ where: { userId: user.id } });
    const note = rows.find((n) => n.titleEn === 'Top-up received');
    expect(note).toMatchObject({ category: 'MONEY', deepLink: '/wallet' });
    expect(note?.bodyEn).toMatch(/3,000.FCFA/);
  });

  it('fails cleanly when the operator refuses: nothing is added', async () => {
    const user = await signUp();
    setPaymentProviderForTests({
      requestPayment: () => Promise.reject(new ProviderRefusal('NO')),
    } as unknown as PaymentProvider);
    const { done } = await topUp(user, 5_000);
    // The confirmation answers before the failure is known to the member; the card says it next.
    const card = (await api(user).get(`/v1/pending-actions/${done.body.action.id}`)).body.action;
    expect(card.status).toBe('FAILED');
    expect(card.failure.key).toBe('declined');
    expect((await walletOf(user)).balance).toBe(0);
    expect(
      await getPrisma().walletTopUp.findFirstOrThrow({ where: { wallet: { userId: user.id } } }),
    ).toMatchObject({ status: 'FAILED' });
  });

  it('never sends a request twice when the answer is lost (rule 8)', () =>
    withEdge('mock', async () => {
      const user = await signUp();
      let calls = 0;
      const lost = {
        requestPayment: () => {
          calls += 1;
          return Promise.reject(new Error('timeout'));
        },
      } as unknown as PaymentProvider;
      setPaymentProviderForTests(lost);
      const { done } = await topUp(user, 5_000);
      expect(done.body.action.status).toBe('CONFIRMED');
      const id = String(done.body.action.result.ref);
      await pollTopUp(id);
      await pollTopUp(id);
      expect(calls).toBe(1);
      expect((await getPrisma().walletTopUp.findUniqueOrThrow({ where: { id } })).status).toBe(
        'EXPIRED',
      );
      expect((await walletOf(user)).balance).toBe(0);
    }));
});

describe('cashing out to the member’s own number', () => {
  it('takes the money first and completes at once', async () => {
    const user = await fundedUser(100_000);
    const card = await api(user).post('/v1/me/wallet/cash-outs', { amount: 30_000 });
    expect(card.status).toBe(201);
    expect(card.body.action.type).toBe('WALLET_CASH_OUT');
    expect(card.body.action.preview.total).toBe(30_000);
    const done = await confirm(user, card.body.action.id);
    expect(done.body.action.status).toBe('DONE');
    expect((await walletOf(user)).balance).toBe(70_000);
    const row = await getPrisma().walletCashOut.findFirstOrThrow({
      where: { wallet: { userId: user.id } },
    });
    expect(row.status).toBe('SUCCESSFUL');
    const history = walletEntriesResponseSchema.parse(
      (await api(user).get('/v1/me/wallet/entries')).body,
    );
    expect(history.entries.map((e) => [e.type, e.amount, e.balanceAfter])).toEqual([
      ['CASHOUT_SENT', -30_000, 70_000],
      ['TOPUP', 100_000, 100_000],
    ]);
    expect(history.nextBefore).toBeNull();
    const note = await getPrisma().notification.findFirst({
      where: { userId: user.id, titleEn: 'Cash-out to Mobile Money done' },
    });
    expect(note?.category).toBe('MONEY');
    expect(await walletProblems(user.id)).toEqual([]);
  });

  it('cashes out everything with ALL, then has nothing to cash out', async () => {
    const user = await fundedUser(40_000);
    const card = await api(user).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    expect(card.body.action.preview.total).toBe(40_000);
    expect((await confirm(user, card.body.action.id)).body.action.status).toBe('DONE');
    expect((await walletOf(user)).balance).toBe(0);
    const again = await api(user).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('WALLET_INSUFFICIENT');
  });

  it('refuses more than the balance with the shortfall, below the minimum and above the limit', async () => {
    const user = await fundedUser(5_000);
    const more = await api(user).post('/v1/me/wallet/cash-outs', { amount: 7_500 });
    expect(more.status).toBe(409);
    expect(more.body.code).toBe('WALLET_INSUFFICIENT');
    expect(more.body.details).toEqual({ balance: 5_000, shortfall: 2_500 });
    expect(await codeOf(requestCashOut(asker(user), 99))).toBe('WALLET_AMOUNT_TOO_SMALL');
    expect(await codeOf(requestCashOut(asker(user), 1_000_001))).toBe('WALLET_LIMIT_EXCEEDED');
    const route = await api(user).post('/v1/me/wallet/cash-outs', { amount: 99 });
    expect(route.status).toBe(400);
  });

  it('is held after a payment number change, but topping up still works', async () => {
    const user = await fundedUser(20_000);
    const old = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: user.id, activeTo: null },
    });
    const now = clock.now();
    await getPrisma().paymentNumber.update({ where: { id: old.id }, data: { activeTo: now } });
    await getPrisma().paymentNumber.create({
      data: { userId: user.id, number: await freshPhone(), operator: 'MTN', activeFrom: now },
    });
    const wallet = await walletOf(user);
    expect(wallet.cashOutBlock?.code).toBe('HOLD_ACTIVE');
    expect(Date.parse(wallet.cashOutBlock!.until!)).toBeGreaterThan(now.getTime());
    expect(wallet.cashOutMax).toBe(0);
    const res = await api(user).post('/v1/me/wallet/cash-outs', { amount: 1_000 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WALLET_CASH_OUT_HELD');
    expect(res.body.details.until).toBe(wallet.cashOutBlock!.until);
    const { done } = await topUp(user, 1_000);
    expect(done.body.action.status).toBe('DONE');
  });

  it('allows one at a time', async () => {
    const user = await fundedUser(20_000);
    const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId: user.id } });
    const open = await getPrisma().walletCashOut.create({
      data: { walletId: wallet.id, amount: 100, phoneSnapshot: user.paymentNumber, provider: 'x' },
    });
    try {
      const res = await api(user).post('/v1/me/wallet/cash-outs', { amount: 1_000 });
      expect(res.body.code).toBe('WALLET_CASH_OUT_IN_PROGRESS');
      expect((await walletOf(user)).cashOutBlock?.code).toBe('CASH_OUT_IN_PROGRESS');
    } finally {
      await getPrisma().walletCashOut.update({
        where: { id: open.id },
        data: { status: 'FAILED' },
      });
    }
  });

  it('puts the money back when the operator refuses (CASHOUT_RETURNED)', async () => {
    const user = await fundedUser(10_000);
    setPaymentProviderForTests({
      disburse: () => Promise.reject(new ProviderRefusal('NO')),
    } as unknown as PaymentProvider);
    const card = await api(user).post('/v1/me/wallet/cash-outs', { amount: 4_000 });
    const done = await confirm(user, card.body.action.id);
    const failed = (await api(user).get(`/v1/pending-actions/${done.body.action.id}`)).body.action;
    expect(failed.status).toBe('FAILED');
    expect(failed.failure.code).toBe('WALLET_OPERATION_FAILED');
    expect((await walletOf(user)).balance).toBe(10_000);
    const types = (
      await storedChain(
        (await getPrisma().wallet.findUniqueOrThrow({ where: { userId: user.id } })).id,
        user.id,
      )
    ).map((e) => e.type);
    expect(types).toEqual(['TOPUP', 'CASHOUT_SENT', 'CASHOUT_RETURNED']);
    const row = await getPrisma().walletCashOut.findFirstOrThrow({
      where: { wallet: { userId: user.id } },
    });
    expect(row.status).toBe('FAILED');
    // Polling again never returns it twice.
    await pollCashOut(row.id);
    expect((await walletOf(user)).balance).toBe(10_000);
    expect(await walletProblems(user.id)).toEqual([]);
  });

  it('does not send again when the answer is lost, and keeps the money taken (rule 8)', async () => {
    const user = await fundedUser(10_000);
    await withEdge('mock', async () => {
      let calls = 0;
      setPaymentProviderForTests({
        disburse: () => {
          calls += 1;
          return Promise.reject(new Error('timeout'));
        },
      } as unknown as PaymentProvider);
      const card = await api(user).post('/v1/me/wallet/cash-outs', { amount: 4_000 });
      await confirm(user, card.body.action.id);
      const row = await getPrisma().walletCashOut.findFirstOrThrow({
        where: { wallet: { userId: user.id } },
      });
      await pollCashOut(row.id);
      await pollCashOut(row.id);
      expect(calls).toBe(1);
      expect(
        (await getPrisma().walletCashOut.findUniqueOrThrow({ where: { id: row.id } })).status,
      ).toBe('EXPIRED');
      const wallet = await walletOf(user);
      expect(wallet.balance).toBe(6_000);
      expect(wallet.pendingCashOuts).toBe(4_000);
      expect(wallet.cashOutBlock?.code).toBe('CASH_OUT_IN_PROGRESS');
      // Leave the shared database sound for the daily check.
      await getPrisma().walletCashOut.update({
        where: { id: row.id },
        data: { status: 'SUCCESSFUL' },
      });
    });
  });
});

describe('the wallet chain (rule 3, D44)', () => {
  it('verifies, and a tampered copy of any field is found at its entry', async () => {
    const user = await fundedUser(60_000);
    await api(user)
      .post('/v1/me/wallet/cash-outs', { amount: 1_000 })
      .then((card) => confirm(user, card.body.action.id));
    const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId: user.id } });
    const chain = await storedChain(wallet.id, user.id);
    expect(chain).toHaveLength(2);
    expect(walletBalance(chain)).toBe(59_000);
    expect(await walletProblems(user.id)).toEqual([]);
    const tampered = chain.map((e) => ({ ...e }));
    tampered[0] = { ...tampered[0]!, amount: 600_000 };
    expect(verifyWalletChain(user.id, tampered).every((p) => p.seq === 1)).toBe(true);
    expect(verifyWalletChain(user.id, tampered).length).toBeGreaterThan(0);
  });

  it('pages the history newest first with before and limit', async () => {
    const user = await signUp();
    for (const amount of [1_000, 2_000, 3_000]) await topUp(user, amount);
    const first = (await api(user).get('/v1/me/wallet/entries?limit=2')).body;
    expect(first.entries.map((e: { amount: number }) => e.amount)).toEqual([3_000, 2_000]);
    expect(first.nextBefore).toBe(2);
    const second = (await api(user).get(`/v1/me/wallet/entries?limit=2&before=${first.nextBefore}`))
      .body;
    expect(
      second.entries.map((e: { amount: number; balanceAfter: number }) => [
        e.amount,
        e.balanceAfter,
      ]),
    ).toEqual([[1_000, 1_000]]);
    expect(second.nextBefore).toBeNull();
    expect((await api(user).get('/v1/me/wallet/entries?before=1')).status).toBe(400);
  });

  it('shows nobody else’s wallet', async () => {
    const a = await fundedUser(9_000);
    const b = await signUp();
    expect((await walletOf(b)).balance).toBe(0);
    expect((await api(b).get('/v1/me/wallet/entries')).body.entries).toEqual([]);
    expect((await walletOf(a)).balance).toBe(9_000);
    expect((await api(null).get('/v1/me/wallet')).status).toBe(401);
  });
});

describe('the daily wallet check (06:00 Douala)', () => {
  it('is OK when the wallets and the edge agree, and an ALERT pauses cash-outs until the next OK', async () => {
    const user = await fundedUser(25_000);
    const ok = await runWalletCheck();
    expect(ok.status).toBe('OK');
    expect(ok.walletsChecked).toBeGreaterThan(0);

    // A difference: the edge says it holds a top-up that no wallet entry records.
    const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId: user.id } });
    const stray = await getPrisma().walletTopUp.create({
      data: {
        walletId: wallet.id,
        amount: 777,
        phoneSnapshot: user.paymentNumber,
        provider: 'simulator',
        status: 'SUCCESSFUL',
      },
    });
    try {
      const alert = await runWalletCheck();
      expect(alert.status).toBe('ALERT');
      expect(alert.problems).toMatchObject({ difference: 777 });
      const paused = await api(user).post('/v1/me/wallet/cash-outs', { amount: 1_000 });
      expect(paused.status).toBe(409);
      expect(paused.body.code).toBe('WALLET_CASH_OUT_PAUSED');
      expect((await walletOf(user)).cashOutBlock?.code).toBe('CHECK_ALERT');
      // Payments and top-ups are not paused.
      expect((await topUp(user, 1_000)).done.body.action.status).toBe('DONE');
    } finally {
      await getPrisma().walletTopUp.update({ where: { id: stray.id }, data: { status: 'FAILED' } });
    }
    expect((await runWalletCheck()).status).toBe('OK');
    expect((await walletOf(user)).cashOutBlock).toBeNull();
    // Each check reads every wallet of the test database, which grows run after run.
  }, 120_000);

  it('writes one run per check, with totals and no personal data', async () => {
    const user = await fundedUser(1_000);
    const before = await getPrisma().walletCheckRun.count();
    const run = await runWalletCheck();
    expect(run.status).toBe('OK');
    expect(await getPrisma().walletCheckRun.count()).toBe(before + 1);
    expect(JSON.stringify(run.problems)).not.toContain(user.paymentNumber);
    expect(await walletProblems(user.id)).toEqual([]);
  }, 120_000);
});
