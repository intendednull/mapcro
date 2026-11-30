// Shared toast state & timer behaviour (TD-38): 6 s auto-dismiss, timer reset on new message,
// immediate clear, and cleanup on owner unmount.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/" + "solid.js"));
import { createRoot } from "solid-js";
import { TOAST_MS, createToast } from "../src/ui/Toast";

describe("createToast (TD-38)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows a message with optional action and auto-dismisses after TOAST_MS (6 s)", () => {
    createRoot((dispose) => {
      const toast = createToast();
      expect(toast.current()).toBeUndefined();

      const run = vi.fn();
      toast.show("Scene cleared", { label: "Undo", run });
      expect(toast.current()?.text).toBe("Scene cleared");
      expect(toast.current()?.action?.label).toBe("Undo");

      vi.advanceTimersByTime(TOAST_MS - 1);
      expect(toast.current()?.text).toBe("Scene cleared");

      vi.advanceTimersByTime(1);
      expect(toast.current()).toBeUndefined();
      dispose();
    });
  });

  it("resets the auto-dismiss timer when a new message replaces the current one", () => {
    createRoot((dispose) => {
      const toast = createToast();
      toast.show("First");
      vi.advanceTimersByTime(4000);
      expect(toast.current()?.text).toBe("First");

      toast.show("Second");
      vi.advanceTimersByTime(4000);
      expect(toast.current()?.text).toBe("Second");

      vi.advanceTimersByTime(2000);
      expect(toast.current()).toBeUndefined();
      dispose();
    });
  });

  it("clears immediately and cancels any pending timer", () => {
    createRoot((dispose) => {
      const toast = createToast();
      toast.show("Temporary");
      toast.clear();
      expect(toast.current()).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      dispose();
    });
  });

  it("cleans up its pending timer when the owning root unmounts", () => {
    let dispose!: () => void;
    const toast = createRoot((d) => {
      dispose = d;
      return createToast();
    });
    toast.show("Will unmount");
    expect(vi.getTimerCount()).toBe(1);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
