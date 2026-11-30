// A disbursement the provider reported FAILED, whose money we returned, and which the provider LATER
// reports SUCCESSFUL (owner decision, 29 Nov): the recipient really got it, so the late success is
// the truth. Exactly once (a conditional update FAILED -> SUCCESSFUL under the group and row locks),
// the group takes the money back out of where the return put it, and books the send and its
// completion again under a second in-flight account `<id>-late` (an in-flight account is opened and
// closed once): payable or solidarity fund first, what they no longer hold becomes the member's
// debt (a receivable with its CORRECTION obligation, D16.1, D17.1), never a negative balance. A
// loan goes back to DISBURSED with its installments as they were, unless a newer disbursement
// exists for it: that one is left for a person (audit and error log, ids only).
import {
  accountBalance,
  checkLedger,
  completionType,
  computeBalances,
  disbursementCompletedPostings,
  lateOperationId,
  lateSentPostings,
  lateSuccessRetake,
  payableAccount,
  resolveFee,
  sumFcfa,
  summarizeBalances,
} from '@njangi/rules';
import { bilingual } from '@njangi/shared';
import { lateSuccessTexts as texts } from '@njangi/shared/i18n/server/wallet';
import { getEnv } from '../../config/env';
import { clock } from '../../lib/clock';
import { componentLogger } from '../../lib/logger';
import { getPrisma, type Db } from '../../lib/prisma';
import { lockGroup } from '../../permissions';
import { audit } from '../audit/audit.service';
import { appendLedgerEntry } from '../ledger';
import { createNotifications } from '../notifications';
import { AfterCommit } from '../../lib/after-commit';
import { isSendClaim } from '../providers';
import { readChain } from '../statements/ledger-read';

const log = componentLogger('payouts');

/** The books would refuse the late send (a problem of the ledger rules): a person looks at it. */
class LateSuccessUnsound extends Error {
  override name = 'LateSuccessUnsound';
  constructor(readonly codes: string[]) {
    super('A late success would leave the ledger unsound');
  }
}

/**
 * The flag itself, inside a transaction that already holds the group lock: one audit line and one
 * error log per disbursement (L2), ids and codes only.
 */
async function flagInTransaction(
  tx: Db,
  row: { id: string; groupId: string; purpose: string },
  reason: string,
  codes: string[],
): Promise<void> {
  const target = `Disbursement:${row.id}`;
  const already = await tx.auditLog.count({
    where: { action: 'payout.disbursement.late_success_manual', target },
  });
  if (already > 0) return;
  log.error({ disbursementId: row.id, reason, codes }, 'late success not booked');
  await audit(
    {
      action: 'payout.disbursement.late_success_manual',
      groupId: row.groupId,
      target,
      details: { purpose: row.purpose, reason, codes },
      system: true,
    },
    tx,
  );
}

/**
 * A late success, or a loan that cannot safely be sent again, left for a person (M1, LOW-5): in a
 * short transaction after the group lock, so two callers cannot both write the line.
 */
export async function flagForPerson(
  row: { id: string; groupId: string; purpose: string },
  reason: string,
  codes: string[] = [],
): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await lockGroup(tx, row.groupId, 'update');
    await flagInTransaction(tx, row, reason, codes);
  });
}

function feeSchedule() {
  const configured = getEnv().FEE_SCHEDULE;
  return {
    collection: [
      { upTo: null, fixed: configured.collection, ratePermille: configured.collectionPermille },
    ],
    disbursement: [
      { upTo: null, fixed: configured.disbursement, ratePermille: configured.disbursementPermille },
    ],
  };
}

const DONE = {
  WITHDRAWAL: { fr: texts.doneWithdrawalFr, en: texts.doneWithdrawalEn },
  LOAN: { fr: texts.doneLoanFr, en: texts.doneLoanEn },
  SOLIDARITY: { fr: texts.doneSolidarityFr, en: texts.doneSolidarityEn },
} as const;

/**
 * The provider now says SUCCESSFUL for a disbursement that was returned. Returns true when this
 * call booked it (once), false when there was nothing to do or it was left for a person.
 */
export async function lateCompleteDisbursement(id: string, providerFee?: number): Promise<boolean> {
  const db = getPrisma();
  const head = await db.disbursement.findUnique({ where: { id }, select: { groupId: true } });
  if (!head) return false;
  const now = clock.now();
  const effects = new AfterCommit();
  let booked: boolean;
  try {
    booked = await db.$transaction(async (tx) => {
      // Lock order of every writer of a send: the group, then the row.
      await lockGroup(tx, head.groupId, 'update');
      await tx.$queryRaw`SELECT "id" FROM "Disbursement" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await tx.disbursement.findUnique({
        where: { id },
        include: { loan: true, solidarityRequest: true },
      });
      if (
        !row ||
        row.status !== 'FAILED' ||
        !row.providerRef ||
        isSendClaim(row.providerRef) ||
        row.provider === 'wallet'
      )
        return false;
      if (row.purpose === 'LOAN' && (!row.loan || row.loan.status !== 'APPROVED')) {
        // A newer disbursement took the loan over (or it is no longer waiting): paying it again
        // here would pay the loan twice. A person decides.
        await flagInTransaction(tx, row, row.loan ? 'LOAN_NOT_WAITING' : 'LOAN_TAKEN_OVER', []);
        return false;
      }
      const fee = resolveFee({
        providerFee,
        schedule: feeSchedule(),
        kind: 'DISBURSEMENT',
        amount: row.purpose === 'SOLIDARITY' ? sumFcfa([row.amount, row.feeEstimated]) : row.amount,
      });
      const once = await tx.disbursement.updateMany({
        where: { id, status: 'FAILED' },
        data: { status: 'SUCCESSFUL', feeActual: fee.fee, settledAt: now },
      });
      if (once.count !== 1) return false;

      const chain = await readChain(tx, row.groupId);
      const sourceBalance =
        row.purpose === 'WITHDRAWAL'
          ? accountBalance(
              payableAccount(row.membershipId),
              chain.flatMap((entry) => entry.postings),
            )
          : row.purpose === 'SOLIDARITY'
            ? summarizeBalances(computeBalances(chain)).solidarityFund
            : 0;
      const retake = lateSuccessRetake({
        purpose: row.purpose,
        amount: row.amount,
        feeEstimated: row.feeEstimated,
        sourceBalance,
      });
      const operationId = lateOperationId(id);
      const sent = lateSentPostings({
        purpose: row.purpose,
        operationId,
        membershipId: row.membershipId,
        amount: row.amount,
        feeEstimated: row.feeEstimated,
        interest: row.loan?.interest ?? 0,
        debt: retake.debt,
      });
      await appendLedgerEntry(tx, row.groupId, {
        type: 'DISBURSEMENT_SENT',
        occurredAt: now.toISOString(),
        roundId: null,
        membershipId: row.membershipId,
        refType: 'Disbursement',
        refId: id,
        descriptionFr: texts.sentFr,
        descriptionEn: texts.sentEn,
        metadata: { ...sent.metadata, lateSuccessOf: id },
        postings: sent.postings,
      });
      const completed = disbursementCompletedPostings({
        operationId,
        amount: row.amount,
        feeEstimated: row.feeEstimated,
        feeActual: fee.fee,
        feeSource: fee.feeSource,
      });
      await appendLedgerEntry(tx, row.groupId, {
        type: completionType(row.purpose),
        occurredAt: now.toISOString(),
        roundId: null,
        membershipId: row.membershipId,
        refType: 'Disbursement',
        refId: id,
        descriptionFr: DONE[row.purpose].fr,
        descriptionEn: DONE[row.purpose].en,
        metadata: { ...completed.metadata, amount: row.amount, purpose: row.purpose },
        postings: completed.postings,
      });
      if (retake.debt > 0) {
        // What the source no longer holds is the member's debt, payable and settled like any other.
        await tx.obligation.create({
          data: {
            groupId: row.groupId,
            membershipId: row.membershipId,
            kind: 'CORRECTION',
            amount: retake.debt,
            dueAt: now,
          },
        });
      }
      if (row.purpose === 'LOAN') {
        await tx.loan.update({ where: { id: row.loan!.id }, data: { status: 'DISBURSED' } });
      } else if (row.purpose === 'SOLIDARITY') {
        await tx.solidarityRequest.updateMany({
          where: { disbursementId: id, status: 'FAILED' },
          data: { status: 'PAID' },
        });
      }
      const problems = checkLedger(row.groupId, await readChain(tx, row.groupId));
      if (problems.length > 0)
        throw new LateSuccessUnsound([...new Set(problems.map((p) => p.code))]);
      await audit(
        {
          action: 'payout.disbursement.late_success',
          groupId: row.groupId,
          target: `Disbursement:${id}`,
          details: { purpose: row.purpose, retaken: retake.fromSource, debt: retake.debt },
          system: true,
        },
        tx,
      );
      const user = await tx.membership.findUniqueOrThrow({
        where: { id: row.membershipId },
        select: { userId: true },
      });
      await createNotifications(
        [
          {
            userId: user.userId,
            groupId: row.groupId,
            category: 'MONEY',
            title: bilingual(texts.noticeTitle),
            body: bilingual(retake.debt > 0 ? texts.noticeDebtBody : texts.noticeBody),
            deepLink: '/caisse',
          },
        ],
        effects,
        tx,
      );
      return true;
    });
  } catch (error) {
    if (!(error instanceof LateSuccessUnsound)) throw error;
    // The whole booking rolled back: the row stays FAILED, and a person is told why (M1).
    const row = await db.disbursement.findUnique({
      where: { id },
      select: { id: true, groupId: true, purpose: true },
    });
    if (row) await flagForPerson(row, 'BOOKS_REFUSE_IT', error.codes);
    return false;
  }
  await effects.run();
  if (booked) log.warn({ disbursementId: id }, 'a disbursement reported failed was confirmed late');
  return booked;
}
