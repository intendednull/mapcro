// Text edited where it's shown: click to type, Enter or leaving commits, Escape cancels.

import { type JSX, Show, createMemo, createSignal } from "solid-js";
import { cx } from "../ui/cx";

/** Sanitize lone surrogates to U+FFFD and cap at `maxLength` Unicode scalar values (`TD-106`). */
export function clipCodepoints(text: string, maxLength?: number): string {
  const clean = text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\ufffd");
  if (maxLength === undefined) return clean;
  if (maxLength <= 0) return "";
  const cps = [...clean];
  return cps.length <= maxLength ? clean : cps.slice(0, maxLength).join("");
}

export interface CodepointInputLike {
  value: string;
  selectionStart: number | null;
  setSelectionRange?: (start: number, end: number) => void;
}

/** Clamp an input's value to `maxLength` codepoints while keeping the caret on a codepoint boundary. */
export function clampInputCodepoints(el: CodepointInputLike, maxLength?: number): void {
  const raw = el.value;
  const next = clipCodepoints(raw, maxLength);
  if (next === raw) return;
  const caretRaw = el.selectionStart;
  const caretCps = caretRaw == null ? undefined : [...clipCodepoints(raw.slice(0, caretRaw))].length;
  el.value = next;
  if (caretCps !== undefined && el.setSelectionRange) {
    const nextCps = [...next];
    const clampedUnits = nextCps.slice(0, Math.min(caretCps, nextCps.length)).join("").length;
    try {
      el.setSelectionRange(clampedUnits, clampedUnits);
    } catch {
      // Input types without selection support ignore setSelectionRange.
    }
  }
}

export function InlineEdit(p: {
  value: string;
  /** Shown when the value is empty. */
  placeholder?: string;
  editable: boolean;
  maxLength?: number;
  class?: string;
  label: string;
  testid?: string;
  /** Return false to keep the editor open (the text didn't parse). */
  onCommit: (text: string) => boolean | void;
  onEditing?: (editing: boolean) => void;
  display?: (v: string) => JSX.Element;
  /** Hands back a function that opens the editor, so a larger target can start the edit. */
  bindOpen?: (open: () => void) => void;
}) {
  const [editing, setEditing] = createSignal(false);
  const [bad, setBad] = createSignal(false);
  // The handlers read these memos, never `p.value` or `p.editable` themselves: a caller's
  // expression prop (`a ? b : c`, `a && b`) compiles to a getter that makes a memo on each read,
  // and read from an event handler, outside any owner, that memo is never disposed (Solid warns
  // "computations created outside a `createRoot`"; QA 2026-11-08). These are made once, here.
  const value = createMemo(() => p.value);
  const editable = createMemo(() => p.editable);
  const maxLength = createMemo(() => p.maxLength);
  const open = () => {
    if (!editable()) return;
    setBad(false);
    setEditing(true);
    p.onEditing?.(true);
  };
  p.bindOpen?.(() => !editing() && open());
  const close = () => {
    setEditing(false);
    p.onEditing?.(false);
  };
  const commit = (el: HTMLInputElement) => {
    if (!editing()) return;
    const text = clipCodepoints(el.value, maxLength());
    if (el.value !== text) el.value = text;
    if (text !== value() && p.onCommit(text) === false) {
      setBad(true);
      return;
    }
    close();
  };
  return (
    <Show
      when={editing()}
      fallback={
        <span
          class={cx("ie", p.class, editable() && "editable", !value() && "empty")}
          data-testid={p.testid}
          role={editable() ? "button" : undefined}
          tabIndex={editable() ? 0 : undefined}
          onClick={open}
          onKeyDown={(e) => e.key === "Enter" && open()}
        >
          {value() ? (p.display ? p.display(value()) : value()) : (p.placeholder ?? "")}
        </span>
      }
    >
      <input
        class={cx("ie-input", p.class, bad() && "bad")}
        data-testid={p.testid && `${p.testid}-input`}
        aria-label={p.label}
        value={value()}
        size={Math.max(4, [...value()].length + 1)}
        ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
        onInput={(e) => {
          if (!(e as InputEvent).isComposing) clampInputCodepoints(e.currentTarget, maxLength());
        }}
        onCompositionEnd={(e) => clampInputCodepoints(e.currentTarget, maxLength())}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit(e.currentTarget);
          if (e.key === "Escape") close();
        }}
        onBlur={(e) => (bad() ? close() : commit(e.currentTarget))}
      />
    </Show>
  );
}
