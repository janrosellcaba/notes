import { useState, type RefObject } from "react";

import { cn } from "../../lib/cn";
import { hashQueryAt, normalizeName, parseQuickTask, type QuickParse } from "../../lib/quickParse";
import type { ItemPriority } from "../../types/api";

export type SmartProject = { id: string; name: string; color: string };

export type SmartTitleHandlers = {
  onProject: (id: string) => void;
  onDue: (iso: string) => void;
  onPriority: (priority: ItemPriority) => void;
};

/** Apply what a parse recognised to the form fields. */
export function applyParse(parsed: QuickParse, handlers: SmartTitleHandlers): void {
  if (parsed.projectId) handlers.onProject(parsed.projectId);
  if (parsed.dueOn) handlers.onDue(parsed.dueOn);
  if (parsed.priority) handlers.onPriority(parsed.priority);
}

/**
 * Title field that understands the quick-capture syntax (see lib/quickParse).
 * A token is consumed as soon as the word is finished: it leaves the title and
 * fills the matching field, so what was understood is always visible and editable.
 * Typing "#" opens project suggestions.
 */
export function SmartTitleInput({
  value,
  onChange,
  projects,
  handlers,
  inputRef,
  className,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  projects: SmartProject[];
  handlers: SmartTitleHandlers;
  inputRef: RefObject<HTMLInputElement | null>;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);

  const hash = hashQueryAt(value, caret);
  const suggestions =
    hash === null
      ? []
      : projects.filter((entry) => normalizeName(entry.name).includes(normalizeName(hash.query))).slice(0, 6);

  function moveCaret(position: number) {
    setCaret(position);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(position, position);
    });
  }

  function change(text: string, position: number) {
    // Only finished words are parsed: the word under the caret may still grow.
    const atEnd = position >= text.length;
    const finished = atEnd && !/\s$/.test(text) ? text.replace(/\S+$/, "") : text;
    const partial = text.slice(finished.length);
    const parsed = parseQuickTask(finished, projects);
    if (parsed.tokens.length === 0) {
      onChange(text);
      setCaret(position);
      return;
    }
    applyParse(parsed, handlers);
    const head = parsed.title ? `${parsed.title} ` : "";
    const next = `${head}${partial}`;
    onChange(next);
    moveCaret(atEnd ? next.length : Math.min(position, next.length));
  }

  function pick(entry: SmartProject) {
    if (hash === null) return;
    handlers.onProject(entry.id);
    const before = value.slice(0, hash.start).replace(/\s+$/, "");
    const after = value.slice(caret).replace(/^\S*\s*/, "");
    const next = [before, after].filter(Boolean).join(" ");
    const spaced = next && !after ? `${next} ` : next;
    onChange(spaced);
    setActive(0);
    moveCaret(before ? before.length + 1 : 0);
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        value={value}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className={className}
        autoComplete="off"
        role="combobox"
        aria-expanded={suggestions.length > 0}
        aria-controls="smart-title-projects"
        onChange={(event) => {
          change(event.target.value, event.target.selectionStart ?? event.target.value.length);
          setActive(0);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
        onKeyDown={(event) => {
          if (suggestions.length === 0) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((index) => (index + step + suggestions.length) % suggestions.length);
          } else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const entry = suggestions[active] ?? suggestions[0];
            if (entry) pick(entry);
          } else if (event.key === "Escape") {
            // Close the list, not the dialog.
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopImmediatePropagation();
            setCaret(-1);
          }
        }}
      />
      {suggestions.length > 0 ? (
        <ul
          id="smart-title-projects"
          role="listbox"
          className="absolute left-0 right-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-[8px] border border-border bg-elevated p-1 shadow-lg"
        >
          {suggestions.map((entry, index) => (
            <li key={entry.id} role="option" aria-selected={index === active}>
              <button
                type="button"
                className={cn(
                  "flex min-h-8 w-full items-center gap-2 rounded-[6px] px-3 text-left text-[13px] hover:bg-interactive",
                  index === active && "bg-interactive",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(entry)}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: entry.color }} />
                {entry.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
