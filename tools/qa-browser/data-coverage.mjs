#!/usr/bin/env node
// Game data coverage tooling for mapcro exploratory QA:
// 1. Enumerates game entities rendered differently by the UI from local asset packs
//    -> docs/qa/entity-inventory.json (metadata only; never images, art, or player names).
// 2. Indexes standard 6v6 (game_mode == 1) matches in the local/pass corpus (strictly
//    excluding Street Brawl 122134063) and runs a greedy set cover to recommend a small
//    set of already-cached matches maximizing uncovered entity coverage.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

// Match 122134063 is Street Brawl (game_mode != 1) and must NEVER be used as data.
export const FORBIDDEN_MATCH_IDS = new Set(["122134063"]);

const DEFAULT_PACKS_DIR = join(homedir(), ".local/share/mapcro/packs");
const DEFAULT_REPLAYS_DIR = join(homedir(), ".local/share/mapcro/data/replays");
const DEFAULT_MATCHES_DIR = join(homedir(), ".local/share/mapcro/data/matches");
const DEFAULT_LEAD_TIMELINES_DIR = join(homedir(), ".local/share/mapcro-lead/timelines");

export function discoverPacks(packsDir = DEFAULT_PACKS_DIR) {
  if (!existsSync(packsDir)) return [];
  const packs = [];
  for (const name of readdirSync(packsDir).sort()) {
    const dir = join(packsDir, name);
    const pj = join(dir, "pack.json");
    if (!existsSync(pj)) continue;
    try {
      const meta = JSON.parse(readFileSync(pj, "utf8"));
      const ttDir = join(dir, "data/tooltips");
      const patchOverlays = existsSync(ttDir)
        ? readdirSync(ttDir)
            .filter((f) => /^boon-\d+\.json$/.test(f))
            .map((f) => Number(f.slice(5, -5)))
            .sort((a, b) => a - b)
        : [];
      packs.push({
        name,
        dir,
        clientVersion: meta.game?.client_version ?? null,
        sourceRevision: meta.game?.source_revision ?? null,
        date: meta.game?.date ?? null,
        patchOverlays,
      });
    } catch {
      // skip malformed pack
    }
  }
  packs.sort((a, b) => (b.clientVersion || 0) - (a.clientVersion || 0) || b.name.localeCompare(a.name));
  return packs;
}

function classifyTooltipShape(ttRec) {
  const sections = ttRec?.tip?.sections || [];
  const kinds = new Set(sections.map((s) => s.kind).filter(Boolean));
  const upgrades = ttRec?.tip?.upgrades || [];
  return {
    hasTooltip: Boolean(ttRec?.tip),
    isActive: kinds.has("active"),
    isPassive: kinds.has("passive"),
    isInnate: kinds.has("innate"),
    upgradeTiers: upgrades.length,
    hasStacks: Boolean(ttRec?.tip?.stack_label),
    hasCooldown: Boolean((ttRec?.tip?.header || []).some((h) => h.key === "AbilityCooldown")),
  };
}

export function buildEntityInventory(packsDir = DEFAULT_PACKS_DIR) {
  const packs = discoverPacks(packsDir);
  if (packs.length === 0) {
    return {
      schemaVersion: 1,
      available: false,
      packs: [],
      activePack: null,
      summary: { heroes: 0, heroAbilities: 0, abilityTiers: 0, items: 0, statusEffects: 0, mapObjects: 0, buildOrderShapes: 0 },
      heroes: [],
      heroAbilities: [],
      items: [],
      statusEffects: [],
      mapObjects: [],
      buildOrderShapes: [],
    };
  }

  const active = packs[0];
  const pack = JSON.parse(readFileSync(join(active.dir, "pack.json"), "utf8"));
  const abJson = JSON.parse(readFileSync(join(active.dir, "data/abilities.json"), "utf8"));
  const ttJson = JSON.parse(readFileSync(join(active.dir, "data/tooltips.json"), "utf8"));
  const abRecords = abJson.records || {};
  const ttRecords = ttJson.records || {};

  // 1. Release heroes (plus their 4 abilities)
  const heroes = [];
  const heroAbilities = [];
  const seenAbilityIds = new Set();
  for (const h of pack.heroes || []) {
    if (h.dev_state !== "EHeroDevState_Release" || h.disabled) continue;
    const abilityIds = (h.abilities || []).map(Number).filter(Number.isFinite);
    heroes.push({
      id: h.hero_id,
      name: h.name,
      className: h.class_name,
      abilities: abilityIds,
      hasCardArt: Boolean(h.card_blob),
      hasCriticalArt: Boolean(h.critical_blob),
    });
    for (const aid of abilityIds) {
      if (seenAbilityIds.has(aid)) continue;
      seenAbilityIds.add(aid);
      const ab = abRecords[String(aid)];
      const shape = classifyTooltipShape(ttRecords[String(aid)]);
      heroAbilities.push({
        id: aid,
        heroId: h.hero_id,
        heroName: h.name,
        name: ab?.label || ab?.name || `ability_${aid}`,
        abilityType: ab?.ability_type || "signature",
        ...shape,
      });
    }
  }
  heroes.sort((a, b) => a.name.localeCompare(b.name));
  heroAbilities.sort((a, b) => a.heroName.localeCompare(b.heroName) || a.id - b.id);

  // 2. Real shop items (exclude internal/debug Valve test items with internal labels or no cost)
  const items = [];
  for (const [idStr, rec] of Object.entries(abRecords)) {
    if (rec.kind !== "item") continue;
    if (rec.label_from === "internal" || !(rec.cost > 0)) continue;
    const id = Number(idStr);
    const shape = classifyTooltipShape(ttRecords[idStr]);
    items.push({
      id,
      name: rec.label || rec.name,
      slot: rec.slot || "other",
      tier: rec.tier ?? null,
      cost: rec.cost ?? null,
      hasComponents: Array.isArray(rec.components) && rec.components.length > 0,
      components: Array.isArray(rec.components) ? rec.components : [],
      ...shape,
    });
  }
  items.sort((a, b) => (a.tier || 9) - (b.tier || 9) || a.slot.localeCompare(b.slot) || a.name.localeCompare(b.name));

  // 3. Status effects (hard CC from web/src/player/cc.ts + localized/icon modifiers from abilities.json)
  const ccEffects = [
    { id: "cc:20", name: "Stunned", kind: "cc" },
    { id: "cc:17", name: "Silenced", kind: "cc" },
    { id: "cc:14", name: "Disarmed", kind: "cc" },
  ];
  const modifierEffects = [];
  for (const [idStr, rec] of Object.entries(abRecords)) {
    if (rec.kind !== "modifier") continue;
    if (rec.label_from === "internal" && !rec.icon) continue;
    modifierEffects.push({
      id: `mod:${idStr}`,
      numId: Number(idStr),
      name: rec.label || rec.name,
      kind: "modifier",
      hasIcon: Boolean(rec.icon),
    });
  }
  modifierEffects.sort((a, b) => a.name.localeCompare(b.name) || a.numId - b.numId);
  const statusEffects = [...ccEffects, ...modifierEffects];

  // 4. Map objects & doorways
  const mapCounts = {};
  for (const e of pack.entities || []) {
    if (!e?.kind) continue;
    mapCounts[e.kind] = (mapCounts[e.kind] || 0) + 1;
  }
  const mapObjects = [
    ...Object.entries(mapCounts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, count]) => ({ kind, count })),
    { kind: "doorman_doorway_linked", count: 1 },
    { kind: "doorman_doorway_unpaired", count: 1 },
  ];

  // 5. Build-order shapes (from web/src/player/BuildOrder.tsx)
  const buildOrderShapes = [
    { kind: "bought", description: "Item purchased" },
    { kind: "sold", description: "Item sold" },
    { kind: "merged", description: "Item upgraded from component(s)" },
    { kind: "removed", description: "Item lost/removed" },
    { kind: "later", description: "Future-timestamped row dimmed while scrubbing" },
    { kind: "empty", description: "No items bought empty state" },
    { kind: "unavailable", description: "Summary-tier build order unavailable fallback" },
  ];

  const abilityTiersTotal = heroAbilities.reduce((s, a) => s + (a.upgradeTiers || 0), 0);

  return {
    schemaVersion: 1,
    available: true,
    activePack: {
      name: active.name,
      clientVersion: active.clientVersion,
      sourceRevision: active.sourceRevision,
      date: active.date,
      patchOverlayCount: active.patchOverlays.length,
      patchOverlayRange:
        active.patchOverlays.length > 0
          ? [active.patchOverlays[0], active.patchOverlays[active.patchOverlays.length - 1]]
          : [],
    },
    packs: packs.map((p) => ({
      name: p.name,
      clientVersion: p.clientVersion,
      date: p.date,
      patchOverlays: p.patchOverlays.length,
    })),
    summary: {
      heroes: heroes.length,
      heroAbilities: heroAbilities.length,
      abilityTiers: abilityTiersTotal,
      items: items.length,
      itemsActive: items.filter((i) => i.isActive).length,
      itemsPassive: items.filter((i) => i.isPassive && !i.isActive).length,
      itemsWithComponents: items.filter((i) => i.hasComponents).length,
      itemsByTier: countBy(items, (i) => `T${i.tier ?? "?"}`),
      itemsBySlot: countBy(items, (i) => i.slot),
      statusEffects: statusEffects.length,
      ccStates: ccEffects.length,
      mapObjects: mapObjects.length,
      buildOrderShapes: buildOrderShapes.length,
    },
    heroes,
    heroAbilities,
    items,
    statusEffects,
    mapObjects,
    buildOrderShapes,
  };
}

function countBy(list, fn) {
  const out = {};
  for (const x of list) {
    const k = fn(x);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

// ---- Dataset Match Corpus Indexer & Greedy Set Cover ----

function indexTimelineJson(filePath, sourceLabel) {
  const tl = JSON.parse(readFileSync(filePath, "utf8"));
  const matchId = String(tl.match_id || basename(filePath).split("-")[0]);
  if (FORBIDDEN_MATCH_IDS.has(matchId)) return null;
  if (tl.game_mode != null && tl.game_mode !== 1) return null;
  const players = tl.players || [];
  if (players.length !== 12) return null; // Standard 6v6 only

  const heroIds = new Set();
  const itemIds = new Set();
  const abilityIds = new Set();
  const abilityMaxLevel = {};
  const effectIds = new Set();
  const ccStates = new Set();
  const buildKinds = new Set();
  let hasStacks = false;

  for (const p of players) {
    if (p.hero_id != null) heroIds.add(Number(p.hero_id));
    for (const row of p.items || []) {
      const id = Number(row[1]);
      if (Number.isFinite(id)) itemIds.add(id);
      const flags = Number(row[2] || 0);
      buildKinds.add(flags ? "sold" : "bought");
    }
    for (const row of p.abilities || []) {
      const id = Number(row[1]);
      const lvl = Number(row[2] || 0);
      if (Number.isFinite(id)) {
        abilityIds.add(id);
        abilityMaxLevel[id] = Math.max(abilityMaxLevel[id] || 0, lvl);
      }
    }
    for (const row of p.effects || []) {
      const eid = Number(row[2]);
      if (Number.isFinite(eid)) effectIds.add(eid);
      if (Number(row[5] || 0) > 1) hasStacks = true;
    }
    for (const row of p.cc || []) {
      const st = Number(row[2]);
      if (st === 20 || st === 17 || st === 14) ccStates.add(st);
    }
    if (p.stacks && Object.keys(p.stacks).length > 0) hasStacks = true;
  }

  return {
    matchId,
    source: sourceLabel,
    cached: true,
    fullTimeline: true,
    patch: tl.build ?? null,
    durationS: tl.duration_s ?? null,
    heroIds: [...heroIds].sort((a, b) => a - b),
    itemIds: [...itemIds].sort((a, b) => a - b),
    abilityIds: [...abilityIds].sort((a, b) => a - b),
    abilityMaxLevel,
    effectIds: [...effectIds].sort((a, b) => a - b),
    ccStates: [...ccStates].sort((a, b) => a - b),
    hasDoors: Array.isArray(tl.doors) && tl.doors.length > 0,
    hasStacks,
    hasUrn: Boolean(tl.urn && Object.keys(tl.urn).length > 0),
    hasRifts: Array.isArray(tl.rifts) && tl.rifts.length > 0,
    buildKinds: [...buildKinds].sort(),
  };
}

function indexMatchMetaJson(filePath) {
  const m = JSON.parse(readFileSync(filePath, "utf8"));
  const info = m.match_info || m;
  const matchId = String(info.match_id || m.match_id || basename(filePath, ".json"));
  if (FORBIDDEN_MATCH_IDS.has(matchId)) return null;
  if (info.game_mode != null && info.game_mode !== 1) return null;
  const players = info.players || [];
  if (players.length !== 12) return null;

  const heroIds = [...new Set(players.map((p) => Number(p.hero_id)).filter(Number.isFinite))].sort(
    (a, b) => a - b,
  );
  return {
    matchId,
    source: "local-match-meta",
    cached: true,
    fullTimeline: false,
    patch: info.client_version ?? m.build ?? null,
    durationS: info.duration_s ?? null,
    heroIds,
    itemIds: [],
    abilityIds: [],
    abilityMaxLevel: {},
    effectIds: [],
    ccStates: [],
    hasDoors: false,
    hasStacks: false,
    hasUrn: false,
    hasRifts: false,
    buildKinds: [],
  };
}

function scanPassMatchIds(passesDir) {
  const ids = new Set();
  if (!existsSync(passesDir)) return [];
  for (const f of readdirSync(passesDir).sort()) {
    if (!f.endsWith(".md")) continue;
    const text = readFileSync(join(passesDir, f), "utf8");
    // Match 8-10 digit Deadlock match IDs (e.g. 129738985, 142815246, 134623152)
    for (const m of text.matchAll(/\b(1\d{8})\b/g)) {
      const id = m[1];
      if (!FORBIDDEN_MATCH_IDS.has(id)) ids.add(id);
    }
  }
  return [...ids].sort();
}

export function indexMatchCorpus({
  replaysDir = DEFAULT_REPLAYS_DIR,
  matchesDir = DEFAULT_MATCHES_DIR,
  leadTimelinesDir = DEFAULT_LEAD_TIMELINES_DIR,
  passesDir = join(REPO_ROOT, "docs/qa/passes"),
} = {}) {
  const byId = new Map();

  const tryAdd = (rec) => {
    if (!rec) return;
    const prev = byId.get(rec.matchId);
    // Prefer full cached timeline over summary metadata
    if (!prev || (rec.fullTimeline && !prev.fullTimeline)) {
      byId.set(rec.matchId, rec);
    }
  };

  for (const [dir, label] of [
    [replaysDir, "local-timeline"],
    [leadTimelinesDir, "lead-timeline"],
  ]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(".json")) continue;
      const full = join(dir, name);
      if (!statSync(full).isFile()) continue;
      try {
        tryAdd(indexTimelineJson(full, label));
      } catch {
        // skip unreadable
      }
    }
  }

  if (existsSync(matchesDir)) {
    for (const name of readdirSync(matchesDir).sort()) {
      if (!/^\d+\.json$/.test(name)) continue;
      try {
        tryAdd(indexMatchMetaJson(join(matchesDir, name)));
      } catch {
        // skip unreadable
      }
    }
  }

  const passIds = scanPassMatchIds(passesDir);
  const remotePassOnly = passIds.filter((id) => !byId.has(id));

  return {
    matches: [...byId.values()].sort((a, b) => a.matchId.localeCompare(b.matchId)),
    passReferencedIds: passIds,
    remotePassOnlyIds: remotePassOnly,
  };
}

// Compute entity keys covered by a single match (matching entity-inventory IDs)
export function matchEntityKeys(match, entityInv) {
  const keys = new Set();
  const validHeroes = new Set((entityInv?.heroes || []).map((h) => h.id));
  const validItems = new Set((entityInv?.items || []).map((i) => i.id));
  const validAbils = new Set((entityInv?.heroAbilities || []).map((a) => a.id));

  for (const hid of match.heroIds || []) {
    if (validHeroes.has(hid)) keys.add(`hero:${hid}`);
  }
  for (const iid of match.itemIds || []) {
    if (validItems.has(iid)) keys.add(`item:${iid}`);
  }
  for (const aid of match.abilityIds || []) {
    if (validAbils.has(aid)) keys.add(`ability:${aid}`);
    const lvl = match.abilityMaxLevel?.[aid] || 0;
    if (lvl >= 4 && validAbils.has(aid)) keys.add(`ability-t3:${aid}`);
  }
  for (const st of match.ccStates || []) keys.add(`cc:${st}`);
  if (match.hasDoors) keys.add("map:doorman_doorway_linked");
  if (match.hasStacks) keys.add("shape:stacks");
  for (const bk of match.buildKinds || []) keys.add(`build-order:${bk}`);
  return keys;
}

// Greedy set cover: pick up to maxMatches already-cached matches maximizing newly covered entities.
export function selectCoveringMatches(corpus, entityInv, alreadyCoveredKeys = new Set(), maxMatches = 5) {
  const candidates = (corpus.matches || [])
    .filter((m) => m.cached && !FORBIDDEN_MATCH_IDS.has(m.matchId))
    .map((m) => ({
      match: m,
      keys: matchEntityKeys(m, entityInv),
    }));

  const covered = new Set(alreadyCoveredKeys);
  const picked = [];
  const used = new Set();

  while (picked.length < maxMatches) {
    let best = null;
    let bestGain = [];
    let bestScore = 0;

    for (const c of candidates) {
      if (used.has(c.match.matchId)) continue;
      const gain = [...c.keys].filter((k) => !covered.has(k));
      if (gain.length === 0) continue;
      // Weight heroes + T3 abilities + items + fullTimeline preference
      let score = 0;
      for (const k of gain) {
        if (k.startsWith("hero:")) score += 4;
        else if (k.startsWith("ability-t3:")) score += 3;
        else if (k.startsWith("item:")) score += 2;
        else score += 1;
      }
      if (c.match.fullTimeline) score *= 1.25;
      if (score > bestScore) {
        bestScore = score;
        best = c;
        bestGain = gain;
      }
    }

    if (!best) break;
    used.add(best.match.matchId);
    for (const k of bestGain) covered.add(k);
    picked.push({
      matchId: best.match.matchId,
      source: best.match.source,
      fullTimeline: best.match.fullTimeline,
      patch: best.match.patch,
      newEntitiesCount: bestGain.length,
      newHeroes: bestGain.filter((k) => k.startsWith("hero:")).map((k) => Number(k.slice(5))),
      newItemsCount: bestGain.filter((k) => k.startsWith("item:")).length,
      newAbilitiesCount: bestGain.filter((k) => k.startsWith("ability:")).length,
      newT3Count: bestGain.filter((k) => k.startsWith("ability-t3:")).length,
      hasDoors: best.match.hasDoors,
      hasStacks: best.match.hasStacks,
    });
  }

  // Compute total reachable entities across the entire local corpus
  const corpusReachable = new Set();
  for (const c of candidates) for (const k of c.keys) corpusReachable.add(k);

  return {
    picked,
    corpusMatchCount: candidates.length,
    fullTimelineCount: candidates.filter((c) => c.match.fullTimeline).length,
    corpusHeroesCovered: [...corpusReachable].filter((k) => k.startsWith("hero:")).length,
    corpusItemsCovered: [...corpusReachable].filter((k) => k.startsWith("item:")).length,
    corpusAbilitiesCovered: [...corpusReachable].filter((k) => k.startsWith("ability:")).length,
    corpusT3Covered: [...corpusReachable].filter((k) => k.startsWith("ability-t3:")).length,
    remotePassOnlyIds: corpus.remotePassOnlyIds || [],
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArg = process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : join(REPO_ROOT, "docs/qa/entity-inventory.json");
  const inv = buildEntityInventory();
  if (outArg !== "-") {
    writeFileSync(outArg, JSON.stringify(inv, null, 2) + "\n");
  }
  const corpus = indexMatchCorpus();
  const plan = selectCoveringMatches(corpus, inv);
  console.log(JSON.stringify({ out: outArg, activePack: inv.activePack, summary: inv.summary, corpusPlan: plan }, null, 2));
}
