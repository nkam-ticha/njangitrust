// The member's financial record as a document model (D34 extension): tables of text, in the member's
// language, built ONLY from the money sections of the allowlist mapper's output (`toDataExport`).
// The input type below names those sections, so chat, assistant conversations, votes, devices,
// notification settings, payment numbers, hashes and every other member's data cannot reach the
// document. Every total is `sumFcfa` of the rules package and every amount goes through `formatXAF`.
import {
  formatClock,
  formatDateLong,
  formatDateShort,
  formatXAF,
  interpolate,
  toDouala,
  type Lang,
} from '@njangi/shared';
import type { DataExport } from '@njangi/shared/contracts/account';
import { moneyReportLabels } from '@njangi/shared/i18n/server/money-report';
import { sumFcfa } from '@njangi/rules';

/** The only parts of the export the record reads. */
export interface MoneyReportInput {
  profile: Pick<DataExport['profile'], 'name' | 'language'>;
  groups: DataExport['groups'];
  obligations: DataExport['obligations'];
  payments: DataExport['payments'];
  withdrawals: DataExport['withdrawals'];
  loans: DataExport['loans'];
  bids: DataExport['bids'];
  ledgerEntries: DataExport['ledgerEntries'];
  /** Absent when the export comes from a server that has no wallet yet. */
  wallet?: DataExport['wallet'];
}

export interface ReportColumn {
  header: string;
  align: 'left' | 'right';
  /** Relative width; the PDF turns the weights into whole points. */
  weight: number;
}

export interface ReportTable {
  title: string;
  /** A short grey line under the title that explains the columns. */
  caption: string | null;
  columns: ReportColumn[];
  rows: string[][];
  /** The totals row, one cell per column (the first holds its label), or null. */
  total: string[] | null;
}

export interface ReportSection {
  heading: string;
  /** Short facts under the heading: role, status, reliability. */
  lines: string[];
  tables: ReportTable[];
  /** "Aucune opération", written once when the section has no table. */
  none: string | null;
}

export interface MoneyReportDocument {
  lang: Lang;
  title: string;
  note: string;
  header: { label: string; value: string }[];
  summary: ReportTable | null;
  sections: ReportSection[];
  footerNote: string;
  /** "Page {{page}} / {{pages}}". */
  pageTemplate: string;
}

const left = (header: string, weight: number): ReportColumn => ({ header, align: 'left', weight });
const right = (header: string, weight: number): ReportColumn => ({
  header,
  align: 'right',
  weight,
});

const DASH = '–';

/** A credit is stored negative (spec 2.5); the record shows what the member holds as positive. */
const toMemberSign = (amount: number): number => (amount === 0 ? 0 : -amount);

/** "2 %" or "2,5 %" from a rate in per mille; whole numbers only, no floating point. */
function formatRate(permille: number, lang: Lang): string {
  const whole = Math.trunc(permille / 10);
  const tenth = permille % 10;
  const separator = lang === 'fr' ? ',' : '.';
  const number = tenth === 0 ? `${whole}` : `${whole}${separator}${Math.abs(tenth)}`;
  return lang === 'fr' ? `${number} %` : `${number}%`;
}

/** `njangi-dossier-financier-YYYY-MM-DD.pdf`, the day being the day of issue in Douala. */
export function moneyReportFilename(issuedAt: Date): string {
  const p = toDouala(issuedAt);
  const two = (n: number) => String(n).padStart(2, '0');
  return `njangi-dossier-financier-${p.year}-${two(p.month)}-${two(p.day)}.pdf`;
}

export function buildMoneyReportDocument(
  input: MoneyReportInput,
  lang: Lang,
  issuedAt: Date,
): MoneyReportDocument {
  const t = moneyReportLabels[lang];
  const day = (at: string | Date) => formatDateShort(at, lang, { withYear: true });
  const dayOrDash = (at: string | null) => (at === null ? DASH : day(at));
  const xaf = (amount: number) => formatXAF(amount, lang);
  const signed = (amount: number) => formatXAF(amount, lang, { sign: 'always' });
  const feeOf = (fee: number | null) => (fee === null ? DASH : xaf(fee));
  const groupName = new Map(input.groups.map((g) => [g.groupId, g.name]));

  const sections: ReportSection[] = input.groups.map((g) => groupSection(g.groupId));
  const wallet = input.wallet ? [walletSection(input.wallet)] : [];

  function groupSection(groupId: string): ReportSection {
    const g = input.groups.find((x) => x.groupId === groupId)!;
    const obligations = input.obligations.filter((o) => o.groupId === groupId);
    const payments = input.payments.filter((p) => p.groupId === groupId);
    const withdrawals = input.withdrawals.filter((w) => w.groupId === groupId);
    const loans = input.loans.filter((l) => l.groupId === groupId);
    const bids = input.bids.filter((b) => b.groupId === groupId);
    const ledger = input.ledgerEntries.filter((e) => e.groupId === groupId);
    const tables: ReportTable[] = [];

    if (obligations.length > 0) {
      const toPay = sumFcfa(obligations.filter((o) => o.status === 'DUE').map((o) => o.amount));
      tables.push({
        title: t.dues.title,
        caption: null,
        columns: [
          left(t.dues.due, 13),
          left(t.dues.what, 25),
          right(t.dues.round, 7),
          right(t.dues.amount, 19),
          left(t.dues.status, 14),
          left(t.dues.paidOn, 13),
        ],
        rows: obligations.map((o) => [
          day(o.dueAt),
          t.kinds[o.kind],
          o.roundNumber === null ? DASH : String(o.roundNumber),
          xaf(o.amount),
          t.obligationStatus[o.status],
          dayOrDash(o.paidAt),
        ]),
        total: [t.totals.dues, '', '', xaf(toPay), '', ''],
      });
    }

    if (payments.length > 0) {
      const done = payments.filter((p) => p.status === 'SUCCESSFUL');
      tables.push({
        title: t.payments.title,
        caption: null,
        columns: [
          left(t.payments.date, 22),
          right(t.payments.amount, 26),
          right(t.payments.fee, 20),
          left(t.payments.status, 20),
        ],
        rows: payments.map((p) => [
          day(p.createdAt),
          xaf(p.amount),
          feeOf(p.fee),
          t.operationStatus[p.status],
        ]),
        total: [
          t.totals.payments,
          xaf(sumFcfa(done.map((p) => p.amount))),
          xaf(sumFcfa(done.map((p) => p.fee ?? 0))),
          '',
        ],
      });
    }

    if (withdrawals.length > 0) {
      const done = withdrawals.filter((w) => w.status === 'SUCCESSFUL');
      tables.push({
        title: t.payouts.title,
        caption: null,
        columns: [
          left(t.payouts.date, 14),
          left(t.payouts.kind, 26),
          right(t.payouts.amount, 20),
          right(t.payouts.fee, 15),
          left(t.payouts.status, 15),
        ],
        rows: withdrawals.map((w) => [
          day(w.createdAt),
          t.payoutKinds[w.purpose],
          xaf(w.amount),
          feeOf(w.fee),
          t.operationStatus[w.status],
        ]),
        total: [
          t.totals.payouts,
          '',
          xaf(sumFcfa(done.map((w) => w.amount))),
          xaf(sumFcfa(done.map((w) => w.fee ?? 0))),
          '',
        ],
      });
    }

    if (loans.length > 0) {
      const lent = loans.filter((l) => ['DISBURSED', 'REPAID', 'OVERDUE'].includes(l.status));
      tables.push({
        title: t.loans.title,
        caption: null,
        columns: [
          left(t.loans.date, 12),
          right(t.loans.amount, 17),
          right(t.loans.rate, 8),
          right(t.loans.months, 9),
          right(t.loans.interest, 15),
          right(t.loans.total, 17),
          left(t.loans.status, 13),
        ],
        rows: loans.map((l) => [
          day(l.createdAt),
          xaf(l.principal),
          formatRate(l.ratePermille, lang),
          interpolate(t.months, { count: l.months }),
          xaf(l.interest),
          xaf(l.totalDue),
          t.loanStatus[l.status],
        ]),
        total: [
          t.totals.loans,
          xaf(sumFcfa(lent.map((l) => l.principal))),
          '',
          '',
          xaf(sumFcfa(lent.map((l) => l.interest))),
          xaf(sumFcfa(lent.map((l) => l.totalDue))),
          '',
        ],
      });
      const installments = obligations.filter((o) => o.kind === 'LOAN_INSTALLMENT');
      if (installments.length > 0) {
        const toPay = sumFcfa(installments.filter((o) => o.status === 'DUE').map((o) => o.amount));
        tables.push({
          title: t.loans.installmentsTitle,
          caption: null,
          columns: [
            left(t.loans.due, 25),
            right(t.loans.installment, 25),
            left(t.dues.status, 25),
            left(t.loans.paidOn, 25),
          ],
          rows: installments.map((o) => [
            day(o.dueAt),
            xaf(o.amount),
            t.obligationStatus[o.status],
            dayOrDash(o.paidAt),
          ]),
          total: [t.totals.dues, xaf(toPay), '', ''],
        });
      }
    }

    if (bids.length > 0) {
      // A bid carries no result in the export: a winning bid is the one that became a BID debt.
      const won = new Set(
        obligations
          .filter((o) => o.kind === 'BID' && o.roundNumber !== null)
          .map((o) => o.roundNumber),
      );
      tables.push({
        title: t.bids.title,
        caption: null,
        columns: [
          left(t.bids.date, 22),
          right(t.bids.round, 12),
          right(t.bids.amount, 28),
          left(t.bids.result, 38),
        ],
        rows: bids.map((b) => [
          day(b.placedAt),
          String(b.roundNumber),
          xaf(b.amount),
          won.has(b.roundNumber) ? t.bidResult.won : t.bidResult.notWon,
        ]),
        total: null,
      });
    }

    if (ledger.length > 0) {
      const available = ledger.map((e) =>
        sumFcfa(e.postings.filter((p) => p.account === 'PAYABLE').map((p) => p.amount)),
      );
      const debt = ledger.map((e) =>
        sumFcfa(e.postings.filter((p) => p.account === 'RECEIVABLE').map((p) => p.amount)),
      );
      tables.push({
        title: t.ledger.title,
        caption: t.ledger.caption,
        columns: [
          left(t.ledger.date, 16),
          left(t.ledger.entry, 38),
          right(t.ledger.available, 23),
          right(t.ledger.debt, 23),
        ],
        rows: ledger.map((e, i) => [
          day(e.occurredAt),
          t.ledgerTypes[e.type] ?? t.otherEntry,
          signed(toMemberSign(available[i]!)),
          signed(debt[i]!),
        ]),
        total: [
          t.totals.ledger,
          '',
          signed(toMemberSign(sumFcfa(available))),
          signed(sumFcfa(debt)),
        ],
      });
    }

    return {
      heading: g.name,
      lines: [
        `${t.group.role} : ${t.roles[g.role]}   ·   ${t.group.status} : ${t.memberships[g.membershipStatus]}`,
        `${t.group.reliability} : ${
          g.reliability.percent === null
            ? t.reliabilityNew
            : interpolate(t.reliabilityScore, {
                percent: g.reliability.percent,
                onTime: g.reliability.onTime,
                total: g.reliability.total,
              })
        }`,
      ],
      tables,
      none: tables.length === 0 ? t.none : null,
    };
  }

  function walletSection(w: NonNullable<MoneyReportInput['wallet']>): ReportSection {
    const tables: ReportTable[] = [];
    if (w.entries.length > 0) {
      tables.push({
        title: t.wallet.entries,
        caption: null,
        columns: [
          left(t.wallet.date, 15),
          left(t.wallet.entry, 38),
          left(t.wallet.group, 22),
          right(t.wallet.amount, 25),
        ],
        rows: w.entries.map((e) => [
          day(e.occurredAt),
          t.walletTypes[e.type],
          e.groupId === null ? DASH : (groupName.get(e.groupId) ?? DASH),
          signed(e.amount),
        ]),
        total: [t.totals.walletBalance, '', '', signed(sumFcfa(w.entries.map((e) => e.amount)))],
      });
    }
    const operations = (title: string, list: typeof w.topUps, totalLabel: string): void => {
      if (list.length === 0) return;
      tables.push({
        title,
        caption: null,
        columns: [
          left(t.wallet.date, 34),
          right(t.wallet.operationAmount, 22),
          left(t.wallet.status, 22),
          left(t.wallet.settledOn, 22),
        ],
        rows: list.map((o) => [
          day(o.createdAt),
          xaf(o.amount),
          t.operationStatus[o.status],
          dayOrDash(o.settledAt),
        ]),
        total: [
          totalLabel,
          xaf(sumFcfa(list.filter((o) => o.status === 'SUCCESSFUL').map((o) => o.amount))),
          '',
          '',
        ],
      });
    };
    operations(t.wallet.topUps, w.topUps, t.totals.walletTopUps);
    operations(t.wallet.cashOuts, w.cashOuts, t.totals.walletCashOuts);
    return {
      heading: t.wallet.title,
      lines: [],
      tables,
      none: tables.length === 0 ? t.none : null,
    };
  }

  const summaryRows = input.groups.map((g) => {
    const toPay = sumFcfa(
      input.obligations
        .filter((o) => o.groupId === g.groupId && o.status === 'DUE')
        .map((o) => o.amount),
    );
    const paid = sumFcfa(
      input.payments
        .filter((p) => p.groupId === g.groupId && p.status === 'SUCCESSFUL')
        .map((p) => p.amount),
    );
    const received = sumFcfa(
      input.withdrawals
        .filter((w) => w.groupId === g.groupId && w.status === 'SUCCESSFUL')
        .map((w) => w.amount),
    );
    return [g.name, xaf(toPay), xaf(paid), xaf(received)];
  });

  return {
    lang,
    title: t.title,
    note: t.note,
    header: [
      { label: t.member, value: input.profile.name },
      {
        label: t.issued,
        value: `${formatDateLong(issuedAt, lang, { withYear: true })}, ${formatClock(issuedAt, lang)}`,
      },
    ],
    // No total across groups: every figure is the group's own (D35).
    summary:
      summaryRows.length === 0
        ? null
        : {
            title: t.summaryTitle,
            caption: null,
            columns: [
              left(t.summary.group, 31),
              right(t.summary.toPay, 23),
              right(t.summary.paid, 23),
              right(t.summary.received, 23),
            ],
            rows: summaryRows,
            total: null,
          },
    sections: [...sections, ...wallet],
    footerNote: t.footerNote,
    pageTemplate: t.page,
  };
}
