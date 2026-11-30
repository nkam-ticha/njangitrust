// handleUserMessage (spec 4.2): a member's message in the private conversation, end to end. The
// acting member and their active group come from the authenticated session and can(); the reply
// streams to their own room and is returned with the cards to confirm (drawn from the server's
// PendingAction, spec 4.5). Nothing is kept in memory between requests: the conversation, the
// per-member turn lease and the message count all live in PostgreSQL.
import type { AgentTurnDto } from '@njangi/shared/contracts/agent';
import { toPendingAction } from '../../dto';
import { getOwnPendingAction } from '../../modules/pending-actions';
import type { AuthActor } from '../../permissions';
import { agentConfig } from '../config';
import { agentError } from '../errors';
import { consumeAgentMessage } from '../guards/rate-limit';
import { withTurnLease } from '../guards/turn-lease';
import { isLlmError } from '../llm/errors';
import { toAgentMessage } from '../history';
import { emitAgent } from '../realtime';
import { runTurn, type TurnDeps, type TurnResult } from '../runtime/turn';
import { dbConversationStore } from '../store/db-store';
import type { Conversation } from '../store/types';
import type { AgentCtx } from '../types';
import { buildCtx } from './context';
import { productionDeps } from './deps';

/** Model failures become the agent's stable "unavailable" answer; refusals pass through. */
export async function guardedTurn(deps: TurnDeps, input: Parameters<typeof runTurn>[1]) {
  try {
    return await runTurn(deps, input);
  } catch (error) {
    if (isLlmError(error))
      throw agentError('AGENT_UNAVAILABLE', { details: { reason: error.code } });
    throw error;
  }
}

export async function toTurnDto(
  ctx: AgentCtx,
  conversation: Conversation,
  result: TurnResult,
): Promise<AgentTurnDto> {
  const actions = await Promise.all(
    result.pendingActionIds.map(async (id) =>
      toPendingAction(await getOwnPendingAction(ctx.userId, id)),
    ),
  );
  return {
    id: ctx.turnId,
    conversationId: conversation.id,
    reply: toAgentMessage(result.replyMessage, ctx.lang, actions)!,
    actions,
    cards: result.cards,
    toolCalls: result.runs.map((r) => ({ name: r.name, status: r.status })),
    activeGroupId: result.activeGroupId !== undefined ? result.activeGroupId : conversation.groupId,
    language: ctx.lang,
  };
}

/** Runs one private turn for a context already built, then announces it. */
export async function privateTurn(
  ctx: AgentCtx,
  conversation: Conversation,
  text: string | null,
  options: { fromGroup?: boolean } = {},
): Promise<AgentTurnDto> {
  const deps = productionDeps(ctx);
  // A conversation belongs to its group for good: switch_group only reports another group in the
  // reply (`activeGroupId`); the app moves to that group's own thread.
  const result = await guardedTurn(deps, { ctx, conversation, text, ...options });
  const dto = await toTurnDto(ctx, conversation, result);
  emitAgent(ctx.userId, 'agent.done', dto);
  return dto;
}

/**
 * POST /v1/agent/messages. `groupId`: a group id talks in that group's own conversation (only if
 * the member can read it), null in the thread with no group, undefined in the thread the member
 * used last. Each group has its own history, summary and context.
 */
export async function handleUserMessage(
  actor: AuthActor,
  input: { text: string; groupId?: string | null; conversationId?: string },
): Promise<AgentTurnDto> {
  if (!agentConfig().configured) throw agentError('AGENT_NOT_CONFIGURED');
  await consumeAgentMessage(actor.userId);
  return withTurnLease(actor.userId, async () => {
    // D46: a conversation named by the app must be one of the member's own private ones, in the
    // group the message is for; anything else is not found (nothing about another thread leaks).
    const chosen = input.conversationId
      ? await dbConversationStore.get(actor.userId, input.conversationId)
      : null;
    if (
      input.conversationId &&
      (!chosen ||
        chosen.channel !== 'PRIVATE' ||
        (input.groupId !== undefined && chosen.groupId !== input.groupId))
    )
      throw agentError('AGENT_TURN_NOT_FOUND');
    const groupId = chosen
      ? chosen.groupId
      : input.groupId === undefined
        ? ((await dbConversationStore.latestPrivate(actor.userId))?.groupId ?? null)
        : input.groupId;
    // `buildCtx` checks that the member may read the group before a thread is created for it, so a
    // refused group id never gets a conversation.
    const ctx = await buildCtx(actor, { groupId, channel: 'PRIVATE', text: input.text });
    const conversation =
      chosen ??
      (await dbConversationStore.open({
        userId: actor.userId,
        channel: 'PRIVATE',
        groupId,
      }));
    return privateTurn(ctx, conversation, input.text);
  });
}
