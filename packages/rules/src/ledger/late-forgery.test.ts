// The independent checker (checkLedger, verify-ledger) must not take a late-success entry on its
// word: the exemption of a late send is earned only when the books show a returned base send of the
// same member, purpose, amount and fee, once (M1 of the third audit), and a late completion that
// leaves the cash below zero sets a floor no ordinary entry may go under (LOW-1).
import { describe, expect, it } from 'vitest';
import {
  disbursementCompletedPostings,
  disbursementReturnedPostings,
  lateSentPostings,
} from './disbursement-postings';
import { paymentReceivedPostings } from './fee-postings';
import { checkLedger } from './invariants';
import { chainOf, completeOf, entry, sendOf, TEST_GROUP } from './ledger.test-support';
import type { LedgerEntry } from './types';

const pay = () =>
  entry(
    'PAYMENT_RECEIVED',
    paymentReceivedPostings({
      payerMembershipId: 'M3',
      fee: 0,
      feeSource: 'PROVIDER',
      parts: [{ kind: 'CONTRIBUTION', amount: 10_000, creditorMembershipId: 'M7' }],
    }),
    { membershipId: 'M3' },
  );

const returned = (sent: LedgerEntry, sentSeq: number) =>
  entry('DISBURSEMENT_RETURNED', disbursementReturnedPostings(sent.postings), {
    membershipId: sent.membershipId,
    metadata: { sentSeq },
  });

interface Late {
  base: LedgerEntry;
  id: string;
  /** What the late send claims; each forgery changes one thing. */
  amount?: number;
  debt?: number;
  member?: string;
  operationId?: string;
  marker?: string | null;
  refId?: string | null;
}

/** A late send as the service writes it, with the forger's changes. */
function lateSend(l: Late): LedgerEntry {
  const m = l.base.metadata as { purpose: 'WITHDRAWAL'; amount: number; feeEstimated: number };
  const built = lateSentPostings({
    purpose: m.purpose,
    operationId: l.operationId ?? `${l.id}-late`,
    membershipId: l.member ?? l.base.membershipId!,
    amount: l.amount ?? m.amount,
    feeEstimated: m.feeEstimated,
    debt: l.debt ?? 0,
  });
  const marker = l.marker === undefined ? l.id : l.marker;
  return entry('DISBURSEMENT_SENT', built.postings, {
    membershipId: l.member ?? l.base.membershipId,
    refType: 'Disbursement',
    refId: l.refId === undefined ? l.id : l.refId,
    metadata: {
      ...built.metadata,
      ...(marker === null ? {} : { lateSuccessOf: marker }),
    },
  });
}

const lateDone = (base: LedgerEntry, id: string, operationId = `${id}-late`): LedgerEntry => {
  const m = base.metadata as { purpose: 'WITHDRAWAL'; amount: number; feeEstimated: number };
  return {
    ...completeOf(base),
    refType: 'Disbursement',
    refId: id,
    postings: disbursementCompletedPostings({
      operationId,
      amount: m.amount,
      feeEstimated: m.feeEstimated,
      feeActual: m.feeEstimated,
      feeSource: 'PROVIDER',
    }).postings,
  };
};

const codes = (entries: LedgerEntry[]) =>
  checkLedger(TEST_GROUP, chainOf(entries)).map((p) => p.code);

describe('a late send must be earned, not claimed (M1)', () => {
  const w1 = () => sendOf('WITHDRAWAL', 'M7', 3_000, { feeEstimated: 0, id: 'W1' });
  // pay (seq 1), w1 (seq 2), its return (seq 3).
  const base = () => {
    const first = w1();
    return { first, ledger: [pay(), first, returned(first, 2)] };
  };

  it('accepts the genuine late send and its completion', () => {
    const { first, ledger } = base();
    expect(codes([...ledger, lateSend({ base: first, id: 'W1' }), lateDone(first, 'W1')])).toEqual(
      [],
    );
  });

  it('refuses a -late account without the marker', () => {
    const { first, ledger } = base();
    expect(codes([...ledger, lateSend({ base: first, id: 'W1', marker: null })])).toContain(
      'IN_FLIGHT_MISMATCH',
    );
  });

  it('refuses the marker without a -late account', () => {
    const { first, ledger } = base();
    expect(codes([...ledger, lateSend({ base: first, id: 'W1', operationId: 'W9' })])).toContain(
      'IN_FLIGHT_MISMATCH',
    );
  });

  it('refuses a late send whose base was never returned (still open, or completed)', () => {
    const first = w1();
    const open = [pay(), first];
    expect(codes([...open, lateSend({ base: first, id: 'W1' })])).toContain('IN_FLIGHT_MISMATCH');
    const done = [pay(), first, completeOf(first)];
    expect(codes([...done, lateSend({ base: first, id: 'W1' })])).toContain('IN_FLIGHT_MISMATCH');
    expect(codes([pay(), lateSend({ base: first, id: 'W1' })])).toContain('IN_FLIGHT_MISMATCH');
  });

  it('refuses a late send of another amount, or of another member', () => {
    const { first, ledger } = base();
    expect(codes([...ledger, lateSend({ base: first, id: 'W1', amount: 2_000 })])).toContain(
      'IN_FLIGHT_MISMATCH',
    );
    expect(codes([...ledger, lateSend({ base: first, id: 'W1', member: 'M8' })])).toContain(
      'IN_FLIGHT_MISMATCH',
    );
  });

  it('refuses a second late send of the same disbursement', () => {
    const { first, ledger } = base();
    const once = lateSend({ base: first, id: 'W1' });
    expect(
      codes([...ledger, once, lateDone(first, 'W1'), lateSend({ base: first, id: 'W1' })]),
    ).toContain('IN_FLIGHT_MISMATCH');
  });

  it('refuses lateDebt on an ordinary send', () => {
    const built = lateSentPostings({
      purpose: 'WITHDRAWAL',
      operationId: 'W5',
      membershipId: 'M7',
      amount: 1_000,
      feeEstimated: 0,
      debt: 500,
    });
    const forged = entry('DISBURSEMENT_SENT', built.postings, {
      membershipId: 'M7',
      metadata: built.metadata,
    });
    expect(codes([pay(), forged])).toContain('IN_FLIGHT_MISMATCH');
  });
});

describe('the cash a late completion left sets a floor (LOW-1)', () => {
  it('flags an ordinary entry that takes the cash lower still, and not one that does not', () => {
    const w1 = sendOf('WITHDRAWAL', 'M7', 9_000, { feeEstimated: 0, id: 'W1' });
    const w2 = sendOf('WITHDRAWAL', 'M7', 9_600, { feeEstimated: 0, id: 'W2' });
    const w3 = sendOf('WITHDRAWAL', 'M7', 100, { feeEstimated: 0, id: 'W3' });
    const head = [
      pay(),
      w1,
      returned(w1, 2),
      w2,
      completeOf(w2),
      w3,
      lateSend({ base: w1, id: 'W1', debt: 8_700 }),
      lateDone(w1, 'W1'),
    ];
    expect(codes(head)).toEqual([]);
    // An ordinary completion takes the cash further below the floor the late one left.
    expect(codes([...head, completeOf(w3)])).toContain('NEGATIVE_BALANCE');
  });
});
