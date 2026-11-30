// The financial record of the member (D34 extension):
//   GET /v1/me/money-report?lang=   signed-in member: a link to their PDF, 5 an hour, never cached
//   GET /v1/me/money-report/file?t= the PDF itself; the signed token is the only credential, because a
//                                   phone opens the link in its browser (Linking.openURL) with no bearer
import { Router } from 'express';
import { z } from 'zod';
import { moneyReportQuerySchema } from '@njangi/shared/contracts/money-report';
import { actorOf, requireAuth } from '../../http/auth';
import { consumeOrThrow, lazyLimiter } from '../../http/rate-limit';
import { handle } from '../../http/validate';
import { commonError } from '../../lib/errors';
import {
  issueMoneyReportLink,
  memberOfMoneyReportToken,
  renderMoneyReport,
} from './account.money-report.service';

/** As the data export: the record reads a lot of rows, five a member and hour is plenty. */
const linkLimiter = lazyLimiter({ name: 'money-report-user', points: 5, durationSeconds: 3600 });
/** A browser may fetch a PDF more than once while it opens; the token lives five minutes anyway. */
const fileLimiter = lazyLimiter({ name: 'money-report-file', points: 20, durationSeconds: 300 });

/** A token that is missing, expired, altered or someone else's all read the same: not found. */
const fileQuery = z.object({ t: z.string().max(400).optional() });

export function moneyReportRoutes(): Router {
  const router = Router();

  router.get(
    '/',
    requireAuth(),
    handle({ query: moneyReportQuerySchema }, async ({ query }, req, res) => {
      const { userId } = actorOf(req);
      await consumeOrThrow(linkLimiter, userId, res);
      res.setHeader('Cache-Control', 'no-store');
      res.json(await issueMoneyReportLink(userId, query.lang));
    }),
  );

  router.get(
    '/file',
    handle({ query: fileQuery }, async ({ query }, _req, res) => {
      const claims = query.t ? memberOfMoneyReportToken(query.t) : null;
      if (!claims) throw commonError('NOT_FOUND');
      await consumeOrThrow(fileLimiter, claims.userId, res);
      const { pdf, filename } = await renderMoneyReport(claims.userId, claims.lang);
      res.status(200);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.setHeader('Content-Length', String(pdf.length));
      res.setHeader('Cache-Control', 'no-store');
      // The API's default policy (default-src 'none') stops some browsers' built-in PDF viewers; this
      // answer is a document that runs nothing, so it only keeps the no-framing rule.
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'");
      res.end(pdf);
    }),
  );

  return router;
}
