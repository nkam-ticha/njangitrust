// Giving a wallet payment back (D44, H1). A payment is taken from the wallet in its own transaction
// (GROUP_PAYMENT); when the group then cannot book it for a permanent reason, or the payment ends
// FAILED or EXPIRED with its debit booked, the wallet ledger books GROUP_PAYMENT_REVERSED, the
// exact negation, and the payment is marked FAILED in the same transaction. Idempotent on the
// payment's id. Lock order: the payment row, then the wallet.
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { getPrisma } from '../../lib/prisma';
import { completePendingAction } from '../pending-actions';
import { PAYMENT_REF_TYPE } from './wallet.group-money';
import { appendWalletEntry } from './wallet.ledger';

/** Failure code of the card of a payment that was given back; the app maps it to a message. */
export const PAYMENT_REVERSED_CODE = 'WALLET_PAYMENT_REVERSED';

/**
 * Marks the wallet payment FAILED and, when its debit is booked, books the reversal, once.
 * Returns true when the wallet was credited back by this call. A payment already settled is left
 * alone.
 */
export async function reverseWalletPayment(intentId: string): Promise<boolean> {
  const db = getPrisma();
  const outcome = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PaymentIntent" WHERE "id" = ${intentId}::uuid FOR UPDATE`;
    const intent = await tx.paymentIntent.findUnique({
      where: { id: intentId },
      select: {
        status: true,
        provider: true,
        amount: true,
        groupId: true,
        membership: { select: { userId: true } },
      },
    });
    if (!intent || intent.provider !== 'wallet' || intent.status === 'SUCCESSFUL') return null;
    const moved = await tx.paymentIntent.updateMany({
      where: { id: intentId, status: { in: ['CREATED', 'PENDING', 'EXPIRED'] } },
      data: { status: 'FAILED' },
    });
    const booked = await tx.walletEntry.findUnique({
      where: {
        type_refType_refId: { type: 'GROUP_PAYMENT', refType: PAYMENT_REF_TYPE, refId: intentId },
      },
      select: { id: true },
    });
    if (!booked) return { moved: moved.count === 1, reversed: false };
    const entry = await appendWalletEntry(tx, intent.membership.userId, {
      type: 'GROUP_PAYMENT_REVERSED',
      amount: intent.amount,
      groupId: intent.groupId,
      refType: PAYMENT_REF_TYPE,
      refId: intentId,
      descriptionFr: walletTexts.entryPaymentReversed.fr,
      descriptionEn: walletTexts.entryPaymentReversed.en,
    });
    return { moved: moved.count === 1, reversed: entry.created };
  });
  if (!outcome) return false;
  if (outcome.moved || outcome.reversed) {
    const action = await db.pendingAction.findFirst({
      where: { resultRef: intentId, status: 'CONFIRMED' },
      select: { id: true },
    });
    if (action)
      await completePendingAction(action.id, {
        status: 'FAILED',
        failureCode: PAYMENT_REVERSED_CODE,
        failureText: walletTexts.payReversed,
      });
  }
  return outcome.reversed;
}
