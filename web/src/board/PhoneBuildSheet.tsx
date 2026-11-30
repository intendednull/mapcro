// Touch build sheet for phone and tablet Scenes (`<TopBar compact>`): single-hero `BuildColumn`
// and the shared 12-row `All builds` list (`PhoneAllBuildsList`, also used by Player's compact
// `.phone-roster`). Driven by `host`'s shared build view state so presenter -> follower mirroring
// works identically to desktop scenes.

import { For, Show, createEffect, createMemo, on, onCleanup, onMount } from "solid-js";
import type { Art, Hero } from "../map/pack";
import type { CapturedSnapshot } from "../mapstate/build";
import { type BuildView, holdsBuild, sceneBuildView } from "../mapstate/buildView";
import type { MapState } from "../mapstate/state";
import { slotKey } from "../match/save";
import type { LoadedTable } from "../match/stats";
import { BuildColumn, type Popover } from "../player/BuildColumn";
import { cx } from "../ui/cx";
import { modalOpen } from "../ui/modal";
import { HeroBadge } from "./HeroBadge";
import { slotPlaceholder } from "./roster";
import type { Player, Slot } from "./state";

export interface PhoneAllBuildsRow {
  slot: Slot["slot"];
  hero: () => Hero | undefined;
  label: () => string;
  valid: () => boolean;
  dead?: (() => boolean) | undefined;
  souls: () => number | null;
  view: BuildView;
  onSelect: () => void;
}

/** Shared 12-row touch `All builds` list (portrait, K/D/A, souls, equipped item icons) used by
 * both Scene `PhoneBuildSheet` and Player's compact `.phone-build-sheet`. */
export function PhoneAllBuildsList<M>(p: {
  ref?: ((el: HTMLDivElement) => void) | undefined;
  art: Art;
  teams: () => readonly ("Amber" | "Sapphire")[];
  members: (team: "Amber" | "Sapphire") => ReadonlyArray<M>;
  row: (item: M, team: "Amber" | "Sapphire") => PhoneAllBuildsRow;
}) {
  return (
    <div ref={p.ref} class="phone-build-content phone-build-list" id="phone-all-builds-list" data-testid="all-builds-list">
      <div class="phone-build-row phone-build-head" data-testid="all-builds-head">
        <span />
        <span>K / D / A</span>
        <span>Souls</span>
        <span />
      </div>
      <For each={p.teams()}>
        {(team) => (
          <For each={p.members(team)}>
            {(item) => {
              const r = p.row(item, team);
              const valid = createMemo(() => r.valid());
              const items = createMemo(() => (valid() ? (r.view.build().items ?? []) : []));
              const kda = () => {
                if (!valid()) return "—";
                const k = r.view.kills();
                const d = r.view.deaths();
                const a = r.view.assists();
                return `${k ?? "—"} / ${d ?? "—"} / ${a ?? "—"}`;
              };
              const souls = () => {
                const s = r.souls();
                return s != null ? s.toLocaleString("en-US") : "—";
              };
              const rowCls = createMemo(() => cx("phone-build-row", team.toLowerCase(), !valid() && "no-build"));
              const playerCls = createMemo(() => cx("tb-player", r.dead?.() && "dead"));
              return (
                <button
                  type="button"
                  class={rowCls()}
                  data-testid="all-builds-row"
                  data-slot={`${team}-${r.slot.slot}`}
                  disabled={!valid()}
                  aria-label={valid() ? `${r.hero()?.name ?? r.label()} build` : `${r.hero()?.name ?? r.label()}, Not recorded`}
                  onClick={() => {
                    if (!valid()) return;
                    r.onSelect();
                  }}
                >
                  <span class={playerCls()}>
                    <HeroBadge art={p.art} slot={r.slot} hero={r.hero()} />
                  </span>
                  <span class="phone-row-kda">{kda()}</span>
                  <span class="phone-row-souls">{souls()}</span>
                  <span class="phone-row-items">
                    <For each={items()}>
                      {(it) => {
                        const icon = () => p.art.buildCatalog?.records.get(it.id)?.icon;
                        return <Show when={icon()}>{(src) => <img src={src()} data-item-id={it.id} alt="" />}</Show>;
                      }}
                    </For>
                  </span>
                </button>
              );
            }}
          </For>
        )}
      </For>
    </div>
  );
}

export function PhoneBuildSheet(p: {
  art: Art;
  ms: MapState;
  snap: () => CapturedSnapshot;
  frameT: () => number;
  teams: () => readonly ("Amber" | "Sapphire")[];
  members: (team: "Amber" | "Sapphire") => ReadonlyArray<{ slot: Slot; player: Player }>;
  openKey: () => string | undefined;
  all: () => boolean;
  popover: Popover;
  stats: () => LoadedTable | undefined;
  ladder: () => LoadedTable | undefined;
  onClose: () => void;
  onSelectHero: (team: "Amber" | "Sapphire", slotNum: number, key: string) => void;
}) {
  let sheetEl!: HTMLElement;
  let contentEl: HTMLDivElement | undefined;
  let restoreFocus = false;
  let opener: HTMLElement | undefined =
    !modalOpen() && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : undefined;

  const findSlot = (key: string | undefined) => {
    if (!key) return undefined;
    for (const team of p.teams()) {
      for (const m of p.members(team)) {
        if (slotKey(team, m.slot.slot.slot) === key) {
          return { team, slot: m.slot, player: m.player, key };
        }
      }
    }
    return undefined;
  };

  const resolveOpener = (): HTMLElement | undefined => {
    if (
      !modalOpen() &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !sheetEl?.contains(document.activeElement)
    ) {
      return document.activeElement;
    }
    const phone = sheetEl?.closest<HTMLElement>(".phone");
    if (!phone) return undefined;
    if (p.all()) return phone.querySelector<HTMLElement>("[data-testid=phone-all-builds]") ?? undefined;
    const found = findSlot(p.openKey());
    if (!found) return undefined;
    return (
      phone.querySelector<HTMLElement>(
        `.tb-host .tb-player[data-slot="${found.team}-${found.slot.slot.slot}"] [data-testid=focus-hero]`,
      ) ?? undefined
    );
  };

  const syncBounds = () => {
    const phone = sheetEl?.closest<HTMLElement>(".phone");
    if (!phone || !sheetEl) return;
    const roster = phone.querySelector<HTMLElement>(".tb-host");
    const bottomChrome = phone.querySelector<HTMLElement>(".pl-bar") ?? phone.querySelector<HTMLElement>(".p-nav");
    const vh = window.innerHeight;
    const rawTop = roster ? Math.max(8, Math.round(roster.getBoundingClientRect().bottom)) : 192;
    const rawBottom = bottomChrome ? Math.max(0, Math.round(vh - bottomChrome.getBoundingClientRect().top)) : 0;
    const bottom = Math.min(rawBottom, Math.max(0, vh - Math.min(rawTop, Math.max(8, vh - 120)) - 120));
    const top = Math.max(8, Math.min(rawTop, vh - bottom - 120));
    sheetEl.style.setProperty("--scene-sheet-top", `${top}px`);
    sheetEl.style.setProperty("--scene-sheet-bottom", `${bottom}px`);
  };

  onMount(() => {
    opener ??= resolveOpener();
    syncBounds();
    const frame = requestAnimationFrame(() => {
      syncBounds();
      if (sheetEl.isConnected && !sheetEl.contains(document.activeElement) && !modalOpen()) {
        sheetEl.focus({ preventScroll: true });
      }
    });
    const phone = sheetEl.closest<HTMLElement>(".phone");
    const ro = new ResizeObserver(syncBounds);
    const observeChrome = () => {
      ro.disconnect();
      if (!phone) return;
      ro.observe(phone);
      for (const node of phone.querySelectorAll<HTMLElement>(
        ":scope > .p-top, :scope > .p-follow, :scope > .p-title, :scope > .tb-host, :scope > .pl-bar, :scope > .p-nav",
      )) {
        ro.observe(node);
      }
    };
    observeChrome();
    const mo = new MutationObserver(() => {
      observeChrome();
      syncBounds();
    });
    if (phone) mo.observe(phone, { childList: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || modalOpen()) return;
      if (document.querySelector(".ctx-menu, .more-menu, .clear-pop, details.map-layers[open]:not(.p-sheet *), details.pl-source[open], .dialog, [role=dialog], dialog")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) {
        if (sheetEl.contains(t)) {
          e.preventDefault();
          e.stopPropagation();
          sheetEl.focus({ preventScroll: true });
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      restoreFocus = true;
      p.onClose();
    };
    window.addEventListener("resize", syncBounds, { passive: true });
    window.addEventListener("scroll", syncBounds, { passive: true });
    document.addEventListener("keydown", onKey);
    if (!modalOpen()) sheetEl.focus({ preventScroll: true });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      ro.disconnect();
      window.removeEventListener("resize", syncBounds);
      window.removeEventListener("scroll", syncBounds);
      document.removeEventListener("keydown", onKey);
    });
  });

  onCleanup(() => {
    if (!restoreFocus || modalOpen()) return;
    if (document.querySelector(".scenes.drawer, .p-sheet, [data-testid=games-sheet], .dialog")) return;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });

  createEffect(
    on(
      () => (p.all() ? "all" : p.openKey()),
      () => {
        opener = resolveOpener() ?? opener;
        contentEl?.scrollTo(0, 0);
        if (!modalOpen()) sheetEl?.focus({ preventScroll: true });
        syncBounds();
      },
      { defer: true },
    ),
  );

  const inspectedKey = createMemo(() => (!p.all() ? p.openKey() : undefined));
  const title = () => {
    if (p.all()) return "All builds";
    const found = findSlot(p.openKey());
    if (!found) return "Hero";
    const h = p.ms.hero(found.key);
    const id = h.hero();
    const hero = id != null ? p.art.heroes.get(id) : undefined;
    return hero?.name ?? h.name() ?? slotPlaceholder(found.team, found.slot.slot.slot);
  };

  return (
    <section
      ref={sheetEl}
      class={cx("phone-build-sheet", p.art.images.has("tb-mask") && "pack-art")}
      aria-label="Builds"
      tabIndex={-1}
    >
      <header class="p-sheet-head">
        <b>{title()}</b>
        <button
          type="button"
          class="btn ghost p-build-close"
          data-testid="p-build-close"
          aria-label="Close"
          onClick={() => {
            restoreFocus = true;
            p.onClose();
          }}
        >
          ×
        </button>
      </header>
      <Show
        when={p.all()}
        fallback={
          <div ref={(e) => (contentEl = e)} class="phone-build-content">
            <Show when={inspectedKey()} keyed>
              {(key) => {
                const entry = createMemo(() => findSlot(key));
                return (
                  <Show when={entry()}>
                    {(found) => {
                      const h = () => p.ms.hero(found().key);
                      const heroId = () => h().hero();
                      const hero = () => (heroId() != null ? p.art.heroes.get(heroId()!) : undefined);
                      const view = sceneBuildView({
                        more: () => found().player.state.more,
                        rows: () => p.snap().rows,
                        hero: () => heroId() ?? 0,
                        alive: () => h().alive(),
                        patch: () => p.snap().patch,
                        time: p.frameT,
                      });
                      return (
                        <BuildColumn
                          inspect
                          popover={p.popover}
                          view={view}
                          art={p.art}
                          hero={hero()}
                          name={h().name() ?? undefined}
                          id={`phone-build-${key}`}
                          stats={p.stats()}
                          ladder={p.ladder()}
                        />
                      );
                    }}
                  </Show>
                );
              }}
            </Show>
          </div>
        }
      >
        <PhoneAllBuildsList
          ref={(e) => (contentEl = e)}
          art={p.art}
          teams={p.teams}
          members={p.members}
          row={({ slot, player }, team) => {
            const key = slotKey(team, slot.slot.slot);
            const h = p.ms.hero(key);
            const heroId = h.hero;
            const hero = () => (heroId() != null ? p.art.heroes.get(heroId()!) : undefined);
            const view = sceneBuildView({
              more: () => player.state.more,
              rows: () => p.snap().rows,
              hero: () => heroId() ?? 0,
              alive: h.alive,
              patch: () => p.snap().patch,
              time: p.frameT,
            });
            return {
              slot: slot.slot,
              hero,
              label: () => h.name() || slotPlaceholder(team, slot.slot.slot),
              valid: () => holdsBuild(player.state.more, p.snap().rows, heroId(), p.snap().heroes),
              dead: () => !h.alive(),
              souls: h.souls,
              view,
              onSelect: () => p.onSelectHero(team, slot.slot.slot, key),
            };
          }}
        />
      </Show>
    </section>
  );
}
