import { describe, expect, it } from 'vitest';
import { walletCardKind } from './walletCardKind';

describe('wallet card kinds', () => {
  it('recognises the contract names and the agent tool names', () => {
    expect(walletCardKind('WALLET_TOP_UP')).toBe('topUp');
    expect(walletCardKind('top_up_wallet')).toBe('topUp');
    expect(walletCardKind('WALLET_CASH_OUT')).toBe('cashOut');
    expect(walletCardKind('cash_out_wallet')).toBe('cashOut');
  });

  it('leaves every other card alone', () => {
    expect(walletCardKind('pay')).toBeNull();
    expect(walletCardKind('withdraw')).toBeNull();
  });
});
