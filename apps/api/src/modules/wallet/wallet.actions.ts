// WALLET_TOP_UP and WALLET_CASH_OUT (D44, rule 5): L1 cards, user-level (no group). Nothing moves
// until the member taps; at execute the wallet is locked and the card is built again, so what is
// sent is exactly the card the member confirmed.
import { validateCashOut, validateTopUp } from '@njangi/rules';
import { bilingual, formatXAF, maskNumber, type Bilingual } from '@njangi/shared';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { z } from 'zod';
import { getEnv } from '../../config/env';
import type { ActionContext } from '../pending-actions';
import { assertSamePreview, defineActionHandler } from '../pending-actions';
import { createCashOut, submitCashOut } from './wallet.cashouts';
import { insufficientError, walletError } from './wallet.errors';
import { InsufficientWalletError, lockWallet } from './wallet.ledger';
import { cashOutRefusalToError, topUpRefusalToError } from './wallet.refusals';
import { loadWalletState } from './wallet.state';
import { createTopUp, submitTopUp } from './wallet.topups';

const operatorLabel = (operator: string) =>
  operator === 'ORANGE' ? 'Orange' : operator === 'MTN' ? 'MTN' : 'Mobile Money';

interface CardTexts {
  title: Bilingual;
  line: Bilingual;
  note: Bilingual;
  button: Bilingual;
}

/** The card: the amount, the own masked number with its operator, and the total. */
function card(texts: CardTexts, amount: number, number: { number: string; operator: string }) {
  return {
    title: texts.title,
    lines: [{ label: texts.line, amount }],
    total: amount,
    notes: [
      bilingual(texts.note, {
        operator: operatorLabel(number.operator),
        number: maskNumber(number.number),
      }),
    ],
    confirmLabel: bilingual(texts.button, {
      amount: { fr: formatXAF(amount, 'fr'), en: formatXAF(amount, 'en') },
    }),
  };
}

const TOP_UP: CardTexts = {
  title: walletTexts.topUpTitle,
  line: walletTexts.topUpLine,
  note: walletTexts.topUpNote,
  button: walletTexts.topUpButton,
};
const CASH_OUT: CardTexts = {
  title: walletTexts.cashOutTitle,
  line: walletTexts.cashOutLine,
  note: walletTexts.cashOutNote,
  button: walletTexts.cashOutButton,
};

const topUpArgs = z.strictObject({ amount: z.number() });

/** L7: a real operator's fees are not modelled in the wallet books, so no top-up or cash-out. */
function assertEdgeModelled(): void {
  if (getEnv().PAYMENT_PROVIDER === 'campay') throw walletError('WALLET_NOT_AVAILABLE');
}

async function prepareTopUp(ctx: ActionContext, a: z.infer<typeof topUpArgs>) {
  assertEdgeModelled();
  const check = validateTopUp({ amount: a.amount });
  if (!check.ok) throw topUpRefusalToError(check);
  const number = await ctx.db.paymentNumber.findFirst({
    where: { userId: ctx.userId, activeTo: null },
  });
  if (!number) throw walletError('WALLET_PAYMENT_NUMBER_MISSING');
  return { amount: check.amount, number, card: card(TOP_UP, check.amount, number) };
}

export const walletTopUpHandler = defineActionHandler({
  type: 'WALLET_TOP_UP',
  level: 'L1',
  args: topUpArgs,
  async prepare(ctx, a) {
    return (await prepareTopUp(ctx, a)).card;
  },
  async execute(ctx, a) {
    await lockWallet(ctx.db, ctx.userId);
    const fresh = await prepareTopUp(ctx, a);
    assertSamePreview(ctx.preview, fresh.card);
    const row = await createTopUp(ctx.db, {
      userId: ctx.userId,
      amount: fresh.amount,
      phone: fresh.number.number,
    });
    ctx.afterCommit(() => submitTopUp(row.id));
    return { outcome: 'processing', resultRef: row.id, summary: null };
  },
});

const cashOutArgs = z.strictObject({
  amount: z.union([z.number(), z.literal('ALL')]),
});

async function prepareCashOut(ctx: ActionContext, a: z.infer<typeof cashOutArgs>) {
  assertEdgeModelled();
  const state = await loadWalletState(ctx.db, ctx.userId);
  const check = validateCashOut({ ...state.cashOut, amount: a.amount });
  if (!check.ok) throw cashOutRefusalToError(check);
  if (!state.number) throw walletError('WALLET_PAYMENT_NUMBER_MISSING');
  return {
    amount: check.amount,
    number: state.number,
    card: card(CASH_OUT, check.amount, state.number),
  };
}

export const walletCashOutHandler = defineActionHandler({
  type: 'WALLET_CASH_OUT',
  level: 'L1',
  args: cashOutArgs,
  async prepare(ctx, a) {
    return (await prepareCashOut(ctx, a)).card;
  },
  async execute(ctx, a) {
    // The wallet first: the balance, the hold and "one at a time" are read under its lock.
    await lockWallet(ctx.db, ctx.userId);
    const fresh = await prepareCashOut(ctx, a);
    assertSamePreview(ctx.preview, fresh.card);
    let row;
    try {
      row = await createCashOut(ctx.db, {
        userId: ctx.userId,
        amount: fresh.amount,
        phone: fresh.number.number,
      });
    } catch (error) {
      if (error instanceof InsufficientWalletError)
        throw insufficientError({ balance: error.balance, shortfall: error.shortfall });
      throw error;
    }
    ctx.afterCommit(() => submitCashOut(row.id));
    return { outcome: 'processing', resultRef: row.id, summary: null };
  },
});
