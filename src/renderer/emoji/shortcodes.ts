import { emoticons, shortcodes } from "./data";

const names = Object.keys(shortcodes);
const emojiFor = (name: string) =>
  Object.hasOwn(shortcodes, name) ? shortcodes[name] : undefined;

// Keep literal code and URL text intact. Lines end at "\n" only, as in
// Markdown (not at U+2028). A backtick fence's info string has no backticks,
// so "```x``` text" on its own line is an inline code span. Unclosed fences
// run to the end, as in Markdown; for a live draft an unclosed backtick also
// protects everything after it, while rendered text keeps it as a literal.
// Each pattern starts once per line or per run of scheme characters, and a
// code span's closing run is looked up in an index of backtick runs, so long
// unbroken text is scanned in linear time; a URL's range may include the
// punctuation right before its scheme ("...https://").
function* protectedRanges(text: string, draft: boolean) {
  const runs = new Map<number, { starts: number[]; next: number }>();
  for (const run of text.matchAll(/`+/g)) {
    const same = runs.get(run[0].length) ?? { starts: [], next: 0 };
    same.starts.push(run.index);
    runs.set(run[0].length, same);
  }
  const pattern =
    /(?<![^\n]) {0,3}(?=[^\n]*\n)(`{3,}(?=[^`\n]*\n)|~{3,})[^\n]*\n(?:[\s\S]*?(?<![^\n]) {0,3}\1[`~]*[ \t]*\r?(?![^\n])|[\s\S]*$)|(?<![^\n])(?: {4}|\t)[^\n]*|(?<![\\`])(`+)(?!`)|(?:(?<![a-z\d+.-])[\d+.-]*[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>`]+/gi;
  let match;
  while ((match = pattern.exec(text))) {
    let end = match.index + match[0].length;
    const opener = match[2];
    if (opener) {
      // A code span closes at the next run of exactly as many backticks.
      const same = runs.get(opener.length)!;
      while (same.next < same.starts.length && same.starts[same.next]! < end)
        same.next++;
      const closer = same.starts[same.next];
      if (closer !== undefined) end = closer + opener.length;
      else if (draft) end = text.length;
      else continue;
    }
    yield { start: match.index, end };
    pattern.lastIndex = end;
  }
}

function isProtected(text: string, start: number) {
  for (const range of protectedRanges(text, true)) {
    if (range.start > start) return false;
    if (range.end > start) return true;
  }
  return false;
}

export function replaceShortcodes(text: string) {
  const convert = (plain: string) =>
    plain.replace(
      // Like Slack, a shortcode starts at the text start or after a non-word
      // character, so "1:100:2" stays as written.
      /(?<![\w\\]):([a-z0-9_+-]+):/gi,
      (whole, name: string) => emojiFor(name.toLowerCase()) ?? whole,
    );
  if (!text.includes(":")) return text;
  let result = "";
  let end = 0;
  for (const range of protectedRanges(text, false)) {
    result +=
      convert(text.slice(end, range.start)) +
      text.slice(range.start, range.end);
    end = range.end;
  }
  return result + convert(text.slice(end));
}

export function matchEmoji(query: string) {
  const prefix: string[] = [];
  const substring: string[] = [];
  for (const name of names) {
    if (name.startsWith(query)) prefix.push(name);
    else if (name.includes(query)) substring.push(name);
  }
  // Prefer an exact name, then shorter completions within each rank.
  const rank = (a: string, b: string) => a.length - b.length;
  return [...prefix.sort(rank), ...substring.sort(rank)]
    .slice(0, 8)
    .map((name) => ({ name, emoji: shortcodes[name]! }));
}

export function emojiQuery(text: string, caret: number) {
  const match = /(?<![\w:/\\]):([a-z0-9_+-]{2,})$/i.exec(text.slice(0, caret));
  if (!match || isProtected(text, match.index)) return;
  // Don't offer a partial replacement when the caret is inside a shortcode.
  if (/^[a-z0-9_+:-]/i.test(text.slice(caret))) return;
  return { start: match.index, query: match[1]!.toLowerCase() };
}

export function typedEmoji(text: string, caret: number, inserted: string) {
  const before = text.slice(0, caret);
  const match =
    inserted === " "
      ? /(?:^|\s)(\S+) $/.exec(before)
      : inserted === ":"
        ? /(?<![\w:/\\])(:[a-z0-9_+-]+:)$/i.exec(before)
        : null;
  if (!match) return;
  const token = match[1]!;
  const start = caret - token.length - (inserted === " " ? 1 : 0);
  if (isProtected(text, start)) return;
  const emoji =
    inserted === " "
      ? Object.hasOwn(emoticons, token)
        ? emoticons[token]
        : undefined
      : emojiFor(token.slice(1, -1).toLowerCase());
  if (emoji)
    return { start, replacement: emoji + (inserted === " " ? " " : "") };
}
