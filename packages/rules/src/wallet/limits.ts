// Limits of the member wallet (D44). One Mobile Money operation, a top-up or a cash-out, is at most
// WALLET_TX_LIMIT (owner, 2026-11-28); moves between a wallet and a group follow the njangi's own
// rules and are not capped again. Same figures as packages/shared contracts/wallet.ts.

/** Largest amount of one Mobile Money operation. */
export const WALLET_TX_LIMIT = 1_000_000;
/** Smallest top-up: the smallest contribution a group can set (D23). */
export const WALLET_TOP_UP_MIN = 25;
/** Smallest cash-out to Mobile Money: 100 FCFA (D44; a group withdrawal to the wallet is 25, D46). */
export const WALLET_CASH_OUT_MIN = 100;
