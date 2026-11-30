// The member's own wallet (D44). Routes validate input, call the service and map the answer (rule 4).
//   GET  /v1/me/wallet                          balance, limits, cash-out availability, own number
//   GET  /v1/me/wallet/entries?before=&limit=   history, newest first
//   POST /v1/me/wallet/top-ups     { amount }          card: top up (WALLET_TOP_UP)
//   POST /v1/me/wallet/cash-outs   { amount | 'ALL' }  card: cash out to my own number
// Mounted before the other /me routers. Everything here is the caller's own data.
import { Router } from 'express';
import {
  cashOutRequestSchema,
  topUpRequestSchema,
  walletEntriesQuerySchema,
} from '@njangi/shared/contracts/wallet';
import { toPendingAction } from '../../dto';
import { actorOf, requireAuth } from '../../http/auth';
import { handle } from '../../http/validate';
import { readWallet, readWalletEntries } from './wallet.read';
import { requestCashOut, requestTopUp } from './wallet.service';

export function walletRoutes(): Router {
  const router = Router();
  router.use(requireAuth());

  router.get(
    '/',
    handle({}, async (_input, req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ wallet: await readWallet(actorOf(req).userId) });
    }),
  );

  router.get(
    '/entries',
    handle({ query: walletEntriesQuerySchema }, async ({ query }, req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await readWalletEntries(actorOf(req).userId, query));
    }),
  );

  router.post(
    '/top-ups',
    handle({ body: topUpRequestSchema }, async ({ body }, req, res) => {
      res
        .status(201)
        .json({ action: toPendingAction(await requestTopUp(actorOf(req), body.amount)) });
    }),
  );

  router.post(
    '/cash-outs',
    handle({ body: cashOutRequestSchema }, async ({ body }, req, res) => {
      res
        .status(201)
        .json({ action: toPendingAction(await requestCashOut(actorOf(req), body.amount)) });
    }),
  );

  return router;
}
