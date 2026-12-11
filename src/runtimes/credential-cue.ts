import { safeText } from "../memory/protocol";

// A word that makes a key secret, alone or inside an identifier such as
// DB_PASSWORD or STRIPE_SECRET_KEY.
const secretWord =
  /password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|authorization/gi;
// After the key: up to three quotes, backticks or brackets, then ":" or "=".
const keyEnd = /[^\w\n:=]{0,3}\s*[:=]/y;
// Other cues: a redaction, an auth scheme or a key block.
const otherCue = /\[redacted\]|\b(?:Bearer|Basic)\s|-----BEGIN/i;
const identifier = /[\w-]/;

/**
 * Where a credential may start in text, or -1: a key containing a secret
 * word followed by ":" or "=", or another cue. Broad on purpose: a false
 * cue only shortens a title. Each identifier is scanned once, so the search
 * stays linear on long input.
 */
export function credentialCue(text: string) {
  const other = text.search(otherCue);
  const words = new RegExp(secretWord);
  for (let match; (match = words.exec(text));) {
    let start = match.index;
    while (start > 0 && identifier.test(text[start - 1]!)) start--;
    if (other >= 0 && start >= other) break;
    let end = words.lastIndex;
    while (end < text.length && identifier.test(text[end]!)) end++;
    keyEnd.lastIndex = end;
    if (keyEnd.test(text)) return start;
    words.lastIndex = end;
  }
  return other;
}

/** Whether text holds a secret or a place where a credential may start. */
export const hasCredential = (text: string) =>
  safeText(text) !== text || credentialCue(text) >= 0;
