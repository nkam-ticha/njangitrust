// The simulated Mobile Money edge (D44): every operation succeeds at once, fees are zero, and an
// amount outside 1 to 1 000 000 FCFA (whole francs) is refused before anything starts. It keeps
// nothing in memory (serverless): the reference carries the kind, the operator and the amount, and
// the balance of a provider account is read through `settledBalance`, which the module wires to the
// group operations this provider settled (the wallet's own edge figure is wallet.edge.ts). No real money ever moves.
import { WALLET_TX_LIMIT } from '@njangi/rules';
import { clock } from '../../lib/clock';
import type { PaymentProvider } from './payment-provider';
import { ProviderRefusal } from './provider-refusal';

type Kind = 'C' | 'D';

const REF = /^SIM-(C|D)-(M|O)-([0-9a-z]+)-([0-9]+)-(.+)$/;

function encode(kind: Kind, input: { amount: number; phone: string; externalRef: string }): string {
  if (!Number.isSafeInteger(input.amount) || input.amount < 1 || input.amount > WALLET_TX_LIMIT) {
    throw new ProviderRefusal('AMOUNT_NOT_ALLOWED');
  }
  const operator = input.phone.replace(/\D/g, '').startsWith('23767') ? 'M' : 'O';
  return `SIM-${kind}-${operator}-${clock.nowMs().toString(36)}-${input.amount}-${input.externalRef}`;
}

function decode(providerRef: string, kind: Kind): { operator: 'MTN' | 'ORANGE' } {
  const match = REF.exec(providerRef);
  if (!match || match[1] !== kind) throw new Error('Unknown simulator reference');
  return { operator: match[2] === 'M' ? 'MTN' : 'ORANGE' };
}

/** Every answer is a promise, a refusal included: a provider's "no" is a rejection, never a throw. */
const later = <T>(make: () => T): Promise<T> => Promise.resolve().then(make);

export class SimulatorProvider implements PaymentProvider {
  constructor(
    private readonly settledBalance: (providerAccount: string) => Promise<number> = () =>
      Promise.resolve(0),
  ) {}

  requestPayment(input: Parameters<PaymentProvider['requestPayment']>[0]) {
    return later(() => ({ providerRef: encode('C', input), status: 'PENDING' as const }));
  }

  getPaymentStatus(providerRef: string) {
    return later(() => ({
      status: 'SUCCESSFUL' as const,
      operator: decode(providerRef, 'C').operator,
      operatorRef: providerRef,
      fee: 0,
    }));
  }

  disburse(input: Parameters<PaymentProvider['disburse']>[0]) {
    return later(() => ({ providerRef: encode('D', input), status: 'PENDING' as const }));
  }

  getDisbursementStatus(providerRef: string) {
    return later(() => {
      decode(providerRef, 'D');
      return { status: 'SUCCESSFUL' as const, fee: 0 };
    });
  }

  async getBalance(providerAccount = 'default') {
    return { total: await this.settledBalance(providerAccount) };
  }
}
