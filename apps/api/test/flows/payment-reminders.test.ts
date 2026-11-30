// Payment reminders (spec 1.8, 2.9, FSD NOT-01, AC-11, R3.5, R6.1, R12.3) on the real services:
// one notice per member and group, at 08:00 Douala, 3 days before the deadline, the day before,
// the day itself and the day after (with the fine), never twice the same day, nothing for a member
// who pays or is paying, a reminder for a former member who still owes, none for a closed group.
// The dates are relative to the real day (the notices carry the database's own time).
import { DAY_MS, doualaDayStart, type ReminderStep } from '@njangi/rules';
import { formatXAF } from '@njangi/shared';
import { describe, expect, it } from 'vitest';
import { getPrisma } from '../../src/lib/prisma';
import { assessRoundFines } from '../../src/modules/fines';
import { notify } from '../../src/modules/notifications';
import {
  paymentReminders,
  registerPaymentReminders,
} from '../../src/modules/payments/payments.reminders';
import { realGroup } from '../helpers/money-flows';

type World = Awaited<ReturnType<typeof realGroup>>;

const today = doualaDayStart(new Date());
/** 08:30 Douala today: inside the reminder hour. */
const at0830 = new Date(today.getTime() + 8.5 * 3_600_000);

/** A started group whose round 1 is due at 18:00 Douala, `days` days after today. */
async function groupDueIn(days: number): Promise<World & { dueAt: Date }> {
  const world = await realGroup();
  const dueAt = new Date(today.getTime() + days * DAY_MS + 18 * 3_600_000);
  const round = world.rounds[0]!;
  await getPrisma().round.update({
    where: { id: round.id },
    data: { dueAt, payoutAt: new Date(dueAt.getTime() + DAY_MS) },
  });
  await getPrisma().obligation.updateMany({ where: { roundId: round.id }, data: { dueAt } });
  return { ...world, dueAt };
}

/** The reminders for this group only (the test database holds other groups too). */
async function remindersOf(world: World, now = at0830) {
  return (await paymentReminders(now)).filter((n) => n.groupId === world.groupId);
}

const STEPS: [ReminderStep, number][] = [
  ['D-3', 3],
  ['D-1', 1],
  ['D', 0],
  ['D+1', -1],
];

describe('which days a member is reminded (spec 1.8)', () => {
  for (const [step, days] of STEPS) {
    it(`sends exactly one notice per member on ${step}, and none the second time`, async () => {
      const world = await groupDueIn(days);
      if (step === 'D+1') {
        // The deadline passed yesterday: nobody paid, every member got the 1 000 FCFA fine (R6.1).
        expect(await assessRoundFines(world.rounds[0]!.id, at0830)).toBe(4);
      }
      const first = await remindersOf(world);
      expect(first).toHaveLength(4);
      expect(new Set(first.map((n) => n.userId)).size).toBe(4);
      for (const notice of first) {
        expect(notice).toMatchObject({ category: 'REMINDERS', deepLink: '/caisse' });
        expect(notice.title.fr).toBeTruthy();
        expect(notice.body.en).toContain('round 1');
        expect(notice.body.fr).toContain('le tour 1');
        expect(notice.body.fr).not.toMatch(/\bvous\b|\bvotre\b/);
      }
      // 10 000 contribution + 1 000 solidarity; on D+1 also the 1 000 fine: 12 000 (E4).
      const owed = step === 'D+1' ? 12_000 : 11_000;
      expect(first[0]!.body.fr).toContain(formatXAF(owed, 'fr'));
      expect(first[0]!.body.en).toContain(formatXAF(owed, 'en'));
      if (step === 'D+1') expect(first[0]!.body.en).toContain(formatXAF(1_000, 'en'));
      else expect(first[0]!.body.en).not.toContain('fine');

      await notify(first);
      expect(await remindersOf(world)).toEqual([]);
      // Nor an hour later the same day.
      expect(await remindersOf(world, new Date(at0830.getTime() + 20 * 60_000))).toEqual([]);
    });
  }

  it('says nothing on the other days, nor outside the 08:00 hour', async () => {
    const world = await groupDueIn(2);
    expect(await remindersOf(world)).toEqual([]);
    const three = await groupDueIn(3);
    expect(await remindersOf(three, new Date(today.getTime() + 9 * 3_600_000))).toEqual([]);
    expect(
      await remindersOf(three, new Date(today.getTime() + 7 * 3_600_000 + 59 * 60_000)),
    ).toEqual([]);
  });
});

describe('who is reminded (R3.5, R6.1, R12.3)', () => {
  it('leaves out a member who has paid and one whose payment is on its way', async () => {
    const world = await groupDueIn(1);
    const [paid, paying] = [world.members[0]!, world.members[1]!];
    await getPrisma().obligation.updateMany({
      where: { roundId: world.rounds[0]!.id, membershipId: paid.membershipId },
      data: { status: 'PAID', onTime: true, paidAt: new Date() },
    });
    const own = await getPrisma().obligation.findMany({
      where: { roundId: world.rounds[0]!.id, membershipId: paying.membershipId },
      select: { id: true },
    });
    const number = await getPrisma().paymentNumber.findFirstOrThrow({
      where: { userId: paying.id, activeTo: null },
    });
    await getPrisma().paymentIntent.create({
      data: {
        groupId: world.groupId,
        membershipId: paying.membershipId,
        obligationIds: own.map((o) => o.id),
        parts: [],
        amount: 11_000,
        phoneSnapshot: number.number,
        provider: 'mock',
        status: 'PENDING',
        providerRef: `test-${paying.membershipId}`,
      },
    });
    const notices = await remindersOf(world);
    expect(notices.map((n) => n.userId).sort()).toEqual(
      [world.admin, world.members[2]!].map((m) => m.id).sort(),
    );
    await getPrisma().paymentIntent.updateMany({
      where: { groupId: world.groupId, membershipId: paying.membershipId },
      data: { status: 'FAILED' },
    });
  });

  it('keeps reminding a member who left and still owes (R12.3)', async () => {
    const world = await groupDueIn(0);
    const leaver = world.members[2]!;
    await getPrisma().membership.update({
      where: { id: leaver.membershipId },
      data: { status: 'LEFT', leftAt: new Date() },
    });
    const notices = await remindersOf(world);
    expect(notices.some((n) => n.userId === leaver.id)).toBe(true);
  });

  it('says nothing for a closed group', async () => {
    const world = await groupDueIn(0);
    await getPrisma().group.update({ where: { id: world.groupId }, data: { status: 'CLOSED' } });
    expect(await remindersOf(world)).toEqual([]);
  });

  it('says nothing for a round that is not open or in payout', async () => {
    const world = await groupDueIn(0);
    await getPrisma().round.update({
      where: { id: world.rounds[0]!.id },
      data: { status: 'CLOSED' },
    });
    expect(await remindersOf(world)).toEqual([]);
  });
});

describe('registering the source', () => {
  it('can be called more than once', () => {
    registerPaymentReminders();
    expect(() => registerPaymentReminders()).not.toThrow();
  });
});
