import { describe, expect, it } from 'vitest';
import { lendableAfterApprovals } from './reservation';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));
const approved = (id: string, principal: number, feeEstimate: number, minute: number) => ({
  id,
  principal,
  feeEstimate,
  decidedAt: at(minute),
});

describe('lendableAfterApprovals (D47): money promised to an approved loan is not lent twice', () => {
  it('takes every approved loan not sent yet, with its fee, out of what can be lent', () => {
    expect(
      lendableAfterApprovals({
        availableForLoans: 5_000,
        approved: [approved('a', 3_000, 100, 1)],
      }),
    ).toBe(1_900);
  });

  it('is never below zero', () => {
    expect(
      lendableAfterApprovals({
        availableForLoans: 2_000,
        approved: [approved('a', 3_000, 0, 1)],
      }),
    ).toBe(0);
  });

  it('leaves the figure unchanged when nothing is approved and waiting', () => {
    expect(lendableAfterApprovals({ availableForLoans: 4_000, approved: [] })).toBe(4_000);
  });

  it('when one loan is sent, keeps money only for the loans approved before it', () => {
    const list = [approved('first', 3_000, 0, 1), approved('second', 3_000, 0, 2)];
    // The first approved goes first: nothing is held back for the later one.
    expect(
      lendableAfterApprovals({
        availableForLoans: 3_000,
        approved: list,
        sending: { id: 'first', decidedAt: at(1) },
      }),
    ).toBe(3_000);
    // The later one waits until the first is sent.
    expect(
      lendableAfterApprovals({
        availableForLoans: 3_000,
        approved: list,
        sending: { id: 'second', decidedAt: at(2) },
      }),
    ).toBe(0);
  });

  it('orders two approvals of the same instant by their id', () => {
    const list = [approved('a', 1_000, 0, 5), approved('b', 1_000, 0, 5)];
    expect(
      lendableAfterApprovals({
        availableForLoans: 1_000,
        approved: list,
        sending: { id: 'a', decidedAt: at(5) },
      }),
    ).toBe(1_000);
    expect(
      lendableAfterApprovals({
        availableForLoans: 1_000,
        approved: list,
        sending: { id: 'b', decidedAt: at(5) },
      }),
    ).toBe(0);
  });

  it('never counts the loan being sent against itself', () => {
    expect(
      lendableAfterApprovals({
        availableForLoans: 3_000,
        approved: [approved('only', 3_000, 0, 1)],
        sending: { id: 'only', decidedAt: at(1) },
      }),
    ).toBe(3_000);
  });

  it('refuses amounts that are not whole francs', () => {
    expect(() => lendableAfterApprovals({ availableForLoans: 10.5, approved: [] })).toThrow(
      RangeError,
    );
    expect(() =>
      lendableAfterApprovals({ availableForLoans: 100, approved: [approved('a', 1.5, 0, 1)] }),
    ).toThrow(RangeError);
  });
});
