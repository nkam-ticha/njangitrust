// Group money through the wallet (D44): what the WalletProvider does. A group payment is taken from
// the payer's wallet, a payout (withdrawal, loan, solidarity) is paid into the recipient's. Both are
// idempotent on the operation's id (PaymentIntent or Disbursement) and each runs in its own
// transaction. Lock order, everywhere: the operation row, then the wallet. A sender that stalled
// while its operation ended (failed, returned, settled) finds that out under the lock and does
// nothing (M6). Imports no provider code, so providers/ may import this file.
import { groupProviderBalance } from '@njangi/rules';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { getPrisma } from '../../lib/prisma';
import { ProviderRefusal } from '../providers/provider-refusal';
import { appendWalletEntry, walletEntryExists } from './wallet.ledger';

export { InsufficientWalletError } from './wallet.ledger';

export const PAYMENT_REF_TYPE = 'PaymentIntent';
export const PAYOUT_REF_TYPE = 'Disbursement';
/** The provider references of wallet operations (the provider's answer to a request). */
export const walletPaymentRef = (intentId: string): string => `WALLET-P-${intentId}`;
export const walletPayoutRef = (disbursementId: string): string => `WALLET-D-${disbursementId}`;

const SENDABLE = ['CREATED', 'PENDING'];

/** A reference the wallet's own sender may have left on the row: none, a claim, or its own. */
const isOwnRef = (providerRef: string | null, own: string): boolean =>
  providerRef === null || providerRef.startsWith('claim:') || providerRef === own;

/**
 * GROUP_PAYMENT: the payer's wallet pays the intent. Throws InsufficientWalletError when short and
 * a refusal when the intent is no longer payable (it failed, or belongs to another provider).
 */
export async function takePaymentFromWallet(intentId: string, amount: number): Promise<void> {
  const db = getPrisma();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PaymentIntent" WHERE "id" = ${intentId}::uuid FOR UPDATE`;
    const intent = await tx.paymentIntent.findUnique({
      where: { id: intentId },
      select: {
        amount: true,
        groupId: true,
        status: true,
        providerRef: true,
        membership: { select: { userId: true } },
      },
    });
    // The row decides who pays and how much: a call that disagrees with it is a defect, not a refusal.
    if (!intent || intent.amount !== amount)
      throw new Error('Wallet payment does not match its payment intent');
    const booked = await tx.walletEntry.findUnique({
      where: {
        type_refType_refId: { type: 'GROUP_PAYMENT', refType: PAYMENT_REF_TYPE, refId: intentId },
      },
      select: { id: true },
    });
    // Already taken and settled: asking again is a no-op, whoever asks.
    if (booked && intent.status === 'SUCCESSFUL') return;
    if (
      !SENDABLE.includes(intent.status) ||
      !isOwnRef(intent.providerRef, walletPaymentRef(intentId))
    )
      throw new ProviderRefusal('NOT_PAYABLE');
    await appendWalletEntry(tx, intent.membership.userId, {
      type: 'GROUP_PAYMENT',
      amount,
      groupId: intent.groupId,
      refType: PAYMENT_REF_TYPE,
      refId: intentId,
      descriptionFr: walletTexts.entryGroupPayment.fr,
      descriptionEn: walletTexts.entryGroupPayment.en,
    });
  });
}

/** GROUP_PAYOUT: the recipient's wallet receives the disbursement (same guards as a payment). */
export async function payIntoWallet(disbursementId: string, amount: number): Promise<void> {
  const db = getPrisma();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Disbursement" WHERE "id" = ${disbursementId}::uuid FOR UPDATE`;
    const row = await tx.disbursement.findUnique({
      where: { id: disbursementId },
      select: {
        amount: true,
        groupId: true,
        purpose: true,
        status: true,
        providerRef: true,
        membership: { select: { userId: true } },
      },
    });
    if (!row || row.amount !== amount)
      throw new Error('Wallet payout does not match its disbursement');
    const booked = await tx.walletEntry.findUnique({
      where: {
        type_refType_refId: {
          type: 'GROUP_PAYOUT',
          refType: PAYOUT_REF_TYPE,
          refId: disbursementId,
        },
      },
      select: { id: true },
    });
    if (booked && row.status === 'SUCCESSFUL') return;
    if (
      !SENDABLE.includes(row.status) ||
      !isOwnRef(row.providerRef, walletPayoutRef(disbursementId))
    )
      throw new ProviderRefusal('NOT_PAYABLE');
    await appendWalletEntry(tx, row.membership.userId, {
      type: 'GROUP_PAYOUT',
      amount,
      groupId: row.groupId,
      refType: PAYOUT_REF_TYPE,
      refId: disbursementId,
      descriptionFr: walletTexts.entryGroupPayout.fr,
      descriptionEn: walletTexts.entryGroupPayout.en,
      metadata: { purpose: row.purpose },
    });
  });
}

export const paymentBooked = (intentId: string) =>
  walletEntryExists('GROUP_PAYMENT', PAYMENT_REF_TYPE, intentId);
export const payoutBooked = (disbursementId: string) =>
  walletEntryExists('GROUP_PAYOUT', PAYOUT_REF_TYPE, disbursementId);

/**
 * Wallet payments that ended FAILED or EXPIRED with their debit booked and not given back (H1),
 * quiet for `graceMs` so a payment still being settled is never taken for one.
 */
export async function orphanWalletPaymentIds(options: {
  olderThan: Date;
  limit: number;
  groupId?: string | undefined;
}): Promise<string[]> {
  const rows = await getPrisma().$queryRaw<{ id: string }[]>`
    SELECT i."id" FROM "PaymentIntent" i
    JOIN "WalletEntry" p ON p."type" = 'GROUP_PAYMENT' AND p."refType" = 'PaymentIntent'
      AND p."refId" = i."id"::text
    WHERE i."provider" = 'wallet' AND i."status" IN ('FAILED', 'EXPIRED')
      AND i."updatedAt" < ${options.olderThan}
      AND (${options.groupId ?? null}::uuid IS NULL OR i."groupId" = ${options.groupId ?? null}::uuid)
      AND NOT EXISTS (
        SELECT 1 FROM "WalletEntry" r WHERE r."type" = 'GROUP_PAYMENT_REVERSED'
          AND r."refType" = 'PaymentIntent' AND r."refId" = i."id"::text)
    ORDER BY i."updatedAt" LIMIT ${options.limit}`;
  return rows.map((row) => row.id);
}

/**
 * What the money records say the groups on this provider account hold, whatever the configuration
 * (M3): the wallet ledger's payments less reversals less payouts, plus the settled rows of every
 * other provider. The daily reconciliation compares it with the groups' own ledgers.
 */
export async function walletGroupBalance(
  providerAccount: string,
  /** Providers whose own balance is read elsewhere (the configured operator): not counted here. */
  excluding: readonly string[] = [],
): Promise<number> {
  const db = getPrisma();
  const [entries, collected, sent] = await Promise.all([
    db.$queryRaw<{ type: string; total: bigint }[]>`
      SELECT e."type"::text AS "type", COALESCE(SUM(e."amount"), 0) AS "total"
      FROM "WalletEntry" e JOIN "Group" g ON g."id" = e."groupId"
      WHERE g."providerAccount" = ${providerAccount}
        AND e."type" IN ('GROUP_PAYMENT', 'GROUP_PAYMENT_REVERSED', 'GROUP_PAYOUT')
      GROUP BY e."type"`,
    db.paymentIntent.aggregate({
      where: {
        provider: { notIn: ['wallet', ...excluding] },
        status: 'SUCCESSFUL',
        group: { providerAccount },
      },
      _sum: { amount: true, fee: true },
    }),
    db.disbursement.aggregate({
      where: {
        provider: { notIn: ['wallet', ...excluding] },
        status: 'SUCCESSFUL',
        group: { providerAccount },
      },
      _sum: { amount: true, feeActual: true },
    }),
  ]);
  const of = (type: string) => Number(entries.find((row) => row.type === type)?.total ?? 0);
  return groupProviderBalance({
    walletPayments: of('GROUP_PAYMENT'),
    walletReversals: of('GROUP_PAYMENT_REVERSED'),
    walletPayouts: of('GROUP_PAYOUT'),
    otherCollected: collected._sum.amount ?? 0,
    otherCollectedFees: collected._sum.fee ?? 0,
    otherSent: sent._sum.amount ?? 0,
    otherSentFees: sent._sum.feeActual ?? 0,
  });
}
