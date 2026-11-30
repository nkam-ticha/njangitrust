// The agent's REST routes (spec 2.7 Agent). Validate -> call the agent service -> map. There is no
// route here (or anywhere in the agent) that confirms a PendingAction: only the app's own call to
// POST /v1/pending-actions/:id/confirm does (spec 4.5).
//   GET  /v1/agent/status                  configured or not (bilingual), capabilities
//   POST /v1/agent/messages                a member's message; the reply (also streamed)
//   GET  /v1/agent/conversation            the member's own private conversation of a group (?groupId=)
//   GET  /v1/agent/conversations/:id       the same, by id (someone else's: not found)
//   GET  /v1/agent/conversations?groupId=  D46: the member's own conversations in a group
//   POST /v1/agent/conversations           D46: "+", a fresh conversation in a group
//   GET  /v1/agent/history                 "Historique de l'assistant", the member's own only
import { Router } from 'express';
import { z } from 'zod';
import { uuidSchema } from '@njangi/shared/contracts/common';
import {
  agentListQuerySchema,
  agentMessageRequestSchema,
  agentNewThreadRequestSchema,
  agentThreadListQuerySchema,
} from '@njangi/shared/contracts/agent';
import { actorOf, requireAuth } from '../http/auth';
import { handle } from '../http/validate';
import { listOwnConversations, startConversation } from './conversations';
import { agentError } from './errors';
import { getOwnConversation, listAgentHistory } from './history';
import { handleUserMessage } from './service/turns';
import { agentStatus } from './status';

export function agentRoutes(): Router {
  const router = Router();
  router.use(requireAuth());

  router.get(
    '/status',
    handle({}, (_input, _req, res) => {
      res.json(agentStatus());
    }),
  );

  router.post(
    '/messages',
    handle({ body: agentMessageRequestSchema }, async ({ body }, req, res) => {
      const turn = await handleUserMessage(actorOf(req), {
        text: body.text,
        ...(body.groupId !== undefined ? { groupId: body.groupId } : {}),
        ...(body.conversationId !== undefined ? { conversationId: body.conversationId } : {}),
      });
      res.json({ turn });
    }),
  );

  // D46: the member's own conversations in a group, and "+" for a fresh one.
  router.get(
    '/conversations',
    handle({ query: agentThreadListQuerySchema }, async ({ query }, req, res) => {
      res.json({ conversations: await listOwnConversations(actorOf(req).userId, query.groupId) });
    }),
  );

  router.post(
    '/conversations',
    handle({ body: agentNewThreadRequestSchema }, async ({ body }, req, res) => {
      res
        .status(201)
        .json({ conversation: await startConversation(actorOf(req).userId, body.groupId) });
    }),
  );

  router.get(
    '/conversation',
    handle({ query: agentListQuerySchema }, async ({ query }, req, res) => {
      const actor = actorOf(req);
      res.json(await getOwnConversation(actor.userId, actor.lang, query));
    }),
  );

  router.get(
    '/conversations/:id',
    handle(
      { params: z.strictObject({ id: uuidSchema }), query: agentListQuerySchema },
      async ({ params, query }, req, res) => {
        const actor = actorOf(req);
        const own = await getOwnConversation(actor.userId, actor.lang, query, {
          conversationId: params.id,
        });
        if (!own.conversation) throw agentError('AGENT_TURN_NOT_FOUND');
        res.json(own);
      },
    ),
  );

  router.get(
    '/history',
    handle({ query: agentListQuerySchema }, async ({ query }, req, res) => {
      res.json(await listAgentHistory(actorOf(req).userId, query));
    }),
  );

  return router;
}
