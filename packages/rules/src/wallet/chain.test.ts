import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeWalletEntryHash,
  sealWalletEntry,
  verifyWalletChain,
  walletGenesisHash,
  type WalletEntryInput,
  type WalletEntryRecord,
} from './chain';

const USER = '9b2e0c4e-2222-4a5b-8c9d-000000000001';
const nodeSha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const GENESIS = nodeSha(`njangitrust:wallet:${USER}`);

function input(over: Partial<WalletEntryInput> & Pick<WalletEntryInput, 'type'>): WalletEntryInput {
  return {
    id: `e-${over.type}-${over.amount ?? 1000}-${over.refId ?? 'r'}`,
    amount: 1_000,
    groupId: null,
    refType: 'WalletTopUp',
    refId: 'r',
    occurredAt: '2026-11-28T10:00:00.000Z',
    descriptionFr: 'Recharge',
    descriptionEn: 'Top-up',
    metadata: {},
    ...over,
  };
}

/** A small history: 50 000 in, 10 000 to a group, 5 000 out, then back, a payout of 2 000. */
function history(): WalletEntryRecord[] {
  const entries: WalletEntryInput[] = [
    input({ type: 'TOPUP', amount: 50_000, refId: 't1' }),
    input({
      type: 'GROUP_PAYMENT',
      amount: 10_000,
      groupId: 'g1',
      refType: 'PaymentIntent',
      refId: 'p1',
    }),
    input({ type: 'CASHOUT_SENT', amount: 5_000, refType: 'WalletCashOut', refId: 'c1' }),
    input({ type: 'CASHOUT_RETURNED', amount: 5_000, refType: 'WalletCashOut', refId: 'c1' }),
    input({
      type: 'GROUP_PAYOUT',
      amount: 2_000,
      groupId: 'g1',
      refType: 'Disbursement',
      refId: 'd1',
    }),
  ];
  const out: WalletEntryRecord[] = [];
  for (const entry of entries) {
    out.push(sealWalletEntry({ userId: USER, previous: out.at(-1) ?? null, entry }));
  }
  return out;
}

describe('wallet hash chain (D44, same canonical form as D6)', () => {
  it('starts from SHA-256("njangitrust:wallet:" + userId)', () => {
    expect(walletGenesisHash(USER)).toBe(GENESIS);
  });

  it('seals the first entry at seq 1 on the genesis, the next on the previous hash', () => {
    const [first, second] = history();
    expect(first!.seq).toBe(1);
    expect(first!.prevHash).toBe(GENESIS);
    expect(second!.seq).toBe(2);
    expect(second!.prevHash).toBe(first!.hash);
  });

  it('hashes prevHash + canonical JSON of every field but hash, postings sorted (golden)', () => {
    const sealed = sealWalletEntry({
      userId: USER,
      previous: null,
      entry: input({ type: 'TOPUP', amount: 50_000, id: 'e1', refId: 't1' }),
    });
    const canonical =
      '{"amount":50000,"descriptionEn":"Top-up","descriptionFr":"Recharge","groupId":null,' +
      '"id":"e1","metadata":{},"occurredAt":"2026-11-28T10:00:00.000Z",' +
      '"postings":[{"account":"cash:operator","amount":50000},' +
      `{"account":"wallet:user:${USER}","amount":-50000}],` +
      `"prevHash":"${GENESIS}","refId":"t1","refType":"WalletTopUp","seq":1,"type":"TOPUP",` +
      `"userId":"${USER}"}`;
    expect(sealed.hash).toBe(nodeSha(GENESIS + canonical));
    expect(computeWalletEntryHash(sealed)).toBe(sealed.hash);
  });

  it('derives the postings from the type, so a caller cannot choose them', () => {
    const [first] = history();
    expect(first!.postings).toEqual([
      { account: 'cash:operator', amount: 50_000 },
      { account: `wallet:user:${USER}`, amount: -50_000 },
    ]);
  });

  it('refuses to seal an invalid entry', () => {
    const bad = (over: Partial<WalletEntryInput>) =>
      sealWalletEntry({ userId: USER, previous: null, entry: input({ type: 'TOPUP', ...over }) });
    expect(() => bad({ amount: 0 })).toThrow(RangeError);
    expect(() => bad({ amount: 12.5 })).toThrow(RangeError);
    expect(() => bad({ refId: '' })).toThrow(RangeError);
    expect(() => bad({ occurredAt: '2026-11-28 10:00' })).toThrow(RangeError);
    expect(() => bad({ descriptionFr: '' })).toThrow(RangeError);
    expect(() => bad({ type: 'GIFT' as never })).toThrow(RangeError);
  });

  it('verifies an intact chain, and an empty one', () => {
    expect(verifyWalletChain(USER, history())).toEqual([]);
    expect(verifyWalletChain(USER, [])).toEqual([]);
  });

  it('detects a changed amount at exactly its seq', () => {
    const chain = history();
    chain[1] = { ...chain[1]!, amount: 9_999 };
    const problems = verifyWalletChain(USER, chain);
    expect(problems.every((p) => p.seq === 2)).toBe(true);
    expect(problems.map((p) => p.code)).toContain('HASH_MISMATCH');
    expect(problems.map((p) => p.code)).toContain('POSTINGS_MISMATCH');
  });

  it('detects a changed posting at exactly its seq', () => {
    const chain = history();
    const first = chain[0]!;
    chain[0] = {
      ...first,
      postings: [
        { account: 'cash:operator', amount: 49_000 },
        { account: first.postings[1]!.account, amount: -49_000 },
      ],
    };
    const codes = verifyWalletChain(USER, chain).map((p) => `${p.seq}:${p.code}`);
    expect(codes).toContain('1:HASH_MISMATCH');
    expect(codes).toContain('1:POSTINGS_MISMATCH');
  });

  it('detects postings that do not sum to zero', () => {
    const chain = history();
    chain[0] = {
      ...chain[0]!,
      postings: [
        { account: 'cash:operator', amount: 50_000 },
        { account: `wallet:user:${USER}`, amount: -40_000 },
      ],
    };
    expect(verifyWalletChain(USER, chain).map((p) => p.code)).toContain('NOT_BALANCED');
  });

  it('detects a changed description or metadata', () => {
    const chain = history();
    chain[2] = { ...chain[2]!, descriptionEn: 'Something else' };
    chain[3] = { ...chain[3]!, metadata: { note: 'x' } };
    const bySeq = verifyWalletChain(USER, chain).map((p) => `${p.seq}:${p.code}`);
    expect(bySeq).toContain('3:HASH_MISMATCH');
    expect(bySeq).toContain('4:HASH_MISMATCH');
  });

  it('detects a removed entry once, where the gap is', () => {
    const chain = history();
    chain.splice(2, 1);
    const problems = verifyWalletChain(USER, chain);
    expect(problems[0]).toMatchObject({ seq: 3, code: 'SEQ_GAP' });
    expect(problems.filter((p) => p.code === 'SEQ_GAP')).toHaveLength(1);
    expect(problems.map((p) => p.code)).toContain('PREV_HASH_MISMATCH');
  });

  it('detects an entry belonging to another wallet', () => {
    const chain = history();
    chain[0] = { ...chain[0]!, userId: 'someone-else' };
    expect(verifyWalletChain(USER, chain).map((p) => p.code)).toContain('USER_MISMATCH');
  });

  it('detects a wrong first prevHash', () => {
    const chain = history();
    chain[0] = { ...chain[0]!, prevHash: 'f'.repeat(64) };
    expect(verifyWalletChain(USER, chain).map((p) => `${p.seq}:${p.code}`)).toContain(
      '1:PREV_HASH_MISMATCH',
    );
  });

  it('detects a balance that goes below zero', () => {
    const entry = input({
      type: 'GROUP_PAYMENT',
      amount: 500,
      groupId: 'g1',
      refType: 'PaymentIntent',
      refId: 'p9',
    });
    const chain = [sealWalletEntry({ userId: USER, previous: null, entry })];
    expect(verifyWalletChain(USER, chain)).toEqual([
      expect.objectContaining({ seq: 1, code: 'NEGATIVE_BALANCE' }),
    ]);
  });

  it('does not throw on a malformed record, it reports it', () => {
    const chain = history();
    chain[1] = { ...chain[1]!, metadata: { n: 1.5 } };
    expect(verifyWalletChain(USER, chain).map((p) => p.code)).toContain('MALFORMED_ENTRY');
  });
});
