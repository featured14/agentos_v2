import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Textarea } from "./components/ui/textarea";
import { emojiQuery, matchEmoji, typedEmoji } from "./emoji/shortcodes";
import { cn } from "./lib/utils";

export function ChatEmojiInput({
  composer,
  draft,
  label,
  change,
}: {
  composer: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  label: string;
  change: (value: string) => void;
}) {
  const listId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const nextCaret = useRef<number | null>(null);
  const undo = useRef<{ before: string; after: string; caret: number }>(null);
  const token = useMemo(
    () => (caret === null || dismissed ? undefined : emojiQuery(draft, caret)),
    [caret, dismissed, draft],
  );
  const query = token?.query;
  const options = useMemo(() => (query ? matchEmoji(query) : []), [query]);
  const index = Math.min(active, Math.max(0, options.length - 1));
  const open = options.length > 0;
  const optionId = (i: number) => `${listId}-${i}`;

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    composer.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [composer, draft]);

  useLayoutEffect(() => {
    if (open)
      document.getElementById(`${listId}-${index}`)?.scrollIntoView({
        block: "nearest",
      });
  }, [open, index, listId, options]);

  function select(emoji: string) {
    if (!token || caret === null) return;
    nextCaret.current = token.start + emoji.length;
    setCaret(nextCaret.current);
    setDismissed(true);
    undo.current = null;
    change(draft.slice(0, token.start) + emoji + draft.slice(caret));
  }

  return (
    <div className="relative">
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Emoji suggestions"
          className="absolute inset-x-0 bottom-full z-10 mb-3 max-h-56 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {options.map(({ name, emoji }, i) => (
            <div
              key={name}
              id={optionId(i)}
              role="option"
              aria-selected={i === index}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm wrap-anywhere hover:bg-accent hover:text-accent-foreground",
                i === index && "bg-accent text-accent-foreground",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(emoji)}
            >
              <span aria-hidden="true">{emoji}</span>
              <span>:{name}:</span>
            </div>
          ))}
        </div>
      )}
      <Textarea
        ref={composer}
        rows={2}
        maxLength={65536}
        value={draft}
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(index) : undefined}
        placeholder={`${label}…`}
        className="max-h-[136px] min-h-[52px] resize-none border-0 px-1.5 py-1 text-sm leading-[21px] shadow-none focus-visible:ring-0 dark:bg-transparent"
        onBlur={() => {
          setCaret(null);
          undo.current = null;
        }}
        onSelect={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          const position =
            selectionStart === selectionEnd ? selectionEnd : null;
          if (position === caret) return;
          setCaret(position);
          setActive(0);
          setDismissed(false);
        }}
        onChange={(event) => {
          const { value, selectionEnd } = event.currentTarget;
          const input = event.nativeEvent as InputEvent;
          const edit =
            input.inputType === "insertText" && !input.isComposing && input.data
              ? typedEmoji(value, selectionEnd, input.data)
              : undefined;
          setActive(0);
          setDismissed(input.isComposing);
          undo.current = null;
          if (edit) {
            const after =
              value.slice(0, edit.start) +
              edit.replacement +
              value.slice(selectionEnd);
            nextCaret.current = edit.start + edit.replacement.length;
            undo.current = { before: value, after, caret: selectionEnd };
            setCaret(nextCaret.current);
            change(after);
          } else {
            setCaret(selectionEnd);
            change(value);
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const last = undo.current;
          if (
            last?.after === draft &&
            (event.metaKey || event.ctrlKey) &&
            !event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === "z"
          ) {
            event.preventDefault();
            undo.current = null;
            nextCaret.current = last.caret;
            setCaret(last.caret);
            setDismissed(true);
            change(last.before);
            return;
          }
          if (open) {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDismissed(true);
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setActive(
                (index + (event.key === "ArrowDown" ? 1 : options.length - 1)) %
                  options.length,
              );
              return;
            }
            if (
              !event.shiftKey &&
              (event.key === "Tab" || event.key === "Enter")
            ) {
              event.preventDefault();
              select(options[index]!.emoji);
              return;
            }
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
    </div>
  );
}
