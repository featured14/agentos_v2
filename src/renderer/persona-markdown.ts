import { Markdown } from "@tiptap/markdown";

// Existing plain-text prompts use single newlines that must stay visible.
export const personaMarkdown = Markdown.configure({
  markedOptions: { gfm: true, breaks: true },
});
