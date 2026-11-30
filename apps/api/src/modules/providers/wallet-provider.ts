// The wallet as the operator behind every group (D44): the group money code is provider-agnostic,
// so a payment debits the payer's wallet and a payout credits the recipient's, and the audited group
// ledger logic stays exactly as it is. Every call is idempotent on its externalRef (the id of the
// PaymentIntent or Disbursement), answers SUCCESSFUL at once, and costs no fee. A wallet that
// cannot cover a payment is a refusal (nothing taken), so the payment fails cleanly.
import {
  InsufficientWalletError,
  payIntoWallet,
  paymentBooked,
  payoutBooked,
  takePaymentFromWallet,
  walletGroupBalance,
  walletPaymentRef,
  walletPayoutRef,
} from '../wallet/wallet.group-money';
import type { PaymentProvider } from './payment-provider';
import { ProviderRefusal } from './provider-refusal';

const PAYMENT = 'WALLET-P-';
const PAYOUT = 'WALLET-D-';

function idOf(providerRef: string, prefix: string): string {
  if (!providerRef.startsWith(prefix)) throw new Error('Unknown wallet reference');
  return providerRef.slice(prefix.length);
}

export class WalletProvider implements PaymentProvider {
  async requestPayment(input: Parameters<PaymentProvider['requestPayment']>[0]) {
    try {
      await takePaymentFromWallet(input.externalRef, input.amount);
    } catch (error) {
      if (error instanceof InsufficientWalletError)
        throw new ProviderRefusal('WALLET_INSUFFICIENT');
      throw error;
    }
    return { providerRef: walletPaymentRef(input.externalRef), status: 'PENDING' as const };
  }

  async getPaymentStatus(providerRef: string) {
    const booked = await paymentBooked(idOf(providerRef, PAYMENT));
    // A reference is only given after the debit committed; without its entry nothing was taken.
    return booked
      ? { status: 'SUCCESSFUL' as const, operatorRef: providerRef, fee: 0 }
      : { status: 'FAILED' as const };
  }

  async disburse(input: Parameters<PaymentProvider['disburse']>[0]) {
    await payIntoWallet(input.externalRef, input.amount);
    return { providerRef: walletPayoutRef(input.externalRef), status: 'PENDING' as const };
  }

  async getDisbursementStatus(providerRef: string) {
    const booked = await payoutBooked(idOf(providerRef, PAYOUT));
    return booked ? { status: 'SUCCESSFUL' as const, fee: 0 } : { status: 'FAILED' as const };
  }

  async getBalance(providerAccount = 'default') {
    return { total: await walletGroupBalance(providerAccount) };
  }
}
