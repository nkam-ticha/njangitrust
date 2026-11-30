// Telling the member how a top-up or cash-out ended (D44): the card moves to DONE or FAILED, and a
// MONEY notification says so. Called after the operation's own transaction has committed.
import { bilingual, formatXAF } from '@njangi/shared';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { AfterCommit } from '../../lib/after-commit';
import { getPrisma, type Db } from '../../lib/prisma';
import { createNotifications } from '../notifications';
import { completePendingAction } from '../pending-actions';

async function actionOf(resultRef: string): Promise<string | null> {
  const action = await getPrisma().pendingAction.findFirst({
    where: { resultRef, status: 'CONFIRMED' },
    select: { id: true },
  });
  return action?.id ?? null;
}

const amountIn = (amount: number) => ({
  fr: formatXAF(amount, 'fr'),
  en: formatXAF(amount, 'en'),
});

export async function finishOperation(
  resultRef: string,
  outcome:
    | { status: 'DONE'; kind: 'TOP_UP' | 'CASH_OUT'; userId: string; amount: number }
    | { status: 'FAILED'; kind: 'TOP_UP' | 'CASH_OUT' },
  db: Db = getPrisma(),
): Promise<void> {
  const id = await actionOf(resultRef);
  if (outcome.status === 'FAILED') {
    if (id) {
      const failed =
        outcome.kind === 'TOP_UP' ? walletTexts.topUpFailed : walletTexts.cashOutFailed;
      await completePendingAction(id, {
        status: 'FAILED',
        failureCode: 'WALLET_OPERATION_FAILED',
        failureText: failed,
      });
    }
    return;
  }
  const summary = bilingual(
    outcome.kind === 'TOP_UP' ? walletTexts.topUpDone : walletTexts.cashOutDone,
    { amount: amountIn(outcome.amount) },
  );
  if (id) await completePendingAction(id, { status: 'DONE', resultRef, summary });
  const effects = new AfterCommit();
  await createNotifications(
    [
      {
        userId: outcome.userId,
        category: 'MONEY',
        title:
          outcome.kind === 'TOP_UP' ? walletTexts.notifyTopUpTitle : walletTexts.notifyCashOutTitle,
        body: bilingual(
          outcome.kind === 'TOP_UP' ? walletTexts.notifyTopUpBody : walletTexts.notifyCashOutBody,
          {
            amount: amountIn(outcome.amount),
          },
        ),
        deepLink: '/wallet',
      },
    ],
    effects,
    db,
  );
  await effects.run();
}
