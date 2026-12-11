import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import type { Root, RootContent } from "mdast";
import { replaceShortcodes } from "./emoji/shortcodes";

export const markdownStyles =
  "space-y-2 font-read [&_h1]:text-xl [&_h2]:text-lg [&_h3]:text-base [&_:is(h1,h2,h3)]:font-semibold [&_code]:rounded [&_code]:bg-secondary [&_code]:font-mono [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-secondary [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5";

function remarkEmoji() {
  return function visit(node: Root | RootContent) {
    if (node.type === "text") node.value = replaceShortcodes(node.value);
    else if ("children" in node) node.children.forEach(visit);
  };
}

/** `breaks` keeps single newlines visible, as in plain-text personas. */
export function SafeMarkdown({
  children,
  breaks,
  emoji,
}: {
  children: string;
  breaks?: boolean;
  emoji?: boolean;
}) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={[
        ...(breaks ? [remarkBreaks] : []),
        ...(emoji ? [remarkEmoji] : []),
      ]}
      components={{
        img: ({ alt }) => alt ?? "",
        a: ({ children, href }) => (
          <span className="underline" title={href}>
            {children}
          </span>
        ),
      }}
    >
      {children}
    </Markdown>
  );
}
