import { describe, expect, it } from "vitest";
import { formatClock, parseClock } from "../src/core/clock";
import { clockLabel } from "../src/match/timeline";

describe("match clock", () => {
  it("reads what people type", () => {
    expect(parseClock("8:00")).toBe(480);
    expect(parseClock(" 12:30 ")).toBe(750);
    expect(parseClock("8")).toBe(480);
    expect(parseClock("0:05")).toBe(5);
    expect(parseClock("1:02:03")).toBe(3723);
    expect(parseClock("")).toBeNull();
  });
  it("refuses what isn't a clock, or is past the schema's four hours", () => {
    for (const bad of ["8:60", "abc", "8:5", "-1", "5:00:00", "241"]) expect(parseClock(bad), bad).toBeUndefined();
  });
  it("formats like the HUD, flooring non-negative seconds and showing hours at >= 60 min", () => {
    expect(formatClock(480)).toBe("8:00");
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(59.9)).toBe("0:59");
    expect(formatClock(725.9)).toBe("12:05");
    expect(formatClock(-0.1)).toBe("0:00");
    expect(formatClock(-3.7)).toBe("0:00");
    expect(formatClock(3599.9)).toBe("59:59");
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(3660)).toBe("1:01:00");
    expect(formatClock(3723)).toBe("1:02:03");
    expect(formatClock(null)).toBe("");
    expect(formatClock(undefined)).toBe("");
    expect(formatClock(NaN)).toBe("");
    expect(formatClock(Infinity)).toBe("");
    expect(formatClock(-Infinity)).toBe("");
    expect(clockLabel(0)).toBe("0:00");
    expect(clockLabel(-0.1)).toBe("0:00");
    expect(clockLabel(-2)).toBe("0:00");
    expect(clockLabel(59.9)).toBe("0:59");
    expect(clockLabel(725.9)).toBe("12:05");
    expect(clockLabel(3599)).toBe("59:59");
    expect(clockLabel(3600)).toBe("1:00:00");
    expect(clockLabel(3660)).toBe("1:01:00");
    expect(clockLabel(NaN)).toBe("");
    expect(clockLabel(Infinity)).toBe("");
    expect(clockLabel(-Infinity)).toBe("");
  });
});
