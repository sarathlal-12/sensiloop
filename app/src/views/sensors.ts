// Advanced view: every sensor, grouped by hardware then by measurement, with session min/avg/max
// and a chart of any sensors you tick.
import { invoke } from "@tauri-apps/api/core";
import { lineChart, PALETTE, type Line } from "../charts";
import { COMPONENTS, componentOf, hist, hwLabel, latest, MEASURES, measureOf, onTick, sensors, type Sensor } from "../data";
import { esc, fmt } from "../format";

const picked = new Set<number>(); // survives switching views
let openGroups: Set<string> | null = null;

export async function mountSensors(el: HTMLElement) {
  el.innerHTML = `
    <div class="page-head"><div><h1>All sensors</h1><p>Every reading from every part. Tick a sensor to chart it. Min / avg / max are since Sensiloop started.</p></div></div>
    <div class="card chart-card" style="margin:0 0 14px"><div class="chart-head"><h2>Chart</h2><span class="hint" id="pick-hint">Tick up to 12 sensors below · drag to zoom · double-click to reset</span><button class="btn" id="clear-pick">Clear</button></div><div id="adv-chart"><div class="empty">Tick sensors in the table to see them here.</div></div></div>
    <div class="toolbar"><input class="search" id="q" placeholder="Search sensors, e.g. core, fan, voltage…" /><div class="chips" id="kinds"></div></div>
    <div id="groups"></div>`;

  const groupsEl = el.querySelector<HTMLElement>("#groups")!;
  const chartEl = el.querySelector<HTMLElement>("#adv-chart")!;
  const q = el.querySelector<HTMLInputElement>("#q")!;
  const kindsEl = el.querySelector<HTMLElement>("#kinds")!;
  let kindFilter = "";
  let chart: ReturnType<typeof lineChart> | null = null;
  let chartKey = "";
  const cells = new Map<number, HTMLTableCellElement[]>();
  let builtFor = -1;

  kindsEl.innerHTML = [`<button class="chip on" data-k="">All</button>`, ...MEASURES.map((m) => `<button class="chip" data-k="${m.id}">${m.label}</button>`)].join("");
  kindsEl.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    kindFilter = b.dataset.k!;
    kindsEl.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    build();
  });
  q.addEventListener("input", () => build());
  el.querySelector("#clear-pick")!.addEventListener("click", () => {
    picked.clear();
    groupsEl.querySelectorAll<HTMLInputElement>("input.pick").forEach((c) => (c.checked = false));
    drawChart();
  });

  function build() {
    builtFor = sensors.size;
    const term = q.value.trim().toLowerCase();
    const list = [...sensors.values()].filter(
      (s) => (!kindFilter || measureOf(s) === kindFilter) && (!term || `${s.name} ${s.hw} ${s.sh} ${s.kind}`.toLowerCase().includes(term)),
    );
    // group by hardware, ordered by component type
    const byHw = new Map<string, Sensor[]>();
    for (const s of list) {
      const k = hwLabel(s);
      if (!byHw.has(k)) byHw.set(k, []);
      byHw.get(k)!.push(s);
    }
    const order = (s: Sensor) => COMPONENTS.findIndex((c) => c.id === componentOf(s));
    const hws = [...byHw.entries()].sort((a, b) => order(a[1][0]) - order(b[1][0]) || a[0].localeCompare(b[0]));
    if (!openGroups) openGroups = new Set(hws.slice(0, 3).map((h) => h[0]));

    cells.clear();
    groupsEl.innerHTML = hws.length
      ? hws
          .map(([hw, items]) => {
            const byM = MEASURES.map((m) => [m, items.filter((s) => measureOf(s) === m.id)] as const).filter((x) => x[1].length);
            const rows = byM
              .map(
                ([m, ss]) =>
                  `<tr class="kind"><td colspan="5">${m.label}</td></tr>` +
                  ss
                    .map(
                      (s) =>
                        `<tr class="row" data-sid="${s.sid}"><td class="name"><label><input type="checkbox" class="pick" data-sid="${s.sid}" ${picked.has(s.sid) ? "checked" : ""}/>${esc(s.name)}</label></td><td class="now"></td><td></td><td></td><td></td></tr>`,
                    )
                    .join(""),
              )
              .join("");
            const open = term || kindFilter || openGroups!.has(hw);
            return `<details class="card group" data-hw="${esc(hw)}" ${open ? "open" : ""}><summary><h2>${esc(hw)}</h2><span class="muted small">${items.length} sensors</span><span class="chev">›</span></summary>
              <table><thead><tr><th>Sensor</th><th>Now</th><th>Min</th><th>Avg</th><th>Max</th></tr></thead><tbody>${rows}</tbody></table></details>`;
          })
          .join("")
      : `<div class="card empty">No sensors match.</div>`;

    groupsEl.querySelectorAll<HTMLTableRowElement>("tr.row").forEach((tr) => cells.set(+tr.dataset.sid!, [...tr.querySelectorAll("td")].slice(1) as HTMLTableCellElement[]));
    groupsEl.querySelectorAll<HTMLDetailsElement>("details").forEach((d) =>
      d.addEventListener("toggle", () => (d.open ? openGroups!.add(d.dataset.hw!) : openGroups!.delete(d.dataset.hw!))),
    );
    fill();
  }

  groupsEl.addEventListener("change", (e) => {
    const c = e.target as HTMLInputElement;
    if (!c.classList.contains("pick")) return;
    const sid = +c.dataset.sid!;
    if (c.checked) {
      if (picked.size >= 12) {
        c.checked = false;
        return;
      }
      picked.add(sid);
    } else picked.delete(sid);
    drawChart();
  });

  async function fill() {
    const live = await invoke<{ session: [number, number, number, number][] }>("get_live");
    const sess = new Map(live.session.map(([sid, mn, mx, avg]) => [sid, [mn, mx, avg]]));
    for (const [sid, [now, mn, avg, mx]] of cells) {
      const s = sensors.get(sid)!;
      const st = sess.get(sid);
      now.textContent = fmt(latest.get(sid), s.unit);
      mn.textContent = fmt(st?.[0], s.unit);
      avg.textContent = fmt(st?.[2], s.unit);
      mx.textContent = fmt(st?.[1], s.unit);
    }
  }

  function drawChart() {
    const lines: Line[] = [...picked]
      .filter((sid) => sensors.has(sid))
      .map((sid, i) => {
        const s = sensors.get(sid)!;
        return { label: `${s.name} (${s.hw.split(" ").slice(0, 3).join(" ")})`, unit: s.unit, data: hist.v.get(sid) ?? [], color: PALETTE[i % PALETTE.length] };
      });
    const key = lines.map((l) => l.label).join("|");
    if (!lines.length) {
      chart?.destroy();
      chart = null;
      chartKey = "";
      chartEl.innerHTML = `<div class="empty">Tick sensors in the table to see them here.</div>`;
      return;
    }
    if (key !== chartKey || !chart) {
      chart?.destroy();
      chartEl.innerHTML = "";
      chart = lineChart(chartEl, hist.t, lines, 280);
      chartKey = key;
    } else chart.update(hist.t, lines);
  }

  build();
  drawChart();
  const off = onTick(() => {
    if (sensors.size !== builtFor) build();
    else fill();
    if (picked.size) drawChart();
  });
  return () => {
    off();
    chart?.destroy();
  };
}
