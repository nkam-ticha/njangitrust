// Wallet balances (D44). The wallet account is a liability, so the balance is minus its postings.

import { sumFcfa, type Fcfa } from '../money';
import { CASH_OPERATOR, walletAccount, walletDelta, type WalletEntryType } from './postings';
import type { Posting } from '../ledger/types';

/** D44: what the wallet holds, from its entries. */
export function walletBalance(entries: readonly { type: WalletEntryType; amount: Fcfa }[]): Fcfa {
  return sumFcfa(entries.map((entry) => walletDelta(entry.type, entry.amount)));
}

/** D44: the same figure read from the postings on `wallet:user:<userId>`. */
export function walletBalanceFromPostings(userId: string, postings: readonly Posting[]): Fcfa {
  const account = walletAccount(userId);
  const total = sumFcfa(postings.filter((p) => p.account === account).map((p) => p.amount));
  return total === 0 ? 0 : -total;
}

/** D44: `cash:operator` over the given postings (equals the sum of the wallets' balances). */
export function walletCashTotal(postings: readonly Posting[]): Fcfa {
  return sumFcfa(postings.filter((p) => p.account === CASH_OPERATOR).map((p) => p.amount));
}
