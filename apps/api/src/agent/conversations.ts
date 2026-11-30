// D46: several private conversations with the agent per group, like a chat assistant. "+" starts a
// fresh one (no history, no summary: a clean context; the session block still tells the agent who
// the member is and the group's live state). The older ones stay listed and can be reopened. Only
// the member's own conversations are ever read: every query is scoped to the authenticated user.
import type { AgentThreadDto } from '@njangi/shared/contracts/agent';
import { iso } from '../dto';
import { getPrisma } from '../lib/prisma';
import { authorizeGroup } from '../permissions';
import { redactForStorage } from './guards/redaction';
import { currentConversationRow } from './store/db-store';

/** The first words of the member's first message, as the conversation's title. */
const TITLE_MAX = 60;
function titleOf(text: string | undefined): string | null {
  if (!text) return null;
  // Stored lines are already redacted (turn.ts); redacted again here in case of an older row.
  const clean = redactForStorage(text).replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

/**
 * The member's private conversations in one group, newest activity first. A conversation with no
 * line left (D33 deletes old lines) is not listed, unless it is the current one (a fresh "+").
 */
export async function listOwnConversations(
  userId: string,
  groupId: string,
): Promise<AgentThreadDto[]> {
  await authorizeGroup(userId, groupId, 'group.read');
  const db = getPrisma();
  const [rows, current] = await Promise.all([
    db.agentConversation.findMany({
      where: { userId, groupId, channel: 'PRIVATE' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        messages: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    }),
    currentConversationRow({ userId, channel: 'PRIVATE', groupId }),
  ]);
  const ids = rows.map((row) => row.id);
  const firstLines = ids.length
    ? await db.agentMessage.findMany({
        where: { conversationId: { in: ids }, role: 'user' },
        orderBy: { createdAt: 'asc' },
        distinct: ['conversationId'],
        select: { conversationId: true, content: true },
      })
    : [];
  const titleById = new Map(firstLines.map((line) => [line.conversationId, line.content]));
  return rows
    .filter((row) => row.messages.length > 0 || row.id === current?.id)
    .map((row) => ({
      row,
      at: (row.messages[0]?.createdAt ?? row.createdAt).getTime(),
    }))
    .sort((a, b) => b.at - a.at)
    .map(({ row }): AgentThreadDto => ({
      id: row.id,
      groupId: row.groupId,
      title: titleOf(titleById.get(row.id)),
      createdAt: iso(row.createdAt),
      lastMessageAt: row.messages[0] ? iso(row.messages[0].createdAt) : null,
      current: row.id === current?.id,
    }));
}

/**
 * "+": a fresh private conversation in the group, which becomes the current one. When the current
 * conversation has no message yet it is returned as it is, so tapping "+" twice makes no empty pile.
 */
export async function startConversation(userId: string, groupId: string): Promise<AgentThreadDto> {
  await authorizeGroup(userId, groupId, 'group.read');
  const db = getPrisma();
  const current = await currentConversationRow({ userId, channel: 'PRIVATE', groupId });
  const row =
    current && current.messages.length === 0
      ? current
      : await db.agentConversation.create({ data: { userId, groupId, channel: 'PRIVATE' } });
  return {
    id: row.id,
    groupId: row.groupId,
    title: null,
    createdAt: iso(row.createdAt),
    lastMessageAt: null,
    current: true,
  };
}
