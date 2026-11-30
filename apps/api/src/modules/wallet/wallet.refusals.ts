// From the rules' refusals to the wallet's API errors (D44): one place, so the card, the route and
// the agent give the member the same words.
import type { CashOutRefusal, validateTopUp } from '@njangi/rules';
import { formatDateTime } from '@njangi/shared';
import { commonError } from '../../lib/errors';
import { insufficientError, walletError, xaf } from './wallet.errors';

type TopUpRefusal = Exclude<ReturnType<typeof validateTopUp>, { ok: true }>;

export function topUpRefusalToError(refusal: TopUpRefusal) {
  switch (refusal.code) {
    case 'BELOW_MINIMUM':
      return walletError('WALLET_AMOUNT_TOO_SMALL', { params: { minimum: xaf(refusal.minimum) } });
    case 'ABOVE_LIMIT':
      return walletError('WALLET_LIMIT_EXCEEDED', { params: { limit: xaf(refusal.limit) } });
    case 'INVALID_AMOUNT':
      return commonError('VALIDATION_FAILED');
  }
}

export function cashOutRefusalToError(refusal: CashOutRefusal) {
  switch (refusal.code) {
    case 'CASH_OUT_PAUSED':
      return walletError('WALLET_CASH_OUT_PAUSED');
    case 'HOLD_ACTIVE':
      return walletError('WALLET_CASH_OUT_HELD', {
        params: {
          date: {
            fr: formatDateTime(refusal.until, 'fr'),
            en: formatDateTime(refusal.until, 'en'),
          },
        },
        details: { until: refusal.until.toISOString() },
      });
    case 'NO_ACTIVE_PAYMENT_NUMBER':
      return walletError('WALLET_PAYMENT_NUMBER_MISSING');
    case 'CASH_OUT_IN_PROGRESS':
      return walletError('WALLET_CASH_OUT_IN_PROGRESS');
    case 'INVALID_AMOUNT':
      return commonError('VALIDATION_FAILED');
    case 'BELOW_MINIMUM':
      return walletError('WALLET_AMOUNT_TOO_SMALL', { params: { minimum: xaf(refusal.minimum) } });
    case 'ABOVE_LIMIT':
      return walletError('WALLET_LIMIT_EXCEEDED', { params: { limit: xaf(refusal.limit) } });
    case 'ABOVE_BALANCE':
    case 'BALANCE_TOO_LOW':
      return insufficientError(refusal);
  }
}
