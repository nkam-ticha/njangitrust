// Member withdrawals (R5.2-R5.6, R13.5, D18.1). The service rechecks the exact server-built card
// at confirmation, records the in-flight send before contacting the provider, and only completes
// it after the provider confirms.
import { randomUUID } from 'node:crypto';
import {
  accountBalance,
  activeHold,
  availableToWithdraw,
  completionType,
  disbursementCompletedPostings,
  disbursementRefundedPostings,
  disbursementReturnedPostings,
  dueDebtsTotal,
  loanRefundSettlement,
  checkLedger,
  loanSentPostings,
  MIN_WITHDRAWAL,
  lockedPayoutCredits,
  payableAccount,
  resolveFee,
  sumFcfa,
  validateWithdrawal,
  withdrawalSentPostings,
} from '@njangi/rules';
import { formatDateTime, formatXAF, maskNumber } from '@njangi/shared';
import { getEnv } from '../../config/env';
import { clock } from '../../lib/clock';
import { getPrisma, type Db, type Prisma } from '../../lib/prisma';
import { ui } from '../../lib/texts';
import { authorizeGroup, lockGroup, type AuthActor } from '../../permissions';
import { appendLedgerEntry } from '../ledger';
import { sealClawbackReleases } from '../ledger/ledger.correction';
import { completePendingAction, createPendingAction, type ActionOrigin } from '../pending-actions';
import {
  getProviderFor,
  groupMoneyProviderName,
  isSendClaim,
  providerRefused,
  sendClaim,
  settlesAtOnce,
} from '../providers';
import { payoutBooked, walletPayoutRef } from '../wallet';
import { flagForPerson, lateCompleteDisbursement } from './withdrawals.late';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { dispatchJob } from '../../jobs/dispatch';
import { settleDueDebts } from './payouts.settlement';
import { payoutError } from './payouts.errors';
import { componentLogger } from '../../lib/logger';
import { audit } from '../audit/audit.service';
import { readChain } from '../statements/ledger-read';

const log = componentLogger('payouts');

/** The ledger texts of a send, by what it pays. */
const SEND_TEXTS = {
  WITHDRAWAL: {
    completed: { descriptionFr: 'Retrait effectué', descriptionEn: 'Withdrawal completed' },
    returned: {
      descriptionFr: 'Retrait refusé, solde rétabli',
      descriptionEn: 'Withdrawal failed, balance restored',
    },
  },
  LOAN: {
    completed: { descriptionFr: 'Prêt versé', descriptionEn: 'Loan paid out' },
    returned: {
      descriptionFr: 'Envoi du prêt refusé, montant rétabli',
      descriptionEn: 'Loan send failed, amount restored',
    },
  },
  SOLIDARITY: {
    completed: {
      descriptionFr: 'Soutien de secours versé',
      descriptionEn: 'Solidarity support paid',
    },
    returned: {
      descriptionFr: 'Envoi du soutien refusé, caisse de secours rétablie',
      descriptionEn: 'Support send failed, solidarity fund restored',
    },
  },
} as const;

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

/** Everything a withdrawal decision reads: the member's payable, locked credits, debts and holds. */
async function loadMoneyState(db: Db, input: { userId: string; groupId: string }) {
  const access = await authorizeGroup(input.userId, input.groupId, 'group.withdrawals.create', db);
  const member = await db.membership.findUniqueOrThrow({
    where: { id: access.membership.id },
    include: { user: { include: { paymentNumbers: { where: { activeTo: null }, take: 1 } } } },
  });
  const params = await db.ruleSet.findFirstOrThrow({
    where: { groupId: input.groupId },
    orderBy: { version: 'desc' },
  });
  const hasPreviousNumber = member.user.paymentNumbers[0]
    ? (await db.paymentNumber.count({
        where: {
          userId: member.userId,
          activeTo: { not: null },
          activeFrom: { lte: member.user.paymentNumbers[0].activeFrom },
        },
      })) > 0
    : false;
  const hold = activeHold({
    numberChangedAt: hasPreviousNumber ? (member.user.paymentNumbers[0]?.activeFrom ?? null) : null,
    pinResetAt: member.user.pinResetAt,
    holdHours: (params.params as { numberChangeHoldHours: number }).numberChangeHoldHours,
    now: clock.now(),
  });
  const latestCheck = await db.reconciliationRun.findFirst({
    where: {
      providerAccount: (
        await db.group.findUniqueOrThrow({
          where: { id: input.groupId },
          select: { providerAccount: true },
        })
      ).providerAccount,
    },
    orderBy: { ranAt: 'desc' },
    select: { status: true },
  });
  const openDisbursements = await db.disbursement.count({
    where: {
      membershipId: member.id,
      purpose: 'WITHDRAWAL',
      status: { in: ['CREATED', 'PENDING', 'EXPIRED'] },
    },
  });
  const debts = await db.obligation.findMany({
    where: {
      groupId: input.groupId,
      membershipId: member.id,
      status: 'DUE',
      kind: { in: ['BID', 'FINE', 'CORRECTION', 'LOAN_INSTALLMENT'] },
    },
    include: { loan: { select: { status: true, disbursement: { select: { status: true } } } } },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
  });
  const ledger = await db.ledgerTransaction.findMany({
    where: { groupId: input.groupId },
    include: { postings: true },
    orderBy: { seq: 'asc' },
  });
  const payable = payableAccount(member.id);
  const payableBalance = accountBalance(
    payable,
    ledger.flatMap((entry) => entry.postings),
  );
  const contributionRows = await db.obligation.findMany({
    where: {
      groupId: input.groupId,
      creditorMembershipId: member.id,
      kind: 'CONTRIBUTION',
      status: { in: ['PAID', 'SETTLED'] },
    },
    select: { id: true, round: { select: { payoutAt: true } } },
  });
  const contributionUnlockAt = new Map(
    contributionRows.map((row) => [row.id, row.round?.payoutAt ?? new Date(0)] as const),
  );
  // R5.2: a pot assigned at the close of the bids is locked until its round's payout time too.
  const potRounds = await db.round.findMany({
    where: { groupId: input.groupId, beneficiaryMembershipId: member.id },
    select: { id: true, payoutAt: true },
  });
  const credits = lockedPayoutCredits({
    payable,
    entries: ledger,
    contributionUnlockAt,
    potUnlockAt: new Map(potRounds.map((round) => [round.id, round.payoutAt] as const)),
  });
  const withdrawalDebts = debts.map((debt) => ({
    id: debt.id,
    kind: debt.kind as 'BID' | 'FINE' | 'CORRECTION' | 'LOAN_INSTALLMENT',
    amount: debt.amount,
    dueAt: debt.dueAt,
    loanInFlight:
      debt.kind === 'LOAN_INSTALLMENT' &&
      (debt.loan?.status === 'APPROVED' ||
        ['CREATED', 'PENDING', 'EXPIRED'].includes(debt.loan?.disbursement?.status ?? '')),
  }));
  return {
    access,
    member,
    payableBalance,
    credits,
    debts: withdrawalDebts,
    hold,
    latestCheck,
    withdrawalInProgress: openDisbursements > 0,
  };
}

/**
 * The member's own money in the group, for the money screen and the agent: what can be withdrawn
 * now, what is locked until a payout time, the debts due and any hold. Same figures as the
 * withdrawal check uses.
 */
export async function readMyMoney(
  userId: string,
  groupId: string,
  db: Db = getPrisma(),
  now: Date = clock.now(),
) {
  const state = await loadMoneyState(db, { userId, groupId });
  const figures = availableToWithdraw({
    payableBalance: state.payableBalance,
    credits: state.credits,
    now,
    feeSchedule: feeSchedule(),
    debts: state.debts,
  });
  return {
    available: figures.available,
    locked: figures.locked,
    unlocksAt: figures.unlocksAt,
    debtsDue: dueDebtsTotal(state.debts, now),
    hold: state.hold,
    withdrawalsPaused: state.latestCheck?.status === 'ALERT',
    withdrawalInProgress: state.withdrawalInProgress,
  };
}

async function loadWithdrawal(
  db: Db,
  input: { userId: string; groupId: string; amount: number | 'ALL'; lang?: 'fr' | 'en' },
) {
  const state = await loadMoneyState(db, input);
  const { access, member, payableBalance, credits, hold, latestCheck } = state;
  const withdrawalDebts = state.debts;
  const fee = feeSchedule();
  const withdrawal = validateWithdrawal({
    amount: input.amount,
    payableBalance,
    credits,
    feeSchedule: fee,
    now: clock.now(),
    hold,
    reconciliationStatus: latestCheck?.status ?? null,
    withdrawalInProgress: state.withdrawalInProgress,
    hasActivePaymentNumber: member.user.paymentNumbers.length === 1,
    debts: withdrawalDebts,
  });
  if (!withdrawal.ok) {
    const amountIn = (amount: number) => ({
      fr: formatXAF(amount, 'fr'),
      en: formatXAF(amount, 'en'),
    });
    switch (withdrawal.code) {
      case 'HOLD_ACTIVE':
        throw payoutError('HOLD_ACTIVE', {
          params: {
            date: {
              fr: formatDateTime(withdrawal.until, 'fr'),
              en: formatDateTime(withdrawal.until, 'en'),
            },
          },
          details: {
            holdEnds: formatDateTime(withdrawal.until, input.lang ?? 'fr'),
            until: withdrawal.until.toISOString(),
          },
        });
      case 'NOTHING_TO_WITHDRAW':
        throw payoutError('NOTHING_TO_WITHDRAW', { params: { minimum: amountIn(MIN_WITHDRAWAL) } });
      case 'BELOW_MINIMUM_WITHDRAWAL':
        throw payoutError('BELOW_MINIMUM_WITHDRAWAL', {
          params: { minimum: amountIn(withdrawal.minimum) },
        });
      case 'ABOVE_AVAILABLE':
        throw payoutError('ABOVE_AVAILABLE', {
          params: { available: amountIn(withdrawal.available) },
        });
      default:
        throw payoutError(withdrawal.code);
    }
  }
  const number = member.user.paymentNumbers[0];
  if (!number) throw payoutError('NO_ACTIVE_PAYMENT_NUMBER');
  return {
    access,
    member,
    number,
    withdrawal,
    feeSchedule: fee,
    payableBalance,
    credits,
    debts: withdrawalDebts,
    hold,
    latestCheck,
  };
}

export async function withdrawalPreview(
  db: Db,
  input: { userId: string; groupId: string; amount: number | 'ALL'; lang: 'fr' | 'en' },
) {
  const loaded = await loadWithdrawal(db, input);
  const act = ui((copy) => copy.confirmation.actions.withdraw.title);
  const title = act;
  const button = ui((copy) => copy.confirmation.actions.withdraw.button, {
    amount: formatXAF(loaded.withdrawal.amount, input.lang),
  });
  const feeLine = ui((copy) => copy.withdraw.fee);
  // D44: in wallet mode the money goes into the member's wallet, not to the number.
  const destination =
    getEnv().GROUP_FUNDS === 'wallet'
      ? walletTexts.withdrawToWallet
      : ui((copy) => copy.withdraw.to, {
          operator: loaded.number.operator === 'ORANGE' ? 'Orange' : 'MTN',
          number: maskNumber(loaded.number.number),
        });
  return {
    ...loaded,
    preview: {
      title,
      lines: [
        { label: act, amount: loaded.withdrawal.amount },
        { label: feeLine, amount: loaded.withdrawal.feeEstimate },
      ],
      total: sumFcfa([loaded.withdrawal.amount, loaded.withdrawal.feeEstimate]),
      notes: [destination],
      confirmLabel: button,
    },
  };
}

export async function createWithdrawal(
  tx: Prisma.TransactionClient,
  input: {
    groupId: string;
    membershipId: string;
    phone: string;
    amount: number;
    feeEstimated: number;
  },
) {
  const id = randomUUID();
  const disbursement = await tx.disbursement.create({
    data: {
      id,
      groupId: input.groupId,
      membershipId: input.membershipId,
      purpose: 'WITHDRAWAL',
      amount: input.amount,
      feeEstimated: input.feeEstimated,
      phoneSnapshot: input.phone,
      provider: groupMoneyProviderName(),
      status: 'CREATED',
    },
  });
  const sent = withdrawalSentPostings({
    operationId: id,
    membershipId: input.membershipId,
    amount: input.amount,
    feeEstimated: input.feeEstimated,
  });
  await appendLedgerEntry(tx, input.groupId, {
    type: 'DISBURSEMENT_SENT',
    occurredAt: clock.now().toISOString(),
    roundId: null,
    membershipId: input.membershipId,
    refType: 'Disbursement',
    refId: id,
    descriptionFr: 'Retrait envoyé',
    descriptionEn: 'Withdrawal sent',
    metadata: sent.metadata,
    postings: sent.postings,
  });
  return disbursement;
}

export async function createLoanDisbursement(
  tx: Prisma.TransactionClient,
  input: {
    groupId: string;
    loanId: string;
    membershipId: string;
    phone: string;
    principal: number;
    interest: number;
    feeEstimated: number;
  },
) {
  const id = randomUUID();
  const disbursement = await tx.disbursement.create({
    data: {
      id,
      groupId: input.groupId,
      membershipId: input.membershipId,
      purpose: 'LOAN',
      amount: input.principal,
      feeEstimated: input.feeEstimated,
      phoneSnapshot: input.phone,
      provider: groupMoneyProviderName(),
      status: 'CREATED',
    },
  });
  await tx.loan.update({ where: { id: input.loanId }, data: { disbursementId: id } });
  const sent = loanSentPostings({
    operationId: id,
    membershipId: input.membershipId,
    principal: input.principal,
    interest: input.interest,
    feeEstimated: input.feeEstimated,
  });
  await appendLedgerEntry(tx, input.groupId, {
    type: 'DISBURSEMENT_SENT',
    occurredAt: clock.now().toISOString(),
    roundId: null,
    membershipId: input.membershipId,
    refType: 'Disbursement',
    refId: id,
    descriptionFr: 'Prêt envoyé',
    descriptionEn: 'Loan disbursement sent',
    metadata: sent.metadata,
    postings: sent.postings,
  });
  return disbursement;
}

/**
 * Hands a recorded send to the provider. D44: one that settles at once (the wallet) is sent right
 * here, in the request that recorded it, so the member sees it done; any other goes to the job.
 */
export async function sendDisbursementNow(id: string): Promise<void> {
  const row = await getPrisma().disbursement.findUnique({
    where: { id },
    select: { provider: true },
  });
  if (row && settlesAtOnce(row.provider)) {
    await submitDisbursement(id);
    return;
  }
  await dispatchJob(
    'disbursements.submit',
    { disbursementId: id },
    { jobId: `disbursement-submit-${id}` },
  );
}

export async function submitDisbursement(id: string): Promise<void> {
  const db = getPrisma();
  const row = await db.disbursement.findUnique({ where: { id } });
  if (!row || row.status !== 'CREATED' || row.providerRef) return;
  // Rule 8: money is sent once. The row is claimed first, so a second run of this job never
  // reaches the operator, and a send whose answer was lost is never repeated blindly.
  const claim = sendClaim();
  const claimed = await db.disbursement.updateMany({
    where: { id, status: 'CREATED', providerRef: null },
    data: { providerRef: claim },
  });
  if (claimed.count !== 1) return;
  try {
    // D44, rule 8: the row's own provider, never the configured one.
    const started = await getProviderFor(row.provider).disburse({
      amount: row.amount,
      phone: row.phoneSnapshot,
      externalRef: row.id,
      description: `NjangiTrust withdrawal ${row.id}`,
    });
    await db.disbursement.updateMany({
      where: { id, providerRef: claim },
      data: { providerRef: started.providerRef, status: 'PENDING' },
    });
    // D44: the wallet and the simulator confirm at once, so the status is checked in this request;
    // the scheduled poll stays as the safety net.
    if (settlesAtOnce(row.provider)) await pollDisbursement(id);
    await scheduleDisbursementPoll(id, 5_000);
  } catch (error) {
    if (providerRefused(error)) {
      // The operator said no before sending anything: the money goes back to the member.
      await returnFailedDisbursement(id);
      return;
    }
    log.error(
      { disbursementId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'send requested but its answer was lost; not sent again, needs a check with the operator',
    );
    await scheduleDisbursementPoll(id, 10 * 60_000);
  }
}

/**
 * A send recorded in the ledger (its money already left the payable, D18.1) but never handed to the
 * operator, because the server stopped after the commit: the member would wait for ever and the
 * group could not close. Sent now, once: `submitDisbursement` claims the row first, so a run that
 * overlaps the normal one, or a second recovery, never sends it twice (rule 8). Withdrawals, loans
 * and solidarity payouts alike; only rows older than two minutes are taken.
 */
export async function recoverUnsentDisbursements(
  now: Date = clock.now(),
  options: { limit?: number; groupId?: string } = {},
): Promise<number> {
  const db = getPrisma();
  const limit = options.limit ?? 50;
  const inGroup = options.groupId ? { groupId: options.groupId } : {};
  const stale = await db.disbursement.findMany({
    where: {
      status: 'CREATED',
      providerRef: null,
      createdAt: { lt: new Date(now.getTime() - 2 * 60_000) },
      // A wallet row is the exception to "a closed group takes no new activity" (D28): its money
      // moves between the group and the member's wallet and must never be left half done.
      OR: [{ provider: 'wallet' }, { group: { status: { not: 'CLOSED' } } }],
      ...inGroup,
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  for (const { id } of stale) await submitDisbursement(id);
  // D44, rule 8: a wallet payout left with a claim, or PENDING with its credit booked and nobody
  // polling it, is resolved from the wallet ledger; closed groups included (M4).
  const left = await db.disbursement.findMany({
    where: {
      provider: 'wallet',
      OR: [
        {
          status: 'CREATED',
          providerRef: { startsWith: 'claim:' },
          updatedAt: { lt: new Date(now.getTime() - WALLET_CLAIM_GRACE_MS) },
        },
        { status: 'PENDING', updatedAt: { lt: new Date(now.getTime() - WALLET_QUIET_MS) } },
      ],
      ...inGroup,
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  for (const { id } of left) await pollDisbursement(id);
  return stale.length + left.length;
}

/** How long a claim may sit before a wallet payout stops assuming its sender is still running. */
const WALLET_CLAIM_GRACE_MS = 60_000;
/** A wallet payout quiet for this long is not being worked on by a request any more. */
const WALLET_QUIET_MS = 3 * 60_000;

/**
 * D44, rule 8: a wallet payout left with a claim is KNOWN from the wallet ledger (our own
 * database). Booked: the reference is set and the send completes as usual. Not booked: nothing was
 * credited (the booking is one transaction), so the claim is released and the same idempotent call
 * is made again. Both updates are guarded on the claim value, so two pollers cannot both act.
 * Returns true when the row was resolved and polling should go on.
 */
async function resolveWalletClaim(
  id: string,
  row: { providerRef: string | null; updatedAt: Date },
): Promise<boolean> {
  if (!row.providerRef || clock.nowMs() - row.updatedAt.getTime() < WALLET_CLAIM_GRACE_MS)
    return false;
  const db = getPrisma();
  if (await payoutBooked(id)) {
    const set = await db.disbursement.updateMany({
      where: { id, status: 'CREATED', providerRef: row.providerRef },
      data: { providerRef: walletPayoutRef(id), status: 'PENDING' },
    });
    return set.count === 1;
  }
  const released = await db.disbursement.updateMany({
    where: { id, status: 'CREATED', providerRef: row.providerRef },
    data: { providerRef: null },
  });
  if (released.count === 1) await submitDisbursement(id);
  return false;
}

/**
 * Owner decision, 29 Nov: a disbursement returned as FAILED that the provider later reports
 * SUCCESSFUL was really paid, so the late success is the truth (lateCompleteDisbursement, exactly
 * once). Only a real provider reference can say so: a claim never reached the provider. A wallet
 * payout is never returned once credited (payIntoWallet and returnFailedDisbursement both refuse),
 * so none is checked.
 */
async function verifyLateSuccess(row: {
  id: string;
  provider: string;
  providerRef: string | null;
  settledAt: Date | null;
  updatedAt: Date | null;
}): Promise<void> {
  if (!row.providerRef || isSendClaim(row.providerRef) || row.provider === 'wallet') return;
  try {
    const status = await getProviderFor(row.provider).getDisbursementStatus(row.providerRef);
    if (status.status === 'SUCCESSFUL') await lateCompleteDisbursement(row.id, status.fee);
    // FAILED is its final word. Anything else, or no answer, is asked again (M3).
    else if (status.status !== 'FAILED') await recheckLater(row);
  } catch (error) {
    log.warn(
      { disbursementId: row.id, errorName: error instanceof Error ? error.name : 'Error' },
      'late success check failed',
    );
    await recheckLater(row);
  }
}

/**
 * M2, rule 8: before an approved loan is sent AGAIN, the returned send is asked about. SUCCESSFUL:
 * it was paid after all, so it is booked (lateCompleteDisbursement) and the loan is not sent again.
 * FAILED: sending again is safe. Anything else, or no answer, waits: a loan is never paid twice.
 */
export async function askBeforeResending(
  disbursementId: string,
): Promise<'late' | 'wait' | 'retry'> {
  const row = await getPrisma().disbursement.findUnique({
    where: { id: disbursementId },
    select: {
      id: true,
      groupId: true,
      purpose: true,
      status: true,
      provider: true,
      providerRef: true,
      settledAt: true,
      updatedAt: true,
    },
  });
  if (
    !row ||
    row.status !== 'FAILED' ||
    !row.providerRef ||
    isSendClaim(row.providerRef) ||
    row.provider === 'wallet'
  )
    return 'retry';
  // LOW-3: not before the verification poll (60 minutes after the return) has had its turn and a
  // margin: 2 hours. The hourly scan would otherwise send the loan again before it is asked.
  const age = clock.nowMs() - (row.settledAt ?? row.updatedAt).getTime();
  if (age < RESEND_AFTER_MS) return 'wait';
  let answer: 'SUCCESSFUL' | 'FAILED' | 'unknown' = 'unknown';
  try {
    const status = await getProviderFor(row.provider).getDisbursementStatus(row.providerRef);
    if (status.status === 'SUCCESSFUL') {
      await lateCompleteDisbursement(row.id, status.fee);
      return 'late';
    }
    if (status.status === 'FAILED') answer = 'FAILED';
  } catch (error) {
    log.warn(
      { disbursementId: row.id, errorName: error instanceof Error ? error.name : 'Error' },
      'the returned send could not be asked about; the loan waits',
    );
  }
  if (answer === 'FAILED') return 'retry';
  // After about 3 days of silence the loan is left to a person, once.
  if (age >= LATE_CHECK_SPAN_MS) await flagForPerson(row, 'RESEND_BLOCKED');
  return 'wait';
}

/** A returned loan send is asked about, and the loan not sent again, until it is this old (LOW-3). */
const RESEND_AFTER_MS = 2 * 60 * 60_000;

/** M3: the verification of a returned send is repeated every 24 hours for about 3 days, then dropped. */
const LATE_CHECK_SPAN_MS = 72 * 60 * 60_000;

async function recheckLater(row: {
  id: string;
  settledAt: Date | null;
  updatedAt: Date | null;
}): Promise<void> {
  // LOW-6: the return's time, else the row's last change; without either there is nothing to
  // measure a span from, and asking again for ever is worse than stopping.
  const since = row.settledAt ?? row.updatedAt;
  if (!since) {
    log.error({ disbursementId: row.id }, 'late success check stopped: the row has no date');
    return;
  }
  const age = clock.nowMs() - since.getTime();
  if (age >= LATE_CHECK_SPAN_MS) {
    log.error(
      { disbursementId: row.id },
      'late success check gave up: the provider never answered',
    );
    return;
  }
  await scheduleDisbursementPoll(row.id, 24 * 60 * 60_000);
}

export async function pollDisbursement(id: string): Promise<void> {
  const db = getPrisma();
  let row = await db.disbursement.findUnique({ where: { id } });
  if (row?.status === 'FAILED') {
    await verifyLateSuccess(row);
    return;
  }
  if (!row || !['CREATED', 'PENDING', 'EXPIRED'].includes(row.status)) return;
  if (!row.providerRef) {
    await submitDisbursement(id);
    return;
  }
  if (isSendClaim(row.providerRef) && row.provider === 'wallet') {
    if (!(await resolveWalletClaim(id, row))) return;
    row = await db.disbursement.findUnique({ where: { id } });
    if (!row || row.status !== 'PENDING' || !row.providerRef) return;
  }
  if (isSendClaim(row.providerRef)) {
    // Sent, answer lost: the money stays in flight (never sent twice) until a manual check.
    await db.disbursement.updateMany({
      where: { id, status: 'CREATED' },
      data: { status: 'EXPIRED' },
    });
    return;
  }
  let providerStatus: Awaited<
    ReturnType<ReturnType<typeof getProviderFor>['getDisbursementStatus']>
  >;
  try {
    providerStatus = await getProviderFor(row.provider).getDisbursementStatus(row.providerRef);
  } catch (error) {
    log.warn(
      { disbursementId: id, errorName: error instanceof Error ? error.name : 'Error' },
      'provider disbursement status check failed; retrying',
    );
    await scheduleDisbursementPoll(id, 60_000);
    return;
  }
  const age = clock.nowMs() - row.createdAt.getTime();
  if (providerStatus.status === 'PENDING') {
    if (age >= 10 * 60_000)
      await db.disbursement.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
    await scheduleDisbursementPoll(
      id,
      age < 10 * 60_000 ? 30_000 : age < 24 * 60 * 60_000 ? 60 * 60_000 : 24 * 60 * 60_000,
    );
    return;
  }
  if (providerStatus.status === 'FAILED') {
    await returnFailedDisbursement(id);
    return;
  }
  await completeDisbursement(id, providerStatus.fee);
}

async function completeDisbursement(id: string, providerFee?: number) {
  const db = getPrisma();
  const now = clock.now();
  const head = await db.disbursement.findUnique({ where: { id }, select: { groupId: true } });
  if (!head) return;
  const amount = await db.$transaction(async (tx) => {
    // Lock order of every writer of a send: the group, then the row (LOW-2).
    await lockGroup(tx, head.groupId, 'update');
    await tx.$queryRaw`SELECT "id" FROM "Disbursement" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.disbursement.findUnique({ where: { id }, include: { loan: true } });
    if (!row || row.status === 'SUCCESSFUL') return null;
    const fee = resolveFee({
      providerFee,
      schedule: feeSchedule(),
      kind: 'DISBURSEMENT',
      // A solidarity send's fee was estimated on the voted amount, which includes it.
      amount: row.purpose === 'SOLIDARITY' ? sumFcfa([row.amount, row.feeEstimated]) : row.amount,
    });
    const changed = await tx.disbursement.updateMany({
      where: { id, status: { in: ['CREATED', 'PENDING', 'EXPIRED'] } },
      data: { status: 'SUCCESSFUL', feeActual: fee.fee, settledAt: now },
    });
    if (changed.count !== 1) return null;
    const sent = await tx.ledgerTransaction.findFirst({
      where: {
        groupId: row.groupId,
        refType: 'Disbursement',
        refId: id,
        type: 'DISBURSEMENT_SENT',
      },
      include: { postings: true },
    });
    if (!sent) throw new Error('Withdrawal send is missing from the ledger');
    const completed = disbursementCompletedPostings({
      operationId: id,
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
      ...SEND_TEXTS[row.purpose].completed,
      metadata: { ...completed.metadata, amount: row.amount, purpose: row.purpose },
      postings: completed.postings,
    });
    if (row.purpose === 'LOAN' && row.loan) {
      await tx.loan.update({ where: { id: row.loan.id }, data: { status: 'DISBURSED' } });
    }
    if (row.purpose === 'SOLIDARITY') {
      await tx.solidarityRequest.updateMany({
        where: { disbursementId: id, status: 'APPROVED' },
        data: { status: 'PAID' },
      });
    }
    return row.amount;
  });
  if (amount === null) return;
  const action = await db.pendingAction.findFirst({
    where: { resultRef: id, status: 'CONFIRMED' },
    select: { id: true },
  });
  if (action)
    await completePendingAction(action.id, {
      status: 'DONE',
      resultRef: id,
      summary: {
        fr: `Retrait de ${formatXAF(amount, 'fr')} confirmé`,
        en: `Withdrawal of ${formatXAF(amount, 'en')} confirmed`,
      },
    });
}

export async function returnFailedDisbursement(id: string) {
  const db = getPrisma();
  const now = clock.now();
  const head = await db.disbursement.findUnique({ where: { id }, select: { groupId: true } });
  if (!head) return null;
  const returned = await db.$transaction(async (tx) => {
    // Lock order of every writer of a send: the group, then the row.
    await lockGroup(tx, head.groupId, 'update');
    await tx.$queryRaw`SELECT "id" FROM "Disbursement" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await tx.disbursement.findUnique({ where: { id }, include: { loan: true } });
    if (!row || row.status === 'FAILED') return null;
    // D44: a wallet payout that was credited is never returned to the group: the member has the
    // money, and a failure reported from a poll that read the row earlier is stale.
    if (
      row.provider === 'wallet' &&
      (await tx.walletEntry.findUnique({
        where: {
          type_refType_refId: { type: 'GROUP_PAYOUT', refType: 'Disbursement', refId: id },
        },
        select: { id: true },
      }))
    )
      return null;
    const changed = await tx.disbursement.updateMany({
      where: { id, status: { in: ['CREATED', 'PENDING', 'EXPIRED'] } },
      data: { status: 'FAILED', settledAt: now },
    });
    if (changed.count !== 1) return null;
    const sent = await tx.ledgerTransaction.findFirst({
      where: {
        groupId: row.groupId,
        refType: 'Disbursement',
        refId: id,
        type: 'DISBURSEMENT_SENT',
      },
      include: { postings: true },
    });
    if (!sent) throw new Error('Withdrawal send is missing from the ledger');
    const returnedEntry = await appendLedgerEntry(tx, row.groupId, {
      type: 'DISBURSEMENT_RETURNED',
      occurredAt: now.toISOString(),
      roundId: null,
      membershipId: row.membershipId,
      refType: 'Disbursement',
      refId: id,
      ...SEND_TEXTS[row.purpose].returned,
      metadata: { sentSeq: sent.seq },
      postings: disbursementReturnedPostings(
        sent.postings.map((posting) => ({ account: posting.account, amount: posting.amount })),
      ),
    });
    if (row.purpose === 'LOAN' && row.loan) {
      await tx.loan.update({ where: { id: row.loan.id }, data: { status: 'APPROVED' } });
    } else if (row.purpose === 'SOLIDARITY') {
      // The money is back in the fund: the request failed, and the clawbacks this payout had
      // caused are released at once (owner Q1, Q3).
      await tx.solidarityRequest.updateMany({
        where: { disbursementId: id, status: 'APPROVED' },
        data: { status: 'FAILED' },
      });
      const credited = await sealClawbackReleases(tx, {
        groupId: row.groupId,
        returnedSeq: returnedEntry.seq,
        now,
      });
      for (const membershipId of credited) {
        await settleDueDebts(tx, { groupId: row.groupId, membershipId, now });
      }
    } else {
      await settleDueDebts(tx, { groupId: row.groupId, membershipId: row.membershipId, now });
    }
    return row;
  });
  if (!returned) return;
  // One check later: a provider that failed a send may confirm it afterwards (lateCompleteDisbursement).
  if (returned.providerRef && !isSendClaim(returned.providerRef) && returned.provider !== 'wallet')
    await scheduleDisbursementPoll(id, 60 * 60_000);
  const action = await db.pendingAction.findFirst({
    where: { resultRef: id, status: 'CONFIRMED' },
    select: { id: true },
  });
  if (action)
    await completePendingAction(action.id, {
      status: 'FAILED',
      failureCode: 'DISBURSEMENT_FAILED',
      failureText: {
        fr: 'Le retrait a été refusé. Ton argent est de nouveau disponible.',
        en: 'The withdrawal failed. Your money is available again.',
      },
    });
}

/**
 * D22.1: record an operator-confirmed reversal of a completed disbursement. This is deliberately
 * separate from provider status polling: the operator must supply the fee the provider kept.
 * The row lock and ledger lookup make repeated operator callbacks idempotent.
 */
export async function recordDisbursementRefund(input: {
  disbursementId: string;
  feeKept: number;
  reason: string;
}): Promise<{ alreadyRecorded: boolean }> {
  const db = getPrisma();
  const now = clock.now();
  const head = await db.disbursement.findUnique({
    where: { id: input.disbursementId },
    select: { groupId: true },
  });
  if (!head) throw payoutError('ACTION_NOT_AVAILABLE');
  return db.$transaction(async (tx) => {
    await lockGroup(tx, head.groupId, 'update');
    await tx.$queryRaw`SELECT "id" FROM "Disbursement" WHERE "id" = ${input.disbursementId}::uuid FOR UPDATE`;
    const row = await tx.disbursement.findUnique({
      where: { id: input.disbursementId },
      include: { loan: true, solidarityRequest: true },
    });
    if (!row) throw payoutError('ACTION_NOT_AVAILABLE');
    // D44: a wallet payout already sits in the member's wallet; an operator refund would book the
    // money a second time. It is refused for wallet rows.
    if (row.provider === 'wallet') throw payoutError('ACTION_NOT_AVAILABLE');
    const prior = await tx.ledgerTransaction.findFirst({
      where: {
        groupId: row.groupId,
        refType: 'Disbursement',
        refId: row.id,
        type: 'DISBURSEMENT_REFUNDED',
      },
      select: { id: true, metadata: true },
    });
    if (prior) {
      const metadata = prior.metadata as { feeKept?: unknown };
      if (metadata.feeKept !== input.feeKept) throw payoutError('ACTION_NOT_AVAILABLE');
      return { alreadyRecorded: true };
    }
    if (row.status !== 'SUCCESSFUL' || row.feeActual === null)
      throw payoutError('ACTION_NOT_AVAILABLE');
    if (input.feeKept > row.feeActual) throw payoutError('INVALID_AMOUNT');
    const completed = await tx.ledgerTransaction.findFirst({
      where: {
        groupId: row.groupId,
        refType: 'Disbursement',
        refId: row.id,
        type: completionType(row.purpose),
      },
      include: { postings: true },
    });
    // A send confirmed late has two sends under one disbursement (the first was returned): the one
    // to refund is the send whose in-flight account the completion closed.
    const inFlight = completed?.postings.find((p) =>
      p.account.startsWith('inflight:disbursement:'),
    );
    const sent = inFlight
      ? (
          await tx.ledgerTransaction.findMany({
            where: {
              groupId: row.groupId,
              refType: 'Disbursement',
              refId: row.id,
              type: 'DISBURSEMENT_SENT',
            },
            include: { postings: true },
            orderBy: { seq: 'desc' },
          })
        ).find((entry) => entry.postings.some((p) => p.account === inFlight.account))
      : undefined;
    if (!sent || !completed) throw payoutError('ACTION_NOT_AVAILABLE');
    // A send confirmed late that left a debt has no refund: the debt is booked against the member
    // and a refund would credit the source for money it never gave (an operator decides by hand).
    if (Number((sent.metadata as { lateDebt?: unknown }).lateDebt) > 0)
      throw payoutError('ACTION_NOT_AVAILABLE');

    let paidBack = 0;
    let installmentIds: string[] = [];
    if (row.purpose === 'LOAN') {
      if (!row.loan) throw payoutError('ACTION_NOT_AVAILABLE');
      const installments = await tx.obligation.findMany({
        where: { loanId: row.loan.id },
        select: { id: true, amount: true, status: true },
      });
      const openPayments = await tx.paymentIntent.findMany({
        where: {
          groupId: row.groupId,
          membershipId: row.membershipId,
          status: { in: ['CREATED', 'PENDING', 'EXPIRED'] },
        },
        select: { obligationIds: true },
      });
      const inPayment = new Set(openPayments.flatMap((payment) => payment.obligationIds));
      const settlement = loanRefundSettlement({
        totalDue: row.loan.totalDue,
        installments: installments.map((installment) => ({
          ...installment,
          inPendingPayment: inPayment.has(installment.id),
        })),
      });
      if (!settlement.ok) throw payoutError('INSTALLMENT_PAYMENT_PENDING');
      paidBack = settlement.paidBack;
      installmentIds = settlement.cancelInstallmentIds;
    }

    const refunded = disbursementRefundedPostings({
      sent: { postings: sent.postings, metadata: sent.metadata as Record<string, unknown> },
      completed: {
        postings: completed.postings,
        metadata: completed.metadata as Record<string, unknown>,
      },
      completedSeq: completed.seq,
      feeKept: input.feeKept,
      ...(row.purpose === 'LOAN' ? { paidBack } : {}),
    });
    const entry = await appendLedgerEntry(tx, row.groupId, {
      type: 'DISBURSEMENT_REFUNDED',
      occurredAt: now.toISOString(),
      roundId: null,
      membershipId: row.membershipId,
      refType: 'Disbursement',
      refId: row.id,
      descriptionFr: 'Versement remboursé par l’opérateur',
      descriptionEn: 'Disbursement refunded by the operator',
      metadata: refunded.metadata,
      postings: refunded.postings,
    });
    const changed = await tx.disbursement.updateMany({
      where: { id: row.id, status: 'SUCCESSFUL' },
      data: { status: 'REFUNDED', settledAt: now },
    });
    if (changed.count !== 1) throw payoutError('ACTION_NOT_AVAILABLE');

    if (row.purpose === 'LOAN' && row.loan) {
      await tx.obligation.updateMany({
        where: { id: { in: installmentIds }, status: 'DUE' },
        data: { status: 'CANCELLED' },
      });
      await tx.loan.update({ where: { id: row.loan.id }, data: { status: 'REFUNDED' } });
      // Q2, R5.3: the installments already repaid were credited back to the payable: the member's
      // due debts are taken from it like from any credit.
      if (paidBack > 0)
        await settleDueDebts(tx, { groupId: row.groupId, membershipId: row.membershipId, now });
    } else if (row.purpose === 'SOLIDARITY') {
      await tx.solidarityRequest.updateMany({
        where: { disbursementId: row.id, status: 'PAID' },
        data: { status: 'REFUNDED' },
      });
      const credited = await sealClawbackReleases(tx, {
        groupId: row.groupId,
        returnedSeq: entry.seq,
        now,
      });
      for (const membershipId of credited)
        await settleDueDebts(tx, { groupId: row.groupId, membershipId, now });
    } else {
      await settleDueDebts(tx, { groupId: row.groupId, membershipId: row.membershipId, now });
    }
    const problems = checkLedger(row.groupId, await readChain(tx, row.groupId));
    if (problems.length > 0) throw new Error('Disbursement refund would leave the ledger unsound');
    await audit(
      {
        action: 'payout.disbursement.refunded',
        groupId: row.groupId,
        target: `Disbursement:${row.id}`,
        details: { purpose: row.purpose, feeKept: input.feeKept, reason: input.reason },
        system: true,
      },
      tx,
    );
    return { alreadyRecorded: false };
  });
}

export async function scheduleDisbursementPoll(id: string, delayMs: number) {
  await dispatchJob(
    'disbursements.poll',
    { disbursementId: id },
    { jobId: `disbursement-poll-${id}-${randomUUID()}`, at: new Date(clock.nowMs() + delayMs) },
  );
}

export async function getOwnWithdrawal(userId: string, id: string) {
  const row = await getPrisma().disbursement.findFirst({
    where: { id, purpose: 'WITHDRAWAL', membership: { userId } },
  });
  if (!row) throw payoutError('ACTION_NOT_AVAILABLE');
  return {
    id: row.id,
    amount: row.amount,
    feeEstimated: row.feeEstimated,
    feeActual: row.feeActual,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    settledAt: row.settledAt?.toISOString() ?? null,
  };
}

/** Prepares the withdrawal card (the member confirms it in the app). */
export async function requestWithdrawal(
  actor: AuthActor,
  groupId: string,
  amount: number | 'ALL',
  origin: ActionOrigin = 'UI',
) {
  return createPendingAction({
    userId: actor.userId,
    groupId,
    lang: actor.lang,
    origin,
    type: 'WITHDRAW',
    args: { groupId, amount },
  });
}
