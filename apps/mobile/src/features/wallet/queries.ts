// The member's wallet (D44): the balance and what can be done with it, and its history. Every read
// is validated with the shared contract; nothing here calculates money, the figures are the server's.
// The reads poll every 5 seconds while their screen is in front (like the money reads) and refetch
// at once whenever a confirmation card reaches a final state, because a top-up, a cash-out, a
// payment or a withdrawal all move the wallet.
import { useEffect } from 'react';
import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import type { PendingActionDto } from '@njangi/shared/contracts/pending-actions';
import { walletEntriesResponseSchema, walletResponseSchema } from '@njangi/shared/contracts/wallet';
import { api } from '@/api/client';
import { withSocket } from '@/api/socket';
import { isFinalStatus, pendingActionKey } from '../pendingActions/actionState';

const LIVE_MS = 5_000;
/** The history is read 30 rows at a time (the contract allows 50). */
const PAGE_SIZE = 30;

export const walletKeys = {
  all: ['wallet'] as const,
  summary: ['wallet', 'summary'] as const,
  entries: ['wallet', 'entries'] as const,
};

/** Refetches the balance and the history now. */
export function useRefreshWallet() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: walletKeys.all });
  };
}

/** The wallet: balance, pending operations, limits, why cash-out is closed, own masked number. */
export function useWallet() {
  const qc = useQueryClient();
  const focused = useIsFocused();

  // A card reaching a final state (top-up, cash-out, payment, withdrawal…) changed the wallet.
  useEffect(
    () =>
      withSocket((socket) => {
        const onUpdate = (payload: { status: PendingActionDto['status'] }) => {
          if (isFinalStatus(payload.status))
            void qc.invalidateQueries({ queryKey: walletKeys.all });
        };
        socket.on('pendingAction.updated', onUpdate);
        return () => {
          socket.off('pendingAction.updated', onUpdate);
        };
      }),
    [qc],
  );

  return useQuery({
    queryKey: walletKeys.summary,
    refetchInterval: focused ? LIVE_MS : false,
    refetchOnWindowFocus: 'always',
    queryFn: async () => (await api.get('/v1/me/wallet', { schema: walletResponseSchema })).wallet,
  });
}

/** The history, newest first, one page at a time (`nextBefore` is the next page's cursor). */
export function useWalletEntries() {
  const focused = useIsFocused();
  return useInfiniteQuery({
    queryKey: walletKeys.entries,
    refetchInterval: focused ? LIVE_MS : false,
    refetchOnWindowFocus: 'always',
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (pageParam) params.set('before', String(pageParam));
      return api.get(`/v1/me/wallet/entries?${params.toString()}`, {
        schema: walletEntriesResponseSchema,
      });
    },
    getNextPageParam: (last) => last.nextBefore,
  });
}

/**
 * The live state of a card another component is showing (its ActionCard keeps it current): lets a
 * sheet react when the card turns DONE without a second subscription. Null before there is a card.
 */
export function useCardStatus(actionId: string | null): PendingActionDto['status'] | null {
  const { data } = useQuery<PendingActionDto>({
    queryKey: pendingActionKey(actionId ?? 'none'),
    queryFn: skipToken,
  });
  return actionId ? (data?.status ?? null) : null;
}
