// The PostgreSQL conversation store. Private conversations per member AND group (D46: several,
// the one used last is current), and one group-channel conversation per member and group: what the
// agent remembers never crosses groups, nor conversations.
import { clock } from '../../lib/clock';
import type { Prisma } from '../../lib/prisma';
import { getPrisma } from '../../lib/prisma';
import {
  EVENT_TOOL,
  type Conversation,
  type ConversationStore,
  type NewMessage,
  type StoredMessage,
} from './types';

const DIALOGUE = {
  OR: [
    { role: { in: ['user', 'assistant'] as ('user' | 'assistant')[] } },
    { toolName: EVENT_TOOL },
  ],
};

type Row = Prisma.AgentMessageGetPayload<object>;

function toStored(row: Row): StoredMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    createdAt: row.createdAt,
    role: row.role,
    content: row.content,
    toolName: row.toolName,
    toolArgsRedacted: (row.toolArgsRedacted as Record<string, unknown> | null) ?? null,
    toolStatus: row.toolStatus,
  };
}

function toConversation(row: Prisma.AgentConversationGetPayload<object>): Conversation {
  return {
    id: row.id,
    userId: row.userId,
    groupId: row.groupId,
    channel: row.channel,
    rollingSummary: row.rollingSummary,
  };
}

/**
 * D46: a member may have several private conversations in one group (a "+" starts a fresh one; the
 * older ones stay in the history and can be reopened). The CURRENT one is the conversation used
 * last: the one whose newest line is the most recent, a fresh one with no line yet counting from its
 * creation. Exact match on the group, `null` included: a thread never serves another group.
 */
export async function currentConversationRow(
  input: { userId: string; channel: Conversation['channel']; groupId: string | null },
  db: Prisma.TransactionClient | ReturnType<typeof getPrisma> = getPrisma(),
) {
  const rows = await db.agentConversation.findMany({
    where: { userId: input.userId, channel: input.channel, groupId: input.groupId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { messages: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  let best: (typeof rows)[number] | null = null;
  let bestAt = -Infinity;
  for (const row of rows) {
    const at = (row.messages[0]?.createdAt ?? row.createdAt).getTime();
    if (at > bestAt) {
      best = row;
      bestAt = at;
    }
  }
  return best;
}

export const dbConversationStore: ConversationStore = {
  async open({ userId, channel, groupId }) {
    const db = getPrisma();
    const existing = await currentConversationRow({ userId, channel, groupId }, db);
    const row =
      existing ?? (await db.agentConversation.create({ data: { userId, channel, groupId } }));
    return toConversation(row);
  },

  async get(userId, conversationId) {
    const row = await getPrisma().agentConversation.findFirst({
      where: { id: conversationId, userId },
    });
    return row ? toConversation(row) : null;
  },

  async latestPrivate(userId) {
    const db = getPrisma();
    // The thread of the newest line; a thread with no line yet falls back to the newest thread.
    const lastLine = await db.agentMessage.findFirst({
      where: { conversation: { userId, channel: 'PRIVATE' } },
      orderBy: { createdAt: 'desc' },
      select: { conversation: true },
    });
    const row =
      lastLine?.conversation ??
      (await db.agentConversation.findFirst({
        where: { userId, channel: 'PRIVATE' },
        orderBy: { createdAt: 'desc' },
      }));
    return row ? toConversation(row) : null;
  },

  async setSummary(conversationId, summary) {
    await getPrisma().agentConversation.update({
      where: { id: conversationId },
      data: { rollingSummary: summary },
    });
  },

  async append(conversationId, messages: NewMessage[]) {
    const db = getPrisma();
    const stored: StoredMessage[] = [];
    // One at a time with strictly increasing millisecond timestamps: createdAt then orders the
    // lines (user -> tool -> assistant) deterministically even on a sub-millisecond insert.
    let lastMs = 0;
    for (const message of messages) {
      const now = clock.nowMs();
      lastMs = now > lastMs ? now : lastMs + 1;
      const row = await db.agentMessage.create({
        data: {
          conversationId,
          createdAt: new Date(lastMs),
          role: message.role,
          content: message.content,
          toolName: message.toolName ?? null,
          ...(message.toolArgsRedacted
            ? { toolArgsRedacted: message.toolArgsRedacted as Prisma.InputJsonValue }
            : {}),
          toolStatus: message.toolStatus ?? null,
        },
      });
      stored.push(toStored(row));
    }
    return stored;
  },

  async dialogue(conversationId, { limit, after }) {
    const db = getPrisma();
    const recent = await db.agentMessage.findMany({
      where: { conversationId, ...DIALOGUE },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    const lines = recent.reverse().map(toStored);
    const first = lines[0];
    const older = first
      ? await db.agentMessage.findMany({
          where: {
            conversationId,
            ...DIALOGUE,
            createdAt: { lt: first.createdAt, ...(after ? { gt: after } : {}) },
          },
          orderBy: { createdAt: 'asc' },
          take: 200,
        })
      : [];
    return { lines, older: older.map(toStored) };
  },

  async findPreparing(userId, pendingActionId) {
    const row = await getPrisma().agentMessage.findFirst({
      where: {
        role: 'tool',
        NOT: { toolName: EVENT_TOOL },
        content: { contains: pendingActionId },
        conversation: { userId },
      },
    });
    return row ? toStored(row) : null;
  },

  async hasEvent(conversationId, pendingActionId) {
    const count = await getPrisma().agentMessage.count({
      where: { conversationId, toolName: EVENT_TOOL, content: { contains: pendingActionId } },
    });
    return count > 0;
  },
};
