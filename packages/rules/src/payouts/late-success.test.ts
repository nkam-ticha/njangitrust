import { describe, expect, it } from 'vitest';
import { lateSuccessRetake } from './late-success';

// A disbursement the provider reported FAILED (the money went back to its source) and later
// SUCCESSFUL: the member really received it, so the group takes it back out of the same source.
describe('lateSuccessRetake: what a late success takes back, and what becomes a debt', () => {
  it('takes a withdrawal and its estimated fee from the payable when it still holds them', () => {
    expect(
      lateSuccessRetake({
        purpose: 'WITHDRAWAL',
        amount: 80_840,
        feeEstimated: 500,
        sourceBalance: 81_340,
      }),
    ).toEqual({ total: 81_340, fromSource: 81_340, debt: 0 });
    expect(
      lateSuccessRetake({
        purpose: 'WITHDRAWAL',
        amount: 10_000,
        feeEstimated: 500,
        sourceBalance: 99_000,
      }),
    ).toEqual({ total: 10_500, fromSource: 10_500, debt: 0 });
  });

  it('turns what the payable no longer holds into the member’s debt (they withdrew it again)', () => {
    expect(
      lateSuccessRetake({
        purpose: 'WITHDRAWAL',
        amount: 10_000,
        feeEstimated: 500,
        sourceBalance: 4_000,
      }),
    ).toEqual({ total: 10_500, fromSource: 4_000, debt: 6_500 });
    expect(
      lateSuccessRetake({
        purpose: 'WITHDRAWAL',
        amount: 10_000,
        feeEstimated: 500,
        sourceBalance: 0,
      }),
    ).toEqual({ total: 10_500, fromSource: 0, debt: 10_500 });
  });

  it('takes a solidarity payout from the fund the same way, the rest owed by the recipient', () => {
    // The vote passed 20 000; the recipient got 19 500 after the 500 estimated fee.
    expect(
      lateSuccessRetake({
        purpose: 'SOLIDARITY',
        amount: 19_500,
        feeEstimated: 500,
        sourceBalance: 12_000,
      }),
    ).toEqual({ total: 20_000, fromSource: 12_000, debt: 8_000 });
  });

  it('re-books a loan in full: its receivable is created, nothing is limited by a balance', () => {
    expect(
      lateSuccessRetake({
        purpose: 'LOAN',
        amount: 30_000,
        feeEstimated: 500,
        sourceBalance: 0,
      }),
    ).toEqual({ total: 30_500, fromSource: 30_500, debt: 0 });
  });

  it('never splits more than the total, whatever the balance, and always adds up', () => {
    for (const balance of [0, 1, 10_499, 10_500, 10_501, 1_000_000]) {
      const r = lateSuccessRetake({
        purpose: 'WITHDRAWAL',
        amount: 10_000,
        feeEstimated: 500,
        sourceBalance: balance,
      });
      expect(r.fromSource + r.debt).toBe(r.total);
      expect(r.fromSource).toBeLessThanOrEqual(balance);
      expect(r.debt).toBeGreaterThanOrEqual(0);
    }
  });

  it('refuses amounts that are not whole francs, and a negative balance', () => {
    const ok = { purpose: 'WITHDRAWAL' as const, amount: 100, feeEstimated: 0, sourceBalance: 0 };
    expect(() => lateSuccessRetake({ ...ok, amount: 0 })).toThrow(RangeError);
    expect(() => lateSuccessRetake({ ...ok, amount: 1.5 })).toThrow(RangeError);
    expect(() => lateSuccessRetake({ ...ok, feeEstimated: -1 })).toThrow(RangeError);
    expect(() => lateSuccessRetake({ ...ok, sourceBalance: -1 })).toThrow(RangeError);
  });
});
