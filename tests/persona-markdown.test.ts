import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vitest";
import { personaMarkdown } from "../src/renderer/persona-markdown";

it("keeps single line breaks and paragraph breaks when opening and saving an existing persona", () => {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, personaMarkdown],
    contentType: "markdown",
    content: "First line\nSecond line\n\nAnother paragraph",
  });
  try {
    expect(editor.getJSON().content?.[0]?.content?.[1]?.type).toBe("hardBreak");
    const saved = editor.getMarkdown();
    expect(saved).toBe("First line  \nSecond line\n\nAnother paragraph");
    const original = editor.getJSON();
    editor.commands.setContent(saved, { contentType: "markdown" });
    expect(editor.getJSON()).toEqual(original);
  } finally {
    editor.destroy();
  }
});
