import { describe, expect, it } from 'vitest';
import { doualaDayStart, isReminderHour, reminderStep } from './reminders';

// Douala is UTC+1 all year: 08:00 Douala is 07:00 UTC. A deadline on Saturday 2026-12-05 at 18:00
// Douala is 17:00 UTC.
const dueAt = new Date('2026-12-05T17:00:00.000Z');
const at = (iso: string) => new Date(iso);

describe('the hour of the reminders (spec 2.9: 08:00 Africa/Douala)', () => {
  it('is the hour from 08:00 to 08:59 Douala, i.e. 07:00 to 07:59 UTC', () => {
    expect(isReminderHour(at('2026-12-02T06:59:59.999Z'))).toBe(false);
    expect(isReminderHour(at('2026-12-02T07:00:00.000Z'))).toBe(true);
    expect(isReminderHour(at('2026-12-02T07:59:59.999Z'))).toBe(true);
    expect(isReminderHour(at('2026-12-02T08:00:00.000Z'))).toBe(false);
  });
});

describe('which reminder is due (spec 1.8, NOT-01, R6.1)', () => {
  it('gives D-3, D-1, D and D+1 at 08:00 Douala of those days, nothing on the others', () => {
    expect(reminderStep(dueAt, at('2026-12-02T07:00:00.000Z'))).toBe('D-3');
    expect(reminderStep(dueAt, at('2026-12-03T07:00:00.000Z'))).toBeNull(); // D-2
    expect(reminderStep(dueAt, at('2026-12-04T07:00:00.000Z'))).toBe('D-1');
    expect(reminderStep(dueAt, at('2026-12-05T07:00:00.000Z'))).toBe('D');
    expect(reminderStep(dueAt, at('2026-12-06T07:00:00.000Z'))).toBe('D+1');
    expect(reminderStep(dueAt, at('2026-12-07T07:00:00.000Z'))).toBeNull(); // D+2
    expect(reminderStep(dueAt, at('2026-11-30T07:00:00.000Z'))).toBeNull(); // D-5
  });

  it('gives nothing outside the 08:00 hour, even on a reminder day', () => {
    expect(reminderStep(dueAt, at('2026-12-05T06:59:00.000Z'))).toBeNull();
    expect(reminderStep(dueAt, at('2026-12-05T08:00:00.000Z'))).toBeNull();
    expect(reminderStep(dueAt, at('2026-12-05T17:00:00.000Z'))).toBeNull();
  });

  it('counts calendar days in Douala time, not 24-hour spans (midnight edges)', () => {
    // A deadline just after local midnight (00:30 Douala on the 5th = 23:30 UTC on the 4th).
    const late = at('2026-12-04T23:30:00.000Z');
    expect(reminderStep(late, at('2026-12-02T07:00:00.000Z'))).toBe('D-3');
    expect(reminderStep(late, at('2026-12-05T07:00:00.000Z'))).toBe('D');
    expect(reminderStep(late, at('2026-12-04T07:00:00.000Z'))).toBe('D-1');
    // A deadline at 23:59 Douala on the 5th (22:59 UTC) is still the 5th.
    const night = at('2026-12-05T22:59:00.000Z');
    expect(reminderStep(night, at('2026-12-05T07:00:00.000Z'))).toBe('D');
    expect(reminderStep(night, at('2026-12-06T07:00:00.000Z'))).toBe('D+1');
  });

  it('refuses invalid dates', () => {
    expect(() => reminderStep(new Date('x'), dueAt)).toThrow(RangeError);
  });
});

describe('the start of a Douala day', () => {
  it('is local midnight, as a UTC instant', () => {
    expect(doualaDayStart(at('2026-12-05T07:00:00.000Z'))).toEqual(at('2026-12-04T23:00:00.000Z'));
    expect(doualaDayStart(at('2026-12-04T22:59:59.999Z'))).toEqual(at('2026-12-03T23:00:00.000Z'));
    expect(doualaDayStart(at('2026-12-04T23:00:00.000Z'))).toEqual(at('2026-12-04T23:00:00.000Z'));
  });
});
