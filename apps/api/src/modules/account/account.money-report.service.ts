// The financial record of a member (D34 extension): issuing the signed link and building the PDF.
// The document is made from the export's own allowlist mapper (`toDataExport`), picking only the
// money sections; no new read of personal text is added here. Nothing is kept: the PDF is built in
// memory inside the file request.
import type { Lang } from '@njangi/shared';
import type { MoneyReportLink } from '@njangi/shared/contracts/money-report';
import { getEnv } from '../../config/env';
import { toDataExport } from '../../dto';
import { clock } from '../../lib/clock';
import { commonError } from '../../lib/errors';
import { getPrisma } from '../../lib/prisma';
import { audit } from '../audit';
import { loadDataExport } from './account.export';
import {
  buildMoneyReportDocument,
  moneyReportFilename,
  type MoneyReportDocument,
} from './account.money-report';
import { renderMoneyReportPdf } from './account.money-report.pdf';
import { signMoneyReportToken, verifyMoneyReportToken } from './account.money-report.token';

/** The server's own secret, never a new one: the key that seals actions, or the refresh secret. */
function signingSecret(): string {
  const env = getEnv();
  return env.HASH_SECRET ?? env.JWT_REFRESH_SECRET;
}

/** Where the PDF is served; the token is the only credential the link carries. */
function fileUrl(token: string): string {
  const base = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '');
  return `${base}/v1/me/money-report/file?t=${encodeURIComponent(token)}`;
}

/** GET /me/money-report: a link to the member's own PDF, valid five minutes. */
export async function issueMoneyReportLink(userId: string, lang?: Lang): Promise<MoneyReportLink> {
  const user = await getPrisma().user.findUnique({
    where: { id: userId },
    select: { language: true, deletedAt: true },
  });
  if (!user || user.deletedAt) throw commonError('UNAUTHENTICATED');
  const now = clock.now();
  const { token, expiresAt } = signMoneyReportToken(
    signingSecret(),
    { userId, lang: lang ?? user.language },
    now.getTime(),
  );
  return {
    url: fileUrl(token),
    expiresAt: expiresAt.toISOString(),
    filename: moneyReportFilename(now),
  };
}

/** The member a link was issued to, or null when it is expired, altered or not a link at all. */
export function memberOfMoneyReportToken(token: string): { userId: string; lang: Lang } | null {
  return verifyMoneyReportToken(signingSecret(), token, clock.nowMs());
}

/** What the audit line says about an export: how many rows of each kind, never an amount or a name. */
type Counts = Record<string, number>;

/** The record's document model for a member, from the export's allowlist mapper (money sections only). */
export async function buildMoneyReport(
  userId: string,
  lang: Lang,
  now: Date,
): Promise<{ document: MoneyReportDocument; counts: Counts }> {
  const data = toDataExport(await loadDataExport(userId));
  const document = buildMoneyReportDocument(
    {
      profile: { name: data.profile.name, language: data.profile.language },
      groups: data.groups,
      obligations: data.obligations,
      payments: data.payments,
      withdrawals: data.withdrawals,
      loans: data.loans,
      bids: data.bids,
      ledgerEntries: data.ledgerEntries,
      wallet: data.wallet,
    },
    lang,
    now,
  );
  return {
    document,
    counts: {
      groups: data.groups.length,
      obligations: data.obligations.length,
      payments: data.payments.length,
      withdrawals: data.withdrawals.length,
      loans: data.loans.length,
      bids: data.bids.length,
      ledgerEntries: data.ledgerEntries.length,
      walletEntries: data.wallet.entries.length,
    },
  };
}

/** The PDF of the record, written in `lang`; one audit line with counts only. */
export async function renderMoneyReport(
  userId: string,
  lang: Lang,
): Promise<{ pdf: Buffer; filename: string }> {
  const now = clock.now();
  const { document, counts } = await buildMoneyReport(userId, lang, now);
  const pdf = await renderMoneyReportPdf(document, now);
  await audit({
    action: 'account.money-report.exported',
    actorUserId: userId,
    target: `User:${userId}`,
    details: { ...counts, language: lang },
  });
  return { pdf, filename: moneyReportFilename(now) };
}
