// Which confirmation cards belong to the wallet (D44). The server names the action type; the agent's
// tool names and the contract's card names are both accepted so the card reads right either way.
export type WalletCardKind = 'topUp' | 'cashOut';

export function walletCardKind(type: string): WalletCardKind | null {
  switch (type.toLowerCase()) {
    case 'wallet_top_up':
    case 'top_up_wallet':
      return 'topUp';
    case 'wallet_cash_out':
    case 'cash_out_wallet':
      return 'cashOut';
    default:
      return null;
  }
}
