import { create } from 'zustand';

// D46: which of a group's conversations with the agent is on screen. Nothing chosen = the group's
// current conversation (the one used last, from the server). "+" and the history set it; it lives
// only in memory, so a restart opens the conversation used last.
interface AgentThreadState {
  selected: Record<string, string>;
  select: (groupId: string, conversationId: string) => void;
}

export const useAgentThread = create<AgentThreadState>((set) => ({
  selected: {},
  select: (groupId, conversationId) =>
    set((state) => ({ selected: { ...state.selected, [groupId]: conversationId } })),
}));
