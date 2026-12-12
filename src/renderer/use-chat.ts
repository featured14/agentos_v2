import { useEffect, useReducer, useRef, useState } from "react";
import type { ChatEvent } from "../shared/chat";
import type { AgentProcessState } from "../shared/shell";
import {
  chatReducer,
  initialConversation,
  type DisplayTurn,
} from "./chat-state";

/** One chat of an agent: its history, draft and turns. Conversations are
 *  kept per chat, so switching chats keeps each one's draft and stream. */
export function useChat(agentId?: string, chatId?: string) {
  const [state, dispatch] = useReducer(chatReducer, {});
  const requested = useRef(new Set<string>());
  // Each agent's message being sent, until the kernel has finished its turn.
  const pending = useRef(new Map<string, Promise<unknown>>());
  const loadingOlder = useRef(new Set<string>());
  // The scheduler changed a loaded chat (a reminder, a wake-up, a schedule
  // its agent set): reload its newest page, once a turn running there has
  // been saved.
  const loaded = useRef<Record<string, "ready" | "busy" | undefined>>({});
  loaded.current = Object.fromEntries(
    Object.entries(state).map(([id, chat]) => [
      id,
      chat.history !== "ready"
        ? undefined
        : chat.turns.some((turn) => turn.state === "streaming")
          ? "busy"
          : "ready",
    ]),
  );
  const stale = useRef(new Set<string>());
  const refresh = useRef((agent: string, id: string) => {
    void window.shell.chatHistory(agent, id).then(
      (page) => dispatch({ type: "refresh", chatId: id, page }),
      () => undefined,
    );
  });
  useEffect(
    () =>
      window.shell.onChatEvent((event) => {
        dispatch({ type: "event", event, at: Date.now() });
        if (
          ["final", "error", "interrupted"].includes(event.type) &&
          stale.current.delete(event.chatId)
        )
          refresh.current(event.agentId, event.chatId);
      }),
    [],
  );
  // Every loaded chat, whichever agent is on screen: conversations stay
  // loaded when the user switches agents.
  useEffect(
    () =>
      window.shell.onScheduleChanged(({ agentId: owner, chatIds }) => {
        if (!owner) return;
        for (const id of chatIds)
          if (loaded.current[id] === "busy") stale.current.add(id);
          else if (loaded.current[id]) refresh.current(owner, id);
      }),
    [],
  );
  useEffect(() => {
    if (!agentId || !chatId || requested.current.has(chatId)) return;
    requested.current.add(chatId);
    void window.shell.chatHistory(agentId, chatId).then(
      (page) => dispatch({ type: "history", chatId, page }),
      () => {
        requested.current.delete(chatId);
        dispatch({ type: "history", chatId });
      },
    );
  }, [agentId, chatId]);

  const chat = (chatId && state[chatId]) || initialConversation;
  return {
    ...chat,
    /** Recheck a cached transcript before following a reminder deep link. */
    async refreshCachedHistory(agent: string, id: string) {
      if (!loaded.current[id]) return;
      const page = await window.shell.chatHistory(agent, id);
      dispatch({ type: "refresh", chatId: id, page });
    },
    /** Whether a chat has any message here, sent or loaded. */
    started: (id: string) => !!state[id]?.turns.length,
    /** Loads the page before the oldest loaded turn, if there is one. */
    async loadOlder() {
      if (
        !agentId ||
        !chatId ||
        chat.history !== "ready" ||
        chat.before === null ||
        loadingOlder.current.has(chatId)
      )
        return;
      loadingOlder.current.add(chatId);
      dispatch({ type: "olderLoading", chatId });
      try {
        const page = await window.shell.chatHistory(
          agentId,
          chatId,
          chat.before,
        );
        dispatch({ type: "older", chatId, page });
      } catch {
        dispatch({ type: "older", chatId });
      } finally {
        loadingOlder.current.delete(chatId);
      }
    },
    clearUnavailable() {
      if (chatId) dispatch({ type: "connected", chatId });
    },
    draftChange(draft: string) {
      if (chatId) dispatch({ type: "draft", chatId, draft });
    },
    async send(retry?: DisplayTurn) {
      if (
        !agentId ||
        !chatId ||
        chat.history !== "ready" ||
        pending.current.has(agentId)
      )
        return;
      const prompt = retry?.prompt ?? chat.draft;
      if (!prompt.trim()) return;
      const turnId = crypto.randomUUID();
      let sent!: () => void;
      pending.current.set(agentId, new Promise<void>((done) => (sent = done)));
      dispatch({
        type: "send",
        chatId,
        turnId,
        prompt,
        at: Date.now(),
        retryId: retry?.turnId,
      });
      try {
        await window.shell.chatSend({
          agentId,
          chatId,
          turnId,
          prompt,
          ...(retry && { retryId: retry.turnId }),
        });
      } catch {
        const event: ChatEvent = {
          type: "error",
          agentId,
          chatId,
          turnId,
          code: "turn-unavailable",
          message: "The agent cannot accept a message right now.",
        };
        dispatch({ type: "event", event, at: Date.now() });
      } finally {
        pending.current.delete(agentId);
        sent();
      }
    },
    /** Compacts the chat in place (also done automatically when a reply
     *  fills the context). */
    async compact() {
      if (!agentId || !chatId || chat.history !== "ready" || chat.compacting)
        return;
      try {
        // A reply can show before its turn has finished: wait for it rather
        // than drop the click.
        await pending.current.get(agentId);
        await window.shell.chatCompact(agentId, chatId);
      } catch {
        dispatch({
          type: "compactError",
          chatId,
          message:
            "The conversation can't be compacted right now. Try again after the current reply.",
        });
      }
    },
    dismissCompactError() {
      if (chatId) dispatch({ type: "compactError", chatId });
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
