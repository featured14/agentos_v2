import { useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Italic,
  Link,
  List,
  ListOrdered,
} from "lucide-react";
import { personaMarkdown } from "./persona-markdown";
import { Button, Input } from "./ui/controls";
import { markdownStyles } from "./safe-markdown";

export function PersonaEditor({
  id,
  help,
  value,
  change,
}: {
  id: string;
  help?: string;
  value: string;
  change(value: string): void;
}) {
  const [link, setLink] = useState<string>();
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        gapcursor: false,
        link: {
          openOnClick: false,
          autolink: false,
          linkOnPaste: false,
          isAllowedUri: (uri) => /^https?:\/\/[^\s]+$/i.test(uri),
          HTMLAttributes: { class: "text-primary underline" },
        },
      }),
      personaMarkdown,
    ],
    // Keep ProseMirror styling in the renderer's compiled stylesheet (CSP style-src 'self').
    injectCSS: false,
    contentType: "markdown",
    content: value,
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor }) => change(editor.getMarkdown()),
    editorProps: {
      attributes: {
        id,
        role: "textbox",
        "aria-label": "Persona prompt (optional)",
        "aria-multiline": "true",
        "aria-describedby": help ?? "",
        class: `${markdownStyles} relative min-h-72 cursor-text whitespace-break-spaces wrap-break-word p-3 text-sm leading-6 outline-none`,
      },
    },
  });
  const commands = editor && [
    {
      label: "Bold",
      icon: Bold,
      active: editor.isActive("bold"),
      run: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: "Italic",
      icon: Italic,
      active: editor.isActive("italic"),
      run: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: "Heading 1",
      icon: Heading1,
      active: editor.isActive("heading", { level: 1 }),
      run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      label: "Heading 2",
      icon: Heading2,
      active: editor.isActive("heading", { level: 2 }),
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      label: "Bullet list",
      icon: List,
      active: editor.isActive("bulletList"),
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      label: "Numbered list",
      icon: ListOrdered,
      active: editor.isActive("orderedList"),
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "Code",
      icon: Code,
      active: editor.isActive("code"),
      run: () => editor.chain().focus().toggleCode().run(),
    },
    {
      label: "Link",
      icon: Link,
      active: editor.isActive("link"),
      run: () =>
        setLink(
          link === undefined
            ? String(editor.getAttributes("link").href ?? "")
            : undefined,
        ),
    },
  ];
  const url = link?.trim() ?? "";
  return (
    <div className="rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring/50">
      <div
        role="group"
        aria-label="Persona formatting"
        className="flex flex-wrap gap-1 border-b p-1"
      >
        {commands?.map(({ label, icon: Icon, active, run }) => (
          <Button
            key={label}
            aria-label={label}
            title={label}
            aria-pressed={active}
            size="icon-sm"
            variant={active ? "secondary" : "ghost"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={run}
          >
            <Icon />
          </Button>
        ))}
      </div>
      {link !== undefined && (
        <div className="flex gap-2 border-b p-2">
          <Input
            aria-label="Link URL"
            placeholder="https://example.com"
            value={link}
            onChange={(event) => setLink(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
              if (event.key === "Escape") {
                // Handled here: a dialog around the editor must not close.
                event.preventDefault();
                setLink(undefined);
                editor?.commands.focus();
              }
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!!url && !/^https?:\/\/[^\s]+$/i.test(url)}
            onClick={() => {
              const chain = editor?.chain().focus().extendMarkRange("link");
              if (url) chain?.setLink({ href: url }).run();
              else chain?.unsetLink().run();
              setLink(undefined);
            }}
          >
            {url ? "Apply link" : "Remove link"}
          </Button>
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
