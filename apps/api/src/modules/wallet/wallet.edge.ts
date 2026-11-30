// What the Mobile Money edge holds, read from its own operation records (D44): the top-ups and
// cash-outs it confirmed. This is a different record from the wallet ledger's entries, so the daily
// wallet check (wallet.check.ts) compares two independent figures.
import { edgeBalance } from '@njangi/rules';
import { getPrisma } from '../../lib/prisma';

/** Settled top-ups less settled cash-outs, over every edge provider. */
export async function edgeSettledBalance(): Promise<number> {
  const db = getPrisma();
  const [topUps, cashOuts] = await Promise.all([
    db.walletTopUp.aggregate({ where: { status: 'SUCCESSFUL' }, _sum: { amount: true } }),
    db.walletCashOut.aggregate({ where: { status: 'SUCCESSFUL' }, _sum: { amount: true } }),
  ]);
  return edgeBalance({ topUps: topUps._sum.amount ?? 0, cashOuts: cashOuts._sum.amount ?? 0 });
}

/** Cash-outs already taken from a wallet and not yet confirmed by the edge. */
export async function inFlightCashOutsTotal(): Promise<number> {
  const rows = await getPrisma().walletCashOut.aggregate({
    where: { status: { in: ['CREATED', 'PENDING', 'EXPIRED'] } },
    _sum: { amount: true },
  });
  return rows._sum.amount ?? 0;
}
