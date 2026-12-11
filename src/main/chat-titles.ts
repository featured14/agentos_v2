import { privateSpans, safeText } from "../memory/protocol";
import { chatTitle } from "../runtimes/storage";
import { cleanTitle } from "../runtimes/titles";

/**
 * Titles a new chat after its first message, in the background. The chat
 * gets the message's first line (shortened) at once, then a 2 to 4 word
 * title from the small model, unless the user renamed it meanwhile (even to
 * the same text). Text the user marked private never leaves: such a message
 * keeps the shortened, redacted title. Failures keep the shortened title.
 */
export function chatTitler({
  rename,
  generate,
  changed,
}: {
  /** Retitles the chat if its title is still `ifTitle`. */
  rename(
    agentId: string,
    chatId: string,
    title: string,
    ifTitle: string,
  ): Promise<boolean>;
  generate(message: string): Promise<string | undefined>;
  changed(agentId: string): void;
}) {
  /** Chats being titled, and whether the user renamed them meanwhile. */
  const pending = new Map<string, { renamed: boolean }>();
  return {
    async title(agentId: string, chatId: string, prompt: string) {
      const spans = privateSpans(prompt);
      const message = safeText(
        prompt,
        spans.map((span) => span.value),
      );
      const fallback = chatTitle(message);
      if (!fallback || pending.has(chatId)) return;
      const job = { renamed: false };
      pending.set(chatId, job);
      try {
        if (await rename(agentId, chatId, fallback, "")) changed(agentId);
        if (spans.length) return;
        // Whatever the model answered is cleaned to two to four words.
        const generated = cleanTitle((await generate(message.trim())) ?? "");
        if (
          generated &&
          generated !== fallback &&
          !job.renamed &&
          (await rename(agentId, chatId, generated, fallback))
        )
          changed(agentId);
      } catch {
        // The chat keeps the title it has; the first saved turn titles an
        // untitled chat.
      } finally {
        pending.delete(chatId);
      }
    },
    /** The user renamed the chat: its automatic title is dropped. */
    renamed(chatId: string) {
      const job = pending.get(chatId);
      if (job) job.renamed = true;
    },
  };
}
