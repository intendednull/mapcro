// Instant chrome hover tips (TD-46): placement & viewport clamping, key-hint parsing, target and
// boundary resolution, reactive `data-tip` updates, touch suppression, and GameTooltip coexistence.

import { describe, expect, it, vi } from "vitest";
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/" + "solid.js"));
import { createEffect, createRoot, onCleanup } from "solid-js";
import {
  CHROME_TIP_HIDE_EVENT,
  GAME_TIP_EVENT,
  computeTipPosition,
  createChromeTipController,
  findTipTarget,
  parseTipText,
} from "../src/ui/ChromeTip";

type FakeElOptions = {
  tip?: string | null;
  classes?: string[];
  testid?: string;
  tagName?: string;
  parent?: FakeEl | null;
  connected?: boolean;
  hovered?: boolean;
  focusVisible?: boolean;
  hidden?: boolean;
};

class FakeEl {
  tagName: string;
  parentNode: FakeEl | null;
  parentElement: FakeEl | null;
  isConnected: boolean;
  hidden: boolean;
  private tip: string | null;
  private classes: Set<string>;
  private testid: string | undefined;
  hovered: boolean;
  focusVisible: boolean;

  constructor(opts: FakeElOptions = {}) {
    this.tagName = (opts.tagName ?? "BUTTON").toUpperCase();
    this.parentNode = opts.parent ?? null;
    this.parentElement = opts.parent ?? null;
    this.isConnected = opts.connected ?? true;
    this.hidden = opts.hidden ?? false;
    this.tip = opts.tip === undefined ? null : opts.tip;
    this.classes = new Set(opts.classes ?? []);
    this.testid = opts.testid;
    this.hovered = opts.hovered ?? false;
    this.focusVisible = opts.focusVisible ?? false;
  }

  setTip(v: string | null) {
    this.tip = v;
  }

  getAttribute(name: string): string | null {
    if (name === "data-tip") return this.tip;
    if (name === "data-testid") return this.testid ?? null;
    return null;
  }

  matches(sel: string): boolean {
    if (sel === ":hover") return this.hovered;
    if (sel === ":focus-visible") return this.focusVisible;
    if (sel === "[data-tip]") return this.tip !== null;
    if (sel === ".gt-anchor") return this.classes.has("gt-anchor");
    if (sel === "[data-testid=game-tooltip-float]") return this.testid === "game-tooltip-float";
    if (sel === "[data-testid=hero-build]") return this.testid === "hero-build";
    return false;
  }

  closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  contains(other: unknown): boolean {
    let cur = other as FakeEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
}

class FakeTarget {
  listeners = new Map<string, Set<EventListener>>();
  addEventListener(type: string, fn: EventListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: EventListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(ev as unknown as Event);
  }
  totalListeners() {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  cb: MutationCallback;
  targets: Node[] = [];
  disconnected = false;
  constructor(cb: MutationCallback) {
    this.cb = cb;
    FakeMutationObserver.instances.push(this);
  }
  observe(target: Node) {
    this.targets.push(target);
  }
  disconnect() {
    this.disconnected = true;
    this.targets = [];
  }
  trigger() {
    if (!this.disconnected) this.cb([], this as unknown as MutationObserver);
  }
  static notify(target: unknown) {
    for (const inst of [...FakeMutationObserver.instances]) {
      if (!inst.disconnected && inst.targets.includes(target as Node)) inst.trigger();
    }
  }
  static reset() {
    FakeMutationObserver.instances = [];
  }
}

describe("computeTipPosition (TD-46)", () => {
  const vp = { width: 1280, height: 720 };

  it("places centered above the anchor when there is room", () => {
    const pos = computeTipPosition(
      { left: 600, top: 300, right: 640, bottom: 332, width: 40, height: 32 },
      { width: 100, height: 28 },
      vp,
    );
    expect(pos).toEqual({ left: 570, top: 264, placement: "top" });
  });

  it("flips below the anchor near the top edge (header / topbar controls)", () => {
    const pos = computeTipPosition(
      { left: 200, top: 6, right: 240, bottom: 38, width: 40, height: 32 },
      { width: 100, height: 28 },
      vp,
    );
    expect(pos).toEqual({ left: 170, top: 46, placement: "bottom" });
  });

  it("clamps cleanly inside [8, vw - w - 8] × [8, vh - h - 8] at all four corners", () => {
    const tip = { width: 140, height: 30 };
    const tl = computeTipPosition({ left: 0, top: 0, right: 28, bottom: 28, width: 28, height: 28 }, tip, vp);
    expect(tl).toEqual({ left: 8, top: 36, placement: "bottom" });

    const tr = computeTipPosition({ left: 1252, top: 2, right: 1280, bottom: 30, width: 28, height: 28 }, tip, vp);
    expect(tr).toEqual({ left: 1132, top: 38, placement: "bottom" });

    const bl = computeTipPosition({ left: 0, top: 684, right: 28, bottom: 716, width: 28, height: 32 }, tip, vp);
    expect(bl).toEqual({ left: 8, top: 646, placement: "top" });

    const br = computeTipPosition({ left: 1252, top: 684, right: 1280, bottom: 716, width: 28, height: 32 }, tip, vp);
    expect(br).toEqual({ left: 1132, top: 646, placement: "top" });
  });

  it("clamps gracefully on narrow viewports (800×600 and 390×844) and oversized tips", () => {
    const narrow = computeTipPosition(
      { left: 760, top: 560, right: 796, bottom: 592, width: 36, height: 32 },
      { width: 180, height: 28 },
      { width: 800, height: 600 },
    );
    expect(narrow.left).toBe(612);
    expect(narrow.left + 180).toBeLessThanOrEqual(792);
    expect(narrow.top).toBe(524);

    const huge = computeTipPosition(
      { left: 100, top: 10, right: 140, bottom: 580, width: 40, height: 570 },
      { width: 400, height: 40 },
      { width: 390, height: 600 },
    );
    expect(huge.left).toBe(8);
    expect(huge.top).toBeGreaterThanOrEqual(8);
    expect(huge.top + 40).toBeLessThanOrEqual(592);
  });
});

describe("parseTipText (TD-46)", () => {
  it("parses bracketed and parenthesized key hints while preserving delimiters", () => {
    expect(parseTipText("Select [V]")).toEqual({ label: "Select", keys: ["V"], open: "[", close: "]" });
    expect(parseTipText("Vision [1 2 3]")).toEqual({ label: "Vision", keys: ["1", "2", "3"], open: "[", close: "]" });
    expect(parseTipText("Close (Esc)")).toEqual({ label: "Close", keys: ["Esc"], open: "(", close: ")" });
    expect(parseTipText("Play (Space)")).toEqual({ label: "Play", keys: ["Space"], open: "(", close: ")" });
    expect(parseTipText("Undo (Ctrl+Z)")).toEqual({ label: "Undo", keys: ["Ctrl+Z"], open: "(", close: ")" });
  });

  it("keeps plain labels and non-key parentheses untouched", () => {
    expect(parseTipText("Replay file (.dem)")).toEqual({ label: "Replay file (.dem)", keys: null, open: "", close: "" });
    expect(parseTipText("Shop (Hidden King)")).toEqual({ label: "Shop (Hidden King)", keys: null, open: "", close: "" });
    expect(parseTipText("All builds")).toEqual({ label: "All builds", keys: null, open: "", close: "" });
    expect(parseTipText("[V]")).toEqual({ label: "[V]", keys: null, open: "", close: "" });
  });
});

describe("findTipTarget boundaries (TD-46)", () => {
  it("resolves nearest [data-tip], stops at empty boundaries and .gt-anchor boundaries", () => {
    const slot = new FakeEl({ tip: "Coach, Haze" });
    const buildCol = new FakeEl({ tip: "", parent: slot, testid: "hero-build" });
    const emptyInsideBuild = new FakeEl({ parent: buildCol });
    expect(findTipTarget(emptyInsideBuild as unknown as EventTarget)).toBeNull();

    const hoverWrap = new FakeEl({ classes: ["gt-anchor"], parent: slot });
    const richUlt = new FakeEl({ parent: hoverWrap });
    expect(findTipTarget(richUlt as unknown as EventTarget)).toBeNull();

    const fallbackItem = new FakeEl({ tip: "Infuser", parent: hoverWrap });
    expect(findTipTarget(fallbackItem as unknown as EventTarget)).toEqual({ el: fallbackItem, text: "Infuser" });

    const float = new FakeEl({ testid: "game-tooltip-float" });
    const insideFloat = new FakeEl({ tip: "Spirit Power", parent: float });
    expect(findTipTarget(insideFloat as unknown as EventTarget)).toBeNull();

    const detached = new FakeEl({ tip: "Gone", connected: false });
    expect(findTipTarget(detached as unknown as EventTarget)).toBeNull();
  });
});

describe("createChromeTipController (TD-46)", () => {
  function setup() {
    FakeMutationObserver.reset();
    let clock = 1000;
    const doc = new FakeTarget();
    const win = new FakeTarget();
    let floatCount = 0;
    const ctrl = createChromeTipController({
      doc: Object.assign(doc, { querySelectorAll: () => Array.from({ length: floatCount }) as unknown as NodeListOf<Element> }),
      win: Object.assign(win, { innerWidth: 1280, innerHeight: 720 }),
      now: () => clock,
      MutationObserver: FakeMutationObserver as unknown as typeof MutationObserver,
    });
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      createEffect(() => {
        const cur = ctrl.active();
        if (!cur) return;
        onCleanup(ctrl.observeActive(cur));
      });
      onCleanup(ctrl.attach());
    });
    return {
      ctrl,
      doc,
      win,
      advance: (ms: number) => { clock += ms; },
      setFloatCount: (n: number) => { floatCount = n; },
      dispose,
    };
  }

  it("shows immediately on mouse hover, tracks live data-tip updates while hovered and after toggle click", () => {
    const h = setup();
    const play = new FakeEl({ tip: "Play (Space)", hovered: true });

    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: play });
    expect(h.ctrl.active()).toEqual({ el: play, text: "Play (Space)", source: "pointer" });

    // Keyboard shortcut toggles Play -> Pause while hovered.
    play.setTip("Pause (Space)");
    FakeMutationObserver.notify(play);
    expect(h.ctrl.active()).toEqual({ el: play, text: "Pause (Space)", source: "pointer" });

    // Mouse click on toggle: pointerdown hides immediately, click mutates data-tip while still hovered.
    h.win.dispatch("pointerdown", { pointerType: "mouse", target: play });
    expect(h.ctrl.active()).toBeNull();
    play.setTip("Play (Space)");
    FakeMutationObserver.notify(play);
    expect(h.ctrl.active()).toEqual({ el: play, text: "Play (Space)", source: "pointer" });

    // Leaving hides immediately.
    play.hovered = false;
    h.doc.dispatch("pointerout", { pointerType: "mouse", target: play, relatedTarget: null });
    expect(h.ctrl.active()).toBeNull();

    // Clicking a non-toggle button does not leave the tip stuck open.
    const pen = new FakeEl({ tip: "Pen [P]", hovered: true });
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: pen });
    expect(h.ctrl.active()?.text).toBe("Pen [P]");
    h.win.dispatch("pointerdown", { pointerType: "mouse", target: pen });
    expect(h.ctrl.active()).toBeNull();

    h.dispose();
    expect(h.doc.totalListeners()).toBe(0);
    expect(h.win.totalListeners()).toBe(0);
  });

  it("suppresses touch taps and synthetic follow-up hover/focus events", () => {
    const h = setup();
    const btn = new FakeEl({ tip: "Undo", focusVisible: true });

    h.win.dispatch("pointerdown", { pointerType: "touch", target: btn });
    h.doc.dispatch("pointerover", { pointerType: "touch", buttons: 0, target: btn });
    expect(h.ctrl.active()).toBeNull();

    // Synthetic mouse/focus right after touch is still suppressed.
    h.advance(100);
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: btn });
    h.doc.dispatch("focusin", { target: btn });
    expect(h.ctrl.active()).toBeNull();

    // After guard window, real mouse hover works again.
    h.advance(700);
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: btn });
    expect(h.ctrl.active()?.text).toBe("Undo");
    h.dispose();
  });

  it("shows on :focus-visible, ignores non-visible focus, and dismisses on Escape without blocking propagation", () => {
    const h = setup();
    const btn = new FakeEl({ tip: "Comments", focusVisible: false });
    h.doc.dispatch("focusin", { target: btn });
    expect(h.ctrl.active()).toBeNull();

    btn.focusVisible = true;
    h.doc.dispatch("focusin", { target: btn });
    expect(h.ctrl.active()).toEqual({ el: btn, text: "Comments", source: "focus" });

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    h.win.dispatch("keydown", { key: "Escape", preventDefault, stopPropagation });
    expect(h.ctrl.active()).toBeNull();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    h.dispose();
  });

  it("coexists cleanly with GameTooltip and hides on reset/disconnect", () => {
    const h = setup();
    const btn = new FakeEl({ tip: "All builds" });
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: btn });
    expect(h.ctrl.active()?.text).toBe("All builds");

    // GameTooltip opens -> ChromeTip hides and stays suppressed until GameTooltip closes.
    h.doc.dispatch(GAME_TIP_EVENT, { detail: true });
    expect(h.ctrl.active()).toBeNull();
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: btn });
    expect(h.ctrl.active()).toBeNull();

    h.doc.dispatch(GAME_TIP_EVENT, { detail: false });
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: btn });
    expect(h.ctrl.active()?.text).toBe("All builds");

    // Hide event clears immediately.
    h.doc.dispatch(CHROME_TIP_HIDE_EVENT);
    expect(h.ctrl.active()).toBeNull();

    // Disconnect of active anchor hides immediately.
    const parent = new FakeEl({});
    const child = new FakeEl({ tip: "Dismiss", parent });
    h.doc.dispatch("pointerover", { pointerType: "mouse", buttons: 0, target: child });
    expect(h.ctrl.active()?.text).toBe("Dismiss");
    child.isConnected = false;
    FakeMutationObserver.notify(parent);
    expect(h.ctrl.active()).toBeNull();

    h.dispose();
  });
});
