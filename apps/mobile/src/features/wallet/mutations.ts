// Wallet requests (D44). Each one returns a confirmation card; nothing moves until the member
// confirms it (ActionCard). Writes are never retried automatically (queryClient).
import { useMutation } from '@tanstack/react-query';
import { pendingActionCreatedSchema } from '@njangi/shared/contracts/pending-actions';
import {
  cashOutRequestSchema,
  topUpRequestSchema,
  type CashOutRequest,
  type TopUpRequest,
} from '@njangi/shared/contracts/wallet';
import { api } from '@/api/client';

/** Adds money from Mobile Money (whole FCFA): a top-up card. */
export function useRequestTopUp() {
  return useMutation({
    mutationFn: async (amount: TopUpRequest['amount']) =>
      (
        await api.post('/v1/me/wallet/top-ups', topUpRequestSchema.parse({ amount }), {
          schema: pendingActionCreatedSchema,
        })
      ).action,
  });
}

/** Sends money to the member's own Mobile Money number, an amount or everything ("ALL"): a card. */
export function useRequestCashOut() {
  return useMutation({
    mutationFn: async (amount: CashOutRequest['amount']) =>
      (
        await api.post('/v1/me/wallet/cash-outs', cashOutRequestSchema.parse({ amount }), {
          schema: pendingActionCreatedSchema,
        })
      ).action,
  });
}
