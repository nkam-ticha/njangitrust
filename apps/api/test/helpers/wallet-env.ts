// Switches a test file to wallet money (D44). The shared test environment (test/env.ts) runs with
// GROUP_FUNDS=operator so the existing flows keep their failure numbers and refusals; a wallet test
// file calls `useWalletMode()` at its top. The environment is read once and cached, so the helper
// sets the variables, forgets the cached environment and the provider instances, and puts
// everything back after the file.
import { afterAll, beforeAll } from 'vitest';
import { resetEnvCache } from '../../src/config/env';
import { resetPaymentProviderForTests } from '../../src/modules/providers';

const KEYS = ['GROUP_FUNDS', 'PAYMENT_PROVIDER'] as const;

export function useWalletMode(edge: 'simulator' | 'mock' = 'simulator'): void {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.GROUP_FUNDS = 'wallet';
    process.env.PAYMENT_PROVIDER = edge;
    resetEnvCache();
    resetPaymentProviderForTests();
  });
  afterAll(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetEnvCache();
    resetPaymentProviderForTests();
  });
}

/** Runs `fn` in operator mode (a payment made before the switch), then back in wallet mode. */
export async function inOperatorMode<T>(fn: () => Promise<T>): Promise<T> {
  const before = {
    funds: process.env.GROUP_FUNDS,
    edge: process.env.PAYMENT_PROVIDER,
    fees: process.env.FEE_SCHEDULE,
  };
  process.env.GROUP_FUNDS = 'operator';
  process.env.PAYMENT_PROVIDER = 'mock';
  // No fees, as in wallet mode, so the two modes' books are comparable to the franc.
  process.env.FEE_SCHEDULE = '{"collection":0,"disbursement":0}';
  resetEnvCache();
  resetPaymentProviderForTests();
  try {
    return await fn();
  } finally {
    if (before.funds === undefined) delete process.env.GROUP_FUNDS;
    else process.env.GROUP_FUNDS = before.funds;
    if (before.edge === undefined) delete process.env.PAYMENT_PROVIDER;
    else process.env.PAYMENT_PROVIDER = before.edge;
    if (before.fees === undefined) delete process.env.FEE_SCHEDULE;
    else process.env.FEE_SCHEDULE = before.fees;
    resetEnvCache();
    resetPaymentProviderForTests();
  }
}

/**
 * Runs `fn` with another Mobile Money edge (wallet money stays on). The simulator keeps nothing, so
 * a lost answer is asked again; a rule-8 test of a lost answer needs an edge that is not stateless.
 */
export async function withEdge<T>(edge: 'mock' | 'simulator', fn: () => Promise<T>): Promise<T> {
  const before = process.env.PAYMENT_PROVIDER;
  process.env.PAYMENT_PROVIDER = edge;
  resetEnvCache();
  resetPaymentProviderForTests();
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.PAYMENT_PROVIDER;
    else process.env.PAYMENT_PROVIDER = before;
    resetEnvCache();
    resetPaymentProviderForTests();
  }
}

/** Runs `fn` in wallet mode on the simulator, for a file that otherwise runs the old way. */
export async function inWalletMode<T>(fn: () => Promise<T>): Promise<T> {
  const before = { funds: process.env.GROUP_FUNDS, edge: process.env.PAYMENT_PROVIDER };
  process.env.GROUP_FUNDS = 'wallet';
  process.env.PAYMENT_PROVIDER = 'simulator';
  resetEnvCache();
  resetPaymentProviderForTests();
  try {
    return await fn();
  } finally {
    if (before.funds === undefined) delete process.env.GROUP_FUNDS;
    else process.env.GROUP_FUNDS = before.funds;
    if (before.edge === undefined) delete process.env.PAYMENT_PROVIDER;
    else process.env.PAYMENT_PROVIDER = before.edge;
    resetEnvCache();
    resetPaymentProviderForTests();
  }
}
