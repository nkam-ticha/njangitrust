// The daily wallet check (D44): the members' wallets against the Mobile Money edge.

import { sumFcfa, type Fcfa } from '../money';

/**
 * D44: every franc the edge (the operator, or the simulator) holds is either in a member's wallet,
 * in a group (paid in from a wallet, not yet paid out to one), or in a cash-out already taken from
 * the wallet and not yet settled at the edge. So the edge balance must equal
 * `balancesTotal + heldByGroups + inFlightCashOuts` to the franc. Any broken wallet chain is an
 * ALERT as well. An ALERT pauses cash-outs.
 */
export function walletSystemCheck(input: {
  /** Problems found by verifyWalletChain across all wallets. */
  chainProblems: number;
  /** The sum of every wallet balance. */
  balancesTotal: Fcfa;
  /** Payments less reversals less payouts over all wallets: what the groups hold of wallet money. */
  heldByGroups: Fcfa;
  /** What the edge holds: settled top-ups less settled cash-outs. */
  edgeBalance: Fcfa;
  inFlightCashOuts: Fcfa;
}): { status: 'OK' | 'ALERT'; difference: Fcfa; reason?: 'INVALID_FIGURES' } {
  const valid =
    Number.isSafeInteger(input.chainProblems) &&
    input.chainProblems >= 0 &&
    Number.isSafeInteger(input.balancesTotal) &&
    input.balancesTotal >= 0 &&
    Number.isSafeInteger(input.heldByGroups) &&
    Number.isSafeInteger(input.edgeBalance) &&
    Number.isSafeInteger(input.inFlightCashOuts) &&
    input.inFlightCashOuts >= 0;
  // L1: figures that are not whole francs are corrupt data, which is an alert, never a crash.
  if (!valid) return { status: 'ALERT', difference: 0, reason: 'INVALID_FIGURES' };
  const difference = sumFcfa([
    input.edgeBalance,
    -input.balancesTotal,
    -input.heldByGroups,
    -input.inFlightCashOuts,
  ]);
  return { status: input.chainProblems > 0 || difference !== 0 ? 'ALERT' : 'OK', difference };
}
