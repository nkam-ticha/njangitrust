// The financial record (D34 extension): layout rules, document model, signed link and PDF smoke.
// No database: the document is built from hand-made export sections.
import { describe, expect, it } from 'vitest';
import { NBSP, NNBSP, formatXAF } from '@njangi/shared';
import { sumFcfa } from '@njangi/rules';
import { pdfPlainText } from '../../../test/helpers/pdf-text';
import {
  buildMoneyReportDocument,
  moneyReportFilename,
  type MoneyReportInput,
} from './account.money-report';
import { columnWidths, planTable, type TableMeasure } from './account.money-report.layout';
import { renderMoneyReportPdf } from './account.money-report.pdf';
import {
  MONEY_REPORT_TOKEN_TTL_SECONDS,
  signMoneyReportToken,
  verifyMoneyReportToken,
} from './account.money-report.token';

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-30T23:30:00.000Z');

const measure = (over: Partial<TableMeasure> = {}): TableMeasure => ({
  startY: 100,
  pageTop: 48,
  pageBottom: 768,
  titleHeight: 20,
  headerHeight: 16,
  rowHeights: [14, 14, 14],
  totalHeight: 16,
  ...over,
});

describe('columnWidths', () => {
  it('spans the full width with whole points, in proportion to the weights', () => {
    const widths = columnWidths([13, 25, 7, 19, 14, 13], 495);
    expect(widths.reduce((a, b) => a + b, 0)).toBe(495);
    expect(widths.every(Number.isInteger)).toBe(true);
    expect(widths[1]).toBeGreaterThan(widths[2]!);
    expect(columnWidths([1, 1, 1], 100)).toEqual([34, 33, 33]);
  });

  it('refuses empty or non-positive weights', () => {
    expect(() => columnWidths([], 100)).toThrow(RangeError);
    expect(() => columnWidths([1, 0], 100)).toThrow(RangeError);
  });
});

describe('planTable: page breaks', () => {
  it('keeps a short table in one piece on the current page', () => {
    const plan = planTable(measure());
    expect(plan.segments).toEqual([
      { newPage: false, startRow: 0, endRow: 3, withTotal: true, withTitle: true },
    ]);
    expect(plan.endY).toBe(100 + 20 + 16 + 42 + 16);
  });

  it('starts on a new page when the title, header and first row do not fit', () => {
    const plan = planTable(measure({ startY: 740 }));
    expect(plan.segments[0]).toMatchObject({ newPage: true, startRow: 0, withTitle: true });
  });

  it('splits a long table, repeating a header on every piece and covering every row once', () => {
    const rowHeights = Array.from({ length: 120 }, () => 14);
    const plan = planTable(measure({ rowHeights }));
    expect(plan.segments.length).toBeGreaterThan(2);
    let next = 0;
    plan.segments.forEach((segment, i) => {
      expect(segment.startRow).toBe(next);
      expect(segment.endRow).toBeGreaterThan(segment.startRow);
      expect(segment.newPage).toBe(i > 0);
      expect(segment.withTitle).toBe(i === 0);
      expect(segment.withTotal).toBe(i === plan.segments.length - 1);
      next = segment.endRow;
    });
    expect(next).toBe(120);
  });

  it('never leaves the totals row alone on a page: the last row goes with it', () => {
    // Room for the title, the header and three rows, but not the fourth row plus the total.
    const rowHeights = [14, 14, 14, 14];
    const plan = planTable(
      measure({ startY: 48, pageBottom: 48 + 20 + 16 + 3 * 14 + 10, rowHeights }),
    );
    expect(plan.segments).toHaveLength(2);
    expect(plan.segments[0]).toMatchObject({ startRow: 0, endRow: 3, withTotal: false });
    expect(plan.segments[1]).toMatchObject({ startRow: 3, endRow: 4, withTotal: true });
  });

  it('places a row taller than a page on a page of its own instead of looping', () => {
    const plan = planTable(measure({ rowHeights: [14, 900, 14], totalHeight: null }));
    expect(plan.segments.map((s) => [s.startRow, s.endRow])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('refuses an empty table, which is never drawn', () => {
    expect(() => planTable(measure({ rowHeights: [] }))).toThrow(RangeError);
  });
});

function input(over: Partial<MoneyReportInput> = {}): MoneyReportInput {
  return {
    profile: { name: 'Awa Test', language: 'fr' },
    groups: [
      {
        groupId: G1,
        name: 'Les Amis de Douala',
        role: 'MEMBER',
        membershipStatus: 'ACTIVE',
        joinedAt: '2026-09-01T08:00:00.000Z',
        leftAt: null,
        reliability: { onTime: 4, total: 5, percent: 80, window: 12 },
      },
      {
        groupId: G2,
        name: 'Groupe vide',
        role: 'ADMIN',
        membershipStatus: 'LEFT',
        joinedAt: '2026-09-01T08:00:00.000Z',
        leftAt: '2026-10-30T08:00:00.000Z',
        reliability: { onTime: 0, total: 0, percent: null, window: 12 },
      },
    ],
    obligations: [
      {
        groupId: G1,
        kind: 'CONTRIBUTION',
        roundNumber: 1,
        amount: 10_000,
        dueAt: '2026-10-20T16:00:00.000Z',
        status: 'PAID',
        paidAt: '2026-10-15T10:00:00.000Z',
        onTime: true,
      },
      {
        groupId: G1,
        kind: 'CONTRIBUTION',
        roundNumber: 2,
        amount: 10_000,
        dueAt: '2026-11-20T16:00:00.000Z',
        status: 'DUE',
        paidAt: null,
        onTime: null,
      },
      {
        groupId: G1,
        kind: 'FINE',
        roundNumber: null,
        amount: 1_000,
        dueAt: '2026-11-21T16:00:00.000Z',
        status: 'DUE',
        paidAt: null,
        onTime: null,
      },
      {
        groupId: G1,
        kind: 'BID',
        roundNumber: 3,
        amount: 2_500,
        dueAt: '2026-11-25T16:00:00.000Z',
        status: 'CANCELLED',
        paidAt: null,
        onTime: null,
      },
    ],
    payments: [
      {
        groupId: G1,
        amount: 10_000,
        fee: 100,
        status: 'SUCCESSFUL',
        createdAt: '2026-10-15T10:00:00.000Z',
        settledAt: '2026-10-15T10:00:05.000Z',
      },
      {
        groupId: G1,
        amount: 5_000,
        fee: null,
        status: 'FAILED',
        createdAt: '2026-10-16T10:00:00.000Z',
        settledAt: null,
      },
    ],
    withdrawals: [
      {
        groupId: G1,
        purpose: 'WITHDRAWAL',
        amount: 39_636,
        fee: 500,
        status: 'SUCCESSFUL',
        createdAt: '2026-10-22T08:00:00.000Z',
        settledAt: '2026-10-22T08:00:10.000Z',
      },
    ],
    loans: [
      {
        groupId: G1,
        principal: 50_000,
        months: 3,
        ratePermille: 25,
        interest: 3_750,
        totalDue: 53_750,
        status: 'DISBURSED',
        createdAt: '2026-10-25T08:00:00.000Z',
      },
    ],
    bids: [
      { groupId: G1, roundNumber: 3, amount: 2_500, placedAt: '2026-11-02T08:00:00.000Z' },
      { groupId: G1, roundNumber: 4, amount: 1_500, placedAt: '2026-11-03T08:00:00.000Z' },
    ],
    ledgerEntries: [
      {
        groupId: G1,
        seq: 4,
        type: 'PAYMENT_RECEIVED',
        occurredAt: '2026-10-15T10:00:00.000Z',
        postings: [{ account: 'PAYABLE', amount: -9_909 }],
      },
      {
        groupId: G1,
        seq: 9,
        type: 'FINE_ASSESSED',
        occurredAt: '2026-10-21T09:00:00.000Z',
        postings: [{ account: 'RECEIVABLE', amount: 1_000 }],
      },
    ],
    wallet: {
      entries: [
        {
          seq: 1,
          type: 'TOPUP',
          amount: 100_000,
          occurredAt: '2026-10-10T08:00:00.000Z',
          description: { fr: 'Recharge', en: 'Top-up' },
          groupId: null,
        },
        {
          seq: 2,
          type: 'GROUP_PAYMENT',
          amount: -10_000,
          occurredAt: '2026-10-15T10:00:00.000Z',
          description: { fr: 'x', en: 'x' },
          groupId: G1,
        },
      ],
      topUps: [
        {
          amount: 100_000,
          status: 'SUCCESSFUL',
          createdAt: '2026-10-10T08:00:00.000Z',
          settledAt: '2026-10-10T08:00:01.000Z',
        },
      ],
      cashOuts: [],
    },
    ...over,
  };
}

function section(doc: ReturnType<typeof buildMoneyReportDocument>, name: string) {
  return doc.sections.find((s) => s.heading === name)!;
}

describe('buildMoneyReportDocument', () => {
  const fr = buildMoneyReportDocument(input(), 'fr', NOW);
  const en = buildMoneyReportDocument(input(), 'en', NOW);

  it('titles the document, names the member and dates the issue in Douala time', () => {
    expect(fr.title).toBe('Mon dossier financier');
    expect(en.title).toBe('My financial record');
    expect(fr.note).toBe('Document personnel : il ne contient que tes données financières.');
    expect(fr.header[0]).toEqual({ label: 'Membre', value: 'Awa Test' });
    // 23:30 UTC on 30 November is 00:30 on 1 December in Douala.
    expect(fr.header[1]!.value).toContain('1 décembre 2026');
    expect(fr.header[1]!.value).toContain('00:30');
    expect(en.header[1]!.value).toContain('1 December 2026');
  });

  it('names the file after the day in Douala', () => {
    expect(moneyReportFilename(NOW)).toBe('njangi-dossier-financier-2026-12-01.pdf');
    expect(moneyReportFilename(new Date('2026-11-30T12:00:00Z'))).toBe(
      'njangi-dossier-financier-2026-11-30.pdf',
    );
  });

  it('gives one summary line per group with due now, paid and received (no cross-group total)', () => {
    expect(fr.summary!.columns.map((c) => c.header)).toEqual([
      'Groupe',
      'Reste à payer',
      'Total payé',
      'Total reçu',
    ]);
    expect(fr.summary!.rows).toEqual([
      [
        'Les Amis de Douala',
        formatXAF(11_000, 'fr'),
        formatXAF(10_000, 'fr'),
        formatXAF(39_636, 'fr'),
      ],
      ['Groupe vide', formatXAF(0, 'fr'), formatXAF(0, 'fr'), formatXAF(0, 'fr')],
    ]);
    expect(fr.summary!.total).toBeNull();
    expect(fr.summary!.columns.map((c) => c.align)).toEqual(['left', 'right', 'right', 'right']);
  });

  it('draws the contributions and debts table with its total from sumFcfa', () => {
    const dues = section(fr, 'Les Amis de Douala').tables[0]!;
    expect(dues.title).toBe('Cotisations et dettes');
    expect(dues.columns.map((c) => c.header)).toEqual([
      'Échéance',
      'Nature',
      'Tour',
      'Montant',
      'Statut',
      'Payé le',
    ]);
    expect(dues.rows[0]).toEqual([
      '20 oct. 2026',
      'Cotisation',
      '1',
      formatXAF(10_000, 'fr'),
      'Payé',
      '15 oct. 2026',
    ]);
    expect(dues.rows[2]![2]).toBe('–');
    expect(dues.total![0]).toBe('Reste à payer');
    expect(dues.total![3]).toBe(formatXAF(sumFcfa([10_000, 1_000]), 'fr'));
    for (const row of dues.rows) expect(row).toHaveLength(dues.columns.length);
    expect(dues.total).toHaveLength(dues.columns.length);
  });

  it('totals only the operations that went through', () => {
    const group = section(fr, 'Les Amis de Douala');
    const payments = group.tables.find((t) => t.title === 'Paiements effectués')!;
    expect(payments.rows).toHaveLength(2);
    expect(payments.total).toEqual([
      'Total des paiements réussis',
      formatXAF(10_000, 'fr'),
      formatXAF(100, 'fr'),
      '',
    ]);
    const payouts = group.tables.find((t) => t.title === 'Versements et retraits reçus')!;
    expect(payouts.total![2]).toBe(formatXAF(39_636, 'fr'));
    expect(payouts.rows[0]![1]).toBe('Retrait');
  });

  it('shows the loan with its rate and total, and the installments table only when there are some', () => {
    const group = section(fr, 'Les Amis de Douala');
    const loans = group.tables.find((t) => t.title === 'Prêts')!;
    expect(loans.rows[0]).toEqual([
      '25 oct. 2026',
      formatXAF(50_000, 'fr'),
      '2,5 %',
      '3 mois',
      formatXAF(3_750, 'fr'),
      formatXAF(53_750, 'fr'),
      'Versé',
    ]);
    expect(group.tables.some((t) => t.title === 'Échéances de remboursement')).toBe(false);
    const withInstallment = buildMoneyReportDocument(
      input({
        obligations: [
          {
            groupId: G1,
            kind: 'LOAN_INSTALLMENT',
            roundNumber: null,
            amount: 17_917,
            dueAt: '2026-11-25T16:00:00.000Z',
            status: 'DUE',
            paidAt: null,
            onTime: null,
          },
        ],
      }),
      'fr',
      NOW,
    );
    const installments = section(withInstallment, 'Les Amis de Douala').tables.find(
      (t) => t.title === 'Échéances de remboursement',
    )!;
    expect(installments.total![1]).toBe(formatXAF(17_917, 'fr'));
  });

  it('marks a bid won only when it became a debt for that round', () => {
    const bids = section(fr, 'Les Amis de Douala').tables.find((t) => t.title === 'Enchères')!;
    expect(bids.rows.map((r) => r[3])).toEqual(['Gagnée', 'Non gagnée ou en cours']);
  });

  it('shows ledger movements from the member’s side, with signs and a net row', () => {
    const ledger = section(fr, 'Les Amis de Douala').tables.find((t) =>
      t.title.startsWith('Mouvements du registre'),
    )!;
    expect(ledger.rows[0]).toEqual([
      '15 oct. 2026',
      'Paiement reçu',
      formatXAF(9_909, 'fr', { sign: 'always' }),
      formatXAF(0, 'fr'),
    ]);
    expect(ledger.rows[1]![3]).toBe(formatXAF(1_000, 'fr', { sign: 'always' }));
    expect(ledger.total![2]).toBe(formatXAF(9_909, 'fr', { sign: 'always' }));
    expect(ledger.caption).toContain('Disponible');
  });

  it('writes "Aucune opération" once for a group with nothing, and lists its role and status', () => {
    const empty = section(fr, 'Groupe vide');
    expect(empty.tables).toEqual([]);
    expect(empty.none).toBe('Aucune opération');
    expect(empty.lines[0]).toContain('Administrateur');
    expect(empty.lines[0]).toContain('A quitté le groupe');
    expect(empty.lines[1]).toContain('Nouveau membre');
    expect(section(en, 'Groupe vide').none).toBe('No transactions');
    expect(section(fr, 'Les Amis de Douala').lines[1]).toBe('Fiabilité : 80 % (4 sur 5 à temps)');
  });

  it('adds "Mon portefeuille" when the export has a wallet and leaves it out otherwise', () => {
    const wallet = section(fr, 'Mon portefeuille');
    expect(wallet.tables.map((t) => t.title)).toEqual([
      'Mouvements du portefeuille',
      'Recharges Mobile Money',
    ]);
    const entries = wallet.tables[0]!;
    expect(entries.rows[1]).toEqual([
      '15 oct. 2026',
      'Paiement à un groupe',
      'Les Amis de Douala',
      formatXAF(-10_000, 'fr', { sign: 'always' }),
    ]);
    expect(entries.total![3]).toBe(formatXAF(90_000, 'fr', { sign: 'always' }));
    expect(section(en, 'My wallet').tables).toHaveLength(2);
    const older = buildMoneyReportDocument(input({ wallet: undefined }), 'fr', NOW);
    expect(older.sections.some((s) => s.heading === 'Mon portefeuille')).toBe(false);
  });

  it('has the same tables in both languages and every row as wide as its header', () => {
    expect(en.sections.map((s) => s.tables.length)).toEqual(
      fr.sections.map((s) => s.tables.length),
    );
    for (const doc of [fr, en]) {
      for (const table of [doc.summary!, ...doc.sections.flatMap((s) => s.tables)]) {
        for (const row of table.rows) expect(row).toHaveLength(table.columns.length);
        if (table.total) expect(table.total).toHaveLength(table.columns.length);
      }
    }
    expect(en.summary!.rows[0]![1]).toBe(formatXAF(11_000, 'en'));
  });

  it('has no summary and no group for a member who was never in a group', () => {
    const none = buildMoneyReportDocument(
      input({
        groups: [],
        obligations: [],
        payments: [],
        withdrawals: [],
        loans: [],
        bids: [],
        ledgerEntries: [],
      }),
      'en',
      NOW,
    );
    expect(none.summary).toBeNull();
    expect(none.sections.map((s) => s.heading)).toEqual(['My wallet']);
  });
});

describe('the signed link', () => {
  const secret = 'a'.repeat(40);
  const userId = G1;
  const now = Date.parse('2026-11-30T10:00:00Z');

  it('verifies for five minutes and carries the member and the language', () => {
    const { token, expiresAt } = signMoneyReportToken(secret, { userId, lang: 'en' }, now);
    expect(expiresAt.getTime()).toBe(now + MONEY_REPORT_TOKEN_TTL_SECONDS * 1000);
    expect(verifyMoneyReportToken(secret, token, now + 1_000)).toEqual({ userId, lang: 'en' });
    expect(verifyMoneyReportToken(secret, token, now + 299_000)).not.toBeNull();
  });

  it('refuses it once expired, with another secret, or when anything is changed', () => {
    const { token } = signMoneyReportToken(secret, { userId, lang: 'fr' }, now);
    expect(verifyMoneyReportToken(secret, token, now + 300_000)).toBeNull();
    expect(verifyMoneyReportToken(secret, token, now + 3_600_000)).toBeNull();
    expect(verifyMoneyReportToken('b'.repeat(40), token, now)).toBeNull();
    // Member A's token with member B's id.
    expect(verifyMoneyReportToken(secret, token.replace(G1, G2), now)).toBeNull();
    // A longer expiry, another language, a damaged signature.
    const [, exp, , sig] = token.split('.') as [string, string, string, string];
    const longer = token.replace(exp, String(Number(exp) + 9_999));
    expect(verifyMoneyReportToken(secret, longer, now)).toBeNull();
    expect(verifyMoneyReportToken(secret, token.replace('.fr.', '.en.'), now)).toBeNull();
    const damaged = token.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(verifyMoneyReportToken(secret, damaged, now)).toBeNull();
  });

  it('refuses things that are not tokens at all', () => {
    const bad = [
      '',
      'abc',
      'a.b.c.d',
      `${G1}.1.fr.zz`,
      'x'.repeat(500),
      `${G1}..fr.${'0'.repeat(64)}`,
    ];
    for (const token of bad) expect(verifyMoneyReportToken(secret, token, now)).toBeNull();
  });
});

describe('the PDF', () => {
  it('is a well-formed PDF file and the same bytes for the same record', async () => {
    const doc = buildMoneyReportDocument(input(), 'fr', NOW);
    const pdf = await renderMoneyReportPdf(doc, NOW);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    const again = await renderMoneyReportPdf(doc, NOW);
    expect(again.equals(pdf)).toBe(true);
  });

  it('prints the tables’ words and amounts, and "Page x / y" in the footer', async () => {
    const doc = buildMoneyReportDocument(input(), 'fr', NOW);
    const text = pdfPlainText(await renderMoneyReportPdf(doc, NOW, { compress: false }));
    for (const expected of [
      'Mon dossier financier',
      'Awa Test',
      'Résumé par groupe',
      'Cotisations et dettes',
      'Mon portefeuille',
      'Aucune opération',
      'Page 1 / 2',
      'Page 2 / 2',
    ])
      expect(text).toContain(expected);
    // pdfText turns the narrow no-break space of an amount into a no-break space.
    expect(text).toContain(formatXAF(53_750, 'fr').replaceAll(NNBSP, NBSP));
  });

  it('repeats the header row on every page of a long table and numbers the pages', async () => {
    const many = Array.from({ length: 140 }, (_, i) => ({
      groupId: G1,
      kind: 'CONTRIBUTION' as const,
      roundNumber: i + 1,
      amount: 10_000,
      dueAt: '2026-10-20T16:00:00.000Z',
      status: 'PAID' as const,
      paidAt: '2026-10-15T10:00:00.000Z',
      onTime: true,
    }));
    const doc = buildMoneyReportDocument(input({ obligations: many }), 'en', NOW);
    const text = pdfPlainText(await renderMoneyReportPdf(doc, NOW, { compress: false }));
    const pages = Number(/Page 1 \/ (\d+)/.exec(text)?.[1]);
    expect(pages).toBeGreaterThan(2);
    expect(text).toContain(`Page ${pages} / ${pages}`);
    // The "Due date" header of the first table appears once per page it spans.
    const headers = text.split('Due date').length - 1;
    expect(headers).toBeGreaterThanOrEqual(3);
    expect(headers).toBeLessThanOrEqual(pages);
  });
});
