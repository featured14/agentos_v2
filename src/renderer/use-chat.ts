import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { AgentProcessState } from "../shared/shell";
import { createChatStore, type ChatStore } from "./chat-store";

export function useChatStore() {
  const [store] = useState(() => createChatStore(window.shell));
  useEffect(() => store.connect(), [store]);
  return store;
}

/** Only the chat panel subscribes to its transcript and draft. */
export function useChat(store: ChatStore, agentId?: string, chatId?: string) {
  useSyncExternalStore(
    useCallback(
      (listener) => store.subscribe(chatId, listener),
      [store, chatId],
    ),
    useCallback(() => store.get(chatId), [store, chatId]),
  );
  useEffect(() => {
    if (agentId && chatId) store.ensure(agentId, chatId);
  }, [store, agentId, chatId]);
  return store.conversation(agentId, chatId);
}

/** The agent's process when it stopped unexpectedly (restarting, or offline
 *  and waiting for a manual restart), else undefined. */
export function useAgentProcess(agentId?: string) {
  const [states, setStates] = useState<Record<string, AgentProcessState>>({});
  useEffect(
    () =>
      window.shell.onAgentProcess((state) =>
        setStates((prev) => ({ ...prev, [state.agentId]: state })),
      ),
    [],
  );
  useEffect(() => {
    if (!agentId) return;
    let live = true;
    void window.shell.agentProcess(agentId).then((state) => {
      if (live && state)
        setStates((prev) =>
          prev[agentId] ? prev : { ...prev, [agentId]: state },
        );
    });
    return () => {
      live = false;
    };
  }, [agentId]);
  const state = agentId ? states[agentId] : undefined;
  return {
    stopped:
      state && state.state !== "running" && state.lastFailure
        ? state
        : undefined,
    restart() {
      if (agentId) void window.shell.agentRestart(agentId);
    },
  };
}
