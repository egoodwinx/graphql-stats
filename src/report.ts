import type { MetricSummary, Summary } from "./aggregate.ts";

const esc = (s: string | number) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (n: number) => n.toLocaleString("en-US");
const range = (from: number, to: number) => (from === to ? fmt(from) : `${fmt(from)}–${fmt(to)}`);

/** Self-contained HTML report: one histogram per metric, plus percentile and bucket tables. */
export function renderReport(s: Summary): string {
  const tiles: [string, string][] = [
    ["Documents", fmt(s.documents)],
    ["Operations", fmt(s.operations.total)],
    ["Queries / mutations / subscriptions", `${fmt(s.operations.query)} / ${fmt(s.operations.mutation)} / ${fmt(s.operations.subscription)}`],
    ["Parse errors", fmt(s.parseErrors)],
    ["Docs failing validation", s.documentsWithValidationErrors === null ? "no schema" : fmt(s.documentsWithValidationErrors)],
    ["Operations using __type", fmt(s.operationsUsingTypeIntrospection)],
  ];
  const groups: [string, MetricSummary[]][] = [
    ["Parse cost (per document)", s.metrics.filter((m) => m.level === "document")],
    ["Shape (per operation)", s.metrics.filter((m) => m.level === "operation")],
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GraphQL query stats</title>
<style>
:root {
  color-scheme: light;
  --surface-0: #f5f5f3; --surface-1: #fcfcfb; --border: #e3e2dd;
  --text-primary: #0b0b0b; --text-secondary: #52514e; --text-muted: #6f6e69;
  --series-1: #2a78d6; --series-1-hover: #1d5fae;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) {
    color-scheme: dark;
    --surface-0: #121211; --surface-1: #1a1a19; --border: #2f2f2d;
    --text-primary: #f0efec; --text-secondary: #c3c2b7; --text-muted: #9c9a92;
    --series-1: #3987e5; --series-1-hover: #6aa5ee;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--surface-0); color: var(--text-primary);
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1200px; margin: 0 auto; padding: 32px 24px 64px; }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
h2 { font-size: 16px; font-weight: 600; margin: 40px 0 12px; }
h3 { font-size: 14px; font-weight: 600; margin: 0; }
.sub { color: var(--text-secondary); margin: 0 0 24px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
.tile { background: var(--surface-1); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; }
.tile .l { color: var(--text-secondary); font-size: 12px; }
.tile .v { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; }
.card { background: var(--surface-1); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
.desc { color: var(--text-secondary); font-size: 12px; margin: 2px 0 10px; min-height: 36px; }
.pcts { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); margin-bottom: 10px; }
.pcts b { color: var(--text-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
.plot { position: relative; padding-left: 36px; }
.ymax, .yzero { position: absolute; left: 0; width: 30px; text-align: right; font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.ymax { top: -6px; } .yzero { bottom: 14px; }
.bars { display: flex; align-items: flex-end; gap: 2px; height: 120px; border-bottom: 1px solid var(--border); }
.bar { flex: 1; min-width: 2px; height: 100%; display: flex; align-items: flex-end; cursor: default; }
.bar i { display: block; width: 100%; background: var(--series-1); border-radius: 4px 4px 0 0; }
.bar:hover i, .bar:focus i { background: var(--series-1-hover); }
.bar:focus { outline: none; } .bar:focus-visible { outline: 2px solid var(--series-1); outline-offset: 2px; }
.xaxis { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-muted); margin-top: 4px; font-variant-numeric: tabular-nums; }
.xaxis.even { gap: 2px; }
.xaxis.even span { flex: 1; text-align: center; min-width: 0; overflow-wrap: anywhere; }
.flat { color: var(--text-secondary); font-size: 13px; margin: 24px 0 40px; text-align: center; }
.flat b { color: var(--text-primary); }
details { margin-top: 10px; font-size: 12px; }
summary { color: var(--text-secondary); cursor: pointer; }
table { border-collapse: collapse; width: 100%; margin-top: 6px; font-variant-numeric: tabular-nums; }
th, td { text-align: right; padding: 2px 6px; border-bottom: 1px solid var(--border); }
th:first-child, td:first-child { text-align: left; }
th { color: var(--text-secondary); font-weight: 500; }
#tip { position: fixed; pointer-events: none; background: var(--surface-1); color: var(--text-primary);
  border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; font-size: 12px;
  box-shadow: 0 2px 8px rgb(0 0 0 / .12); display: none; z-index: 10; white-space: nowrap; }
#tip .m { color: var(--text-secondary); }
</style>
</head>
<body>
<main>
<h1>GraphQL query stats</h1>
<p class="sub">Generated ${esc(s.generatedAt)} · Histograms use schema-valid documents · ${s.schemaUsed ? "schema-aware" : "no schema supplied, so schema-only metrics are omitted"}${s.operationsWithTruncatedExpansion ? ` · ${fmt(s.operationsWithTruncatedExpansion)} operation(s) hit the fragment expansion limit` : ""}</p>
<div class="tiles">${tiles.map(([l, v]) => `<div class="tile"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div></div>`).join("")}</div>
${groups
  .filter(([, ms]) => ms.length)
  .map(([title, ms]) => `<h2>${esc(title)}</h2><div class="grid">${ms.map(card).join("")}</div>`)
  .join("\n")}
</main>
<div id="tip" role="tooltip"></div>
<script>
const tip = document.getElementById("tip");
function show(el, x, y) {
  tip.innerHTML = '<b>' + el.dataset.range + '</b><br>' + el.dataset.count + ' <span class="m">(' + el.dataset.pct + ')</span><br><span class="m">' + el.dataset.cum + ' at or below</span>';
  tip.style.display = "block";
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(x + 12, innerWidth - r.width - 8) + "px";
  tip.style.top = Math.max(8, y - r.height - 12) + "px";
}
document.querySelectorAll(".bar").forEach((el) => {
  el.addEventListener("mousemove", (e) => show(el, e.clientX, e.clientY));
  el.addEventListener("mouseleave", () => (tip.style.display = "none"));
  el.addEventListener("focus", () => { const r = el.getBoundingClientRect(); show(el, r.left, r.top); });
  el.addEventListener("blur", () => (tip.style.display = "none"));
});
</script>
</body>
</html>
`;
}

function card(m: MetricSummary): string {
  const peak = Math.max(...m.buckets.map((b) => b.count));
  const unit = m.level === "document" ? "documents" : "operations";
  const first = m.buckets[0];
  const last = m.buckets[m.buckets.length - 1];
  const bars = m.buckets
    .map((b) => {
      const h = b.count === 0 ? 0 : Math.max(2, (b.count / peak) * 100);
      const label = `${range(b.from, b.to)}: ${fmt(b.count)} ${unit}, ${b.cumulativePct}% at or below`;
      return `<div class="bar" tabindex="0" aria-label="${esc(label)}" data-range="${esc(range(b.from, b.to))}" data-count="${esc(`${fmt(b.count)} ${unit}`)}" data-pct="${esc(pctOf(b.count, m.n))}" data-cum="${b.cumulativePct}%"><i style="height:${h}%"></i></div>`;
    })
    .join("");
  const rows = m.buckets
    .filter((b) => b.count > 0)
    .map((b) => `<tr><td>${range(b.from, b.to)}</td><td>${fmt(b.count)}</td><td>${b.cumulativePct}%</td></tr>`)
    .join("");
  // Few buckets: label every bar. Many: label the ends only, so labels never collide.
  const xaxis =
    m.buckets.length <= 12
      ? `<div class="xaxis even">${m.buckets.map((b) => `<span>${range(b.from, b.to)}</span>`).join("")}</div>`
      : `<div class="xaxis"><span>${fmt(first.from)}</span><span>${fmt(last.to)}</span></div>`;
  const plot =
    m.min === m.max
      ? `<p class="flat">Every ${unit.slice(0, -1)} has the value <b>${fmt(m.min)}</b>.</p>`
      : `<div class="plot"><span class="ymax">${fmt(peak)}</span><span class="yzero">0</span>
<div class="bars">${bars}</div>${xaxis}</div>`;
  return `<section class="card">
<h3>${esc(m.label)}</h3>
<p class="desc">${esc(m.description)}</p>
<div class="pcts"><span>p50 <b>${fmt(m.p50)}</b></span><span>p90 <b>${fmt(m.p90)}</b></span><span>p95 <b>${fmt(m.p95)}</b></span><span>p99 <b>${fmt(m.p99)}</b></span><span>max <b>${fmt(m.max)}</b></span><span>n <b>${fmt(m.n)}</b></span></div>
${plot}
<details><summary>Table</summary><table><thead><tr><th>Value</th><th>${unit[0].toUpperCase() + unit.slice(1)}</th><th>Cumulative</th></tr></thead><tbody>${rows}</tbody></table></details>
</section>`;
}

const pctOf = (count: number, n: number) => `${Math.round((count / n) * 1000) / 10}%`;
