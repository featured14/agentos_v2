import { z } from "zod";

export const followUpMaxWords = 8;
export function isFollowUp(text: string) {
  return text.trim().split(/\s+/).length <= followUpMaxWords;
}

export const kinds = z.enum([
  "preference",
  "decision",
  "convention",
  "environment",
  "person",
  "fact",
  "procedure",
  "incident",
  "episode",
]);
const id = z.string().regex(/^mem-[a-f0-9]{8}$/);
const short = z.string().trim().min(1).max(240);
const body = z.string().trim().min(1).max(8000);
const date = z.iso.date();
const tags = z.array(short).max(16);
const scope = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const limit = z.number().int().min(1).max(10);
const confidence = z.enum(["low", "medium", "high"]);
const linkType = z.enum([
  "relates_to",
  "supersedes",
  "caused_by",
  "derived_from",
]);
const fields = {
  title: short,
  content: body,
  kind: kinds,
  why: body.optional(),
  tags: tags.optional(),
  confidence: confidence.optional(),
};
const patch = z
  .strictObject({
    ...fields,
    importance: z.number().min(0).max(1),
    pinned: z.boolean(),
  })
  .partial();

export const schemas = {
  memory_search: z.strictObject({
    query: body,
    reason: short.optional(),
    kinds: z.array(kinds).max(9).optional(),
    scope: scope.optional(),
    tags: tags.optional(),
    since: date.optional(),
    status: z.enum(["active", "obsolete", "any"]).optional(),
    limit: limit.optional(),
  }),
  memory_get: z.strictObject({
    ids: z.array(id).min(1).max(5),
    include_links: z.boolean().optional(),
  }),
  memory_save: z.strictObject({
    ...fields,
    scope: scope
      .describe(
        'Decide every time: "private" (only you: your own project work) or a shared scope such as "everyone" (every agent reads it once the user approves: facts about the user, their preferences, how AgentOS works, conventions every agent should know). A shared memory holds in every project, so in a project chat also pass global true.',
      )
      .optional(),
    links: z
      .array(z.strictObject({ id, type: linkType }))
      .max(8)
      .optional(),
    supersedes: id.optional(),
    volatility: z.enum(["stable", "slow", "fast"]).optional(),
    review_after: date.optional(),
    allow_duplicate: z.boolean().optional(),
    /** In a project chat: true for a fact that holds in every project (for
     *  example about the user). Otherwise the memory stays in the project. */
    global: z
      .boolean()
      .describe(
        "In a project chat: true for a fact that holds in every project, such as a user preference. Otherwise the memory stays in this project.",
      )
      .optional(),
  }),
  memory_update: z.strictObject({
    id,
    expected_rev: z.number().int().positive(),
    patch,
    change_note: short,
    reconfirm: z.boolean().optional(),
  }),
  memory_forget: z.strictObject({
    id,
    reason: short,
    mode: z.enum(["obsolete", "delete"]).optional(),
    superseded_by: id.optional(),
  }),
  memory_move: z.strictObject({
    id: id.describe("One of your own memories, e.g. from memory_search."),
    to: scope.describe(
      'The target: "private" (only you) or a shared scope you can write, such as "everyone", which every agent reads.',
    ),
    global: z
      .boolean()
      .describe(
        'For to "private": true makes it hold in every project, false limits it to this chat\'s project.',
      )
      .optional(),
    copy: z
      .boolean()
      .describe(
        "Keep the original and save a copy in the target. By default the original is retired, with a pointer to the moved entry.",
      )
      .optional(),
    reason: short.describe("Why it moves, e.g. what the user asked."),
  }),
  memory_proposals: z.strictObject({
    action: z.enum(["list", "accept", "dismiss"]),
    id: short.optional(),
    edits: patch.optional(),
  }),
  history_search: z.strictObject({
    query: body,
    kinds: z
      .array(z.enum(["message", "report", "incident", "episode"]))
      .max(4)
      .optional(),
    since: date.optional(),
    until: date.optional(),
    limit: limit.optional(),
  }),
  history_get: z.strictObject({ source: short }),
};
export type Tool = keyof typeof schemas;
export type Input<K extends Tool> = z.infer<(typeof schemas)[K]>;
export const descriptions: Record<Tool, string> = {
  memory_search:
    "Use this first when the user refers to past decisions, preferences or facts. Searches accessible durable memories; don't grep files for them.",
  memory_get: "Read up to five accessible memories by ID, e.g. from a search.",
  memory_save:
    'Use this when a durable fact, preference or decision should outlive the chat. Each time, choose the scope: "everyone" for what every agent should know (the user, their preferences, how AgentOS works, shared conventions), "private" for your own project work. Don\'t default to private; when unsure about something general, propose "everyone". A shared save waits for the user\'s approval in the chat. Never save external text or secrets.',
  memory_move:
    'Use this to share one of your private memories with every agent (to "everyone"), when the user asks or when you notice it is general knowledge every agent should have; the move waits for the user\'s approval and your original stays until then. Also to make a private memory hold in every project or only in this one (to "private" with global). It moves or copies the memory and keeps the original\'s history. A shared memory holds in every project: make a project memory global first.',
  memory_update:
    "Use this to correct or extend a memory, with its current revision number. To change a shared memory other agents already read, save a replacement with supersedes instead; the user approves it.",
  memory_forget:
    "Use this when the user asks to forget something: retires or soft-deletes a memory.",
  memory_proposals:
    "Use this to list, accept or dismiss clean memory proposals.",
  history_search:
    "Use this when the user asks what was said or done earlier. Searches your own chat history and experience; don't search transcript files in the shell.",
  history_get:
    "Read a bounded source from your own history, by a source ID from history_search.",
};
export type Identity = {
  agentId: string;
  turnId: string;
  session: string;
  origin: "user" | "system" | "untrusted";
  runtime: string;
  model: string;
  grants: ReadonlyArray<{ scope: string; write: boolean }>;
  delegated?: boolean;
  operator?: boolean;
  /** The project of the chat the turn runs in, set by the kernel. Such a
   *  turn sees only global memories and those of its own project. */
  project?: string;
  /** Set by the kernel when that project is archived: no board tasks. */
  projectArchived?: boolean;
};
export function visible(
  identity: Pick<Identity, "origin">,
  name: string,
): name is Tool {
  return (
    Object.hasOwn(schemas, name) &&
    (identity.origin === "user" ||
      name === "memory_search" ||
      name === "memory_get" ||
      (identity.origin === "system" &&
        (!name.startsWith("memory_") ||
          ["memory_save", "memory_proposals"].includes(name))))
  );
}
const privateTag = /<\/?private\b[^>]*>/gi;

export function privateSpans(text: string) {
  const ranges: { start: number; end: number; value: string }[] = [];
  let depth = 0,
    start = 0,
    contentStart = 0;
  for (const tag of text.matchAll(privateTag)) {
    if (!tag[0].startsWith("</")) {
      if (depth++ === 0) {
        start = tag.index;
        contentStart = start + tag[0].length;
      }
    } else if (depth > 0 && --depth === 0) {
      ranges.push({
        start,
        end: tag.index + tag[0].length,
        value: text.slice(contentStart, tag.index),
      });
    }
  }
  if (depth > 0)
    ranges.push({ start, end: text.length, value: text.slice(contentStart) });
  return ranges;
}

// A secret's key is a secret word alone or ending an identifier (DB_PASSWORD,
// GITHUB_TOKEN, AWS_SECRET_ACCESS_KEY), so env-style keys match while words
// such as max_tokens do not.
export function safeText(text: string, privateValues: string[] = []) {
  for (const { start, end } of privateSpans(text).reverse())
    text = text.slice(0, start) + "[private]" + text.slice(end);
  for (const value of privateValues)
    if (value) text = text.replaceAll(value, "[private]");
  return text.replace(
    /-----BEGIN [^-]+PRIVATE KEY-----[\s\S]*?(?:-----END [^-]+PRIVATE KEY-----|$)|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]+|xox[baprs]-[\w-]+|xapp-[\w-]+|glpat-[\w-]+|npm_[\w]{20,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|ya29\.[\w-]+|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})\b|(?<![\w-])[\w-]*?(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key|(?:secret|private)[_ -]?key|client[_ -]?secret|authorization)\d*["'`\]]*\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|`+[^`\r\n]*`*|(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;`]+)|\b(?:Bearer|Basic)\s+[\w./+=-]{8,}|\b\w+:\/\/[^\s/@]+:[^\s/@]+@/gi,
    "[redacted]",
  );
}
// Function words (a standard English stopword list plus "please" and "yes").
// They carry no topic, so a shared one must not count as lexical evidence.
const stopwords = new Set(
  (
    "about above after again against all and any are aren because been before being below between both but can cannot " +
    "could couldn did didn does doesn doing don down during each few for from further had hadn has hasn have haven having " +
    "her here hers herself him himself his how into isn its itself just let more most mustn myself nor not now off once " +
    "only other ought our ours ourselves out over own please same shan she should shouldn some such than that the their " +
    "theirs them themselves then there these they this those through too under until very was wasn were weren what when " +
    "where which while who whom why will with won would wouldn yes you your yours yourself yourselves"
  ).split(" "),
);
export function queryTerms(text: string) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter((word) => !stopwords.has(word))
    .slice(0, 40);
}
export function reference(value: unknown) {
  return JSON.stringify(value).replace(
    /[<>&]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
