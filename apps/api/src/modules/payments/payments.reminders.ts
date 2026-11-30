// Payment reminders (spec 1.8, 2.9 `reminders`, FSD NOT-01, AC-11, R3.5, R6.1, R12.3). A reminder
// source for the hourly `reminders.send` job: at 08:00 Africa/Douala, 3 days before an obligation's
// deadline, the day before, the day itself, and the day after with the fine notice, each member
// gets ONE notice per group per day with what they owe. It asks nothing of anyone who is already
// paying, and it reminds a member who LEFT or was REMOVED of what they still owe (R12.3).
// Which day is a reminder day is `reminderStep` of @njangi/rules; every amount is added by `sumFcfa`.
import {
  DAY_MS,
  doualaDayStart,
  isReminderHour,
  reminderStep,
  sumFcfa,
  type ReminderStep,
} from '@njangi/rules';
import { formatDateTime, formatXAF, type Bilingual } from '@njangi/shared';
import { paymentReminderTexts as t } from '@njangi/shared/i18n/server/reminders';
import { getPrisma } from '../../lib/prisma';
import { bilingual } from '../../lib/texts';
import { registerReminderSource, type NotificationInput } from '../notifications';

/** What a reminder is about: the obligations a member can pay by request, with a deadline. */
const REMINDED_KINDS = ['CONTRIBUTION', 'SOLIDARITY', 'LOAN_INSTALLMENT'] as const;
/** The notice that matters most when several reminder days meet in one day. */
const PRIORITY: readonly ReminderStep[] = ['D+1', 'D', 'D-1', 'D-3'];
/** Where a money notice opens (as the other money notices do). */
const LINK = '/caisse';
const OPEN_PAYMENT = ['CREATED', 'PENDING', 'EXPIRED'] as const;

const money = (amount: number): Bilingual => ({
  fr: formatXAF(amount, 'fr'),
  en: formatXAF(amount, 'en'),
});
const when = (at: Date): Bilingual => ({
  fr: formatDateTime(at, 'fr'),
  en: formatDateTime(at, 'en'),
});

function itemText(rounds: readonly number[]): Bilingual {
  if (rounds.length === 0) return bilingual(t.itemLoan);
  if (rounds.length === 1) return bilingual(t.itemRound, { round: rounds[0]! });
  return bilingual(t.itemRounds, { rounds: rounds.join(', ') });
}

/**
 * The reminders due at `now` (empty outside the 08:00 Douala hour). One per member and group, never
 * repeated the same Douala day, so the hourly job can call it as often as it likes.
 */
export async function paymentReminders(now: Date): Promise<NotificationInput[]> {
  if (!isReminderHour(now)) return [];
  const db = getPrisma();
  const today = doualaDayStart(now);
  const candidates = await db.obligation.findMany({
    where: {
      status: 'DUE',
      kind: { in: [...REMINDED_KINDS] },
      // D+1 .. D-3 around today: deadlines from yesterday to three days ahead (Douala days).
      dueAt: {
        gte: new Date(today.getTime() - DAY_MS),
        lt: new Date(today.getTime() + 4 * DAY_MS),
      },
      // R3.5, R6.1: rounds in progress only; a closed group takes no new activity (D28).
      round: { status: { in: ['OPEN', 'PAYOUT'] } },
      group: { status: 'ACTIVE', hiddenByDeveloperAt: null },
      membership: { status: { in: ['ACTIVE', 'LEAVING', 'LEFT', 'REMOVED'] } },
    },
    select: {
      id: true,
      amount: true,
      dueAt: true,
      groupId: true,
      membershipId: true,
      roundId: true,
      round: { select: { number: true } },
      membership: { select: { userId: true } },
    },
  });
  const dated = candidates.flatMap((o) => {
    const step = reminderStep(o.dueAt, now);
    return step ? [{ ...o, step }] : [];
  });
  if (dated.length === 0) return [];

  // A payment already on its way covers the obligation: nothing to remind (R3.5).
  const paying = await db.paymentIntent.findMany({
    where: {
      status: { in: [...OPEN_PAYMENT] },
      obligationIds: { hasSome: dated.map((o) => o.id) },
    },
    select: { obligationIds: true },
  });
  const covered = new Set(paying.flatMap((p) => p.obligationIds));

  const byMember = new Map<string, typeof dated>();
  for (const o of dated) {
    if (covered.has(o.id)) continue;
    const key = `${o.groupId}:${o.membershipId}`;
    byMember.set(key, [...(byMember.get(key) ?? []), o]);
  }
  if (byMember.size === 0) return [];

  // R6.1: the fines of those rounds, for the D+1 notice (what is owed now, and what was assessed).
  const everyItem = [...byMember.values()].flat();
  const fines = await db.obligation.findMany({
    where: {
      kind: 'FINE',
      status: { not: 'CANCELLED' },
      membershipId: { in: [...new Set(everyItem.map((o) => o.membershipId))] },
      roundId: { in: [...new Set(everyItem.flatMap((o) => (o.roundId ? [o.roundId] : [])))] },
    },
    select: { membershipId: true, roundId: true, amount: true, status: true },
  });

  // One notice per member, group and Douala day.
  const told = await db.notification.findMany({
    where: {
      category: 'REMINDERS',
      deepLink: LINK,
      createdAt: { gte: today },
      userId: { in: [...new Set(everyItem.map((o) => o.membership.userId))] },
    },
    select: { userId: true, groupId: true },
  });
  const alreadyTold = new Set(told.map((n) => `${n.groupId}:${n.userId}`));

  const out: NotificationInput[] = [];
  for (const items of byMember.values()) {
    const first = items[0]!;
    const userId = first.membership.userId;
    if (alreadyTold.has(`${first.groupId}:${userId}`)) continue;
    const step = PRIORITY.find((s) => items.some((o) => o.step === s))!;
    const owed = items.filter((o) => o.step === step);
    const roundNumbers = [...new Set(owed.flatMap((o) => (o.round ? [o.round.number] : [])))].sort(
      (a, b) => a - b,
    );
    const ownFines = fines.filter(
      (f) => f.membershipId === first.membershipId && owed.some((o) => o.roundId === f.roundId),
    );
    const fineAssessed = sumFcfa(ownFines.map((f) => f.amount));
    const lateDebt = step === 'D+1' ? ownFines.filter((f) => f.status === 'DUE') : [];
    const amount = sumFcfa([...owed.map((o) => o.amount), ...lateDebt.map((f) => f.amount)]);
    const deadline = when(new Date(Math.min(...owed.map((o) => o.dueAt.getTime()))));
    const params = { amount: money(amount), item: itemText(roundNumbers), deadline };
    const body =
      step === 'D-3'
        ? bilingual(t.bodyThreeDays, params)
        : step === 'D-1'
          ? bilingual(t.bodyDayBefore, params)
          : step === 'D'
            ? bilingual(t.bodyDeadlineDay, params)
            : fineAssessed > 0
              ? bilingual(t.bodyLateWithFine, { ...params, fine: money(fineAssessed) })
              : bilingual(t.bodyLate, params);
    out.push({
      userId,
      groupId: first.groupId,
      category: 'REMINDERS',
      title: bilingual(
        step === 'D+1' ? t.titleLate : step === 'D' ? t.titleLastDay : t.titleBefore,
      ),
      body,
      deepLink: LINK,
    });
  }
  return out;
}

let registered = false;

/** Start-up: the hourly reminders job calls `paymentReminders`. Safe to call more than once. */
export function registerPaymentReminders(): void {
  if (registered) return;
  registered = true;
  registerReminderSource(paymentReminders);
}
