import { describe, expect, it } from 'vitest';
import { availableForLoans, generalFundFigures } from './derived';

const base = {
  cash: 0,
  payables: 0,
  pots: 0,
  solidarityFund: 0,
  inFlight: 0,
  generalFund: 0,
  receivables: 0,
};

describe('generalFundFigures (D46): the general fund counts only money paid and present', () => {
  it('leaves out a fine nobody has paid (production group "charity forum")', () => {
    // 3 fines of 500 assessed, 2 collected (one paid, one taken from a payout), 1 still owed.
    const figures = generalFundFigures({
      ...base,
      cash: 5_600,
      payables: 4_500,
      solidarityFund: 100,
      generalFund: 1_500,
      receivables: 500,
    });
    expect(figures).toEqual({ collected: 1_000, owed: 500 });
  });

  it('leaves out four unpaid fines (production group "Good")', () => {
    const figures = generalFundFigures({
      ...base,
      cash: 195,
      payables: 35,
      solidarityFund: 60,
      generalFund: 180,
      receivables: 80,
    });
    expect(figures).toEqual({ collected: 100, owed: 80 });
  });

  it('counts a loan and its interest as owed, not as money in the fund', () => {
    // 10 000 of fines collected; 8 000 lent for one month at 5 %: interest 400 not paid yet.
    const figures = generalFundFigures({
      ...base,
      cash: 2_000,
      generalFund: 10_400,
      receivables: 8_400,
    });
    expect(figures).toEqual({ collected: 2_000, owed: 8_400 });
  });

  it('shows nothing collected when every fine is still unpaid', () => {
    expect(generalFundFigures({ ...base, generalFund: 500, receivables: 500 })).toEqual({
      collected: 0,
      owed: 500,
    });
  });

  it('never counts more than the cash really holds for the fund', () => {
    // A ledger that claimed more than its cash (it cannot pass checkLedger, but the figure must
    // still never exceed what is there).
    const figures = generalFundFigures({ ...base, cash: 300, generalFund: 1_000 });
    expect(figures.collected).toBe(300);
  });

  it('never counts cash reserved for members, pots, the solidarity fund or money in flight', () => {
    const figures = generalFundFigures({
      ...base,
      cash: 10_000,
      payables: 6_000,
      pots: 1_000,
      solidarityFund: 1_500,
      inFlight: 500,
      generalFund: 5_000,
    });
    expect(figures.collected).toBe(1_000);
  });

  it('is never below zero', () => {
    expect(generalFundFigures({ ...base, generalFund: 100, receivables: 500 }).collected).toBe(0);
    expect(generalFundFigures({ ...base, cash: 100, payables: 400 }).collected).toBe(0);
  });

  it('refuses amounts that are not whole francs', () => {
    expect(() => generalFundFigures({ ...base, cash: 10.5 })).toThrow(RangeError);
  });

  it('never fails a read on a negative receivable total: it counts nothing owed', () => {
    expect(generalFundFigures({ ...base, cash: 100, generalFund: 100, receivables: -50 })).toEqual({
      collected: 100,
      owed: 0,
    });
  });

  it('counts nothing when a late payout took the cash below zero', () => {
    expect(generalFundFigures({ ...base, cash: -300, generalFund: 0, receivables: 0 })).toEqual({
      collected: 0,
      owed: 0,
    });
  });

  it('does not count a loan still on its way to the borrower', () => {
    // 2 000 collected; 1 500 sent as a loan (in flight until confirmed), interest 75 owed.
    expect(
      generalFundFigures({
        ...base,
        cash: 2_000,
        inFlight: 1_500,
        generalFund: 2_075,
        receivables: 1_575,
      }),
    ).toEqual({ collected: 500, owed: 1_575 });
  });

  it('counts a correction debt (clawback) as owed, never as fund money', () => {
    // 1 000 collected; a reversed payout left a member owing 400 with no credit to the fund.
    expect(
      generalFundFigures({ ...base, cash: 600, generalFund: 1_000, receivables: 400 }),
    ).toEqual({ collected: 600, owed: 400 });
  });
});

describe('availableForLoans (D46): only money paid into the fund can be lent', () => {
  it('equals the paid fund on a sound ledger', () => {
    const summary = {
      ...base,
      cash: 5_600,
      payables: 4_500,
      solidarityFund: 100,
      generalFund: 1_500,
      receivables: 500,
    };
    expect(availableForLoans({ summary })).toBe(generalFundFigures(summary).collected);
  });

  it('never lends more than the fund was paid, even if the cash says more', () => {
    expect(availableForLoans({ summary: { ...base, cash: 1_000, generalFund: 600 } })).toBe(600);
  });
});
