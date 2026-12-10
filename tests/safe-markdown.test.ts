import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SafeMarkdown } from "../src/renderer/safe-markdown";

const render = (text: string, breaks?: boolean) =>
  renderToStaticMarkup(createElement(SafeMarkdown, { breaks, children: text }));

it("keeps single newlines of plain-text personas as line breaks", () => {
  expect(render("First line\nSecond line", true)).toBe(
    "<p>First line<br/>\nSecond line</p>",
  );
  expect(render("First line\nSecond line")).toBe(
    "<p>First line\nSecond line</p>",
  );
});

it("renders markdown but never raw HTML", () => {
  const html = render("# Title\n\n- **bold** `code`\n\n<b>raw</b>", true);
  expect(html).toContain("<h1>Title</h1>");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("<code>code</code>");
  expect(html).not.toContain("<b>");
});

it("renders chat emoji in prose but not in Markdown code", () => {
  const html = renderToStaticMarkup(
    createElement(SafeMarkdown, {
      emoji: true,
      children: "**:tada:** `:rofl:`\n\n```\n:joy:\n```",
    }),
  );
  expect(html).toContain("<strong>🎉</strong>");
  expect(html).toContain("<code>:rofl:</code>");
  expect(html).toContain("<pre><code>:joy:");
  expect(render(":tada:")).toContain(":tada:");
});
