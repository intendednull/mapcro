// The inspected hero's build order (single-hero dropdown, beside Effects): every buy, sale and
// upgrade of the build it is given (mapstate/buildView.ts `order`: the match's in Player, up to
// the frame in a scene), with the game's item icons. With `onSeek` (Player) a row seeks the
// replay to its moment; without, the rows are a list.
import { For, Show, createMemo } from "solid-js";
import type { Art } from "../map/pack";
import type { BuildOrderEntry } from "../match/builds";
import type { BuildView } from "../mapstate/buildView";
import { clockLabel } from "../match/timeline";
import { cx } from "../ui/cx";
import { GameTip, Hover, useTooltips } from "./GameTooltip";

const VERB: Record<BuildOrderEntry["kind"], string> = { bought: "Bought", sold: "Sold", merged: "Upgraded", removed: "Lost" };

export function BuildOrder(p: { order: BuildView["order"]; t: number; art: Art; build?: number | undefined; onSeek?: ((t: number) => void) | undefined; open?: boolean | undefined; onToggle?: ((open: boolean) => void) | undefined }) {
  const record = (id: number) => p.art.buildCatalog?.records.get(id);
  // Each row's item shows its tooltip on hover (GameTooltip.tsx), the replay patch's values.
  const tips = useTooltips(() => p.art, () => p.build);
  const has = (id: number) => !!tips()?.tip(id);
  const order = createMemo(() => p.order(p.art.buildCatalog ? (id) => record(id)?.components ?? [] : undefined));
  const name = (id: number) => record(id)?.label ?? "Unknown item";
  /** Tags (spec §4b): what, from what, when. */
  const label = (e: BuildOrderEntry) => `${VERB[e.kind]} ${name(e.id)}${e.from.length ? `, from ${e.from.map(name).join(", ")}` : ""}, ${clockLabel(e.t)}`;
  return <details class="tb-effects tb-order" name="tb-build-popover" data-testid="build-order" open={p.open} on:toggle={(e) => p.onToggle?.(e.currentTarget.open)}>
    <summary>Build order · {order()?.filter(e => e.kind === "bought").length ?? "—"}</summary>
    <div class="tb-effects-body">
      <Show when={order() !== null} fallback={<p>Build order unavailable in this replay.</p>}>
        <For each={order() ?? []} fallback={<p>No items bought.</p>}>{e => {
          const later = createMemo(() => e.t > p.t);
          const cls = createMemo(() => cx("tb-order-row", e.kind, later() && "later", !p.onSeek && "still"));
          return (
            <Hover tip={() => has(e.id) && <GameTip id={e.id} art={p.art} tips={tips()!} />}>
            <button type="button" class={cls()} data-testid="build-order-row" data-t={e.t} data-kind={e.kind} data-item-id={e.id}
              aria-label={label(e)} data-tip={has(e.id) ? undefined : name(e.id)} aria-disabled={p.onSeek ? undefined : "true"} onClick={() => p.onSeek?.(e.t)}>
              <Show when={record(e.id)?.icon} fallback={<span class="tb-build-fallback">?</span>}>{src => <img src={src()} alt="" />}</Show>
              <span>{e.kind === "bought" ? "" : <small>{VERB[e.kind]} </small>}<i class="tb-order-name">{name(e.id)}</i></span>
              <b>{clockLabel(e.t)}</b>
            </button>
            </Hover>
          );
        }}</For>
      </Show>
    </div>
  </details>;
}
