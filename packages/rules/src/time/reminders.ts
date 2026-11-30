// When payment reminders go out (spec 2.9 `reminders`, spec 1.8, FSD NOT-01, R6.1): at 08:00
// Africa/Douala, 3 days before the deadline, the day before, the day itself, and the day after with
// the fine notice. Pure: `now` is an argument; Douala is UTC+1 all year, so a calendar day is a
// fixed 24-hour span shifted by one hour.
import { assertDate, DAY_MS, DOUALA_UTC_OFFSET_HOURS, HOUR_MS, toDoualaLocal } from './douala';

export type ReminderStep = 'D-3' | 'D-1' | 'D' | 'D+1';

/** Spec 2.9: reminders go out in the hour that starts at 08:00 Douala time. */
export const REMINDER_HOUR = 8;

/** True from 08:00:00 to 08:59:59.999 Africa/Douala. */
export function isReminderHour(now: Date): boolean {
  return toDoualaLocal(now).hour === REMINDER_HOUR;
}

const DAY_OFFSET = DOUALA_UTC_OFFSET_HOURS * HOUR_MS;
const localDay = (at: Date) => Math.floor((assertDate(at) + DAY_OFFSET) / DAY_MS);

/** The UTC instant at which the Douala calendar day of `at` began (00:00 local). */
export function doualaDayStart(at: Date): Date {
  return new Date(localDay(at) * DAY_MS - DAY_OFFSET);
}

/**
 * NOT-01: which reminder `now` is for an obligation due at `dueAt`: D-3, D-1, D (the day of the
 * deadline) or D+1 (the fine notice), counted in Douala calendar days, and only in the 08:00 hour;
 * null at any other time.
 */
export function reminderStep(dueAt: Date, now: Date): ReminderStep | null {
  const days = localDay(now) - localDay(dueAt);
  if (!isReminderHour(now)) return null;
  switch (days) {
    case -3:
      return 'D-3';
    case -1:
      return 'D-1';
    case 0:
      return 'D';
    case 1:
      return 'D+1';
    default:
      return null;
  }
}
