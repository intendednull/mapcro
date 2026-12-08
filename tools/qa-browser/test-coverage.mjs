#!/usr/bin/env node
// Lightweight unit checks for tools/qa-browser coverage & gap-report pipeline.
// Run with: node --test tools/qa-browser/test-coverage.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FORBIDDEN_MATCH_IDS, buildEntityInventory, indexMatchCorpus, selectCoveringMatches } from "./data-coverage.mjs";
import { buildInventory } from "./inventory.mjs";
import { WalkTrace, canonicalInteractionType, flattenV8Ranges, sanitizeTestId, viewportBucket } from "./trace.mjs";

test("flattenV8Ranges handles nested function and untaken branch blocks", () => {
  const segs = flattenV8Ranges([
    {
      functionName: "outer",
      ranges: [
        { startOffset: 0, endOffset: 100, count: 4 },
        { startOffset: 20, endOffset: 60, count: 0 },
        { startOffset: 30, endOffset: 40, count: 1 },
      ],
    },
  ]);
  assert.deepEqual(segs, [
    { start: 0, end: 20, count: 4 },
    { start: 20, end: 30, count: 0 },
    { start: 30, end: 40, count: 1 },
    { start: 40, end: 60, count: 0 },
    { start: 60, end: 100, count: 4 },
  ]);
});

test("viewportBucket classifies desktop, narrow-desktop, tablet, and phone", () => {
  assert.equal(viewportBucket({ width: 1440, height: 900 }, false), "desktop");
  assert.equal(viewportBucket({ width: 800, height: 600 }, false), "narrow-desktop");
  assert.equal(viewportBucket({ width: 1024, height: 768 }, true), "tablet");
  assert.equal(viewportBucket({ width: 390, height: 844 }, true), "phone");
});

test("WalkTrace records interacted, seen, and route×viewport states cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-trace-test-"));
  try {
    const wt = new WalkTrace({ id: "t1", traceDir: dir, commit: "abc1234" });
    wt.recordCommand("click");
    wt.recordProbe(
      {
        route: "board:player",
        phoneShell: true,
        viewport: { width: 390, height: 844 },
        seenTestIds: ["play-toggle", "phone-events"],
        overlays: ["testid:phone-events-sheet"],
        target: { key: "testid:play-toggle", testid: "play-toggle", tag: "button" },
      },
      { action: "click", touch: true },
    );
    const json = wt.toTraceJSON();
    assert.deepEqual(json.routes, ["board:player"]);
    assert.deepEqual(json.viewportBuckets, ["phone"]);
    assert.equal(json.interacted["testid:play-toggle"].count, 1);
    assert.equal(json.seen["testid:phone-events"].count, 1);
    assert.deepEqual(json.states["board:player|phone"], { seen: 1, interacted: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeTestId scrubs peer display names while preserving static testids", () => {
  assert.equal(sanitizeTestId("games-follow-Alice"), "games-follow-*");
  assert.equal(sanitizeTestId("follow-Bob"), "follow-*");
  assert.equal(sanitizeTestId("session-follow-Charlie"), "session-follow-*");
  assert.equal(sanitizeTestId("follow-chip"), "follow-chip");
  assert.equal(sanitizeTestId("follow-presenter"), "follow-presenter");
  assert.equal(sanitizeTestId("session-follow-again"), "session-follow-again");
});

test("buildInventory enumerates testids, controls, viewports, and unmapped UI", () => {
  const inv = buildInventory();
  assert.ok(inv.summary.uniqueTestIds >= 450, `expected >= 450 unique testids, got ${inv.summary.uniqueTestIds}`);
  assert.ok(inv.summary.withoutTestId >= 30, "expected non-testid interactive controls");
  assert.ok(inv.summary.byViewport.phone >= 50, "expected phone-specific UI entries");
  assert.ok(inv.summary.byKind.dialog >= 10, "expected dialogs");
  assert.ok(inv.summary.byKind.menu >= 5, "expected menus");
  assert.ok(inv.summary.byKind.sheet >= 4, "expected sheets");
  const ids = new Set(inv.entries.map((e) => e.testid).filter(Boolean));
  assert.ok(ids.has("chrome-tip"), "expected ChromeTip in inventory");
  assert.ok(ids.has("phone-notes-sheet"), "expected phone-notes-sheet in inventory");
  assert.ok(inv.summary.nonClickSurfaces >= 30, "expected non-click interaction surfaces");
  assert.ok(inv.summary.dataTipControls >= 50, "expected data-tip hover/focus controls");
});

test("canonicalInteractionType distinguishes click, hover, focus, key, drag, touch, rclick, wheel, resize, long-press", () => {
  assert.equal(canonicalInteractionType("click", false), "click");
  assert.equal(canonicalInteractionType("click", true), "touch");
  assert.equal(canonicalInteractionType("tap", true), "touch");
  assert.equal(canonicalInteractionType("hover", false), "hover");
  assert.equal(canonicalInteractionType("focus", false), "focus");
  assert.equal(canonicalInteractionType("press", false, "Tab"), "focus");
  assert.equal(canonicalInteractionType("press", false, "Space"), "key");
  assert.equal(canonicalInteractionType("rclick", false), "rclick");
  assert.equal(canonicalInteractionType("drag", false), "drag");
  assert.equal(canonicalInteractionType("wheel", false), "wheel");
  assert.equal(canonicalInteractionType("resize", false), "resize");
  assert.equal(canonicalInteractionType("long-press", true), "long-press");
});

test("entity inventory & greedy set cover exclude Street Brawl 122134063", () => {
  const ent = buildEntityInventory();
  assert.ok(ent.available, "expected local pack available on this host");
  assert.ok(ent.summary.heroes >= 40, "expected release heroes");
  assert.ok(ent.summary.items >= 140, "expected real shop items");
  assert.ok(ent.summary.heroAbilities >= 150, "expected hero abilities");
  const corpus = indexMatchCorpus();
  assert.ok(!corpus.matches.some((m) => FORBIDDEN_MATCH_IDS.has(m.matchId)), "Street Brawl must be excluded");
  const plan = selectCoveringMatches(corpus, ent, new Set(), 5);
  assert.ok(plan.picked.length >= 2, "expected at least 2 cached local matches");
  assert.ok(plan.picked[0].newEntitiesCount >= plan.picked[1].newEntitiesCount, "greedy order");
});
