// Instant chrome hover tips (TD-46): a single root portal driven by `data-tip` attributes and
// delegated listeners, so controls need no wrapper spans (preserving direct-child CSS and TD-53
// zero-churn playback). Coexists with GameTooltip (suppressed whenever a game tooltip float is
// mounted) and stays silent on touch taps.

import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { Portal } from "solid-js/web";

export const CHROME_TIP_HIDE_EVENT = "mapcro:chrometip-hide";
export const GAME_TIP_EVENT = "mapcro:gametip";

export interface TipRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TipSize {
  width: number;
  height: number;
}

export interface TipPosition {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

export interface ParsedTip {
  label: string;
  keys: string[] | null;
  open: "[" | "(" | "";
  close: "]" | ")" | "";
}

export type ActiveTip = { el: Element; text: string; source: "pointer" | "focus" };

const KEY_TOKEN = /^(?:[A-Z0-9]|F[1-9]|F1[0-2]|Esc|Space|Tab|Enter|Del|Backspace|Home|End|PgUp|PgDn|Up|Down|Left|Right|Shift|Ctrl|Alt|Cmd|Meta|[←→↑↓+-])(?:\+(?:[A-Z0-9]|F[1-9]|F1[0-2]|Esc|Space|Tab|Enter|Del|[←→↑↓+-]))*$/;
const BARE_PAREN_CHAR = /^[A-Z0-9+-]$/;
const TOUCH_GUARD_MS = 650;

/** Split a trailing shortcut hint like `"Select [V]"`, `"Vision [1 2 3]"`, or `"Close (Esc)"`
 * into label + keycap tokens while rejecting non-key parens like `"Replay file (.dem)"`,
 * `"Game (2)"`, or `"Push (B)"`. */
export function parseTipText(raw: string): ParsedTip {
  const trimmed = raw.trim();
  const match = /^(.*\S)\s+(\[([^\]]+)\]|\(([^)]+)\))$/.exec(trimmed);
  if (!match) return { label: trimmed, keys: null, open: "", close: "" };
  const bracketed = match[3];
  const inner = (bracketed ?? match[4] ?? "").trim();
  const tokens = inner ? inner.split(/\s+/) : [];
  if (tokens.length === 0 || tokens.length > 4 || !tokens.every((t) => KEY_TOKEN.test(t))) {
    return { label: trimmed, keys: null, open: "", close: "" };
  }
  // Parenthesized hints must be a single named key or modifier chord so user-entered names like
  // "Game (2)" or "Push (B)" stay plain text; bracketed hints allow single-char keys like "[V]".
  if (bracketed == null && (tokens.length !== 1 || BARE_PAREN_CHAR.test(tokens[0]!))) {
    return { label: trimmed, keys: null, open: "", close: "" };
  }
  return {
    label: match[1]!,
    keys: tokens,
    open: bracketed != null ? "[" : "(",
    close: bracketed != null ? "]" : ")",
  };
}

/** Place the tooltip centered above the anchor when it fits, else below, clamped cleanly inside
 * `[margin, vw - w - margin]` × `[margin, vh - h - margin]`. */
export function computeTipPosition(
  anchor: TipRect,
  tip: TipSize,
  viewport: TipSize,
  margin = 8,
  gap = 8,
): TipPosition {
  const maxLeft = Math.max(margin, viewport.width - tip.width - margin);
  const idealLeft = anchor.left + anchor.width / 2 - tip.width / 2;
  const left = Math.round(Math.max(margin, Math.min(maxLeft, idealLeft)));

  const maxTop = Math.max(margin, viewport.height - tip.height - margin);
  const aboveTop = anchor.top - gap - tip.height;
  const belowTop = anchor.bottom + gap;
  const fitsAbove = aboveTop >= margin;
  const fitsBelow = belowTop + tip.height <= viewport.height - margin;

  let placement: "top" | "bottom";
  let rawTop: number;
  if (fitsAbove) {
    placement = "top";
    rawTop = aboveTop;
  } else if (fitsBelow) {
    placement = "bottom";
    rawTop = belowTop;
  } else {
    const spaceAbove = anchor.top - margin;
    const spaceBelow = viewport.height - margin - anchor.bottom;
    placement = spaceAbove >= spaceBelow ? "top" : "bottom";
    rawTop = placement === "top" ? aboveTop : belowTop;
  }

  const top = Math.round(Math.max(margin, Math.min(maxTop, rawTop)));
  return { left, top, placement };
}

function asElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  if ("closest" in target && typeof (target as Element).closest === "function") return target as Element;
  if ("parentElement" in target) return (target as Node).parentElement;
  return null;
}

function containsTarget(el: Element, target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  if (el === target) return true;
  return typeof el.contains === "function" && el.contains(target as Node);
}

/** Resolve the nearest `[data-tip]` element for an event target, respecting empty-string tip
 * boundaries (`data-tip=""`), `.gt-anchor` (`GameTooltip`) boundaries, and nested text editors. */
export function findTipTarget(target: EventTarget | null): { el: Element; text: string } | null {
  const start = asElement(target);
  if (!start || start.closest("[data-testid=game-tooltip-float]")) return null;
  const el = start.closest("[data-tip]");
  if (!el || !el.isConnected) return null;
  if (el !== start && isTextEditor(start)) return null;
  const gtAnchor = start.closest(".gt-anchor");
  if (gtAnchor && !gtAnchor.contains(el)) return null;
  const text = el.getAttribute("data-tip")?.trim() ?? "";
  if (!text) return null;
  return { el, text };
}

function isFocusVisible(el: Element, target: EventTarget | null): boolean {
  try {
    if (el.matches(":focus-visible")) return true;
    const t = asElement(target);
    if (t && t.matches(":focus-visible")) return true;
  } catch {
    return false;
  }
  return false;
}

function isHovered(el: Element): boolean {
  try {
    return el.matches(":hover");
  } catch {
    return false;
  }
}

function isTextEditor(target: EventTarget | null): boolean {
  const el = asElement(target) as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return type !== "button" && type !== "submit" && type !== "reset" && type !== "checkbox" && type !== "radio" && type !== "range" && type !== "color" && type !== "file";
  }
  return false;
}

export interface ChromeTipEnv {
  doc: Pick<Document, "addEventListener" | "removeEventListener" | "querySelectorAll">;
  win: Pick<Window, "addEventListener" | "removeEventListener" | "innerWidth" | "innerHeight">;
  now?: () => number;
  MutationObserver?: typeof MutationObserver;
}

/** Delegated controller for `<ChromeTip />`, usable directly in unit tests with mock DOM hosts. */
export function createChromeTipController(env?: ChromeTipEnv) {
  const [active, setActive] = createSignal<ActiveTip | null>(null);
  let gameTips = 0;
  let pendingTarget: Element | null = null;
  let lastTouchAt = -Infinity;
  let pressedAnchor: Element | null = null;
  let pressedText: string | null = null;
  let pressedObserver: MutationObserver | undefined;
  let onResizeHook: (() => void) | undefined;

  const now = () => env?.now?.() ?? performance.now();
  const getObserver = () => env?.MutationObserver ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);

  const clearPressed = () => {
    pressedObserver?.disconnect();
    pressedObserver = undefined;
    pressedAnchor = null;
    pressedText = null;
  };

  const hide = () => {
    setActive(null);
  };

  const show = (el: Element, text: string, source: "pointer" | "focus") => {
    if (gameTips > 0) return;
    clearPressed();
    const cur = untrack(active);
    if (cur && cur.el === el && cur.text === text && cur.source === source) return;
    setActive({ el, text, source });
  };

  const attach = (onResize?: () => void) => {
    const doc = env?.doc ?? document;
    const win = env?.win ?? window;
    onResizeHook = onResize;
    gameTips = doc.querySelectorAll("[data-testid=game-tooltip-float]").length;

    const onPointerOver = (e: Event) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "touch") {
        lastTouchAt = now();
        pendingTarget = null;
        clearPressed();
        hide();
        return;
      }
      if (now() - lastTouchAt < TOUCH_GUARD_MS) return;
      if (pe.buttons) return;
      const hit = findTipTarget(pe.target);
      if (!hit) {
        pendingTarget = null;
        clearPressed();
        if (active()?.source === "pointer") hide();
        return;
      }
      if (gameTips > 0) {
        // pointerover on the next control can arrive before the previous GameTooltip's
        // non-bubbling pointerleave unmounts TipFloat; remember it until gameTips drops to 0.
        pendingTarget = hit.el;
        return;
      }
      pendingTarget = null;
      if (pressedAnchor && pressedAnchor !== hit.el) clearPressed();
      show(hit.el, hit.text, "pointer");
    };

    const onPointerOut = (e: Event) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "touch") return;
      if (pendingTarget && !containsTarget(pendingTarget, pe.relatedTarget)) {
        pendingTarget = null;
      }
      if (pressedAnchor && !containsTarget(pressedAnchor, pe.relatedTarget)) {
        clearPressed();
      }
      const cur = active();
      if (!cur || cur.source !== "pointer") return;
      if (containsTarget(cur.el, pe.relatedTarget)) return;
      const next = findTipTarget(pe.relatedTarget);
      if (next && gameTips === 0) show(next.el, next.text, "pointer");
      else hide();
    };

    const onPointerDown = (e: Event) => {
      const pe = e as PointerEvent;
      pendingTarget = null;
      if (pe.pointerType === "touch") {
        lastTouchAt = now();
        clearPressed();
        hide();
        return;
      }
      const cur = active();
      clearPressed();
      if (pe.button === 0 && cur && cur.source === "pointer" && containsTarget(cur.el, pe.target)) {
        // Hide immediately on press so drags/menus never overlap, while still showing live tip
        // updates if clicking a toggle mutates `data-tip` while the pointer stays hovered.
        const anchor = cur.el;
        const before = cur.text;
        pressedAnchor = anchor;
        pressedText = before;
        const MO = getObserver();
        if (MO) {
          pressedObserver = new MO(() => {
            if (pressedAnchor !== anchor || !anchor.isConnected) {
              clearPressed();
              return;
            }
            const next = anchor.getAttribute("data-tip")?.trim() ?? "";
            if (next && next !== pressedText && gameTips === 0 && isHovered(anchor)) {
              clearPressed();
              show(anchor, next, "pointer");
            }
          });
          pressedObserver.observe(anchor, { attributes: true, attributeFilter: ["data-tip"] });
        }
      }
      hide();
    };

    const onFocusIn = (e: Event) => {
      const fe = e as FocusEvent;
      if (now() - lastTouchAt < TOUCH_GUARD_MS) return;
      if (gameTips > 0) return;
      const hit = findTipTarget(fe.target);
      if (!hit) {
        if (active()?.source === "focus") hide();
        return;
      }
      if (!isFocusVisible(hit.el, fe.target)) return;
      show(hit.el, hit.text, "focus");
    };

    const onFocusOut = (e: Event) => {
      const fe = e as FocusEvent;
      const cur = active();
      if (!cur || cur.source !== "focus") return;
      if (containsTarget(cur.el, fe.relatedTarget)) return;
      hide();
    };

    const onKeyDown = (e: Event) => {
      if ((e as KeyboardEvent).key === "Escape") {
        // Never preventDefault/stopPropagation so Escape still closes open dialogs/sheets.
        pendingTarget = null;
        clearPressed();
        hide();
      }
    };

    const onDismiss = () => {
      pendingTarget = null;
      clearPressed();
      hide();
    };

    const onClick = () => {
      queueMicrotask(clearPressed);
    };

    const onResizeEvent = () => {
      onResizeHook?.();
    };

    const onGameTip = (e: Event) => {
      const open = (e as CustomEvent<boolean>).detail;
      gameTips = open ? gameTips + 1 : Math.max(0, gameTips - 1);
      if (gameTips > 0) {
        clearPressed();
        hide();
      } else if (pendingTarget) {
        const target = pendingTarget;
        pendingTarget = null;
        if (target.isConnected && isHovered(target)) {
          const hit = findTipTarget(target);
          if (hit) show(hit.el, hit.text, "pointer");
        }
      }
    };

    doc.addEventListener("pointerover", onPointerOver);
    doc.addEventListener("pointerout", onPointerOut);
    win.addEventListener("pointerdown", onPointerDown, true);
    win.addEventListener("pointercancel", onDismiss, true);
    win.addEventListener("click", onClick);
    doc.addEventListener("focusin", onFocusIn);
    doc.addEventListener("focusout", onFocusOut);
    win.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("input", onDismiss, true);
    win.addEventListener("scroll", onDismiss, true);
    win.addEventListener("resize", onResizeEvent);
    win.addEventListener("blur", onDismiss);
    doc.addEventListener("mouseleave", onDismiss);
    doc.addEventListener(GAME_TIP_EVENT, onGameTip);
    doc.addEventListener(CHROME_TIP_HIDE_EVENT, onDismiss);

    return () => {
      pendingTarget = null;
      clearPressed();
      doc.removeEventListener("pointerover", onPointerOver);
      doc.removeEventListener("pointerout", onPointerOut);
      win.removeEventListener("pointerdown", onPointerDown, true);
      win.removeEventListener("pointercancel", onDismiss, true);
      win.removeEventListener("click", onClick);
      doc.removeEventListener("focusin", onFocusIn);
      doc.removeEventListener("focusout", onFocusOut);
      win.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("input", onDismiss, true);
      win.removeEventListener("scroll", onDismiss, true);
      win.removeEventListener("resize", onResizeEvent);
      win.removeEventListener("blur", onDismiss);
      doc.removeEventListener("mouseleave", onDismiss);
      doc.removeEventListener(GAME_TIP_EVENT, onGameTip);
      doc.removeEventListener(CHROME_TIP_HIDE_EVENT, onDismiss);
    };
  };

  /** Observe the active anchor's `data-tip`/`hidden`, shallow ancestor disconnects, and hidden build columns. */
  const observeActive = (cur: ActiveTip) => {
    const MO = getObserver();
    if (!MO) return () => {};

    const attrMo = new MO(() => {
      if (!cur.el.isConnected || (cur.el as HTMLElement).hidden) {
        hide();
        return;
      }
      const next = cur.el.getAttribute("data-tip")?.trim() ?? "";
      if (!next) {
        hide();
        return;
      }
      if (next !== cur.text) setActive({ el: cur.el, text: next, source: cur.source });
    });
    attrMo.observe(cur.el, { attributes: true, attributeFilter: ["data-tip", "hidden"] });

    const disconnectMo = new MO(() => {
      if (!cur.el.isConnected) hide();
    });
    for (let parent = cur.el.parentNode; parent && parent !== (env?.doc ?? document); parent = parent.parentNode) {
      disconnectMo.observe(parent, { childList: true });
    }

    const buildCol = cur.el.closest("[data-testid=hero-build]");
    let hiddenMo: MutationObserver | undefined;
    if (buildCol) {
      hiddenMo = new MO(() => {
        if ((buildCol as HTMLElement).hidden) hide();
      });
      hiddenMo.observe(buildCol, { attributes: true, attributeFilter: ["hidden"] });
    }

    return () => {
      attrMo.disconnect();
      disconnectMo.disconnect();
      hiddenMo?.disconnect();
    };
  };

  return { active, hide, attach, observeActive };
}

export function ChromeTip() {
  const ctrl = createChromeTipController();
  let tipEl: HTMLDivElement | undefined;

  const place = (anchor: Element, el: HTMLDivElement) => {
    if (!anchor.isConnected) {
      ctrl.hide();
      return;
    }
    const anchorRect = anchor.getBoundingClientRect();
    if (anchorRect.width === 0 && anchorRect.height === 0) {
      ctrl.hide();
      return;
    }
    // Reset to (0, 0) before measuring so a previous right-edge position never constrains wrapping.
    el.style.left = "0px";
    el.style.top = "0px";
    const pos = computeTipPosition(
      anchorRect,
      el.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
    );
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.dataset.placement = pos.placement;
    el.style.visibility = "visible";
  };

  createEffect(() => {
    const cur = ctrl.active();
    if (!cur) return;
    if (tipEl) place(cur.el, tipEl);
    onCleanup(ctrl.observeActive(cur));
  });

  onMount(() => {
    onCleanup(
      ctrl.attach(() => {
        const cur = ctrl.active();
        if (cur && tipEl) place(cur.el, tipEl);
      }),
    );
  });

  const parsed = () => {
    const cur = ctrl.active();
    return cur ? parseTipText(cur.text) : null;
  };

  return (
    <Show when={ctrl.active()}>
      <Portal>
        <div
          ref={(el) => {
            tipEl = el;
            onCleanup(() => {
              if (tipEl === el) tipEl = undefined;
            });
          }}
          class="chrome-tip"
          role="tooltip"
          data-testid="chrome-tip"
          style={{ left: "0px", top: "0px", visibility: "hidden" }}
        >
          <Show when={parsed()}>
            {(p) => (
              <>
                <span class="chrome-tip-label">{p().label}</span>
                <Show when={p().keys}>
                  {(keys) => (
                    <>
                      <span class="chrome-tip-sr">{` ${p().open}`}</span>
                      <span class="chrome-tip-keys">
                        <For each={keys()}>
                          {(k, i) => (
                            <>
                              <Show when={i() > 0}><span class="chrome-tip-sr">{" "}</span></Show>
                              <kbd class="chrome-tip-key">{k}</kbd>
                            </>
                          )}
                        </For>
                      </span>
                      <span class="chrome-tip-sr">{p().close}</span>
                    </>
                  )}
                </Show>
              </>
            )}
          </Show>
        </div>
      </Portal>
    </Show>
  );
}
