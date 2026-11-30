// The wallet ledger writer (D44): one double-entry, append-only, hash-chained ledger per member,
// separate from the groups' ledgers. Every write takes the wallet row FOR UPDATE, so two writers of
// one wallet never interleave: the balance read below is the balance the entry is sealed against.
// The database refuses a chain break, an unbalanced entry and an overdraft as well (migration
// 20261128120000_member_wallets).
import { randomUUID } from 'node:crypto';
import {
  applyEntry,
  balanceFromPostingSum,
  sealWalletEntry,
  validateWalletDebit,
  walletAccount,
  type WalletEntryType,
} from '@njangi/rules';
import type { JsonObject } from '@njangi/rules';
import { clock } from '../../lib/clock';
import { getPrisma, type Db, type Prisma } from '../../lib/prisma';

type Tx = Prisma.TransactionClient;

/** The wallet cannot cover a debit (a payment from the wallet, or the send of a cash-out). */
export class InsufficientWalletError extends Error {
  override name = 'InsufficientWalletError';
  constructor(
    readonly balance: number,
    readonly shortfall: number,
  ) {
    super('WALLET_INSUFFICIENT');
  }
}

/** Creates the member's wallet when there is none yet, and locks its row until the commit. */
export async function lockWallet(tx: Tx, userId: string): Promise<{ id: string }> {
  const find = () =>
    tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "Wallet" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
  let rows = await find();
  if (rows.length === 0) {
    await tx.$executeRaw`INSERT INTO "Wallet" ("id", "userId") VALUES (${randomUUID()}::uuid, ${userId}::uuid) ON CONFLICT ("userId") DO NOTHING`;
    rows = await find();
  }
  return { id: rows[0]!.id };
}

/** What the wallet holds: minus the postings on its liability account (0 for no wallet). */
export async function walletBalanceOf(db: Db, userId: string): Promise<number> {
  const sum = await db.walletPosting.aggregate({
    where: { account: walletAccount(userId) },
    _sum: { amount: true },
  });
  return balanceFromPostingSum(sum._sum.amount ?? 0);
}

const DEBITS: readonly WalletEntryType[] = ['CASHOUT_SENT', 'GROUP_PAYMENT'];

export interface WalletEntryRequest {
  type: WalletEntryType;
  amount: number;
  groupId?: string | null;
  /** The operation behind the entry; unique with the type, so it is booked once. */
  refType: string;
  refId: string;
  descriptionFr: string;
  descriptionEn: string;
  metadata?: JsonObject;
}

/**
 * Books one entry in the member's wallet, inside the caller's transaction. Idempotent on
 * (type, refType, refId): a second call returns the first entry with `created: false`. A debit the
 * balance does not cover throws InsufficientWalletError and writes nothing.
 */
export async function appendWalletEntry(
  tx: Tx,
  userId: string,
  request: WalletEntryRequest,
): Promise<{ created: boolean; seq: number; balanceAfter: number }> {
  const wallet = await lockWallet(tx, userId);
  const balance = await walletBalanceOf(tx, userId);
  const existing = await tx.walletEntry.findUnique({
    where: {
      type_refType_refId: { type: request.type, refType: request.refType, refId: request.refId },
    },
    select: { walletId: true, seq: true },
  });
  if (existing) {
    if (existing.walletId !== wallet.id) throw new Error('Wallet entry belongs to another wallet');
    return { created: false, seq: existing.seq, balanceAfter: balance };
  }
  if (DEBITS.includes(request.type)) {
    const check = validateWalletDebit({ balance, amount: request.amount });
    if (!check.ok) {
      if (check.code === 'INSUFFICIENT_BALANCE')
        throw new InsufficientWalletError(check.balance, check.shortfall);
      throw new RangeError('wallet amount must be a positive whole number of FCFA');
    }
  }
  const previous = await tx.walletEntry.findFirst({
    where: { walletId: wallet.id },
    orderBy: { seq: 'desc' },
    select: { seq: true, hash: true },
  });
  const sealed = sealWalletEntry({
    userId,
    previous,
    entry: {
      id: randomUUID(),
      type: request.type,
      amount: request.amount,
      groupId: request.groupId ?? null,
      refType: request.refType,
      refId: request.refId,
      occurredAt: clock.now().toISOString(),
      descriptionFr: request.descriptionFr,
      descriptionEn: request.descriptionEn,
      metadata: request.metadata ?? {},
    },
  });
  await tx.walletEntry.create({
    data: {
      id: sealed.id,
      walletId: wallet.id,
      seq: sealed.seq,
      type: sealed.type,
      amount: sealed.amount,
      groupId: sealed.groupId,
      refType: sealed.refType,
      refId: sealed.refId,
      occurredAt: new Date(sealed.occurredAt),
      descriptionFr: sealed.descriptionFr,
      descriptionEn: sealed.descriptionEn,
      metadata: sealed.metadata,
      prevHash: sealed.prevHash,
      hash: sealed.hash,
      postings: { create: sealed.postings },
    },
  });
  return {
    created: true,
    seq: sealed.seq,
    balanceAfter: applyEntry(balance, request.type, request.amount),
  };
}

/** Whether an operation is already booked, outside any lock (a status check). */
export async function walletEntryExists(
  type: WalletEntryType,
  refType: string,
  refId: string,
): Promise<boolean> {
  const row = await getPrisma().walletEntry.findUnique({
    where: { type_refType_refId: { type, refType, refId } },
    select: { id: true },
  });
  return row !== null;
}
