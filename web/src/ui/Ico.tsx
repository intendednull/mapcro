// Shared 24×24 SVG icon wrapper (`svg.ico`) for inline SVG path markup.

export function Ico(p: { d: string }) {
  return <svg class="ico" viewBox="0 0 24 24" aria-hidden="true" innerHTML={p.d} />;
}
