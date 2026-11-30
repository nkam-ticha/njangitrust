// Trusted operator callback of the wallet (M2): returns the money of a cash-out whose answer was
// lost at a real operator, after the operator confirmed nothing was sent. Its own secret
// (WALLET_OPS_SECRET, P1): the route does not exist while it is unset. The route only validates,
// authorises and calls the service.
import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { uuidSchema } from '@njangi/shared/contracts/common';
import { getEnv } from '../../config/env';
import { handle } from '../../http/validate';
import { commonError } from '../../lib/errors';
import { returnStuckCashOut } from './wallet.cashouts';

function authorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || !header?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7), 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function walletOperatorRoutes(): Router {
  const router = Router();
  router.post(
    '/wallet/cash-outs/:cashOutId/return',
    handle({ params: z.strictObject({ cashOutId: uuidSchema }) }, async ({ params }, req, res) => {
      const secret = getEnv().WALLET_OPS_SECRET;
      if (!secret) throw commonError('ROUTE_NOT_FOUND');
      if (!authorized(req.get('authorization'), secret)) throw commonError('UNAUTHENTICATED');
      const returned = await returnStuckCashOut(params.cashOutId);
      res.status(returned ? 201 : 200).json({ returned });
    }),
  );
  return router;
}
