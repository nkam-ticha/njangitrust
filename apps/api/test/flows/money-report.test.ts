// The member's financial record (D34 extension): GET /v1/me/money-report issues a short-lived signed
// link, the link serves a PDF with no bearer, and the document holds only the member's own money.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NBSP, NNBSP, formatXAF } from '@njangi/shared';
import { dataExportSchema, type DataExport } from '@njangi/shared/contracts/account';
import { moneyReportLinkSchema } from '@njangi/shared/contracts/money-report';
import { sumFcfa } from '@njangi/rules';
import { advanceTestClock, resetTestClock } from '../../src/lib/clock';
import { getPrisma } from '../../src/lib/prisma';
import { renderMoneyReportPdf } from '../../src/modules/account/account.money-report.pdf';
import { buildMoneyReport } from '../../src/modules/account/account.money-report.service';
import { MONEY_REPORT_TOKEN_TTL_SECONDS } from '../../src/modules/account/account.money-report.token';
import { stageApi } from '../helpers/stage-client';
import { stageApp } from '../helpers/stage-app';
import { pdfPlainText } from '../helpers/pdf-text';
import { signUp } from '../helpers/factories';
import { statementWorld, type StatementWorld } from '../helpers/statement-world';

let w: StatementWorld;

const CHAT_MARKER = 'MESSAGE-DE-CHAT-NE-DOIT-PAS-SORTIR';
const AGENT_MARKER = 'CONVERSATION-ASSISTANT-NE-DOIT-PAS-SORTIR';
const OTHER_MARKER = 'MARQUEUR-UNIQUE-DE-L-AUTRE';
const PROVIDER_REF = `REF-OPERATEUR-SECRETE-${randomUUID()}`;
const PUSH_TOKEN = `ExponentPushToken[${randomUUID().replace(/-/g, '')}]`;

afterEach(() => resetTestClock());

/** The path and query of a link, so the test calls the same app without a real network. */
function pathOf(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search;
}

async function fetchPdf(path: string) {
  return request(stageApp())
    .get(path)
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    });
}

async function linkFor(user: Parameters<typeof stageApi>[0], query = '') {
  const res = await stageApi(user).get(`/v1/me/money-report${query}`);
  return res;
}

beforeAll(async () => {
  w = await statementWorld();
  const prisma = getPrisma();
  const me = w.lateMember;
  const other = w.beneficiary;

  // A secret vote both of us cast, a chat message and an assistant conversation, with the other's numbers.
  const proposal = await prisma.proposal.create({
    data: {
      groupId: w.groupId,
      payload: {},
      proposerMembershipId: w.admin.membershipId,
      eligibleMembershipIds: w.rotation.map((m) => m.membershipId),
      thresholdKind: 'MAJORITY',
      opensAt: new Date('2026-10-05T08:00:00.000Z'),
      closesAt: new Date('2026-10-08T08:00:00.000Z'),
      status: 'EXPIRED',
      closedAt: new Date('2026-10-08T08:00:00.000Z'),
      yesCount: 2,
      noCount: 1,
      type: 'MEMBER_REMOVE',
      secret: true,
    },
  });
  await prisma.voteReceipt.createMany({
    data: [
      { proposalId: proposal.id, membershipId: me.membershipId },
      { proposalId: proposal.id, membershipId: other.membershipId },
    ],
  });
  await prisma.message.createMany({
    data: [
      {
        groupId: w.groupId,
        authorMembershipId: me.membershipId,
        kind: 'TEXT',
        text: `${CHAT_MARKER} appelle le ${other.phone}`,
      },
      {
        groupId: w.groupId,
        authorMembershipId: other.membershipId,
        kind: 'TEXT',
        text: OTHER_MARKER,
      },
    ],
  });
  await prisma.agentConversation.create({
    data: {
      userId: me.id,
      groupId: w.groupId,
      channel: 'PRIVATE',
      messages: {
        create: [
          { role: 'user', content: `${AGENT_MARKER} combien je dois ?` },
          { role: 'assistant', content: 'Tu dois 11 000 FCFA.' },
        ],
      },
    },
  });
  await prisma.device.create({
    data: { userId: me.id, platform: 'ANDROID', expoPushToken: PUSH_TOKEN },
  });
  await prisma.paymentIntent.create({
    data: {
      groupId: w.groupId,
      membershipId: me.membershipId,
      obligationIds: [],
      amount: 11_000,
      phoneSnapshot: me.paymentNumber,
      provider: 'mock',
      providerRef: PROVIDER_REF,
      status: 'SUCCESSFUL',
      fee: 100,
      feeSource: 'SCHEDULE',
    },
  });
  await prisma.loan.create({
    data: {
      groupId: w.groupId,
      membershipId: me.membershipId,
      principal: 50_000,
      months: 3,
      ratePermille: 20,
      interest: 3_000,
      feeEstimated: 500,
      totalDue: 53_000,
      status: 'DISBURSED',
    },
  });
});

describe('GET /v1/me/money-report: the link', () => {
  it('gives a signed-in member a link valid five minutes, never cached', async () => {
    const res = await linkFor(w.lateMember);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const link = moneyReportLinkSchema.parse(res.body);
    expect(link.url).toContain('/v1/me/money-report/file?t=');
    expect(link.filename).toMatch(/^njangi-dossier-financier-\d{4}-\d{2}-\d{2}\.pdf$/);
    const ttl = Date.parse(link.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan((MONEY_REPORT_TOKEN_TTL_SECONDS - 10) * 1000);
    expect(ttl).toBeLessThanOrEqual(MONEY_REPORT_TOKEN_TTL_SECONDS * 1000 + 1_000);
  });

  it('needs a session', async () => {
    const res = await stageApi(null).get('/v1/me/money-report');
    expect(res.status).toBe(401);
  });

  it('takes the app’s language, and refuses one it does not know', async () => {
    const en = await linkFor(w.carl, '?lang=en');
    expect(new URL(en.body.url).searchParams.get('t')).toContain('.en.');
    const saved = await linkFor(w.carl);
    expect(new URL(saved.body.url).searchParams.get('t')).toContain('.fr.');
    expect((await linkFor(w.carl, '?lang=de')).status).toBe(400);
    expect((await linkFor(w.carl, '?other=1')).status).toBe(400);
  });

  it('allows five a member and hour', async () => {
    const user = await signUp();
    for (let i = 0; i < 5; i++) expect((await linkFor(user)).status).toBe(200);
    const sixth = await linkFor(user);
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();
  });
});

describe('GET /v1/me/money-report/file: the PDF', () => {
  it('serves a PDF to whoever holds the link, with no bearer, inline and never cached', async () => {
    const { body } = await linkFor(w.lateMember);
    const res = await fetchPdf(pathOf(body.url));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`inline; filename="${body.filename}"`);
    expect(res.headers['cache-control']).toBe('no-store');
    const pdf = res.body as Buffer;
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    expect(Number(res.headers['content-length'])).toBe(pdf.length);
  });

  it('writes one audit line per export, with counts only', async () => {
    const user = w.dina;
    const before = await getPrisma().auditLog.count({
      where: { action: 'account.money-report.exported', actorUserId: user.id },
    });
    const { body } = await linkFor(user, '?lang=en');
    expect((await fetchPdf(pathOf(body.url))).status).toBe(200);
    const lines = await getPrisma().auditLog.findMany({
      where: { action: 'account.money-report.exported', actorUserId: user.id },
    });
    expect(lines).toHaveLength(before + 1);
    const details = lines.at(-1)!.details as Record<string, unknown>;
    expect(Object.keys(details).sort()).toEqual([
      'bids',
      'groups',
      'language',
      'ledgerEntries',
      'loans',
      'obligations',
      'payments',
      'walletEntries',
      'withdrawals',
    ]);
    for (const value of Object.values(details))
      expect(['number', 'string']).toContain(typeof value);
    expect(JSON.stringify(details)).not.toContain(user.name);
  });

  it('refuses a missing, garbled, altered or other member’s token with the same bare answer', async () => {
    const { body } = await linkFor(w.lateMember);
    const token = new URL(body.url).searchParams.get('t')!;
    const [userId, exp, lang, sig] = token.split('.') as [string, string, string, string];
    // The late member is drawn by the rotation, so it may be Bea: take a member who is not them.
    const other = [w.bea, w.carl].find((m) => m.id !== w.lateMember.id)!;
    const attempts = [
      '/v1/me/money-report/file',
      '/v1/me/money-report/file?t=',
      '/v1/me/money-report/file?t=nonsense',
      // Member A's token carrying member B's id.
      `/v1/me/money-report/file?t=${[other.id, exp, lang, sig].join('.')}`,
      // A longer life, another language, a damaged signature.
      `/v1/me/money-report/file?t=${[userId, Number(exp) + 3_600, lang, sig].join('.')}`,
      `/v1/me/money-report/file?t=${[userId, exp, lang === 'fr' ? 'en' : 'fr', sig].join('.')}`,
      `/v1/me/money-report/file?t=${[userId, exp, lang, sig.replace(/.$/, sig.endsWith('0') ? '1' : '0')].join('.')}`,
    ];
    for (const [index, path] of attempts.entries()) {
      const res = await request(stageApp()).get(path);
      // The message names the attempt and the genuine link, to tell a real hole from a test slip.
      expect(res.status, `attempt ${index}: ${path} (genuine: ${token})`).toBe(404);
      expect(res.body.details).toBeUndefined();
      expect(res.headers['content-type']).not.toContain('pdf');
    }
  });

  it('refuses a link once its five minutes are over', async () => {
    const { body } = await linkFor(w.admin);
    expect((await fetchPdf(pathOf(body.url))).status).toBe(200);
    advanceTestClock(MONEY_REPORT_TOKEN_TTL_SECONDS * 1000 + 1_000);
    const res = await request(stageApp()).get(pathOf(body.url));
    expect(res.status).toBe(404);
  });

  it('lets a member who left the group still export their own record (R12.4)', async () => {
    const { body } = await linkFor(w.leaver);
    const res = await fetchPdf(pathOf(body.url));
    expect(res.status).toBe(200);
    const { document } = await buildMoneyReport(w.leaver.id, 'fr', new Date());
    expect(document.sections.map((s) => s.heading)).toContain(w.groupName);
    const group = document.sections.find((s) => s.heading === w.groupName)!;
    expect(group.lines[0]).toContain('A quitté le groupe');
  });
});

describe('the record holds only the member’s own money', () => {
  let exported: DataExport;
  let text: string;
  let documentFr: Awaited<ReturnType<typeof buildMoneyReport>>['document'];

  beforeAll(async () => {
    const res = await stageApi(w.lateMember).get('/v1/me/data-export');
    expect(res.status).toBe(200);
    exported = dataExportSchema.parse(res.body.export);
    const built = await buildMoneyReport(w.lateMember.id, 'fr', new Date());
    documentFr = built.document;
    text = pdfPlainText(
      await renderMoneyReportPdf(built.document, new Date(), { compress: false }),
    );
  });

  it('prints none of the chat, assistant, vote, number, token or reference data', () => {
    const secrets = [
      CHAT_MARKER,
      AGENT_MARKER,
      OTHER_MARKER,
      PROVIDER_REF,
      'REF-OPERATEUR',
      PUSH_TOKEN,
      'ExponentPushToken',
      'MEMBER_REMOVE',
      'Message',
      // Phone numbers, every spelling of the member's own and of the others'.
      ...[
        w.lateMember,
        w.beneficiary,
        w.admin,
        w.bea,
        w.carl,
        w.dina,
        w.leaver,
        w.stranger,
      ].flatMap((m) => [
        m.phone,
        m.paymentNumber,
        m.phone.replace(/^\+?237/, ''),
        m.phone.slice(-8),
      ]),
      // Names of the other members and the numbers of the ledger's chain.
      ...[w.admin, w.bea, w.carl, w.dina, w.leaver, w.newcomer, w.stranger]
        .filter((m) => m.id !== w.lateMember.id)
        .map((m) => m.name),
      ...w.chain.flatMap((tx) => [tx.hash, tx.prevHash]),
    ];
    for (const secret of secrets) expect(text, secret).not.toContain(secret);
    expect(JSON.stringify(documentFr)).not.toContain(w.lateMember.phone);
    expect(text).toContain(w.lateMember.name);
    expect(text).toContain(w.groupName);
  });

  it('matches the export to the franc: dues, payments, loans and the summary', () => {
    const group = documentFr.sections.find((s) => s.heading === w.groupName)!;
    const nbsp = (amount: number) => formatXAF(amount, 'fr');

    const dues = group.tables.find((t) => t.title === 'Cotisations et dettes')!;
    const mine = exported.obligations.filter((o) => o.groupId === w.groupId);
    expect(dues.rows.map((r) => r[3])).toEqual(mine.map((o) => nbsp(o.amount)));
    const toPay = sumFcfa(mine.filter((o) => o.status === 'DUE').map((o) => o.amount));
    expect(dues.total![3]).toBe(nbsp(toPay));

    const payments = group.tables.find((t) => t.title === 'Paiements effectués')!;
    expect(payments.rows.map((r) => r[1])).toEqual(exported.payments.map((p) => nbsp(p.amount)));
    const paid = sumFcfa(
      exported.payments.filter((p) => p.status === 'SUCCESSFUL').map((p) => p.amount),
    );
    expect(payments.total![1]).toBe(nbsp(paid));

    const loans = group.tables.find((t) => t.title === 'Prêts')!;
    expect(loans.rows[0]![1]).toBe(nbsp(50_000));
    expect(loans.rows[0]![4]).toBe(nbsp(3_000));
    expect(loans.rows[0]![5]).toBe(nbsp(53_000));

    expect(documentFr.summary!.rows.find((r) => r[0] === w.groupName)).toEqual([
      w.groupName,
      nbsp(toPay),
      nbsp(paid),
      nbsp(
        sumFcfa(exported.withdrawals.filter((x) => x.status === 'SUCCESSFUL').map((x) => x.amount)),
      ),
    ]);

    const ledger = group.tables.find((t) => t.title.startsWith('Mouvements du registre'))!;
    expect(ledger.rows).toHaveLength(exported.ledgerEntries.length);
    // Every figure printed is a whole number of francs, in the printed text too.
    expect(text).toContain(nbsp(53_000).replaceAll(NNBSP, NBSP));
  });

  it('has the wallet section because this server’s export has one', () => {
    expect(documentFr.sections.map((s) => s.heading)).toContain('Mon portefeuille');
  });
});
