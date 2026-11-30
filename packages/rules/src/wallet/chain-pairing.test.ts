import { describe, expect, it } from 'vitest';
import {
  sealWalletEntry,
  verifyWalletChain,
  type WalletEntryInput,
  type WalletEntryRecord,
} from './chain';

const USER = '9b2e0c4e-3333-4a5b-8c9d-000000000001';

function input(over: Partial<WalletEntryInput> & Pick<WalletEntryInput, 'type'>): WalletEntryInput {
  return {
    id: `e-${over.type}-${over.refId ?? 'r'}-${over.amount ?? 1000}`,
    amount: 1_000,
    groupId: null,
    refType: 'WalletTopUp',
    refId: 'r',
    occurredAt: '2026-11-29T10:00:00.000Z',
    descriptionFr: 'Test',
    descriptionEn: 'Test',
    metadata: {},
    ...over,
  };
}

const seal = (
  previous: WalletEntryRecord | null,
  over: Partial<WalletEntryInput> & Pick<WalletEntryInput, 'type'>,
) => sealWalletEntry({ userId: USER, previous, entry: input(over) });

function base(): [WalletEntryRecord, WalletEntryRecord, WalletEntryRecord] {
  const topup = seal(null, { type: 'TOPUP', amount: 50_000, refId: 't1' });
  const sent = seal(topup, {
    type: 'CASHOUT_SENT',
    amount: 4_000,
    refType: 'WalletCashOut',
    refId: 'c1',
  });
  const paid = seal(sent, {
    type: 'GROUP_PAYMENT',
    amount: 6_000,
    groupId: 'g1',
    refType: 'PaymentIntent',
    refId: 'p1',
  });
  return [topup, sent, paid];
}

describe('a payment reversal (H1)', () => {
  it('is sealed as the exact negation and counts in the balance', () => {
    const [topup, ,] = base();
    const pay = seal(topup, {
      type: 'GROUP_PAYMENT',
      amount: 9_000,
      groupId: 'g1',
      refType: 'PaymentIntent',
      refId: 'p9',
    });
    const back = seal(pay, {
      type: 'GROUP_PAYMENT_REVERSED',
      amount: 9_000,
      groupId: 'g1',
      refType: 'PaymentIntent',
      refId: 'p9',
    });
    expect(back.postings).toEqual([
      { account: 'cash:operator', amount: 9_000 },
      { account: `wallet:user:${USER}`, amount: -9_000 },
    ]);
    expect(verifyWalletChain(USER, [topup, pay, back])).toEqual([]);
  });
});

describe('pairing of returns and reversals (L4)', () => {
  it('accepts a return after its send and a reversal after its payment', () => {
    const [topup, sent, paid] = base();
    const returned = seal(paid, {
      type: 'CASHOUT_RETURNED',
      amount: 4_000,
      refType: 'WalletCashOut',
      refId: 'c1',
    });
    const reversed = seal(returned, {
      type: 'GROUP_PAYMENT_REVERSED',
      amount: 6_000,
      groupId: 'g1',
      refType: 'PaymentIntent',
      refId: 'p1',
    });
    expect(verifyWalletChain(USER, [topup, sent, paid, returned, reversed])).toEqual([]);
  });

  it('reports a return with no send, another amount, or another operation type', () => {
    const chain = base();
    const cases: Partial<WalletEntryInput>[] = [
      { refId: 'c-unknown', amount: 4_000 },
      { refId: 'c1', amount: 3_999 },
      { refId: 'c1', amount: 4_000, refType: 'Other' },
    ];
    for (const over of cases) {
      const bad = seal(chain[2], { type: 'CASHOUT_RETURNED', refType: 'WalletCashOut', ...over });
      const problems = verifyWalletChain(USER, [...chain, bad]);
      expect(problems.map((p) => [p.seq, p.code])).toContainEqual([4, 'UNPAIRED_REVERSAL']);
    }
  });

  it('reports a payment reversal with no payment, or for another amount or group', () => {
    const chain = base();
    const cases: Partial<WalletEntryInput>[] = [
      { refId: 'p-unknown', amount: 6_000, groupId: 'g1' },
      { refId: 'p1', amount: 5_999, groupId: 'g1' },
      { refId: 'p1', amount: 6_000, groupId: 'g2' },
    ];
    for (const over of cases) {
      const bad = seal(chain[2], {
        type: 'GROUP_PAYMENT_REVERSED',
        refType: 'PaymentIntent',
        ...over,
      });
      const problems = verifyWalletChain(USER, [...chain, bad]);
      expect(problems.map((p) => [p.seq, p.code])).toContainEqual([4, 'UNPAIRED_REVERSAL']);
    }
  });

  it('reports a return placed before its send', () => {
    const topup = seal(null, { type: 'TOPUP', amount: 50_000, refId: 't1' });
    const early = seal(topup, {
      type: 'CASHOUT_RETURNED',
      amount: 4_000,
      refType: 'WalletCashOut',
      refId: 'c1',
    });
    const late = seal(early, {
      type: 'CASHOUT_SENT',
      amount: 4_000,
      refType: 'WalletCashOut',
      refId: 'c1',
    });
    expect(
      verifyWalletChain(USER, [topup, early, late]).map((p) => [p.seq, p.code]),
    ).toContainEqual([2, 'UNPAIRED_REVERSAL']);
  });
});
