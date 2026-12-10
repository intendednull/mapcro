import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemo, demoRefusal } from "../src/core/api";
import { askStartAt, takeStartAt } from "../src/core/device";

describe("demo API helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps refusal statuses to friendly messages", () => {
    expect(demoRefusal(429, "rate_limited")).toContain("Too many boards");
    expect(demoRefusal(507)).toContain("full");
    expect(demoRefusal(503, "demo_unavailable")).toContain("unavailable");
    expect(demoRefusal(500)).toContain("Try again");
  });

  it("returns friendly offline error when fetch rejects", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("net"))));
    expect(await createDemo()).toEqual({ error: "Offline. Try again." });
  });

  it("returns friendly rate-limit error on 429", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 })),
    );
    const res = await createDemo();
    expect("error" in res && res.error).toContain("Too many boards");
  });
});

describe("one-shot start timestamp (askStartAt / takeStartAt)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stores and consumes a timestamp once for the matching board", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });

    askStartAt("boardA", 730);
    expect(takeStartAt("boardB")).toBeUndefined();
    expect(takeStartAt("boardA")).toBe(730);
    expect(takeStartAt("boardA")).toBeUndefined();
  });
});
