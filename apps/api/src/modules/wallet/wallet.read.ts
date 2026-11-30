// GET /v1/me/wallet and /v1/me/wallet/entries (D44): the caller's own wallet, nothing else.
import { cashOutAvailability, pageBalances } from '@njangi/rules';
import { maskNumber } from '@njangi/shared';
import type { Wallet, WalletEntriesResponse } from '@njangi/shared/contracts/wallet';
import {
  WALLET_CASH_OUT_MIN,
  WALLET_TOP_UP_MIN,
  WALLET_TX_LIMIT,
} from '@njangi/shared/contracts/wallet';
import { getPrisma, type Db } from '../../lib/prisma';
import { walletBalanceOf } from './wallet.ledger';
import { loadWalletState } from './wallet.state';

export async function readWallet(userId: string, db: Db = getPrisma()): Promise<Wallet> {
  const state = await loadWalletState(db, userId);
  const view = cashOutAvailability(state.cashOut);
  return {
    balance: state.balance,
    pendingTopUps: state.pendingTopUps,
    pendingCashOuts: state.pendingCashOuts,
    limits: {
      perTransactionMax: WALLET_TX_LIMIT,
      topUpMin: WALLET_TOP_UP_MIN,
      cashOutMin: WALLET_CASH_OUT_MIN,
    },
    cashOutMax: view.max,
    cashOutBlock: view.block
      ? { code: view.block.code, until: view.block.until?.toISOString() ?? null }
      : null,
    paymentNumber: state.number
      ? { masked: maskNumber(state.number.number), operator: state.number.operator }
      : null,
  };
}

const PAGE = 20;

/** Newest first. `before` is a seq: the next page holds the entries below it. */
export async function readWalletEntries(
  userId: string,
  query: { before?: number | undefined; limit?: number | undefined },
  db: Db = getPrisma(),
): Promise<WalletEntriesResponse> {
  const limit = query.limit ?? PAGE;
  const wallet = await db.wallet.findUnique({ where: { userId }, select: { id: true } });
  if (!wallet) return { entries: [], nextBefore: null };
  const rows = await db.walletEntry.findMany({
    where: { walletId: wallet.id, ...(query.before ? { seq: { lt: query.before } } : {}) },
    orderBy: { seq: 'desc' },
    take: limit + 1,
    // Only what the mapper shows: no hash, prevHash or metadata is ever loaded here.
    select: {
      id: true,
      seq: true,
      type: true,
      amount: true,
      occurredAt: true,
      descriptionFr: true,
      descriptionEn: true,
      groupId: true,
    },
  });
  const page = rows.slice(0, limit);
  const top = page[0];
  if (!top) return { entries: [], nextBefore: null };
  // What came after the page, so the balance after its newest entry is known (a rule, rules/wallet).
  const newer = await db.walletEntry.groupBy({
    by: ['type'],
    where: { walletId: wallet.id, seq: { gt: top.seq } },
    _sum: { amount: true },
  });
  const figures = pageBalances({
    currentBalance: await walletBalanceOf(db, userId),
    newer: newer.map((row) => ({ type: row.type, amount: row._sum.amount ?? 0 })),
    page,
  });
  const groups = await db.group.findMany({
    // Names of groups the member is or was in (a group they left still shows), no one else's.
    where: {
      id: { in: [...new Set(page.flatMap((row) => (row.groupId ? [row.groupId] : [])))] },
      memberships: { some: { userId } },
    },
    select: { id: true, name: true },
  });
  const names = new Map(groups.map((group) => [group.id, group.name] as const));
  const entries = page.map((row, index) => {
    const { amount, balanceAfter } = figures[index]!;
    return {
      id: row.id,
      seq: row.seq,
      type: row.type,
      amount,
      balanceAfter,
      occurredAt: row.occurredAt.toISOString(),
      description: { fr: row.descriptionFr, en: row.descriptionEn },
      group: row.groupId ? { id: row.groupId, name: names.get(row.groupId) ?? '' } : null,
    };
  });
  const last = page[page.length - 1]!;
  return { entries, nextBefore: rows.length > limit && last.seq >= 2 ? last.seq : null };
}
