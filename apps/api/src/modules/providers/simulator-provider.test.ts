import { describe, expect, it } from 'vitest';
import { providerRefused } from './payment-provider';
import { SimulatorProvider } from './simulator-provider';

const input = (amount: number, phone = '+237677123456') => ({
  amount,
  phone,
  externalRef: '7b0c1c1e-0d4e-4b5c-9a53-5a6f6e8f0a11',
  description: 'test',
});

describe('the simulated Mobile Money edge (D44)', () => {
  const edge = new SimulatorProvider(() => Promise.resolve(12_345));

  it('confirms every collection at once, with no fee and the operator of the number', async () => {
    const started = await edge.requestPayment(input(5_000));
    expect(started.providerRef).toMatch(/^SIM-C-M-/);
    await expect(edge.getPaymentStatus(started.providerRef)).resolves.toMatchObject({
      status: 'SUCCESSFUL',
      operator: 'MTN',
      fee: 0,
    });
    const orange = await edge.requestPayment(input(5_000, '+237699123456'));
    await expect(edge.getPaymentStatus(orange.providerRef)).resolves.toMatchObject({
      operator: 'ORANGE',
    });
  });

  it('confirms every send at once, with no fee', async () => {
    const started = await edge.disburse(input(1_000_000));
    await expect(edge.getDisbursementStatus(started.providerRef)).resolves.toEqual({
      status: 'SUCCESSFUL',
      fee: 0,
    });
  });

  it('takes the bounds 1 and 1 000 000 and refuses anything else before starting', async () => {
    await expect(edge.requestPayment(input(1))).resolves.toBeDefined();
    await expect(edge.requestPayment(input(1_000_000))).resolves.toBeDefined();
    for (const amount of [0, -5, 1_000_001, 12.5, Number.NaN]) {
      const refusal = await edge.requestPayment(input(amount)).catch((e: unknown) => e);
      expect(providerRefused(refusal)).toBe(true);
      const send = await edge.disburse(input(amount)).catch((e: unknown) => e);
      expect(providerRefused(send)).toBe(true);
    }
  });

  it('refuses a reference it did not make, or one of the other kind', async () => {
    const started = await edge.requestPayment(input(5_000));
    await expect(edge.getPaymentStatus('MOCK-C-S-M-x-1-y')).rejects.toThrow();
    await expect(edge.getDisbursementStatus(started.providerRef)).rejects.toThrow();
  });

  it('reads its balance from the settled operations it is given', async () => {
    await expect(edge.getBalance()).resolves.toEqual({ total: 12_345 });
  });
});
