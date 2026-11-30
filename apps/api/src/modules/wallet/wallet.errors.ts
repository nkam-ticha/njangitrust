// Wallet errors (D44). Codes are those of packages/shared contracts/wallet.ts, plus the two the
// contract leaves to the common errors. FR and EN texts live in i18n/server/wallet.ts.
import { formatXAF } from '@njangi/shared';
import { walletErrorTexts } from '@njangi/shared/i18n/server/wallet';
import { defineErrors } from '../../lib/errors';

export const walletError = defineErrors({
  WALLET_INSUFFICIENT: { status: 409, text: walletErrorTexts.WALLET_INSUFFICIENT },
  WALLET_AMOUNT_TOO_SMALL: { status: 400, text: walletErrorTexts.WALLET_AMOUNT_TOO_SMALL },
  WALLET_LIMIT_EXCEEDED: { status: 400, text: walletErrorTexts.WALLET_LIMIT_EXCEEDED },
  WALLET_CASH_OUT_HELD: { status: 409, text: walletErrorTexts.WALLET_CASH_OUT_HELD },
  WALLET_CASH_OUT_PAUSED: { status: 409, text: walletErrorTexts.WALLET_CASH_OUT_PAUSED },
  WALLET_CASH_OUT_IN_PROGRESS: { status: 409, text: walletErrorTexts.WALLET_CASH_OUT_IN_PROGRESS },
  WALLET_PAYMENT_NUMBER_MISSING: {
    status: 409,
    text: walletErrorTexts.WALLET_PAYMENT_NUMBER_MISSING,
  },
  WALLET_OPERATION_FAILED: { status: 503, text: walletErrorTexts.WALLET_OPERATION_FAILED },
  WALLET_NOT_AVAILABLE: { status: 409, text: walletErrorTexts.WALLET_NOT_AVAILABLE },
});

/** An amount in both languages, for error and card texts (formatXAF only, rule 1). */
export const xaf = (amount: number) => ({
  fr: formatXAF(amount, 'fr'),
  en: formatXAF(amount, 'en'),
});

/**
 * The wallet cannot cover an amount: the app reads `details.shortfall` to offer a top-up of exactly
 * that (contract WALLET_INSUFFICIENT). Both figures come from the rules (validateWalletDebit,
 * validateCashOut): nothing is computed here.
 */
export function insufficientError(figures: { balance: number; shortfall: number }) {
  return walletError('WALLET_INSUFFICIENT', {
    params: { balance: xaf(figures.balance), shortfall: xaf(figures.shortfall) },
    details: { balance: figures.balance, shortfall: figures.shortfall },
  });
}
