import { describe, expect, it } from 'vitest';
import {
  loanStateAfterInstallmentPaid,
  repaymentOptions,
  selectInstallmentsForRepayment,
} from './repayment';

describe('repayment, early or due (R7.6, R7.7)', () => {
  const unpaid = [
    { id: 'i2', amount: 16_750, dueAt: new Date('2026-12-25T17:00:00.000Z') },
    { id: 'i1', amount: 16_750, dueAt: new Date('2026-11-27T17:00:00.000Z') },
  ];

  it('offers the next installment, then the next ones together; interest never changes', () => {
    expect(repaymentOptions(unpaid)).toEqual([
      { installmentIds: ['i1'], amount: 16_750 },
      { installmentIds: ['i1', 'i2'], amount: 33_500 },
    ]);
  });

  it('repays by whole installments, oldest first, by default the next one', () => {
    expect(selectInstallmentsForRepayment(unpaid, 'NEXT')).toEqual({
      ok: true,
      installmentIds: ['i1'],
      amount: 16_750,
    });
    expect(selectInstallmentsForRepayment(unpaid, 'ALL')).toEqual({
      ok: true,
      installmentIds: ['i1', 'i2'],
      amount: 33_500,
    });
    expect(selectInstallmentsForRepayment(unpaid, 33_500)).toMatchObject({
      ok: true,
      amount: 33_500,
    });
    expect(selectInstallmentsForRepayment(unpaid, 20_000)).toEqual({
      ok: false,
      code: 'AMOUNT_NOT_WHOLE_INSTALLMENTS',
      options: [16_750, 33_500],
    });
    expect(selectInstallmentsForRepayment([], 'NEXT')).toEqual({
      ok: false,
      code: 'NOTHING_TO_REPAY',
    });
  });
});

describe('loanStateAfterInstallmentPaid: what a loan is once an installment is paid', () => {
  const now = new Date(Date.UTC(2026, 11, 1, 12));
  const day = 86_400_000;
  const due = (offsetDays: number) => ({ dueAt: new Date(now.getTime() + offsetDays * day) });

  it('is repaid when nothing is left to pay', () => {
    expect(loanStateAfterInstallmentPaid({ unpaid: [], now })).toBe('REPAID');
  });

  it('is running (not late) when every installment left is due later', () => {
    expect(loanStateAfterInstallmentPaid({ unpaid: [due(10), due(40)], now })).toBe('RUNNING');
  });

  it('stays late while an installment left is already past its date', () => {
    expect(loanStateAfterInstallmentPaid({ unpaid: [due(-1), due(30)], now })).toBe('LATE');
  });

  it('counts an installment due exactly now as late', () => {
    expect(loanStateAfterInstallmentPaid({ unpaid: [due(0)], now })).toBe('LATE');
  });
});
