import type { ChatEvent } from "../shared/chat";
import type { Shell } from "../shared/shell";
import {
  chatReducer,
  initialConversation,
  type DisplayTurn,
} from "./chat-state";

type ChatShell = Pick<
  Shell,
  | "chatHistory"
  | "chatSend"
  | "chatCompact"
  | "chatInterrupt"
  | "onChatEvent"
  | "onScheduleChanged"
>;

/** A renderer-owned transcript cache. Only subscribers to the changed chat
 * are notified; background streams never invalidate the shell. */
export function createChatStore(shell: ChatShell) {
  let state: Parameters<typeof chatReducer>[0] = {};
  const listeners = new Map<string, Set<() => void>>();
  const requested = new Set<string>();
  const pending = new Map<string, Promise<unknown>>();
  const loadingOlder = new Set<string>();
  const stale = new Set<string>();
  const get = (id?: string) => (id && state[id]) || initialConversation;
  const loaded = (id: string) => get(id).history === "ready";
  function dispatch(action: Parameters<typeof chatReducer>[1]) {
    const id = action.type === "event" ? action.event.chatId : action.chatId;
    const previous = get(id);
    state = chatReducer(state, action);
    if (get(id) !== previous)
      listeners.get(id)?.forEach((listener) => listener());
  }
  async function refresh(agent: string, id: string) {
    const page = await shell.chatHistory(agent, id);
    dispatch({ type: "refresh", chatId: id, page });
  }
  return {
    get,
    subscribe(id: string | undefined, listener: () => void) {
      if (!id) return () => {};
      let subscribers = listeners.get(id);
      if (!subscribers) listeners.set(id, (subscribers = new Set()));
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
        if (!subscribers.size) listeners.delete(id);
      };
    },
    connect() {
      const offChat = shell.onChatEvent((event) => {
        dispatch({ type: "event", event, at: Date.now() });
        if (
          ["final", "error", "interrupted"].includes(event.type) &&
          stale.delete(event.chatId)
        )
          void refresh(event.agentId, event.chatId).catch(() => undefined);
      });
      const offSchedule = shell.onScheduleChanged(({ agentId, chatIds }) => {
        if (!agentId) return;
        for (const id of chatIds) {
          if (!loaded(id)) continue;
          if (get(id).turns.some((turn) => turn.state === "streaming"))
            stale.add(id);
          else void refresh(agentId, id).catch(() => undefined);
        }
      });
      return () => {
        offChat();
        offSchedule();
      };
    },
    ensure(agentId: string, chatId: string) {
      if (requested.has(chatId)) return;
      requested.add(chatId);
      void shell.chatHistory(agentId, chatId).then(
        (page) => dispatch({ type: "history", chatId, page }),
        () => {
          requested.delete(chatId);
          dispatch({ type: "history", chatId });
        },
      );
    },
    started: (id: string) => !!get(id).turns.length,
    clearUnavailable(chatId?: string) {
      if (chatId) dispatch({ type: "connected", chatId });
    },
    /** Recheck a cached transcript before following a reminder deep link. */
    async refreshCachedHistory(agent: string, id: string) {
      if (!loaded(id)) return;
      const page = await shell.chatHistory(agent, id);
      dispatch({ type: "refresh", chatId: id, page });
    },
    conversation(agentId?: string, chatId?: string) {
      return {
        ...get(chatId),
        /** Loads the page before the oldest loaded turn, if there is one. */
        async loadOlder() {
          const chat = get(chatId);
          if (
            !agentId ||
            !chatId ||
            chat.history !== "ready" ||
            chat.before === null ||
            loadingOlder.has(chatId)
          )
            return;
          loadingOlder.add(chatId);
          dispatch({ type: "olderLoading", chatId });
          try {
            const page = await shell.chatHistory(agentId, chatId, chat.before);
            dispatch({ type: "older", chatId, page });
          } catch {
            dispatch({ type: "older", chatId });
          } finally {
            loadingOlder.delete(chatId);
          }
        },
        draftChange(draft: string) {
          if (chatId) dispatch({ type: "draft", chatId, draft });
        },
        async send(retry?: DisplayTurn) {
          const chat = get(chatId);
          if (
            !agentId ||
            !chatId ||
            chat.history !== "ready" ||
            pending.has(agentId)
          )
            return;
          const prompt = retry?.prompt ?? chat.draft;
          if (!prompt.trim()) return;
          const turnId = crypto.randomUUID();
          let sent!: () => void;
          pending.set(agentId, new Promise<void>((done) => (sent = done)));
          dispatch({
            type: "send",
            chatId,
            turnId,
            prompt,
            at: Date.now(),
            retryId: retry?.turnId,
          });
          try {
            await shell.chatSend({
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
            pending.delete(agentId);
            sent();
          }
        },
        /** Compacts the chat in place (also done automatically when a reply
         *  fills the context). */
        async compact() {
          const chat = get(chatId);
          if (
            !agentId ||
            !chatId ||
            chat.history !== "ready" ||
            chat.compacting
          )
            return;
          try {
            // A reply can show before its turn has finished: wait for it rather
            // than drop the click.
            await pending.get(agentId);
            await shell.chatCompact(agentId, chatId);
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
          if (agentId) await shell.chatInterrupt(agentId, turnId);
        },
      };
    },
  };
}
export type ChatStore = ReturnType<typeof createChatStore>;
