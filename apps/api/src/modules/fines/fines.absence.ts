// R6.3, R15.5: the absence fine of a meeting, and the money lines of its agenda (R15.2). Meetings
// decide who is fined (`absenceFines` of @njangi/rules) and ask this module to post it, in the
// transaction that closes the meeting: the debt and its FINE_ASSESSED entry, like any other fine.
import { fineAssessedPostings } from '@njangi/rules';
import type { Db, Prisma } from '../../lib/prisma';
import { appendLedgerEntry } from '../ledger';
import type { AbsenceFinesPort, AgendaMoneyData, MeetingMoneyPort } from '../meetings';

/**
 * R6.3: one FINE of `amount` for each member, due at once, recorded in the ledger. Posting the same
 * meeting's fine for the same member twice is refused (the entry names the meeting), so a retried
 * close never fines twice.
 */
export const absenceFinesPort: AbsenceFinesPort = {
  async assessAbsenceFines(tx: Prisma.TransactionClient, input) {
    for (const membershipId of input.membershipIds) {
      const prior = await tx.ledgerTransaction.findFirst({
        where: {
          groupId: input.groupId,
          type: 'FINE_ASSESSED',
          membershipId,
          metadata: { path: ['meetingId'], equals: input.meetingId },
        },
        select: { id: true },
      });
      if (prior) continue;
      const obligation = await tx.obligation.create({
        data: {
          groupId: input.groupId,
          membershipId,
          kind: 'FINE',
          amount: input.amount,
          dueAt: input.occurredAt,
        },
      });
      await appendLedgerEntry(tx, input.groupId, {
        type: 'FINE_ASSESSED',
        occurredAt: input.occurredAt.toISOString(),
        roundId: null,
        membershipId,
        refType: 'Obligation',
        refId: obligation.id,
        descriptionFr: 'Amende d’absence à une réunion',
        descriptionEn: 'Fine for missing a meeting',
        metadata: {
          obligationId: obligation.id,
          reason: 'MEETING_ABSENCE',
          meetingId: input.meetingId,
        },
        postings: fineAssessedPostings({ membershipId, amount: input.amount }),
      });
    }
  },
};

/**
 * R15.2: what the agenda says about money: the round in progress, who has not paid its contribution
 * (names only, as the unpaid list is group-visible, spec 4.4) and how many loan installments fall
 * due before the next payout (a count: the agenda names nobody).
 */
export const agendaMoneyPort: MeetingMoneyPort = {
  async agendaData(db: Db, input): Promise<AgendaMoneyData> {
    const group = await db.group.findUnique({
      where: { id: input.groupId },
      select: { currentCycleId: true },
    });
    if (!group?.currentCycleId) return { round: null, unpaidNames: [], installmentsDue: 0 };
    const round = await db.round.findFirst({
      where: { cycleId: group.currentCycleId, status: { in: ['OPEN', 'PAYOUT'] } },
      orderBy: { number: 'desc' },
      include: {
        beneficiary: { select: { user: { select: { name: true } } } },
        obligations: {
          where: { kind: 'CONTRIBUTION', status: { not: 'CANCELLED' } },
          select: { status: true, membership: { select: { user: { select: { name: true } } } } },
        },
      },
    });
    if (!round) return { round: null, unpaidNames: [], installmentsDue: 0 };
    const unpaid = round.obligations.filter((o) => o.status === 'DUE');
    const installments = await db.obligation.findMany({
      where: {
        groupId: input.groupId,
        kind: 'LOAN_INSTALLMENT',
        status: 'DUE',
        dueAt: { lte: round.payoutAt },
      },
      select: { id: true },
    });
    return {
      round: {
        number: round.number,
        beneficiaryName: round.beneficiary?.user.name ?? null,
        paidCount: round.obligations.length - unpaid.length,
        memberCount: round.obligations.length,
      },
      unpaidNames: unpaid.map((o) => o.membership.user.name),
      installmentsDue: installments.length,
    };
  },
};
