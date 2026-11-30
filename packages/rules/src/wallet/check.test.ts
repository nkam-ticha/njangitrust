import { describe, expect, it } from 'vitest';
import { walletSystemCheck } from './check';

const base = {
  chainProblems: 0,
  balancesTotal: 60_000,
  heldByGroups: 25_000,
  edgeBalance: 85_000,
  inFlightCashOuts: 0,
};

describe('walletSystemCheck: the wallets against the Mobile Money edge (D44)', () => {
  it('is OK when what members hold plus what groups hold equals what the edge holds', () => {
    expect(walletSystemCheck(base)).toEqual({ status: 'OK', difference: 0 });
  });

  it('counts a cash-out already taken from the wallet and not yet settled at the edge', () => {
    expect(walletSystemCheck({ ...base, edgeBalance: 87_000, inFlightCashOuts: 2_000 })).toEqual({
      status: 'OK',
      difference: 0,
    });
  });

  it('is an ALERT when the edge holds more or less, to the franc', () => {
    expect(walletSystemCheck({ ...base, edgeBalance: 85_001 })).toEqual({
      status: 'ALERT',
      difference: 1,
    });
    expect(walletSystemCheck({ ...base, edgeBalance: 84_999 })).toEqual({
      status: 'ALERT',
      difference: -1,
    });
  });

  it('is an ALERT when any wallet chain has a problem, even if the totals agree', () => {
    expect(walletSystemCheck({ ...base, chainProblems: 1 })).toEqual({
      status: 'ALERT',
      difference: 0,
    });
  });

  it('answers ALERT, never a throw, when a figure is not whole FCFA (corrupt data, L1)', () => {
    for (const bad of [
      { edgeBalance: 1.5 },
      { inFlightCashOuts: -1 },
      { balancesTotal: Number.NaN },
      { heldByGroups: Number.POSITIVE_INFINITY },
      { chainProblems: -2 },
    ]) {
      expect(walletSystemCheck({ ...base, ...bad })).toEqual({
        status: 'ALERT',
        difference: 0,
        reason: 'INVALID_FIGURES',
      });
    }
  });
});
