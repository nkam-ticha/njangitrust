// Query keys of the agent, and which realtime events belong to which thread. Pure, so it is tested:
// each group has its own private conversations (D46: several, one "current"), and nothing from a
// thread of group A may land in the cache or on the screen of group B.

/** All threads (prefix): every invalidation of "the conversation" uses this and reaches each group. */
export const conversationPrefix = ['agent', 'conversation'] as const;

/** Every thread of one group (prefix): the current one and any reopened past one. */
export const groupThreadsKey = (groupId: string | null) =>
  ['agent', 'conversation', groupId ?? 'none'] as const;

/** One thread of a group: a past conversation by id, or the group's current one. */
export const conversationKey = (groupId: string | null, conversationId?: string | null) =>
  ['agent', 'conversation', groupId ?? 'none', conversationId ?? 'current'] as const;

/** The list of a group's conversations (D46). */
export const threadListKey = (groupId: string | null) =>
  ['agent', 'threads', groupId ?? 'none'] as const;

/**
 * Whether an `agent.done` belongs to the thread the screen shows. `known` is the id of the thread
 * the screen has loaded; with none loaded yet the event is taken (the screen then reads its own
 * thread from the server, which answers for its group only).
 */
export function belongsToThread(known: string | null | undefined, eventConversationId: string) {
  return !known || known === eventConversationId;
}
