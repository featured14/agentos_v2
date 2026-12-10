import { useEffect, useReducer, useRef } from "react";
import type { ChatEvent } from "../shared/chat";
import {
  chatReducer,
  initialConversation,
  type DisplayTurn,
} from "./chat-state";

export function useChat(agentId?: string) {
  const [state, dispatch] = useReducer(chatReducer, {});
  const requested = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  useEffect(
    () =>
      window.shell.onChatEvent((event) => {
        dispatch({ type: "event", event, at: Date.now() });
      }),
    [],
  );
  useEffect(() => {
    if (!agentId || requested.current.has(agentId)) return;
    requested.current.add(agentId);
    void window.shell.chatHistory(agentId).then(
      (turns) => dispatch({ type: "history", agentId, turns }),
      () => {
        requested.current.delete(agentId);
        dispatch({ type: "history", agentId });
      },
    );
  }, [agentId]);

  const chat = (agentId && state[agentId]) || initialConversation;
  return {
    ...chat,
    clearUnavailable() {
      if (agentId) dispatch({ type: "connected", agentId });
    },
    draftChange(draft: string) {
      if (agentId) dispatch({ type: "draft", agentId, draft });
    },
    async send(retry?: DisplayTurn) {
      if (!agentId || chat.history !== "ready" || pending.current.has(agentId))
        return;
      const prompt = retry?.prompt ?? chat.draft;
      if (!prompt.trim()) return;
      const turnId = crypto.randomUUID();
      pending.current.add(agentId);
      dispatch({
        type: "send",
        agentId,
        turnId,
        prompt,
        at: Date.now(),
        retryId: retry?.turnId,
      });
      try {
        await window.shell.chatSend({
          agentId,
          turnId,
          prompt,
          ...(retry && { retryId: retry.turnId }),
        });
      } catch {
        const event: ChatEvent = {
          type: "error",
          agentId,
          turnId,
          code: "turn-unavailable",
          message: "The agent cannot accept a message right now.",
        };
        dispatch({ type: "event", event, at: Date.now() });
      } finally {
        pending.current.delete(agentId);
      }
    },
    async stop(turnId: string) {
      if (agentId) await window.shell.chatInterrupt(agentId, turnId);
    },
  };
}
