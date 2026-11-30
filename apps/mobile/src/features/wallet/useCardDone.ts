// Runs `onDone` once when a confirmation card turns DONE, and refreshes the wallet at that moment
// (a top-up, a cash-out, a payment or a withdrawal has just moved it). The card itself is kept
// current by its ActionCard; this only watches it.
import { useEffect, useRef } from 'react';
import { useCardStatus, useRefreshWallet } from './queries';

export function useCardDone(actionId: string | null, onDone?: () => void): void {
  const status = useCardStatus(actionId);
  const refresh = useRefreshWallet();
  const handled = useRef<string | null>(null);
  const callback = useRef(onDone);
  useEffect(() => {
    callback.current = onDone;
  });
  useEffect(() => {
    if (!actionId || status !== 'DONE' || handled.current === actionId) return;
    handled.current = actionId;
    refresh();
    callback.current?.();
    // `refresh` only wraps the query client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionId, status]);
}
