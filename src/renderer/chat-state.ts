import type {
  ChatEvent,
  ChatPage,
  ChatUnavailableCode,
  SavedChatTurn,
} from "../shared/chat";

export type DisplayTurn = Omit<SavedChatTurn, "state"> & {
  state?: SavedChatTurn["state"] | "streaming";
};

type Conversation = {
  draft: string;
  history: "loading" | "ready" | "error";
  turns: DisplayTurn[];
  /** Cursor of the page before the oldest loaded turn; null at the start. */
  before: number | null;
  older: "idle" | "loading" | "error";
  unavailable?: { code: ChatUnavailableCode; message: string };
  retried?: DisplayTurn;
};
export const initialConversation: Conversation = {
  draft: "",
  history: "loading",
  turns: [],
  before: null,
  older: "idle",
};

type Action =
  | { type: "history"; agentId: string; page?: ChatPage }
  | { type: "older"; agentId: string; page?: ChatPage }
  | { type: "olderLoading"; agentId: string }
  | { type: "connected"; agentId: string }
  | { type: "draft"; agentId: string; draft: string }
  | {
      type: "send";
      agentId: string;
      turnId: string;
      prompt: string;
      at: number;
      retryId?: string;
    }
  | { type: "event"; event: ChatEvent; at: number };

export function chatReducer(
  state: Record<string, Conversation>,
  action: Action,
) {
  const agentId =
    action.type === "event" ? action.event.agentId : action.agentId;
  const chat = state[agentId] ?? initialConversation;
  const update = (patch: Partial<Conversation>) => ({
    ...state,
    [agentId]: { ...chat, ...patch },
  });
  switch (action.type) {
    case "history":
      return update({
        history: action.page ? "ready" : "error",
        turns: action.page?.turns ?? chat.turns,
        before: action.page ? action.page.before : chat.before,
      });
    case "olderLoading":
      return update({ older: "loading" });
    case "older": {
      if (!action.page) return update({ older: "error" });
      // A turn already shown (e.g. sent since) is never shown twice.
      const shown = new Set(chat.turns.map((turn) => turn.turnId));
      return update({
        older: "idle",
        before: action.page.before,
        turns: [
          ...action.page.turns.filter((turn) => !shown.has(turn.turnId)),
          ...chat.turns,
        ],
      });
    }
    case "connected":
      return update({ unavailable: undefined });
    case "draft":
      return update({ draft: action.draft });
    case "send": {
      const turn: DisplayTurn = {
        turnId: action.turnId,
        prompt: action.prompt,
        sentAt: action.at,
        repliedAt: action.at,
        text: "",
        activities: [],
        state: "streaming",
      };
      return update({
        unavailable: undefined,
        retried: chat.turns.find((item) => item.turnId === action.retryId),
        turns: action.retryId
          ? chat.turns.map((item) =>
              item.turnId === action.retryId
                ? { ...turn, sentAt: item.sentAt }
                : item,
            )
          : [...chat.turns, turn],
      });
    }
    case "event": {
      const { event, at } = action;
      const turn = chat.turns.find((item) => item.turnId === event.turnId);
      if (turn?.state !== "streaming") return state;
      const patch = (
        value: Partial<DisplayTurn>,
        conversation?: Partial<Conversation>,
      ) =>
        update({
          ...conversation,
          ...(value.state !== "streaming" &&
            "state" in value && { retried: undefined }),
          turns: chat.turns.map((item) =>
            item === turn ? { ...turn, ...value } : item,
          ),
        });
      const restore = (unavailable?: Conversation["unavailable"]) =>
        update({
          unavailable,
          draft: chat.retried ? chat.draft : chat.draft || turn.prompt,
          retried: undefined,
          turns: chat.turns.flatMap((item) =>
            item !== turn ? [item] : chat.retried ? [chat.retried] : [],
          ),
        });
      switch (event.type) {
        case "start":
          return patch(
            { repliedAt: at },
            {
              draft:
                !chat.retried && chat.draft === turn.prompt ? "" : chat.draft,
            },
          );
        case "delta":
          return patch({ text: turn.text + event.text });
        case "activity": {
          const { id, kind, phase } = event;
          const activity = { id, kind, phase };
          return patch({
            activities: turn.activities.some((item) => item.id === id)
              ? turn.activities.map((item) =>
                  item.id === id ? activity : item,
                )
              : [...turn.activities, activity],
          });
        }
        case "final":
          return patch({ text: event.text, state: undefined, repliedAt: at });
        case "interrupted":
          return event.beforeStart
            ? restore()
            : patch({ state: "interrupted", repliedAt: at });
        case "error":
          return event.code
            ? restore({ code: event.code, message: event.message })
            : patch({ state: "failed", error: event.message, repliedAt: at });
        default:
          return state;
      }
    }
  }
}

export const defaultChatWidth = 512;
export const minChatWidth = 304;
export const maxChatWidth = 820;
export const clampChatWidth = (width: number, available: number) =>
  Math.min(
    Math.max(minChatWidth, Math.min(maxChatWidth, available - 160)),
    Math.max(minChatWidth, width),
  );
