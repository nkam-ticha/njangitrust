// D46: several private conversations with the agent per group. "+" starts a fresh one (a clean
// context: the model gets none of the older lines); the older ones stay listed with their first
// words and reopen exactly where they were. Only the member's own conversations are ever reachable.
import { describe, expect, it } from 'vitest';
import { getPrisma } from '../../lib/prisma';
import { api } from '../../../test/helpers/client';
import { addMember, confirm, createGroup, signUp } from '../../../test/helpers/factories';
import { startedGroup } from '../../../test/helpers/governance';
import { registerAgentAdapters } from '../adapters';
import type { ScriptFn } from '../llm/scripted';
import { agentApi, scriptedAgent } from './helpers';

const answer: ScriptFn = () => ({ text: 'Bien noté.' });

interface Thread {
  id: string;
  groupId: string;
  title: string | null;
  lastMessageAt: string | null;
  current: boolean;
}

async function threads(api: ReturnType<typeof agentApi>, groupId: string): Promise<Thread[]> {
  const res = await api.get(`/v1/agent/conversations?groupId=${groupId}`);
  expect(res.status).toBe(200);
  return res.body.conversations as Thread[];
}

describe('a member who is no longer in the group (D46, privacy review)', () => {
  it('cannot read their old conversations of it any more', async () => {
    const world = await startedGroup(1);
    const member = world.members[0]!;
    scriptedAgent(answer);
    const sent = await agentApi(member).post('/v1/agent/messages', {
      text: 'Avant le départ',
      groupId: world.groupId,
    });
    const id = sent.body.turn.conversationId as string;
    await getPrisma().membership.update({
      where: { id: member.membershipId },
      data: { status: 'REMOVED' },
    });
    expect(
      (await agentApi(member).get(`/v1/agent/conversations/${id}`)).status,
    ).toBeGreaterThanOrEqual(403);
    expect(
      (await agentApi(member).get(`/v1/agent/conversation?groupId=${world.groupId}`)).status,
    ).toBeGreaterThanOrEqual(403);
    expect(
      (await agentApi(member).get(`/v1/agent/conversations?groupId=${world.groupId}`)).status,
    ).toBeGreaterThanOrEqual(403);
  });
});

describe('several conversations per group (D46)', () => {
  it('starts a fresh conversation whose context holds none of the older one', async () => {
    const world = await startedGroup(1);
    const member = world.members[0]!;
    const api = agentApi(member);
    const llm = scriptedAgent(answer);

    const first = await api.post('/v1/agent/messages', {
      text: 'Premier sujet alpha',
      groupId: world.groupId,
    });
    expect(first.status).toBe(200);
    const oldId = first.body.turn.conversationId as string;

    const created = await api.post('/v1/agent/conversations', { groupId: world.groupId });
    expect(created.status).toBe(201);
    const newId = created.body.conversation.id as string;
    expect(newId).not.toBe(oldId);
    expect(created.body.conversation).toMatchObject({ current: true, title: null });

    // The fresh conversation is the one the app opens now, and it is empty.
    const shown = await api.get(`/v1/agent/conversation?groupId=${world.groupId}`);
    expect(shown.body.conversation.id).toBe(newId);
    expect(shown.body.messages).toEqual([]);

    const calls = llm.bodyTexts().length;
    const second = await api.post('/v1/agent/messages', {
      text: 'Second sujet beta',
      groupId: world.groupId,
      conversationId: newId,
    });
    expect(second.status).toBe(200);
    expect(second.body.turn.conversationId).toBe(newId);
    const sent = llm.bodyTexts().slice(calls).join('\n');
    expect(sent).toContain('Second sujet beta');
    expect(sent).not.toContain('Premier sujet alpha');

    const list = await threads(api, world.groupId);
    expect(list.map((t) => t.id)).toEqual([newId, oldId]);
    expect(list.map((t) => t.title)).toEqual(['Second sujet beta', 'Premier sujet alpha']);
    expect(list.map((t) => t.current)).toEqual([true, false]);
  });

  it('reopens an older conversation with its own history, and it becomes the current one', async () => {
    const world = await startedGroup(1);
    const member = world.members[0]!;
    const api = agentApi(member);
    const llm = scriptedAgent(answer);
    const old = await api.post('/v1/agent/messages', {
      text: 'Sujet ancien gamma',
      groupId: world.groupId,
    });
    const oldId = old.body.turn.conversationId as string;
    const fresh = await api.post('/v1/agent/conversations', { groupId: world.groupId });
    await api.post('/v1/agent/messages', {
      text: 'Sujet neuf delta',
      groupId: world.groupId,
      conversationId: fresh.body.conversation.id,
    });

    const byId = await api.get(`/v1/agent/conversations/${oldId}`);
    expect(byId.status).toBe(200);
    expect((byId.body.messages as { text: string }[]).map((m) => m.text)).toContain(
      'Sujet ancien gamma',
    );

    const calls = llm.bodyTexts().length;
    const again = await api.post('/v1/agent/messages', {
      text: 'Suite epsilon',
      groupId: world.groupId,
      conversationId: oldId,
    });
    expect(again.status).toBe(200);
    expect(again.body.turn.conversationId).toBe(oldId);
    const sent = llm.bodyTexts().slice(calls).join('\n');
    expect(sent).toContain('Sujet ancien gamma');
    expect(sent).not.toContain('Sujet neuf delta');

    const list = await threads(api, world.groupId);
    expect(list[0]).toMatchObject({ id: oldId, current: true });
    const shown = await api.get(`/v1/agent/conversation?groupId=${world.groupId}`);
    expect(shown.body.conversation.id).toBe(oldId);
  });

  it('does not pile up empty conversations when "+" is tapped twice', async () => {
    const world = await startedGroup(1);
    const api = agentApi(world.members[0]!);
    const a = await api.post('/v1/agent/conversations', { groupId: world.groupId });
    const b = await api.post('/v1/agent/conversations', { groupId: world.groupId });
    expect(b.body.conversation.id).toBe(a.body.conversation.id);
    expect(await threads(api, world.groupId)).toHaveLength(1);
  });

  it('never reaches another member’s conversation, nor a conversation of another group', async () => {
    const world = await startedGroup(2);
    const [owner, other] = [world.members[0]!, world.members[1]!];
    scriptedAgent(answer);
    const mine = await agentApi(owner).post('/v1/agent/messages', {
      text: 'Privé zeta',
      groupId: world.groupId,
    });
    const myId = mine.body.turn.conversationId as string;

    // Another member: not listed for them, not readable, not writable.
    expect((await threads(agentApi(other), world.groupId)).map((t) => t.id)).not.toContain(myId);
    expect((await agentApi(other).get(`/v1/agent/conversations/${myId}`)).status).toBe(404);
    const hijack = await agentApi(other).post('/v1/agent/messages', {
      text: 'Bonjour',
      groupId: world.groupId,
      conversationId: myId,
    });
    expect(hijack.status).toBe(404);

    // The owner's own conversation cannot be used for another group.
    const second = await createGroup(owner);
    const crossed = await agentApi(owner).post('/v1/agent/messages', {
      text: 'Bonjour',
      groupId: second.groupId,
      conversationId: myId,
    });
    expect(crossed.status).toBe(404);

    // A group the member is not in: no list, no new conversation.
    const outsider = await createGroup(other);
    expect(
      (await agentApi(owner).get(`/v1/agent/conversations?groupId=${outsider.groupId}`)).status,
    ).toBeGreaterThanOrEqual(403);
    expect(
      (await agentApi(owner).post('/v1/agent/conversations', { groupId: outsider.groupId })).status,
    ).toBeGreaterThanOrEqual(403);
  });
});

describe('a card stays in the conversation that prepared it (D46)', () => {
  it('is not shown in a new conversation of the same group', async () => {
    registerAgentAdapters();
    const user = await signUp();
    const created = await createGroup(user);
    const admin = { ...user, membershipId: created.adminMembershipId };
    await addMember(admin, created.groupId);
    await addMember(admin, created.groupId);
    const start = await api(admin).post(`/v1/groups/${created.groupId}/cycles/start`);
    expect((await confirm(admin, start.body.action.id)).status).toBe(200);
    const member = agentApi(admin);

    scriptedAgent([{ toolCalls: [{ name: 'pay' }] }, { text: 'La carte est prête.' }]);
    const paying = await member.post('/v1/agent/messages', {
      text: 'Paie ma cotisation',
      groupId: created.groupId,
    });
    expect(paying.status).toBe(200);
    const [card] = paying.body.turn.actions as { id: string }[];
    expect(card).toBeDefined();
    const firstId = paying.body.turn.conversationId as string;

    const fresh = await member.post('/v1/agent/conversations', { groupId: created.groupId });
    expect(fresh.status).toBe(201);
    scriptedAgent(answer);
    const other = await member.post('/v1/agent/messages', {
      text: 'Bonjour',
      groupId: created.groupId,
      conversationId: fresh.body.conversation.id,
    });
    expect(other.status).toBe(200);
    const cardsIn = async (id: string) =>
      (
        (await member.get(`/v1/agent/conversations/${id}`)).body.messages as {
          actions: { id: string }[];
        }[]
      ).flatMap((m) => m.actions.map((a) => a.id));
    // The open card is under its own reply, and only there.
    expect(await cardsIn(firstId)).toContain(card!.id);
    expect(await cardsIn(fresh.body.conversation.id as string)).not.toContain(card!.id);
  });
});
