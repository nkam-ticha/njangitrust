// D44, spec 2.5, D2: the wallet ledger is append-only for every role, chained, double-entry and can
// never overdraw a wallet. The API's database user also has no UPDATE, DELETE or TRUNCATE on it.
import {
  sealWalletEntry,
  type WalletEntryInput,
  type WalletEntryRecord,
  walletGenesisHash,
} from '@njangi/rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/lib/crypto';
import { createPrisma, getPrisma, type PrismaClient } from '../../src/lib/prisma';
import { signUp } from '../helpers/factories';

let owner: PrismaClient;
let userId: string;
let walletId: string;
let last: WalletEntryRecord | null = null;

function input(over: Partial<WalletEntryInput> & Pick<WalletEntryInput, 'type'>): WalletEntryInput {
  const id = newId();
  return {
    id,
    amount: 10_000,
    groupId: null,
    refType: 'WalletTopUp',
    refId: id,
    occurredAt: new Date().toISOString(),
    descriptionFr: 'Test',
    descriptionEn: 'Test',
    metadata: {},
    ...over,
  };
}

/** The row a service would write for a sealed entry; seal first, then insert as the app. */
function rowOf(sealed: WalletEntryRecord) {
  return {
    id: sealed.id,
    walletId,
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
  };
}

/**
 * The edge's record of a top-up the ledger booked: the daily wallet check compares the two, so a
 * TOPUP entry written by hand here gets its settled operation too and leaves the shared test
 * database sound.
 */
async function settledTopUp(forWallet: string, id: string, amount: number): Promise<void> {
  await getPrisma().walletTopUp.create({
    data: {
      id,
      walletId: forWallet,
      amount,
      phoneSnapshot: '+237670000001',
      provider: 'simulator',
      status: 'SUCCESSFUL',
    },
  });
}

async function append(entry: WalletEntryInput): Promise<WalletEntryRecord> {
  const sealed = sealWalletEntry({ userId, previous: last, entry });
  await getPrisma().walletEntry.create({ data: rowOf(sealed) });
  if (sealed.type === 'TOPUP') await settledTopUp(walletId, sealed.refId, sealed.amount);
  last = sealed;
  return sealed;
}

beforeAll(async () => {
  owner = createPrisma(process.env.TEST_MIGRATION_DATABASE_URL!);
  userId = (await signUp()).id;
  walletId = (await getPrisma().wallet.create({ data: { userId } })).id;
});

afterAll(async () => {
  await owner.$disconnect();
});

describe('wallet ledger protections (D44)', () => {
  it('lets the API append entries', async () => {
    const first = await append(input({ type: 'TOPUP', amount: 50_000 }));
    const row = await getPrisma().walletEntry.findUniqueOrThrow({
      where: { id: first.id },
      include: { postings: true },
    });
    expect(row.seq).toBe(1);
    expect(row.prevHash).toBe(walletGenesisHash(userId));
    expect(row.postings).toHaveLength(2);
  });

  it('refuses UPDATE, DELETE and TRUNCATE to njangi_app (no privilege)', async () => {
    const app = getPrisma();
    const id = last!.id;
    await expect(
      app.$executeRaw`UPDATE "WalletEntry" SET "descriptionFr" = 'x' WHERE "id" = ${id}::uuid`,
    ).rejects.toThrow(/permission denied/i);
    await expect(
      app.$executeRaw`DELETE FROM "WalletPosting" WHERE "entryId" = ${id}::uuid`,
    ).rejects.toThrow(/permission denied/i);
    await expect(app.$executeRaw`TRUNCATE "WalletEntry" CASCADE`).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('refuses UPDATE, DELETE and TRUNCATE to every role, the schema owner included (trigger)', async () => {
    const id = last!.id;
    await expect(
      owner.$executeRaw`UPDATE "WalletPosting" SET "amount" = 1 WHERE "entryId" = ${id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      owner.$executeRaw`DELETE FROM "WalletEntry" WHERE "id" = ${id}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(owner.$executeRaw`TRUNCATE "WalletPosting"`).rejects.toThrow(/append-only/);
    await expect(owner.$executeRaw`TRUNCATE "WalletEntry" CASCADE`).rejects.toThrow(/append-only/);
  });

  it('keeps seq gap-free and the chain linked', async () => {
    const entry = input({ type: 'TOPUP' });
    const next = sealWalletEntry({ userId, previous: last, entry });
    const gap = rowOf({ ...next, seq: next.seq + 1 });
    await expect(getPrisma().walletEntry.create({ data: gap })).rejects.toThrow(/must be 2/);
    const unlinked = rowOf({ ...next, prevHash: 'not-the-previous-hash' });
    await expect(getPrisma().walletEntry.create({ data: unlinked })).rejects.toThrow(
      /does not chain/,
    );
  });

  it('makes the first entry of a wallet chain to its own genesis hash', async () => {
    const other = await signUp();
    const wallet = await getPrisma().wallet.create({ data: { userId: other.id } });
    const sealed = sealWalletEntry({
      userId: other.id,
      previous: null,
      entry: input({ type: 'TOPUP' }),
    });
    const wrong = { ...rowOf(sealed), walletId: wallet.id, prevHash: walletGenesisHash(userId) };
    await expect(getPrisma().walletEntry.create({ data: wrong })).rejects.toThrow(/genesis hash/);
    await expect(
      getPrisma().walletEntry.create({ data: { ...rowOf(sealed), walletId: wallet.id } }),
    ).resolves.toBeDefined();
    await settledTopUp(wallet.id, sealed.refId, sealed.amount);
  });

  it('refuses postings that do not sum to zero', async () => {
    const next = sealWalletEntry({ userId, previous: last, entry: input({ type: 'TOPUP' }) });
    const bad = rowOf(next);
    bad.postings = {
      create: [
        { account: 'cash:operator', amount: 100 },
        { account: next.postings[0]!.account, amount: -99 },
      ],
    };
    await expect(getPrisma().walletEntry.create({ data: bad })).rejects.toThrow(
      /sum to 1, not zero/,
    );
  });

  it('refuses to overdraw a wallet, even when the service forgot to check', async () => {
    const balance = 50_000;
    const overdraft = sealWalletEntry({
      userId,
      previous: last,
      entry: input({ type: 'GROUP_PAYMENT', amount: balance + 1, groupId: newId() }),
    });
    await expect(getPrisma().walletEntry.create({ data: rowOf(overdraft) })).rejects.toThrow(
      /below zero/,
    );
    // To the franc: the whole balance is allowed.
    await append(input({ type: 'GROUP_PAYMENT', amount: balance, groupId: newId() }));
  });

  it('books an operation once per type (idempotency key)', async () => {
    const ref = newId();
    await append(input({ type: 'TOPUP', refId: ref }));
    const again = sealWalletEntry({
      userId,
      previous: last,
      entry: input({ type: 'TOPUP', refId: ref }),
    });
    await expect(getPrisma().walletEntry.create({ data: rowOf(again) })).rejects.toThrow(
      /Unique constraint/i,
    );
  });

  it('allows one cash-out in progress per wallet and caps one operation at 1 000 000', async () => {
    const db = getPrisma();
    const base = { walletId, phoneSnapshot: '+237670000001', provider: 'simulator' };
    const open = await db.walletCashOut.create({ data: { ...base, amount: 100 } });
    await expect(db.walletCashOut.create({ data: { ...base, amount: 200 } })).rejects.toThrow();
    // Failed rows count for nothing: the shared database stays sound for the daily wallet check.
    await db.walletCashOut.update({ where: { id: open.id }, data: { status: 'FAILED' } });
    await expect(
      db.walletTopUp.create({ data: { ...base, amount: 1_000_001, status: 'FAILED' } }),
    ).rejects.toThrow();
    await expect(
      db.walletTopUp.create({ data: { ...base, amount: 1_000_000, status: 'FAILED' } }),
    ).resolves.toBeDefined();
  });
});
