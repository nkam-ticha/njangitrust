// The wallet's public service (D44): routes and agent tools prepare the cards through these (rule 4).
// Nothing here moves money: the member confirms the card, and only then do the handlers act.
import type { AuthActor } from '../../permissions';

/** Who asks: the member's id and language are all a card needs. */
type Asker = Pick<AuthActor, 'userId' | 'lang'>;
import { createPendingAction, type ActionOrigin } from '../pending-actions';

/** Prepares the top-up card. Refuses an amount outside 25 to 1 000 000 and a missing number. */
export function requestTopUp(actor: Asker, amount: number, origin: ActionOrigin = 'UI') {
  return createPendingAction({
    userId: actor.userId,
    groupId: null,
    lang: actor.lang,
    origin,
    type: 'WALLET_TOP_UP',
    args: { amount },
  });
}

/** Prepares the cash-out card to the member's own number; `ALL` cashes out what can be. */
export function requestCashOut(actor: Asker, amount: number | 'ALL', origin: ActionOrigin = 'UI') {
  return createPendingAction({
    userId: actor.userId,
    groupId: null,
    lang: actor.lang,
    origin,
    type: 'WALLET_CASH_OUT',
    args: { amount },
  });
}
