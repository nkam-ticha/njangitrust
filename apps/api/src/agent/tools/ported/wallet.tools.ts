// The member's wallet tools (D44): read it, and prepare a top-up or a cash-out card. Private chat
// only; the wallet is the member's own. Each acts as `ctx` through the wallet module's services (the
// same as the routes), returns amounts already formatted and never a phone number (rule 7).
import { formatDateTime, formatXAF } from '@njangi/shared';
import {
  readWallet,
  readWalletEntries,
  requestCashOut,
  requestTopUp,
} from '../../../modules/wallet';
import { ok, prepared } from '../outcomes';
import { SPECS } from '../specs';
import { implement } from '../types';

/** The latest movements the model sees: enough to answer "what happened", short to stay small. */
const RECENT = 5;

export const walletTools = [
  implement(SPECS.get_wallet, async (ctx) => {
    const [wallet, recent] = await Promise.all([
      readWallet(ctx.userId),
      readWalletEntries(ctx.userId, { limit: RECENT }),
    ]);
    const money = (amount: number) => formatXAF(amount, ctx.lang);
    return ok({
      balance: money(wallet.balance),
      ...(wallet.pendingTopUps > 0 ? { topUpsInProgress: money(wallet.pendingTopUps) } : {}),
      ...(wallet.pendingCashOuts > 0 ? { cashOutsInProgress: money(wallet.pendingCashOuts) } : {}),
      canCashOutNow: money(wallet.cashOutMax),
      ...(wallet.cashOutBlock
        ? {
            cashOutBlocked: wallet.cashOutBlock.code,
            ...(wallet.cashOutBlock.until
              ? { cashOutBlockedUntil: formatDateTime(wallet.cashOutBlock.until, ctx.lang) }
              : {}),
          }
        : {}),
      limits: {
        perTopUpOrCashOut: money(wallet.limits.perTransactionMax),
        smallestTopUp: money(wallet.limits.topUpMin),
        smallestCashOut: money(wallet.limits.cashOutMin),
      },
      paymentNumberOperator: wallet.paymentNumber?.operator ?? null,
      fees: money(0),
      latest: recent.entries.map((entry) => ({
        when: formatDateTime(entry.occurredAt, ctx.lang),
        what: entry.description[ctx.lang],
        amount: `${entry.amount > 0 ? '+' : '-'}${money(Math.abs(entry.amount))}`,
        ...(entry.group ? { group: entry.group.name } : {}),
      })),
    });
  }),
  implement(SPECS.top_up_wallet, async (ctx, a) =>
    prepared(
      await requestTopUp({ userId: ctx.userId, lang: ctx.lang }, a.amount, 'AGENT'),
      ctx.lang,
    ),
  ),
  implement(SPECS.cash_out_wallet, async (ctx, a) =>
    prepared(
      await requestCashOut(
        { userId: ctx.userId, lang: ctx.lang },
        a.all ? 'ALL' : (a.amount as number),
        'AGENT',
      ),
      ctx.lang,
    ),
  ),
];
