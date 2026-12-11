import type {
  ChatCompaction,
  ChatEvent,
  ChatPage,
  ChatUnavailableCode,
  ContextUsage,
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
  /** Where the loaded turns were compacted. */
  compactions: ChatCompaction[];
  /** A compaction that is running (its own turn ID). */
  compacting?: { turnId: string; auto?: true };
  compactError?: string;
  /** How full the native context was after the last reply; null when
   *  unknown (no reply yet, or compacted since). */
  context: ContextUsage | null;
};
export const initialConversation: Conversation = {
  draft: "",
  history: "loading",
  turns: [],
  before: null,
  older: "idle",
  compactions: [],
  context: null,
};

type Action =
  | { type: "history"; chatId: string; page?: ChatPage }
  | { type: "older"; chatId: string; page?: ChatPage }
  | { type: "olderLoading"; chatId: string }
  | { type: "connected"; chatId: string }
  /** A compaction could not start, or its error was dismissed. */
  | { type: "compactError"; chatId: string; message?: string }
  | { type: "draft"; chatId: string; draft: string }
  | {
      type: "send";
      chatId: string;
      turnId: string;
      prompt: string;
      at: number;
      retryId?: string;
    }
  | { type: "event"; event: ChatEvent; at: number };

const moveCompactions = (
  compactions: ChatCompaction[],
  from: string,
  to: string,
) =>
  compactions.map((item) =>
    item.after === from ? { ...item, after: to } : item,
  );

export function chatReducer(
  state: Record<string, Conversation>,
  action: Action,
) {
  const chatId = action.type === "event" ? action.event.chatId : action.chatId;
  const chat = state[chatId] ?? initialConversation;
  const update = (patch: Partial<Conversation>) => ({
    ...state,
    [chatId]: { ...chat, ...patch },
  });
  switch (action.type) {
    case "history":
      return update({
        history: action.page ? "ready" : "error",
        turns: action.page?.turns ?? chat.turns,
        before: action.page ? action.page.before : chat.before,
        compactions: action.page?.compactions ?? chat.compactions,
        context: action.page?.context ?? chat.context,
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
        compactions: [
          ...(action.page.compactions ?? []).filter(
            (item) => !shown.has(item.after),
          ),
          ...chat.compactions,
        ],
        turns: [
          ...action.page.turns.filter((turn) => !shown.has(turn.turnId)),
          ...chat.turns,
        ],
      });
    }
    case "connected":
      return update({ unavailable: undefined });
    case "compactError":
      return update({ compactError: action.message });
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
        // A retried turn keeps its place, and so its divider.
        compactions: action.retryId
          ? moveCompactions(chat.compactions, action.retryId, action.turnId)
          : chat.compactions,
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
      if (event.type === "compacting")
        return update({
          compacting: {
            turnId: event.turnId,
            ...(event.auto && { auto: event.auto }),
          },
          compactError: undefined,
        });
      if (chat.compacting && chat.compacting.turnId === event.turnId) {
        const last = chat.turns.at(-1);
        switch (event.type) {
          case "compacted":
            return update({
              compacting: undefined,
              context: null,
              compactions: last
                ? [...chat.compactions, { at: event.at, after: last.turnId }]
                : chat.compactions,
            });
          case "error":
            return update({
              compacting: undefined,
              compactError: event.message,
            });
          case "interrupted":
            return update({ compacting: undefined });
          default:
            return state;
        }
      }
      if (event.type === "context")
        return update({
          context: { tokens: event.tokens, window: event.window },
        });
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
          compactions: chat.retried
            ? moveCompactions(
                chat.compactions,
                turn.turnId,
                chat.retried.turnId,
              )
            : chat.compactions,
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
