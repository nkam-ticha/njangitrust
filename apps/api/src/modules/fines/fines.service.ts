import {
  accountBalance,
  completeRuleSet,
  fineAssessedPostings,
  installmentFine,
  lockedPayoutOfRound,
  payableAccount,
  roundLateFines,
  validateRuleSet,
} from '@njangi/rules';
import type { Job } from 'bullmq';
import { clock } from '../../lib/clock';
import { getPrisma, Prisma, type Db } from '../../lib/prisma';
import { appendLedgerEntry } from '../ledger';

/** How many rounds one page of the scan looks at, and how many pages one scan may read. */
const SCAN_PAGE = 200;
const SCAN_MAX_PAGES = 50;
/**
 * A payment made late is fined retroactively only while it is recent: the scan runs minutes after
 * dueAt, so a late payment before it is a lag case; an older one (before this rule existed) is not
 * charged now, nor is any round of a closed cycle.
 */
const LATE_PAYMENT_WINDOW_MS = 7 * 24 * 3_600_000;

/**
 * R6.1, R6.2: the rounds of an open cycle whose deadline has passed and that still have a fine to
 * assess: a member who was late (unpaid, or paid by a payment that started at or after dueAt, R3.5,
 * within the last 7 days) with no fine yet and no payment in progress started before dueAt, or a
 * late installment of a loan still running with none. The query mirrors assessRoundFines, so rounds
 * that cannot yield a fine do not crowd the others out; the few it cannot tell (an installment the
 * locked payout covers) are passed over by paging: `after` is the last row of the previous page.
 * A group whose late fine is 0 has none to assess.
 */
export async function dueFineRoundIds(
  db: Db,
  now: Date,
  options: { limit?: number; after?: { dueAt: Date; id: string } } = {},
): Promise<{ id: string; dueAt: Date }[]> {
  const recent = new Date(now.getTime() - LATE_PAYMENT_WINDOW_MS);
  const after = options.after
    ? Prisma.sql`AND (r."dueAt", r."id") > (${options.after.dueAt}, ${options.after.id}::uuid)`
    : Prisma.empty;
  return db.$queryRaw<{ id: string; dueAt: Date }[]>`
    SELECT r."id", r."dueAt" FROM "Round" r
    JOIN "Group" g ON g."id" = r."groupId"
    JOIN "Cycle" c ON c."id" = r."cycleId" AND c."closedAt" IS NULL
    JOIN "RuleSet" rs ON rs."groupId" = r."groupId" AND rs."version" = r."ruleSetVersion"
    WHERE r."dueAt" <= ${now}
      AND r."status" IN ('OPEN', 'PAYOUT', 'CLOSED')
      AND g."status" <> 'CLOSED'
      AND (rs."params"->>'lateFine') IS DISTINCT FROM '0'
      ${after}
      AND EXISTS (
        SELECT 1 FROM "Obligation" o
        JOIN "Membership" m ON m."id" = o."membershipId" AND m."status" IN ('ACTIVE', 'LEAVING')
        WHERE o."roundId" = r."id"
          AND (o."status" = 'DUE' OR (
            o."status" IN ('PAID', 'SETTLED') AND o."onTime" = false AND r."dueAt" >= ${recent}
          ))
          AND NOT EXISTS (
            SELECT 1 FROM "PaymentIntent" p
            WHERE p."groupId" = r."groupId" AND p."status" IN ('CREATED', 'PENDING', 'EXPIRED')
              AND p."createdAt" < r."dueAt" AND o."id" = ANY(p."obligationIds")
          )
          AND (
            (
              o."kind" IN ('CONTRIBUTION', 'SOLIDARITY')
              AND NOT EXISTS (
                SELECT 1 FROM "Obligation" f
                WHERE f."roundId" = r."id" AND f."membershipId" = o."membershipId"
                  AND f."kind" = 'FINE' AND f."loanId" IS NULL
              )
            )
            OR (
              o."kind" = 'LOAN_INSTALLMENT' AND o."dueAt" <= ${now}
              AND EXISTS (
                SELECT 1 FROM "Loan" l
                WHERE l."id" = o."loanId"
                  AND (
                    (o."status" = 'DUE' AND l."status" IN ('DISBURSED', 'OVERDUE'))
                    OR (o."status" <> 'DUE' AND l."status" IN ('DISBURSED', 'OVERDUE', 'REPAID'))
                  )
              )
              AND NOT EXISTS (
                SELECT 1 FROM "Obligation" f
                WHERE f."roundId" = r."id" AND f."membershipId" = o."membershipId"
                  AND f."kind" = 'FINE' AND f."loanId" = o."loanId"
              )
            )
          )
      )
    ORDER BY r."dueAt" ASC, r."id" ASC
    LIMIT ${options.limit ?? SCAN_PAGE}`;
}

/** Assess due round fines once. A request opened before dueAt protects the member while pending. */
export async function assessRoundFines(roundId: string, now: Date = clock.now()): Promise<number> {
  const db = getPrisma();
  return db.$transaction(async (tx) => {
    const round = await tx.round.findUnique({
      where: { id: roundId },
      include: { cycle: { select: { id: true } } },
    });
    if (!round || round.dueAt > now) return 0;
    // Serializes competing scheduler instances for the same round.
    await tx.$queryRaw`SELECT "id" FROM "Round" WHERE "id" = ${roundId}::uuid FOR UPDATE`;
    const ruleSet = await tx.ruleSet.findFirstOrThrow({
      where: { groupId: round.groupId, version: round.ruleSetVersion },
    });
    const params = completeRuleSet(ruleSet.params);
    const valid = validateRuleSet(params);
    if (!valid.ok) throw new Error(`Invalid rule set ${round.ruleSetVersion}: ${valid.code}`);
    // R3.5: the payments in progress are read BEFORE the obligations' state. A payment that settles
    // between the two reads then shows as paid; read the other way round it would show as neither
    // in progress nor paid, and an on-time payer would be fined.
    const roundObligationIds = (
      await tx.obligation.findMany({
        where: { roundId, kind: { in: ['CONTRIBUTION', 'SOLIDARITY'] } },
        select: { id: true },
      })
    ).map((o) => o.id);
    const pending = await tx.paymentIntent.findMany({
      where: {
        groupId: round.groupId,
        OR: [{ status: { in: ['CREATED', 'PENDING'] } }, { status: 'EXPIRED' }],
        createdAt: { lt: round.dueAt },
        obligationIds: { hasSome: roundObligationIds },
      },
      select: { obligationIds: true },
    });
    const obligations = await tx.obligation.findMany({
      where: { roundId, kind: { in: ['CONTRIBUTION', 'SOLIDARITY'] } },
      select: { id: true, membershipId: true, kind: true, status: true, onTime: true },
    });
    const pendingIds = new Set(pending.flatMap((p) => p.obligationIds));
    const members = await tx.membership.findMany({
      where: { groupId: round.groupId, status: { in: ['ACTIVE', 'LEAVING'] } },
      select: { id: true },
    });
    const standing = members.map((member) => ({
      membershipId: member.id,
      obligations: obligations
        .filter((o) => o.membershipId === member.id)
        .map((o) => ({
          kind: o.kind as 'CONTRIBUTION' | 'SOLIDARITY',
          status: o.status,
          // R6.1, R3.5: paid by a payment that began after dueAt, before this scan: still late.
          onTime: o.onTime,
          onTimeIntentInProgress: pendingIds.has(o.id),
        })),
    }));
    const fines = roundLateFines({ lateFine: params.lateFine, members: standing });
    let assessed = 0;
    for (const fine of fines) {
      const prior = await tx.obligation.findFirst({
        where: {
          groupId: round.groupId,
          roundId,
          membershipId: fine.membershipId,
          kind: 'FINE',
          loanId: null,
        },
      });
      if (prior) continue;
      const obligation = await tx.obligation.create({
        data: {
          groupId: round.groupId,
          roundId,
          membershipId: fine.membershipId,
          kind: 'FINE',
          amount: fine.amount,
          dueAt: now,
        },
      });
      await appendLedgerEntry(tx, round.groupId, {
        type: 'FINE_ASSESSED',
        occurredAt: now.toISOString(),
        roundId,
        membershipId: fine.membershipId,
        refType: 'Obligation',
        refId: obligation.id,
        descriptionFr: `Amende de retard, tour ${round.number}`,
        descriptionEn: `Late fine, round ${round.number}`,
        metadata: { obligationId: obligation.id, reason: 'ROUND_LATE', roundNumber: round.number },
        postings: fineAssessedPostings({ membershipId: fine.membershipId, amount: fine.amount }),
      });
      assessed++;
    }

    // R6.2: a missed loan installment is fined unless this member's own locked payout covers it
    // after the other debts that auto-settlement takes first. One paid after its dueAt, before
    // this scan, was just as late (R3.5).
    const lateInstallment = {
      roundId,
      kind: 'LOAN_INSTALLMENT' as const,
      dueAt: { lte: now },
      OR: [
        { status: 'DUE' as const },
        { status: { in: ['PAID', 'SETTLED'] as ('PAID' | 'SETTLED')[] }, onTime: false },
      ],
    };
    // Payments in progress first, then the installments' state (see the contributions above).
    const candidateIds = (
      await tx.obligation.findMany({ where: lateInstallment, select: { id: true } })
    ).map((o) => o.id);
    const intents = await tx.paymentIntent.findMany({
      where: {
        groupId: round.groupId,
        OR: [{ status: { in: ['CREATED', 'PENDING'] } }, { status: 'EXPIRED' }],
        createdAt: { lt: round.dueAt },
        obligationIds: { hasSome: candidateIds },
      },
      select: { obligationIds: true },
    });
    const installments = await tx.obligation.findMany({
      where: lateInstallment,
      select: {
        id: true,
        membershipId: true,
        loanId: true,
        amount: true,
        dueAt: true,
        status: true,
        onTime: true,
        loan: { select: { status: true } },
      },
    });
    if (installments.length > 0) {
      const inProgress = new Set(intents.flatMap((p) => p.obligationIds));
      const ledger = await tx.ledgerTransaction.findMany({
        where: { groupId: round.groupId },
        include: { postings: { select: { account: true, amount: true } } },
        orderBy: { seq: 'asc' },
      });
      const contributionIds = new Set(
        (
          await tx.obligation.findMany({
            where: { roundId, kind: 'CONTRIBUTION' },
            select: { id: true },
          })
        ).map((o) => o.id),
      );
      for (const installment of installments) {
        // A loan repaid by this very late installment still counts (it was late, R3.5).
        const loanStates =
          installment.status === 'DUE'
            ? ['DISBURSED', 'OVERDUE']
            : ['DISBURSED', 'OVERDUE', 'REPAID'];
        if (
          !installment.loanId ||
          inProgress.has(installment.id) ||
          !loanStates.includes(installment.loan?.status ?? '')
        )
          continue;
        const currentRound = await tx.round.findUnique({
          where: { id: roundId },
          select: { beneficiaryMembershipId: true, payoutAt: true },
        });
        // R6.2: the payout locked for THIS round (found by the round's obligations, whichever round
        // a payment's entry is tagged with), never more than the payable still holds.
        const payable = payableAccount(installment.membershipId);
        const lockedPayout =
          currentRound?.beneficiaryMembershipId === installment.membershipId
            ? lockedPayoutOfRound({
                payable,
                payableBalance: accountBalance(
                  payable,
                  ledger.flatMap((entry) => entry.postings),
                ),
                roundId,
                payoutAt: currentRound.payoutAt,
                contributionObligationIds: contributionIds,
                entries: ledger,
              })
            : 0;
        const priorDebts = await tx.obligation.findMany({
          where: {
            membershipId: installment.membershipId,
            status: 'DUE',
            dueAt: { lte: installment.dueAt },
            kind: { in: ['BID', 'FINE', 'CORRECTION', 'LOAN_INSTALLMENT'] },
          },
          select: {
            id: true,
            kind: true,
            amount: true,
            dueAt: true,
            loan: { select: { disbursement: { select: { status: true } } } },
          },
        });
        const determination = installmentFine({
          lateFine: params.lateFine,
          installment: {
            id: installment.id,
            amount: installment.amount,
            dueAt: installment.dueAt,
            status: installment.status,
            onTime: installment.onTime,
            onTimeIntentInProgress: false,
          },
          borrowerIsRoundBeneficiary:
            currentRound?.beneficiaryMembershipId === installment.membershipId,
          lockedPayout,
          otherDueDebts: priorDebts
            .filter((debt) => debt.id !== installment.id)
            .map((debt) => ({
              id: debt.id,
              kind: debt.kind as 'BID' | 'FINE' | 'CORRECTION' | 'LOAN_INSTALLMENT',
              amount: debt.amount,
              dueAt: debt.dueAt,
              loanInFlight: ['CREATED', 'PENDING', 'EXPIRED'].includes(
                debt.loan?.disbursement?.status ?? '',
              ),
            })),
        });
        if (!determination.fined) continue;
        const priorFine = await tx.obligation.findFirst({
          where: {
            groupId: round.groupId,
            roundId,
            membershipId: installment.membershipId,
            kind: 'FINE',
            loanId: installment.loanId,
          },
        });
        if (priorFine) continue;
        // The loan is late only while the late installment is still unpaid: one paid late, before
        // this scan, is fined (R3.5) but leaves the loan running (markLoanRepaidWhenClear).
        if (installment.status === 'DUE') {
          await tx.loan.updateMany({
            // Checked again at the write: a payment that settled the installment since it was read
            // leaves the loan running.
            where: {
              id: installment.loanId,
              status: 'DISBURSED',
              obligations: { some: { id: installment.id, status: 'DUE' } },
            },
            data: { status: 'OVERDUE' },
          });
        }
        const obligation = await tx.obligation.create({
          data: {
            groupId: round.groupId,
            roundId,
            membershipId: installment.membershipId,
            loanId: installment.loanId,
            kind: 'FINE',
            amount: determination.amount,
            dueAt: now,
          },
        });
        await appendLedgerEntry(tx, round.groupId, {
          type: 'FINE_ASSESSED',
          occurredAt: now.toISOString(),
          roundId,
          membershipId: installment.membershipId,
          refType: 'Obligation',
          refId: obligation.id,
          descriptionFr: `Amende de remboursement, tour ${round.number}`,
          descriptionEn: `Loan installment fine, round ${round.number}`,
          metadata: {
            obligationId: obligation.id,
            relatedObligationId: installment.id,
            reason: 'INSTALLMENT_LATE',
            roundNumber: round.number,
          },
          postings: fineAssessedPostings({
            membershipId: installment.membershipId,
            amount: determination.amount,
          }),
        });
        assessed++;
      }
    }
    return assessed;
  });
}

/**
 * Scan the rounds that still have a fine to assess, page after page past those that yielded none;
 * the round lock and the fine row make it idempotent.
 */
export async function assessDueRoundFines(
  now: Date = clock.now(),
  options: { pageSize?: number } = {},
): Promise<number> {
  const limit = options.pageSize ?? SCAN_PAGE;
  let count = 0;
  let after: { dueAt: Date; id: string } | undefined;
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const rounds = await dueFineRoundIds(getPrisma(), now, { limit, after });
    for (const round of rounds) count += await assessRoundFines(round.id, now);
    const last = rounds.at(-1);
    if (!last || rounds.length < limit) break;
    after = { dueAt: last.dueAt, id: last.id };
  }
  return count;
}

/** The installment-specific rule is exported for the loan/payout services to run at each dueAt. */
export { installmentFine };

export async function processFineJob(_job: Job): Promise<void> {
  await assessDueRoundFines();
}
