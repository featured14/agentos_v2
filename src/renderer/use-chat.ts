import { useEffect, useReducer, useRef, useState } from "react";
import type { ChatEvent } from "../shared/chat";
import type { AgentProcessState } from "../shared/shell";
import {
  chatReducer,
  initialConversation,
  type DisplayTurn,
} from "./chat-state";

export function useChat(agentId?: string) {
  const [state, dispatch] = useReducer(chatReducer, {});
  const requested = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const loadingOlder = useRef(new Set<string>());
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
      (page) => dispatch({ type: "history", agentId, page }),
      () => {
        requested.current.delete(agentId);
        dispatch({ type: "history", agentId });
      },
    );
  }, [agentId]);

  const chat = (agentId && state[agentId]) || initialConversation;
  return {
    ...chat,
    /** Loads the page before the oldest loaded turn, if there is one. */
    async loadOlder() {
      if (
        !agentId ||
        chat.history !== "ready" ||
        chat.before === null ||
        loadingOlder.current.has(agentId)
      )
        return;
      loadingOlder.current.add(agentId);
      dispatch({ type: "olderLoading", agentId });
      try {
        const page = await window.shell.chatHistory(agentId, chat.before);
        dispatch({ type: "older", agentId, page });
      } catch {
        dispatch({ type: "older", agentId });
      } finally {
        loadingOlder.current.delete(agentId);
      }
    },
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
