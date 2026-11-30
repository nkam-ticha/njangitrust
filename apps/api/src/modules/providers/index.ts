export type { PaymentProvider, ProviderStatus } from './payment-provider';
export { isSendClaim, providerRefused, sendClaim } from './payment-provider';
export { MockProvider } from './mock-provider';
export { ProviderRefusal } from './provider-refusal';
export { SimulatorProvider } from './simulator-provider';
export { WalletProvider } from './wallet-provider';

import { sumFcfa } from '@njangi/rules';
import { getEnv } from '../../config/env';
import { getPrisma } from '../../lib/prisma';
import type { PaymentProvider } from './payment-provider';
import { MockProvider } from './mock-provider';
import { CAMPAY_BASE_URLS, CampayProvider } from './campay-provider';
import { SimulatorProvider } from './simulator-provider';
import { WalletProvider } from './wallet-provider';

export { CampayError, CampayProvider } from './campay-provider';
export { campayWebhookRoutes, registerCampayRechecks } from './campay-webhook';

let provider: PaymentProvider | undefined;

/**
 * What a simulated operator (mock, simulator) holds for one provider account: every confirmed
 * collection less its fee, less every confirmed send and its fee, read from the operations of its
 * own provider, so it is the same in every server process.
 */
function settledRows(name: string) {
  return async (providerAccount: string): Promise<number> => {
    const db = getPrisma();
    const [collected, sent] = await Promise.all([
      db.paymentIntent.aggregate({
        where: { provider: name, status: 'SUCCESSFUL', group: { providerAccount } },
        _sum: { amount: true, fee: true },
      }),
      db.disbursement.aggregate({
        where: { provider: name, status: 'SUCCESSFUL', group: { providerAccount } },
        _sum: { amount: true, feeActual: true },
      }),
    ]);
    return sumFcfa([
      collected._sum.amount ?? 0,
      -(collected._sum.fee ?? 0),
      -(sent._sum.amount ?? 0),
      -(sent._sum.feeActual ?? 0),
    ]);
  };
}

function createEdgeProvider(name: string): PaymentProvider {
  const env = getEnv();
  if (name === 'mock')
    return new MockProvider(settledRows('mock'), () => {
      const fees = getEnv().FEE_SCHEDULE;
      return {
        collection: [{ upTo: null, fixed: fees.collection, ratePermille: fees.collectionPermille }],
        disbursement: [
          { upTo: null, fixed: fees.disbursement, ratePermille: fees.disbursementPermille },
        ],
      };
    });
  if (name === 'simulator') return new SimulatorProvider(settledRows('simulator'));
  if (name === 'campay')
    return new CampayProvider({
      baseUrl: CAMPAY_BASE_URLS[env.CAMPAY_ENV],
      accessToken: env.CAMPAY_ACCESS_TOKEN,
      username: env.CAMPAY_USERNAME,
      password: env.CAMPAY_PASSWORD,
    });
  throw new Error(`Unknown payment provider ${name}`);
}

/** One provider instance per server process, preserving MockProvider's idempotency state. */
export function getPaymentProvider(): PaymentProvider {
  provider ??= createEdgeProvider(getEnv().PAYMENT_PROVIDER);
  return provider;
}

const others = new Map<string, PaymentProvider>();
let walletProvider: WalletProvider | undefined;

/**
 * D44, rule 8: the provider a stored operation belongs to. Every submit, recovery, poll and status
 * check uses its row's own `provider` value, never the configured one: a payment made through the
 * operator before the switch to the wallet is still polled through the operator.
 */
export function getProviderFor(name: string): PaymentProvider {
  if (name === 'wallet') return (walletProvider ??= new WalletProvider());
  if (name === getEnv().PAYMENT_PROVIDER) return getPaymentProvider();
  let found = others.get(name);
  if (!found) {
    found = createEdgeProvider(name);
    others.set(name, found);
  }
  return found;
}

/** D44: the provider new group payments and payouts use (GROUP_FUNDS). */
export function groupMoneyProviderName(): string {
  const env = getEnv();
  return env.GROUP_FUNDS === 'wallet' ? 'wallet' : env.PAYMENT_PROVIDER;
}

/** The provider that holds group money now: the daily reconciliation reads its balance. */
export function getGroupMoneyProvider(): PaymentProvider {
  return getProviderFor(groupMoneyProviderName());
}

/** D44: providers that confirm at once, so the status check runs in the same request. */
export function settlesAtOnce(name: string): boolean {
  return name === 'wallet' || name === 'simulator';
}

/** Tests only: a provider double (a lost answer, a refusal). */
export function setPaymentProviderForTests(next: PaymentProvider): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('test only');
  provider = next;
}

export function resetPaymentProviderForTests(): void {
  provider = undefined;
  others.clear();
  walletProvider = undefined;
}
