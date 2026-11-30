// The safety net of top-ups and cash-outs (D44, M1, M2): rows a request left half done are polled
// again by a scan, so a failure after the commit never leaves a cash-out blocking the wallet and
// the account for ever. Polling re-checks the status first (rule 8), so it is always safe.
import { clock } from '../../lib/clock';
import { getPrisma } from '../../lib/prisma';
import { pollCashOut } from './wallet.cashouts';
import { CLAIM_GRACE_MS } from './wallet.schedule';
import { pollTopUp } from './wallet.topups';

/** An operation quiet for this long is not being worked on by a request any more. */
const QUIET_MS = 3 * 60_000;

/** Polls the top-ups and cash-outs still PENDING, EXPIRED or left with a claim. Returns how many. */
export async function sweepWalletOperations(now: Date = clock.now(), limit = 50): Promise<number> {
  const db = getPrisma();
  const quiet = new Date(now.getTime() - QUIET_MS);
  const claimed = new Date(now.getTime() - CLAIM_GRACE_MS);
  const where = {
    OR: [
      {
        status: { in: ['PENDING', 'EXPIRED'] as ('PENDING' | 'EXPIRED')[] },
        updatedAt: { lt: quiet },
      },
      {
        status: 'CREATED' as const,
        providerRef: { startsWith: 'claim:' },
        updatedAt: { lt: claimed },
      },
    ],
  };
  const [topUps, cashOuts] = await Promise.all([
    db.walletTopUp.findMany({
      where,
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    }),
    db.walletCashOut.findMany({
      where,
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    }),
  ]);
  for (const { id } of topUps) await pollTopUp(id);
  for (const { id } of cashOuts) await pollCashOut(id);
  return topUps.length + cashOuts.length;
}
