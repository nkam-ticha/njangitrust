import { describe, expect, it } from 'vitest';
import { MOCK_FEE_SCHEDULE } from '../fees';
import {
  disbursementCompletedPostings,
  paymentReceivedPostings,
  payableAccount,
  withdrawalSentPostings,
} from '../ledger';
import { payoutBreakdown } from './breakdown';
import { lockedPayoutCredits, type CreditLedgerEntry } from './credits';
import { lockedPayoutOfRound, roundPayoutFigures, type RoundFigureEntry } from './round-figures';

// E5 in the ledger: round 4 pays M7 (10 payments of 11 000, fee 100 each: 9 909 credited per payment).
const M7 = 'M7';
const payable = payableAccount(M7);
const PAYOUT_AT = new Date('2026-12-05T17:00:00.000Z');
const BEFORE = '2026-12-01T10:00:00.000Z';
const AFTER = '2026-12-06T10:00:00.000Z';

let seq = 0;
const next = () => (seq += 1);

function entry(
  partial: Partial<RoundFigureEntry> & Pick<RoundFigureEntry, 'type'>,
): RoundFigureEntry {
  return {
    seq: next(),
    roundId: null,
    membershipId: null,
    refId: null,
    occurredAt: BEFORE,
    metadata: {},
    postings: [],
    ...partial,
  };
}

/** A payer's PAYMENT_RECEIVED: the given contribution obligations to M7, at the mock fee. */
function paymentOf(
  payer: string,
  obligations: { id: string; amount: number }[],
  round: string | null = 'r4',
) {
  const { postings, metadata } = paymentReceivedPostings({
    payerMembershipId: payer,
    fee: 100,
    feeSource: 'SCHEDULE',
    parts: obligations.map((o) => ({
      kind: 'CONTRIBUTION' as const,
      amount: o.amount,
      ref: o.id,
      creditorMembershipId: M7,
    })),
  });
  return entry({
    type: 'PAYMENT_RECEIVED',
    roundId: round,
    membershipId: payer,
    metadata,
    postings,
  });
}

function reversalOf(target: RoundFigureEntry): RoundFigureEntry {
  return entry({
    type: 'REVERSAL',
    membershipId: target.membershipId,
    metadata: { reversesSeq: target.seq },
    postings: target.postings.map((p) => ({ account: p.account, amount: 0 - p.amount })),
  });
}

function withdrawal(id: string, amount: number, feeActual: number, at = AFTER) {
  const sent = withdrawalSentPostings({
    operationId: id,
    membershipId: M7,
    amount,
    feeEstimated: 500,
  });
  const completed = disbursementCompletedPostings({
    operationId: id,
    amount,
    feeEstimated: 500,
    feeActual,
    feeSource: 'SCHEDULE',
  });
  return [
    entry({
      type: 'DISBURSEMENT_SENT',
      membershipId: M7,
      refId: id,
      occurredAt: at,
      metadata: sent.metadata,
      postings: sent.postings,
    }),
    entry({
      type: 'WITHDRAWAL_COMPLETED',
      membershipId: M7,
      refId: id,
      occurredAt: at,
      metadata: { ...completed.metadata, amount, purpose: 'WITHDRAWAL' },
      postings: completed.postings,
    }),
  ];
}

const settlement = (roundId: string | null, debts: { kind: string; amount: number }[]) =>
  entry({
    type: 'AUTO_SETTLEMENT',
    roundId,
    membershipId: M7,
    metadata: {
      debts: debts.map((d, i) => ({ id: `d${i}`, ...d })),
      total: debts.reduce((s, d) => s + d.amount, 0),
    },
  });

const round4 = (ids: string[]) => ({
  membershipId: M7,
  roundId: 'r4',
  payoutAt: PAYOUT_AT,
  contributionObligationIds: new Set(ids),
});

describe('roundPayoutFigures: what the breakdown shows, read back from the ledger', () => {
  it('E5: ten payments, an installment and a fine taken, then the most that can be withdrawn', () => {
    seq = 0;
    const ids = Array.from({ length: 10 }, (_, i) => `o${i}`);
    const entries = [
      ...ids.map((id, i) => paymentOf(`P${i}`, [{ id, amount: 10_000 }])),
      settlement('r4', [
        { kind: 'LOAN_INSTALLMENT', amount: 16_750 },
        { kind: 'FINE', amount: 1_000 },
      ]),
    ];
    const figures = roundPayoutFigures({ ...round4(ids), entries });
    expect(figures.contributions).toHaveLength(10);
    expect(figures.deductions.map((d) => d.amount)).toEqual([16_750, 1_000]);
    expect(figures.withdrawals).toEqual([]);
    const breakdown = payoutBreakdown({ ...figures, feeSchedule: MOCK_FEE_SCHEDULE });
    expect(breakdown.credited).toBe(99_000);
    expect(breakdown.remaining).toBe(99_000 - 17_750);
  });

  it('counts a contribution paid in a payment tagged with ANOTHER round (several rounds in one request)', () => {
    seq = 0;
    // One request pays round 3 and round 4 together: its entry carries round 3's id (the first
    // obligation's), yet the part for round 4 credits round 4's beneficiary.
    const both = paymentOf(
      'P1',
      [
        { id: 'o-r3', amount: 10_000 },
        { id: 'o-r4', amount: 10_000 },
      ],
      'r3',
    );
    const figures = roundPayoutFigures({ ...round4(['o-r4']), entries: [both] });
    expect(figures.contributions).toEqual([{ amount: 10_000, feeShare: 50 }]);
  });

  it('leaves out a payment that was reversed', () => {
    seq = 0;
    const kept = paymentOf('P1', [{ id: 'o1', amount: 10_000 }]);
    const gone = paymentOf('P2', [{ id: 'o2', amount: 10_000 }]);
    const figures = roundPayoutFigures({
      ...round4(['o1', 'o2']),
      entries: [kept, gone, reversalOf(gone)],
    });
    expect(figures.contributions).toHaveLength(1);
  });

  it('counts a completed withdrawal made after the payout time, with its actual fee', () => {
    seq = 0;
    const ids = ['o1', 'o2'];
    const entries = [
      paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
      paymentOf('P2', [{ id: 'o2', amount: 10_000 }]),
      ...withdrawal('w1', 8_000, 500),
    ];
    const figures = roundPayoutFigures({ ...round4(ids), entries });
    expect(figures.withdrawals).toEqual([{ amount: 8_000, fee: 500 }]);
    const breakdown = payoutBreakdown({ ...figures, feeSchedule: MOCK_FEE_SCHEDULE });
    expect(breakdown.withdrawn).toBe(8_000);
    expect(breakdown.remaining).toBe(19_800 - 8_500);
  });

  it('counts a withdrawal still on its way at its estimated fee', () => {
    seq = 0;
    const [sent] = withdrawal('w1', 8_000, 500);
    const figures = roundPayoutFigures({
      ...round4(['o1']),
      entries: [paymentOf('P1', [{ id: 'o1', amount: 10_000 }]), sent!],
    });
    expect(figures.withdrawals).toEqual([{ amount: 8_000, fee: 500 }]);
  });

  it('does not count a withdrawal that failed (returned) or one the operator refunded', () => {
    seq = 0;
    const [failedSent] = withdrawal('w1', 8_000, 500);
    const returned = entry({
      type: 'DISBURSEMENT_RETURNED',
      membershipId: M7,
      refId: 'w1',
      metadata: { sentSeq: failedSent!.seq },
    });
    const [refundedSent, refundedDone] = withdrawal('w2', 3_000, 500);
    const refunded = entry({
      type: 'DISBURSEMENT_REFUNDED',
      membershipId: M7,
      refId: 'w2',
      metadata: { completedSeq: refundedDone!.seq, feeKept: 0 },
    });
    const figures = roundPayoutFigures({
      ...round4(['o1']),
      entries: [
        paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
        failedSent!,
        returned,
        refundedSent!,
        refundedDone!,
        refunded,
      ],
    });
    expect(figures.withdrawals).toEqual([]);
  });

  it('ignores withdrawals made before the payout time and other members', () => {
    seq = 0;
    const early = withdrawal('w1', 1_000, 500, BEFORE);
    const other = withdrawal('w2', 1_000, 500);
    const figures = roundPayoutFigures({
      ...round4(['o1']),
      entries: [
        paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
        ...early,
        ...other.map((e) => ({ ...e, membershipId: 'M9' })),
      ],
    });
    expect(figures.withdrawals).toEqual([]);
  });

  it('keeps the figures consistent when other money of the member was spent too: it never shows more withdrawn or deducted than this round credited', () => {
    seq = 0;
    // 9 900 credited for the round; a fine of 12 000 and a withdrawal of 9 000 + 500 came partly from
    // an older balance of the same payable.
    const entries = [
      paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
      settlement('r4', [{ kind: 'FINE', amount: 12_000 }]),
      ...withdrawal('w1', 9_000, 500),
    ];
    const figures = roundPayoutFigures({ ...round4(['o1']), entries });
    const breakdown = payoutBreakdown({ ...figures, feeSchedule: MOCK_FEE_SCHEDULE });
    expect(breakdown.remaining).toBeGreaterThanOrEqual(0);
    expect(
      breakdown.deductionsTotal + breakdown.withdrawn + breakdown.withdrawalFees,
    ).toBeLessThanOrEqual(breakdown.credited);
  });

  it('counts the beneficiary’s settlements after the round’s first credit, whatever their round tag', () => {
    seq = 0;
    // Settled before any credit of this round: another round's money, not shown here.
    const before = settlement(null, [{ kind: 'FINE', amount: 500 }]);
    const figures = roundPayoutFigures({
      ...round4(['o1']),
      entries: [
        before,
        paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
        settlement('r4', [{ kind: 'FINE', amount: 1_000 }]),
        // Posted with no round tag (a returned withdrawal, a shortfall credit): still this payable.
        settlement(null, [{ kind: 'LOAN_INSTALLMENT', amount: 4_000 }]),
        settlement('r3', [{ kind: 'FINE', amount: 2_000 }]),
        // Another member's settlement is never this beneficiary's.
        { ...settlement(null, [{ kind: 'FINE', amount: 300 }]), membershipId: 'M9' },
      ],
    });
    expect(figures.deductions).toEqual([
      { kind: 'FINE', amount: 1_000 },
      { kind: 'LOAN_INSTALLMENT', amount: 4_000 },
      { kind: 'FINE', amount: 2_000 },
    ]);
  });

  it('shows no deduction when the round credited nothing yet, and never more than it credited', () => {
    seq = 0;
    expect(
      roundPayoutFigures({
        ...round4(['o1']),
        entries: [settlement(null, [{ kind: 'FINE', amount: 500 }])],
      }).deductions,
    ).toEqual([]);
    const figures = roundPayoutFigures({
      ...round4(['o1']),
      entries: [
        paymentOf('P1', [{ id: 'o1', amount: 10_000 }]),
        settlement(null, [{ kind: 'FINE', amount: 9_000 }]),
        settlement(null, [{ kind: 'FINE', amount: 5_000 }]),
      ],
    });
    // 9 900 credited: the 9 000 fits, the next 5 000 would exceed it.
    expect(figures.deductions).toEqual([{ kind: 'FINE', amount: 9_000 }]);
  });
});

describe('lockedPayoutOfRound: the payout a borrower has locked for one round (R6.2)', () => {
  const credit = (entries: readonly CreditLedgerEntry[], ids: string[]) =>
    lockedPayoutOfRound({
      payable,
      payableBalance: 1_000_000,
      roundId: 'r4',
      payoutAt: PAYOUT_AT,
      contributionObligationIds: new Set(ids),
      entries,
    });

  it('counts the credits of this round whichever round the payment entry carries', () => {
    seq = 0;
    const both = paymentOf(
      'P1',
      [
        { id: 'o-r3', amount: 10_000 },
        { id: 'o-r4', amount: 10_000 },
      ],
      'r3',
    );
    // 10 000 − its 50 fee share: only the round-4 part, though the entry is tagged round 3.
    expect(credit([both], ['o-r4'])).toBe(9_950);
  });

  it('never counts more than the payable still holds, nor a reversed payment', () => {
    seq = 0;
    const kept = paymentOf('P1', [{ id: 'o1', amount: 10_000 }]);
    const gone = paymentOf('P2', [{ id: 'o2', amount: 10_000 }]);
    expect(credit([kept, gone, reversalOf(gone)], ['o1', 'o2'])).toBe(9_900);
    expect(
      lockedPayoutOfRound({
        payable,
        payableBalance: 4_000,
        roundId: 'r4',
        payoutAt: PAYOUT_AT,
        contributionObligationIds: new Set(['o1']),
        entries: [kept],
      }),
    ).toBe(4_000);
  });
});

describe('lockedPayoutCredits skips a reversed payment (R5.2)', () => {
  it('does not lock money a reversal already took back', () => {
    seq = 0;
    const gone = paymentOf('P2', [{ id: 'o2', amount: 10_000 }]);
    const credits = lockedPayoutCredits({
      payable,
      entries: [gone, reversalOf(gone)],
      contributionUnlockAt: new Map([['o2', PAYOUT_AT]]),
      potUnlockAt: new Map(),
    });
    expect(credits).toEqual([]);
  });
});
