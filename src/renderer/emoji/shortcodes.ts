import { emoticons, shortcodes } from "./data";

const names = Object.keys(shortcodes);
const emojiFor = (name: string) =>
  Object.hasOwn(shortcodes, name) ? shortcodes[name] : undefined;

// Keep literal code and URL text intact. Lines end at "\n" only, as in
// Markdown (not at U+2028). For a live draft, unclosed backticks
// and fences also protect everything after the opening delimiter.
// Each pattern starts once per line or per run of scheme characters, so long
// unbroken text is scanned in linear time; a URL's range may include the
// punctuation right before its scheme ("...https://").
function protectedRanges(text: string) {
  return text.matchAll(
    /(?<![^\n]) {0,3}(?=[^\n]*\n)(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?(?<![^\n]) {0,3}\1[`~]*[ \t]*\r?(?![^\n])|[\s\S]*$)|(?<![^\n])(?: {4}|\t)[^\n]*|(?<![\\`])(`+)(?!`)(?:[\s\S]*?(?<!`)\2(?!`)|[\s\S]*$)|(?:(?<![a-z\d+.-])[\d+.-]*[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>`]+/gi,
  );
}

function isProtected(text: string, start: number) {
  for (const match of protectedRanges(text)) {
    if (match.index > start) return false;
    if (match.index + match[0].length > start) return true;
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
  for (const match of protectedRanges(text)) {
    result += convert(text.slice(end, match.index)) + match[0];
    end = match.index + match[0].length;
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
