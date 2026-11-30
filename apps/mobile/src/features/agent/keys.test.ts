// The agent keeps one thread per group: keys and events never mix them.
import { describe, expect, it } from 'vitest';
import { belongsToThread, conversationKey, conversationPrefix, groupThreadsKey } from './keys';

describe('agent thread keys', () => {
  it('gives each group its own key, under one prefix', () => {
    const a = conversationKey('group-a');
    const b = conversationKey('group-b');
    expect(a).not.toEqual(b);
    for (const key of [a, b, conversationKey(null)]) {
      expect(key.slice(0, conversationPrefix.length)).toEqual([...conversationPrefix]);
    }
  });

  it('keeps each conversation of a group apart, under the group’s prefix (D46)', () => {
    const current = conversationKey('group-a');
    const past = conversationKey('group-a', 'thread-1');
    const other = conversationKey('group-a', 'thread-2');
    expect(new Set([current, past, other].map((k) => JSON.stringify(k))).size).toBe(3);
    const prefix = groupThreadsKey('group-a');
    for (const key of [current, past, other]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix]);
    }
    expect(conversationKey('group-b', 'thread-1').slice(0, prefix.length)).not.toEqual([...prefix]);
  });

  it('applies an agent.done only to the thread it belongs to', () => {
    expect(belongsToThread('thread-a', 'thread-a')).toBe(true);
    expect(belongsToThread('thread-a', 'thread-b')).toBe(false);
    expect(belongsToThread(null, 'thread-b')).toBe(true);
  });
});
