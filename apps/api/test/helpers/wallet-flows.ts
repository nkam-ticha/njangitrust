// Steps shared by the wallet tests (D44): top up through the real routes and cards, read the
// wallet, and check a wallet's chain from the stored rows.
import { verifyWalletChain, type WalletEntryRecord, type WalletProblem } from '@njangi/rules';
import { expect } from 'vitest';
import { getPrisma } from '../../src/lib/prisma';
import { api, type TestUser } from './client';
import { confirm, signUp } from './factories';
import {
  createPaymentIntent,
  preparePaymentParts,
} from '../../src/modules/payments/payments.service';
import { realGroup } from './money-flows';

export const walletOf = async (user: TestUser) => {
  const res = await api(user).get('/v1/me/wallet');
  expect(res.status).toBe(200);
  return res.body.wallet as {
    balance: number;
    pendingTopUps: number;
    pendingCashOuts: number;
    cashOutMax: number;
    cashOutBlock: { code: string; until: string | null } | null;
    paymentNumber: { masked: string; operator: string } | null;
  };
};

/** Prepares and confirms a top-up; returns the confirmed card (DONE when the simulator answers). */
export async function topUp(user: TestUser, amount: number) {
  const card = await api(user).post('/v1/me/wallet/top-ups', { amount });
  expect(card.status).toBe(201);
  const done = await confirm(user, card.body.action.id);
  expect(done.status).toBe(200);
  return { card, done };
}

/** A new member whose wallet already holds `amount`. */
export async function fundedUser(amount: number): Promise<TestUser> {
  const user = await signUp();
  const { done } = await topUp(user, amount);
  expect(done.body.action.status).toBe('DONE');
  return user;
}

/** The wallet's chain as stored, with every problem the rules find (none when it is sound). */
export async function walletProblems(userId: string): Promise<WalletProblem[]> {
  const wallet = await getPrisma().wallet.findUniqueOrThrow({ where: { userId } });
  return verifyWalletChain(userId, await storedChain(wallet.id, userId));
}

export async function storedChain(walletId: string, userId: string): Promise<WalletEntryRecord[]> {
  const rows = await getPrisma().walletEntry.findMany({
    where: { walletId },
    orderBy: { seq: 'asc' },
    include: { postings: true },
  });
  return rows.map((row) => ({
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
  }));
}

type GroupMember = TestUser & { membershipId: string };

/** A started group of four on its own provider account, every member's wallet holding `each`. */
export async function walletGroup(each = 50_000) {
  const group = await realGroup();
  for (const member of group.everyone) await topUp(member, each);
  return group;
}

/** What the member owes in the group for round `roundNumber`. */
export async function duesOf(groupId: string, member: TestUser, roundNumber = 1) {
  const res = await api(member).get(`/v1/groups/${groupId}/me/dues`);
  const dues = res.body.dues as { id: string; amount: number; roundNumber: number | null }[];
  return dues.filter((due) => due.roundNumber === roundNumber);
}

/** Prepares and confirms a payment from the wallet; returns the card and the confirmed action. */
export async function payFromWallet(groupId: string, member: TestUser, obligationIds: string[]) {
  const card = await api(member).post(`/v1/groups/${groupId}/payments`, { obligationIds });
  expect(card.status).toBe(201);
  const done = await confirm(member, card.body.action.id);
  expect(done.status).toBe(200);
  return { card, done, intentId: String(done.body.action.result?.ref ?? '') };
}

export const intentOf = (id: string) =>
  getPrisma().paymentIntent.findUniqueOrThrow({ where: { id } });

export type { GroupMember };

/** A wallet payment of the member's round 1 dues, recorded but not yet handed to the provider. */
export async function recordedWalletPayment(groupId: string, member: TestUser) {
  const dues = await duesOf(groupId, member);
  const prepared = await preparePaymentParts(getPrisma(), {
    groupId,
    userId: member.id,
    obligationIds: dues.map((d) => d.id),
  });
  const intent = await getPrisma().$transaction((tx) =>
    createPaymentIntent(tx, {
      groupId,
      membershipId: prepared.member.id,
      obligationIds: dues.map((d) => d.id),
      phone: prepared.phone,
      amount: prepared.prepared.total,
      parts: prepared.prepared.parts,
      provider: 'wallet',
    }),
  );
  return { intent, dues };
}
