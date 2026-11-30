import { describe, expect, it } from 'vitest';
import {
  disbursementCompletedPostings,
  disbursementReturnedPostings,
  lateSentPostings,
  loanSentPostings,
  withdrawalSentPostings,
} from './disbursement-postings';
import { paymentReceivedPostings } from './fee-postings';
import { createSolidarityHistory } from './solidarity-history';
import { checkLedger } from './invariants';
import { chainOf, completeOf, entry, seedFund, sendOf, TEST_GROUP } from './ledger.test-support';
import { entryProblems } from './validation';
import type { LedgerEntry } from './types';

const M = 'M1';
const OP = 'op1-late';

describe('lateSentPostings: the send of a disbursement confirmed after it was returned (29 Nov)', () => {
  it('is the ordinary send when nothing is owed', () => {
    const late = lateSentPostings({
      purpose: 'WITHDRAWAL',
      operationId: OP,
      membershipId: M,
      amount: 5_000,
      feeEstimated: 75,
      debt: 0,
    });
    const ordinary = withdrawalSentPostings({
      operationId: OP,
      membershipId: M,
      amount: 5_000,
      feeEstimated: 75,
    });
    expect(late).toEqual(ordinary);
  });

  it('takes what the payable holds and makes the rest the member’s receivable', () => {
    const late = lateSentPostings({
      purpose: 'WITHDRAWAL',
      operationId: OP,
      membershipId: M,
      amount: 5_000,
      feeEstimated: 75,
      debt: 1_575,
    });
    expect(late.postings).toEqual([
      { account: 'payable:member:M1', amount: 3_500 },
      { account: 'inflight:disbursement:op1-late', amount: -5_075 },
      { account: 'receivable:member:M1', amount: 1_575 },
    ]);
    expect(late.metadata).toMatchObject({ purpose: 'WITHDRAWAL', amount: 5_000, lateDebt: 1_575 });
    expect(late.postings.reduce((sum, p) => sum + p.amount, 0)).toBe(0);
  });

  it('can owe the whole send (the payable holds nothing)', () => {
    const late = lateSentPostings({
      purpose: 'WITHDRAWAL',
      operationId: OP,
      membershipId: M,
      amount: 1_000,
      feeEstimated: 0,
      debt: 1_000,
    });
    expect(late.postings).toEqual([
      { account: 'inflight:disbursement:op1-late', amount: -1_000 },
      { account: 'receivable:member:M1', amount: 1_000 },
    ]);
  });

  it('does the same for a solidarity payout, from the fund', () => {
    const late = lateSentPostings({
      purpose: 'SOLIDARITY',
      operationId: OP,
      membershipId: M,
      amount: 1_900,
      feeEstimated: 100,
      debt: 600,
    });
    expect(late.postings).toEqual([
      { account: 'fund:solidarity', amount: 1_400 },
      { account: 'inflight:disbursement:op1-late', amount: -2_000 },
      { account: 'receivable:member:M1', amount: 600 },
    ]);
  });

  it('is the loan’s own send, and a loan owes nothing extra', () => {
    const args = {
      purpose: 'LOAN' as const,
      operationId: OP,
      membershipId: M,
      amount: 3_000,
      feeEstimated: 45,
      interest: 150,
    };
    expect(lateSentPostings({ ...args, debt: 0 }).postings).toEqual(
      loanSentPostings({
        operationId: OP,
        membershipId: M,
        principal: 3_000,
        interest: 150,
        feeEstimated: 45,
      }).postings,
    );
    expect(() => lateSentPostings({ ...args, debt: 10 })).toThrow(RangeError);
  });

  it('refuses a debt above the send or a fraction of a franc', () => {
    const base = {
      purpose: 'WITHDRAWAL' as const,
      operationId: OP,
      membershipId: M,
      amount: 1_000,
      feeEstimated: 0,
    };
    expect(() => lateSentPostings({ ...base, debt: 1_001 })).toThrow(RangeError);
    expect(() => lateSentPostings({ ...base, debt: 0.5 })).toThrow(RangeError);
    expect(() => lateSentPostings({ ...base, debt: -1 })).toThrow(RangeError);
  });
});

describe('the ledger accepts a late send and its completion, and refuses a forged one', () => {
  const entry = (debt: number, claimed = debt): LedgerEntry => {
    const sent = lateSentPostings({
      purpose: 'WITHDRAWAL',
      operationId: OP,
      membershipId: M,
      amount: 5_000,
      feeEstimated: 75,
      debt,
    });
    return {
      id: 'e1',
      type: 'DISBURSEMENT_SENT',
      occurredAt: '2026-11-29T10:00:00.000Z',
      roundId: null,
      membershipId: M,
      refType: 'Disbursement',
      refId: 'op1',
      descriptionFr: 'Envoi',
      descriptionEn: 'Send',
      metadata: { ...sent.metadata, ...(claimed > 0 ? { lateDebt: claimed } : {}) },
      postings: sent.postings,
    };
  };

  it('accepts the send with its debt', () => {
    expect(entryProblems(entry(1_575))).toEqual([]);
    expect(entryProblems(entry(0))).toEqual([]);
  });

  it('refuses a send whose recorded debt is not what the postings show', () => {
    expect(entryProblems(entry(1_575, 1_000)).map((p) => p.code)).toContain('FEE_MISMATCH');
    expect(entryProblems(entry(0, 500)).map((p) => p.code)).toContain('FEE_MISMATCH');
  });

  it('completes like any send', () => {
    const done = disbursementCompletedPostings({
      operationId: OP,
      amount: 5_000,
      feeEstimated: 75,
      feeActual: 75,
      feeSource: 'SCHEDULE',
    });
    expect(done.postings.reduce((sum, p) => sum + p.amount, 0)).toBe(0);
  });
});

describe('a late success is the provider’s answer, not a decision (M1)', () => {
  const lateEntries = (
    sent: LedgerEntry,
    id: string,
    debt: number,
  ): { send: LedgerEntry; done: LedgerEntry } => {
    const m = sent.metadata as {
      purpose: 'WITHDRAWAL' | 'LOAN';
      amount: number;
      feeEstimated: number;
    };
    const late = lateSentPostings({
      purpose: m.purpose,
      operationId: `${id}-late`,
      membershipId: sent.membershipId!,
      amount: m.amount,
      feeEstimated: m.feeEstimated,
      debt,
    });
    return {
      send: entry('DISBURSEMENT_SENT', late.postings, {
        membershipId: sent.membershipId,
        refType: 'Disbursement',
        refId: id,
        metadata: { ...late.metadata, lateSuccessOf: id },
      }),
      done: {
        ...completeOf(sent),
        refType: 'Disbursement',
        refId: id,
        postings: disbursementCompletedPostings({
          operationId: `${id}-late`,
          amount: m.amount,
          feeEstimated: m.feeEstimated,
          feeActual: m.feeEstimated,
          feeSource: 'PROVIDER',
        }).postings,
      },
    };
  };
  const returned = (sent: LedgerEntry, sentSeq: number) =>
    entry('DISBURSEMENT_RETURNED', disbursementReturnedPostings(sent.postings), {
      membershipId: sent.membershipId,
      metadata: { sentSeq },
    });

  it('is not refused as lent reserved money when the pool was lent again after the return', () => {
    const loan1 = sendOf('LOAN', 'M2', 4_500, { feeEstimated: 500, id: 'L1' });
    const loan2 = sendOf('LOAN', 'M3', 4_500, { feeEstimated: 500, id: 'L2' });
    const { send, done } = lateEntries(loan1, 'L1', 0);
    const before = [...seedFund(5_000), loan1, returned(loan1, 3), loan2];
    expect(checkLedger(TEST_GROUP, chainOf(before)).map((p) => p.code)).toEqual([]);
    expect(checkLedger(TEST_GROUP, chainOf([...before, send, done])).map((p) => p.code)).toEqual(
      [],
    );
    // The same send as an ordinary decision is still refused.
    const ordinary: LedgerEntry = { ...send, refId: null };
    expect(checkLedger(TEST_GROUP, chainOf([...before, ordinary])).map((p) => p.code)).toContain(
      'RESERVED_LENT',
    );
  });

  it('is booked even when the group’s cash goes below zero: the money really left', () => {
    const pay = entry(
      'PAYMENT_RECEIVED',
      paymentReceivedPostings({
        payerMembershipId: 'M3',
        fee: 0,
        feeSource: 'PROVIDER',
        parts: [{ kind: 'CONTRIBUTION', amount: 10_000, creditorMembershipId: 'M7' }],
      }),
      { membershipId: 'M3' },
    );
    const w1 = sendOf('WITHDRAWAL', 'M7', 9_000, { feeEstimated: 0, id: 'W1' });
    const w2 = sendOf('WITHDRAWAL', 'M7', 9_600, { feeEstimated: 0, id: 'W2' });
    const { send, done } = lateEntries(w1, 'W1', 8_600);
    const ledger = [pay, w1, returned(w1, 2), w2, completeOf(w2)];
    expect(checkLedger(TEST_GROUP, chainOf(ledger)).map((p) => p.code)).toEqual([]);
    const withLate = checkLedger(TEST_GROUP, chainOf([...ledger, send, done]));
    expect(withLate.map((p) => p.code)).toEqual([]);
    // An ordinary completion that empties the cash below zero is still a problem.
    const ordinaryDone = { ...done, refId: 'W9' };
    expect(
      checkLedger(TEST_GROUP, chainOf([...ledger, send, ordinaryDone])).map((p) => p.code),
    ).toContain('NEGATIVE_BALANCE');
  });
});

describe('the solidarity history caps a late payout at what the fund lost (D18.3, L4)', () => {
  it('lets the recipient owe a shortfall only up to the fund’s part of the payout', () => {
    const late = lateSentPostings({
      purpose: 'SOLIDARITY',
      operationId: 'S1-late',
      membershipId: 'M2',
      amount: 1_900,
      feeEstimated: 100,
      debt: 600,
    });
    const history = createSolidarityHistory();
    history.observe({
      seq: 1,
      type: 'DISBURSEMENT_SENT',
      membershipId: 'M2',
      postings: late.postings,
      metadata: { ...late.metadata, lateSuccessOf: 'S1' },
    });
    history.observe({
      seq: 2,
      type: 'SOLIDARITY_DISBURSED',
      membershipId: 'M2',
      postings: disbursementCompletedPostings({
        operationId: 'S1-late',
        amount: 1_900,
        feeEstimated: 100,
        feeActual: 100,
        feeSource: 'PROVIDER',
      }).postings,
      metadata: {},
    });
    expect(history.allocate(5_000, 'PAYER')).toEqual([
      { debtorMembershipId: 'M2', amount: 1_400, payoutSeq: 2 },
      { debtorMembershipId: 'PAYER', amount: 3_600, payoutSeq: null },
    ]);
  });
});
