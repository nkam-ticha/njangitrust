// The member's financial record (D34 extension): GET /v1/me/money-report answers a short-lived link to
// a PDF that holds only the member's own money (contributions, payments, payouts, loans, bids, ledger
// entries about them and their wallet). Strict schemas: nothing unlisted can travel.
import { z } from 'zod';
import { instantSchema, languageSchema } from './common';

/** `?lang=fr|en`: the app passes its current language; without it the member's saved language is used. */
export const moneyReportQuerySchema = z.strictObject({ lang: languageSchema.optional() });
export type MoneyReportQuery = z.infer<typeof moneyReportQuerySchema>;

/** `njangi-dossier-financier-YYYY-MM-DD.pdf`, the day being the day of issue in Cameroon. */
export const moneyReportFilenameSchema = z
  .string()
  .regex(/^njangi-dossier-financier-\d{4}-\d{2}-\d{2}\.pdf$/);

export const moneyReportLinkSchema = z.strictObject({
  /** The address of the PDF; it carries a signed token and works without a bearer for 5 minutes. */
  url: z.string().url(),
  expiresAt: instantSchema,
  filename: moneyReportFilenameSchema,
});
export type MoneyReportLink = z.infer<typeof moneyReportLinkSchema>;
