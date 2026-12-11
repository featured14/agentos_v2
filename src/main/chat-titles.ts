import { privateSpans, safeText } from "../memory/protocol";
import { chatTitle } from "../runtimes/storage";
import { cleanTitle } from "../runtimes/titles";

/**
 * Titles a new chat after its first message, in the background. The chat
 * gets the message's first line (shortened) at once, then a 2 to 4 word
 * title from the small model, unless the user renamed it meanwhile. Text the
 * user marked private never leaves: such a message keeps the shortened,
 * redacted title. Failures keep the shortened title.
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
  return async (agentId: string, chatId: string, prompt: string) => {
    const spans = privateSpans(prompt);
    const message = safeText(
      prompt,
      spans.map((span) => span.value),
    );
    const fallback = chatTitle(message);
    try {
      if (!fallback) return;
      if (await rename(agentId, chatId, fallback, "")) changed(agentId);
      if (spans.length) return;
      // Whatever the model answered is cleaned to at most four words.
      const generated = cleanTitle((await generate(message.trim())) ?? "");
      if (
        generated &&
        generated !== fallback &&
        (await rename(agentId, chatId, generated, fallback))
      )
        changed(agentId);
    } catch {
      // The chat keeps the title it has; the first saved turn titles an
      // untitled chat.
    }
  };
}
