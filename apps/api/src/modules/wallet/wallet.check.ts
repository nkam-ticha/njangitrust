// The daily wallet check (D44, 06:00 Africa/Douala): every wallet chain verified, and the members'
// wallets against the Mobile Money edge to the franc. An ALERT pauses cash-outs until the next
// check finds everything sound (like the group caisse check, R5.5). The reads share one snapshot,
// so an operation committing during the run cannot look like a difference.
import {
  checkFigures,
  edgeBalance,
  sumCheckFigures,
  verifyWalletChain,
  walletSystemCheck,
  type WalletEntryRecord,
  type WalletProblem,
} from '@njangi/rules';
import { bilingual } from '@njangi/shared';
import { walletTexts } from '@njangi/shared/i18n/server/wallet';
import { AfterCommit } from '../../lib/after-commit';
import { clock } from '../../lib/clock';
import { getPrisma, type Prisma } from '../../lib/prisma';
import { createNotifications } from '../notifications';

type Tx = Prisma.TransactionClient;
const BATCH = 200;

function toRecord(
  userId: string,
  row: Prisma.WalletEntryGetPayload<{ include: { postings: true } }>,
): WalletEntryRecord {
  return {
    id: row.id,
    userId,
    seq: row.seq,
    type: row.type,
    amount: row.amount,
    groupId: row.groupId,
    refType: row.refType,
    refId: row.refId,
    occurredAt: row.occurredAt.toISOString(),
    descriptionFr: row.descriptionFr,
    descriptionEn: row.descriptionEn,
    metadata: row.metadata as WalletEntryRecord['metadata'],
    postings: row.postings.map((p) => ({ account: p.account, amount: p.amount })),
    prevHash: row.prevHash,
    hash: row.hash,
  };
}

/** The edge's balance; NaN when its figures are not whole francs, which the check answers with ALERT. */
function edgeOrNaN(topUps: number, cashOuts: number): number {
  try {
    return edgeBalance({ topUps, cashOuts });
  } catch {
    return Number.NaN;
  }
}

async function measure(tx: Tx) {
  const figures: { balancesTotal: number; heldByGroups: number }[] = [];
  let wallets = 0;
  const problems: { walletId: string; problem: WalletProblem }[] = [];
  let after: string | undefined;
  for (;;) {
    const batch = await tx.wallet.findMany({
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      select: { id: true, userId: true },
    });
    if (batch.length === 0) break;
    for (const wallet of batch) {
      // L1: a wallet whose rows cannot even be read as entries is a problem to report, never a
      // reason for the whole check to fail.
      try {
        const rows = await tx.walletEntry.findMany({
          where: { walletId: wallet.id },
          orderBy: { seq: 'asc' },
          include: { postings: true },
        });
        const records = rows.map((row) => toRecord(wallet.userId, row));
        for (const problem of verifyWalletChain(wallet.userId, records)) {
          problems.push({ walletId: wallet.id, problem });
        }
        figures.push(checkFigures(records));
      } catch (error) {
        problems.push({
          walletId: wallet.id,
          problem: {
            seq: 0,
            code: 'MALFORMED_ENTRY',
            detail: error instanceof Error ? error.message : 'unreadable wallet',
          },
        });
      }
      wallets += 1;
    }
    after = batch[batch.length - 1]!.id;
    if (batch.length < BATCH) break;
  }
  const [topUps, cashOuts, inFlight] = await Promise.all([
    tx.walletTopUp.aggregate({ where: { status: 'SUCCESSFUL' }, _sum: { amount: true } }),
    tx.walletCashOut.aggregate({ where: { status: 'SUCCESSFUL' }, _sum: { amount: true } }),
    tx.walletCashOut.aggregate({
      where: { status: { in: ['CREATED', 'PENDING', 'EXPIRED'] } },
      _sum: { amount: true },
    }),
  ]);
  return {
    wallets,
    ...sumCheckFigures(figures),
    problems,
    edgeBalance: edgeOrNaN(topUps._sum.amount ?? 0, cashOuts._sum.amount ?? 0),
    inFlightCashOuts: inFlight._sum.amount ?? 0,
  };
}

/** Runs the check, stores it and returns the run. */
export async function runWalletCheck(now: Date = clock.now()) {
  const effects = new AfterCommit();
  const run = await getPrisma().$transaction(
    async (tx) => {
      const found = await measure(tx);
      const verdict = walletSystemCheck({
        chainProblems: found.problems.length,
        balancesTotal: found.balancesTotal,
        heldByGroups: found.heldByGroups,
        edgeBalance: found.edgeBalance,
        inFlightCashOuts: found.inFlightCashOuts,
      });
      const previous = await tx.walletCheckRun.findFirst({
        orderBy: { ranAt: 'desc' },
        select: { status: true },
      });
      const saved = await tx.walletCheckRun.create({
        data: {
          ranAt: now,
          status: verdict.status,
          walletsChecked: found.wallets,
          // Totals and problem codes only: no names, no numbers (rule 11).
          problems: {
            difference: verdict.difference,
            balancesTotal: found.balancesTotal,
            heldByGroups: found.heldByGroups,
            edgeBalance: found.edgeBalance,
            inFlightCashOuts: found.inFlightCashOuts,
            chainProblems: found.problems.length,
            problems: found.problems
              .slice(0, 50)
              .map(({ walletId, problem }) => ({ walletId, seq: problem.seq, code: problem.code })),
          },
        },
      });
      if (verdict.status === 'ALERT' && previous?.status !== 'ALERT') {
        // A deleted account is told nothing (P3).
        const owners = await tx.wallet.findMany({
          where: { user: { deletedAt: null } },
          select: { userId: true },
        });
        await createNotifications(
          owners.map(({ userId }) => ({
            userId,
            category: 'SECURITY' as const,
            title: bilingual(walletTexts.notifyCheckTitle),
            body: bilingual(walletTexts.notifyCheckBody),
            deepLink: '/wallet',
          })),
          effects,
          tx,
        );
      }
      return saved;
    },
    { isolationLevel: 'RepeatableRead', timeout: 60_000, maxWait: 10_000 },
  );
  await effects.run();
  return run;
}
