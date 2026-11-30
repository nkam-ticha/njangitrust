// The Express app factory (Express 5). Tests import this; src/server.ts adds the HTTP server,
// Socket.IO, Redis-backed rate limits and the job workers.
import express, { type Express } from 'express';
import { getEnv } from './config/env';
import { accessLog } from './http/access-log';
import { cookieParser } from './http/cookies';
import { cors } from './http/cors';
import { errorHandler, notFound } from './http/error-handler';
import { healthRoutes, registerHealthCheck } from './http/health';
import { floodLimits, rateLimit } from './http/rate-limit';
import { requestId } from './http/request-id';
import { v1Router } from './http/router';
import { securityHeaders } from './http/security-headers';
import { settleBeforeResponse } from './http/settle';
import { agentHealth } from './agent';
import { getPrisma } from './lib/prisma';
import { registerActionHandlers, registerJobs } from './modules/register';
import { campayWebhookRoutes } from './modules/providers';
import { operatorRefundRoutes } from './modules/payouts/operator-refunds.routes';
import { walletOperatorRoutes } from './modules/wallet';
import { getStorage, LocalStorage, LOCAL_STORAGE_ROUTE } from './storage';
import { localStorageRoutes } from './storage/local.routes';
import { attachSupabaseRealtimePublisher } from './realtime/emitter';
import { jobsHealth } from './jobs/health';
import { scheduleAt } from './jobs/queues';
import { useJobScheduler } from './jobs/dispatch';

/** JSON bodies are small: the largest request is a chat message or a proposal reason. */
const JSON_LIMIT = '64kb';

export function createApp(): Express {
  const env = getEnv();
  attachSupabaseRealtimePublisher(
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? { url: env.SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY }
      : null,
  );
  registerActionHandlers();
  registerJobs();
  useJobScheduler(scheduleAt);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.set('query parser', 'simple');

  app.use(requestId());
  app.use(settleBeforeResponse());
  app.use(accessLog());
  app.use(securityHeaders({ production: env.NODE_ENV === 'production' }));
  app.use(cors(env.WEB_ORIGINS));
  app.use(cookieParser());

  const storage = getStorage();
  registerHealthCheck(
    'database',
    async () => (await getPrisma().$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`).length === 1,
  );
  registerHealthCheck('storage', () => storage.check());
  // "up" or "not_configured": the app works without the agent, so it never degrades /health.
  registerHealthCheck('agent', agentHealth);
  // "down" in production when a job has waited over 10 minutes: the minute scheduler stopped.
  registerHealthCheck('jobs', () => jobsHealth(env.NODE_ENV === 'production'));
  app.use('/health', healthRoutes());
  app.use(rateLimit(floodLimits.global));

  if (storage instanceof LocalStorage) app.use(LOCAL_STORAGE_ROUTE, localStorageRoutes(storage));

  app.use(express.json({ limit: JSON_LIMIT, strict: true, type: 'application/json' }));
  // Spec 2.6.4: the payment provider's callback (signed; it only triggers a status check).
  app.use('/webhooks/payments/campay', campayWebhookRoutes());
  app.use('/ops', operatorRefundRoutes());
  app.use('/ops', walletOperatorRoutes());
  app.use('/v1', v1Router());

  app.use(notFound());
  app.use(errorHandler());
  return app;
}
