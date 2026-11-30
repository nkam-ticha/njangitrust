import { describe, expect, it } from 'vitest';
import type { Wallet, WalletEntry } from '@njangi/shared/contracts/wallet';
import {
  TOP_UP_QUICK_AMOUNTS,
  cashOutBlockKey,
  cashOutBounds,
  checkAmount,
  clampTopUp,
  entryView,
  flattenEntries,
  readShortfall,
  topUpBounds,
} from './walletAmounts';

const limits = { perTransactionMax: 1_000_000, topUpMin: 25, cashOutMin: 100 };

const wallet = (patch: Partial<Wallet> = {}): Wallet => ({
  balance: 40_000,
  pendingTopUps: 0,
  pendingCashOuts: 0,
  limits,
  cashOutMax: 40_000,
  cashOutBlock: null,
  paymentNumber: { masked: '6•• •• •7 89', operator: 'MTN' },
  ...patch,
});

const entry = (patch: Partial<WalletEntry> = {}): WalletEntry => ({
  id: '11111111-1111-4111-8111-111111111111',
  seq: 3,
  type: 'TOPUP',
  amount: 10_000,
  balanceAfter: 50_000,
  occurredAt: '2026-11-28T13:32:00.000Z',
  description: { fr: 'Recharge Mobile Money', en: 'Mobile Money top-up' },
  group: null,
  ...patch,
});

describe('top-up and cash-out limits', () => {
  it('uses the server limits, and the contract limits before the wallet is read', () => {
    expect(topUpBounds(limits)).toEqual({ min: 25, max: 1_000_000 });
    expect(topUpBounds(undefined)).toEqual({ min: 25, max: 1_000_000 });
    expect(topUpBounds({ ...limits, topUpMin: 100 })).toEqual({ min: 100, max: 1_000_000 });
  });

  it('caps a cash-out at what the server says is possible', () => {
    expect(cashOutBounds(wallet())).toEqual({ min: 100, max: 40_000 });
    expect(cashOutBounds(wallet({ cashOutMax: 0 }))).toEqual({ min: 100, max: 0 });
    expect(cashOutBounds(undefined)).toEqual({ min: 100, max: 0 });
  });

  it('checks an amount against the bounds, to the franc', () => {
    const b = { min: 25, max: 1_000_000 };
    expect(checkAmount(null, b)).toBe('EMPTY');
    expect(checkAmount(24, b)).toBe('TOO_SMALL');
    expect(checkAmount(25, b)).toBe('OK');
    expect(checkAmount(1_000_000, b)).toBe('OK');
    expect(checkAmount(1_000_001, b)).toBe('TOO_LARGE');
    expect(checkAmount(10.5, b)).toBe('TOO_SMALL');
  });

  it('offers four quick amounts inside the limits', () => {
    expect(TOP_UP_QUICK_AMOUNTS).toEqual([5_000, 10_000, 25_000, 50_000]);
    for (const amount of TOP_UP_QUICK_AMOUNTS) {
      expect(checkAmount(amount, topUpBounds(limits))).toBe('OK');
    }
  });
});

describe('a short wallet becomes a top-up', () => {
  const b = { min: 25, max: 1_000_000 };

  it('tops up exactly the shortfall', () => {
    expect(clampTopUp(11_000, b)).toBe(11_000);
  });

  it('raises a tiny shortfall to the smallest top-up and caps a huge one', () => {
    expect(clampTopUp(10, b)).toBe(25);
    expect(clampTopUp(2_500_000, b)).toBe(1_000_000);
  });

  it('reads the shortfall from a WALLET_INSUFFICIENT error only', () => {
    const refusal = { code: 'WALLET_INSUFFICIENT', details: { balance: 4_000, shortfall: 7_000 } };
    expect(readShortfall(refusal)).toEqual({ balance: 4_000, shortfall: 7_000 });
    expect(readShortfall({ code: 'WALLET_LIMIT_EXCEEDED', details: refusal.details })).toBeNull();
    expect(readShortfall({ code: 'WALLET_INSUFFICIENT', details: { balance: 1 } })).toBeNull();
    expect(readShortfall(null)).toBeNull();
    expect(readShortfall(new Error('x'))).toBeNull();
  });
});

describe('why a cash-out is closed', () => {
  it('names the server reason', () => {
    const until = '2026-12-01T10:00:00.000Z';
    expect(cashOutBlockKey(wallet({ cashOutBlock: { code: 'HOLD_ACTIVE', until } }))).toBe(
      'holdActive',
    );
    expect(cashOutBlockKey(wallet({ cashOutBlock: { code: 'CHECK_ALERT', until: null } }))).toBe(
      'checkAlert',
    );
    expect(
      cashOutBlockKey(wallet({ cashOutBlock: { code: 'CASH_OUT_IN_PROGRESS', until: null } })),
    ).toBe('inProgress');
    expect(
      cashOutBlockKey(wallet({ cashOutBlock: { code: 'BALANCE_TOO_LOW', until: null } })),
    ).toBe('balanceTooLow');
    expect(
      cashOutBlockKey(
        wallet({
          cashOutMax: 0,
          paymentNumber: null,
          cashOutBlock: { code: 'NO_PAYMENT_NUMBER', until: null },
        }),
      ),
    ).toBe('noNumber');
  });

  it('is open with money and no block, closed when less than the minimum is available', () => {
    expect(cashOutBlockKey(wallet())).toBeNull();
    expect(cashOutBlockKey(wallet({ balance: 50, cashOutMax: 50 }))).toBe('balanceTooLow');
  });
});

describe('history rows', () => {
  const now = new Date('2026-11-28T15:00:00.000Z');

  it('shows the description in the member language and the date in Douala time', () => {
    const fr = entryView(entry(), 'fr', now);
    expect(fr.description).toBe('Recharge Mobile Money');
    // 13:32 UTC is 14:32 in Douala (UTC+1).
    expect(fr.when).toBe('28 nov., 14:32');
    expect(entryView(entry(), 'en', now).description).toBe('Mobile Money top-up');
  });

  it('adds the year for an older entry and the group when there is one', () => {
    const old = entryView(
      entry({
        occurredAt: '2025-06-10T09:05:00.000Z',
        group: { id: '22222222-2222-4222-8222-222222222222', name: 'Les Amis' },
      }),
      'fr',
      now,
    );
    // 09:05 UTC is 10:05 in Douala.
    expect(old.when).toBe('10 juin 2025, 10:05');
    expect(old.groupName).toBe('Les Amis');
  });

  it('marks money in by its sign', () => {
    expect(entryView(entry({ amount: 5_000 }), 'fr', now).incoming).toBe(true);
    expect(entryView(entry({ amount: -5_000, type: 'GROUP_PAYMENT' }), 'fr', now).incoming).toBe(
      false,
    );
  });

  it('joins pages without showing a row twice', () => {
    const a = entry({ id: 'a', seq: 5 });
    const b = entry({ id: 'b', seq: 4 });
    const c = entry({ id: 'c', seq: 3 });
    expect(flattenEntries([{ entries: [a, b] }, { entries: [b, c] }]).map((e) => e.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(flattenEntries([])).toEqual([]);
  });
});
