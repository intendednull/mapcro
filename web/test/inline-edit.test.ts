// Codepoint-aware InlineEdit clipping (TD-106): schema limits (`LIMITS.max_name`, `max_scene_name`,
// `max_title`) count Unicode scalar values, not UTF-16 code units, so emoji and astral-plane
// scripts get the full limit without splitting surrogate pairs.

import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/gen/limits";
import { clampInputCodepoints, clipCodepoints } from "../src/ui/InlineEdit";

const wellFormed = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe("clipCodepoints (TD-106)", () => {
  it("preserves ASCII and BMP text up to the boundary and truncates beyond it", () => {
    expect(clipCodepoints("a".repeat(23), LIMITS.max_name)).toBe("a".repeat(23));
    expect(clipCodepoints("a".repeat(24), LIMITS.max_name)).toBe("a".repeat(24));
    expect(clipCodepoints("a".repeat(25), LIMITS.max_name)).toBe("a".repeat(24));
    expect(clipCodepoints("é".repeat(48), LIMITS.max_scene_name)).toBe("é".repeat(48));
    expect(clipCodepoints("é".repeat(49), LIMITS.max_scene_name)).toBe("é".repeat(48));
  });

  it("gives emoji and astral-plane scripts the full codepoint budget (24, 48, 80)", () => {
    const emoji24 = "🔥".repeat(LIMITS.max_name);
    expect(emoji24.length).toBe(48); // 48 UTF-16 units, 24 scalar values
    expect(clipCodepoints(emoji24, LIMITS.max_name)).toBe(emoji24);
    expect([...clipCodepoints("🔥".repeat(25), LIMITS.max_name)]).toHaveLength(24);

    // Mathematical bold astral letters (U+1D400..) + emoji at the 48-codepoint scene boundary.
    const scene48 = "𝐀𝐁𝐂🔥".repeat(12);
    expect([...scene48]).toHaveLength(LIMITS.max_scene_name);
    expect(scene48.length).toBe(96);
    expect(clipCodepoints(scene48, LIMITS.max_scene_name)).toBe(scene48);
    expect(clipCodepoints(`${scene48}𝑍`, LIMITS.max_scene_name)).toBe(scene48);

    // Regional indicator flag pairs (2 scalar values per flag) at the 80-codepoint title boundary.
    const flags80 = "🇺🇳".repeat(40);
    expect([...flags80]).toHaveLength(LIMITS.max_title);
    expect(clipCodepoints(flags80, LIMITS.max_title)).toBe(flags80);
    expect([...clipCodepoints(`${flags80}🔥`, LIMITS.max_title)]).toHaveLength(LIMITS.max_title);
  });

  it("never splits a surrogate pair at the truncation boundary and sanitizes lone surrogates", () => {
    const mixed = `${"x".repeat(23)}🎯extra`;
    const out = clipCodepoints(mixed, LIMITS.max_name);
    expect(out).toBe(`${"x".repeat(23)}🎯`);
    expect([...out]).toHaveLength(24);
    expect(wellFormed(out)).toBe(true);

    for (const raw of ["a\ud83d", "\udc00b", `${"x".repeat(23)}\ud83d🔥`]) {
      const cleaned = clipCodepoints(raw, LIMITS.max_name);
      expect(wellFormed(cleaned)).toBe(true);
      expect([...cleaned].length).toBeLessThanOrEqual(LIMITS.max_name);
    }
  });
});

describe("clampInputCodepoints", () => {
  function fakeInput(value: string, selectionStart: number | null) {
    const state = { value, selectionStart };
    return {
      get value() {
        return state.value;
      },
      set value(v: string) {
        state.value = v;
      },
      get selectionStart() {
        return state.selectionStart;
      },
      setSelectionRange(start: number, _end: number) {
        state.selectionStart = start;
      },
    };
  }

  it("leaves inputs within the codepoint limit untouched", () => {
    const v = "🔥".repeat(24);
    const el = fakeInput(v, v.length);
    clampInputCodepoints(el, 24);
    expect(el.value).toBe(v);
    expect(el.selectionStart).toBe(48);
  });

  it("clamps pasted astral text and keeps the caret on a valid UTF-16 codepoint boundary", () => {
    // Mid-string paste: "A" + "😀😀😀" + "B" with maxLength=4 -> "A😀😀😀", caret stays after the 3rd emoji (UTF-16 index 7).
    const el = fakeInput("A😀😀😀B", 7);
    clampInputCodepoints(el, 4);
    expect(el.value).toBe("A😀😀😀");
    expect(el.selectionStart).toBe(7);
    expect(wellFormed(el.value.slice(0, el.selectionStart!))).toBe(true);

    // End paste exceeding limit: caret clamps cleanly to end of truncated astral string.
    const endEl = fakeInput("🔥".repeat(30), 60);
    clampInputCodepoints(endEl, 24);
    expect([...endEl.value]).toHaveLength(24);
    expect(endEl.selectionStart).toBe(48);
  });
});
