import { Index, Show, createMemo } from "solid-js";
import type { Art } from "../map/pack";
import type { TimelinePlayer } from "../match/timeline";
import { type ActiveEffect, effectsAt } from "./effects";

function sameEffects(a: ActiveEffect[] | null, b: ActiveEffect[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i]!;
    return (
      x.id === y.id &&
      x.stacks === y.stacks &&
      x.label === y.label &&
      x.icon === y.icon &&
      (x.remaining === null ? y.remaining === null : y.remaining !== null && x.remaining.toFixed(1) === y.remaining.toFixed(1))
    );
  });
}

export function ActiveEffects(p: { player: TimelinePlayer; t: number; art: Art; endDs?: number | undefined; open?: boolean | undefined; onToggle?: ((open: boolean) => void) | undefined }) {
  const tenth = createMemo(() => Math.floor(p.t * 10) / 10);
  const effects = createMemo(() => effectsAt(p.player, tenth(), p.art.buildCatalog, p.endDs), undefined, { equals: sameEffects });
  const count = createMemo(() => effects()?.length ?? "—");
  return <details class="tb-effects" name="tb-build-popover" data-testid="active-effects" open={p.open} on:toggle={(e) => p.onToggle?.(e.currentTarget.open)}>
    <summary>Effects · {count()}</summary>
    <div class="tb-effects-body">
      <Show when={effects() !== null} fallback={<p>Effects unavailable in this replay.</p>}>
        <Index each={effects() ?? []} fallback={<p>No active effects recorded.</p>}>{effect => {
          const icon = createMemo(() => effect().icon);
          const label = createMemo(() => effect().label);
          const stacks = createMemo(() => effect().stacks);
          const rem = createMemo(() => (effect().remaining !== null ? `${effect().remaining!.toFixed(1)}s` : null));
          return (
            <div class="tb-effect" data-testid="active-effect">
              <Show when={icon()}>{src => <img src={src()} alt="" />}</Show>
              <span>{label()}<Show when={stacks() > 1}><small> ×{stacks()}</small></Show></span>
              <Show when={rem()} fallback={<b class="tb-effect-perm">∞</b>}>{txt => <b>{txt()}</b>}</Show>
            </div>
          );
        }}</Index>
      </Show>
    </div>
  </details>;
}
