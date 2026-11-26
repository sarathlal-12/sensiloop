// Report builder: one model, two outputs (interactive HTML, printable PDF).
import uPlotJs from "uplot/dist/uPlot.iife.min.js?raw";
import uPlotCss from "uplot/dist/uPlot.min.css?raw";
import { lineChart, PALETTE } from "./charts";
import { COMPONENTS, componentOf, MEASURES, measureOf, queryRange, sensors, type Range, type Sensor } from "./data";
import { dur, esc, fmt, fmtDay, fmtTime } from "./format";

export type Selection = { from: number; to: number; label: string; components: Set<string>; measures: Set<string> };

type Row = { name: string; unit: string; min: number; avg: number; max: number; max_t: number };
type ChartM = { title: string; unit: string; lines: { label: string; data: (number | null)[] }[]; note?: string };
type Group = { label: string; charts: ChartM[]; rows: Row[] };
type Section = { id: string; label: string; hw: string; groups: Group[] };
export type Model = {
  generated: number; label: string; from: number; to: number; samples: number; recorded_ms: number; gaps: [number, number][];
  device: string[]; highlights: { k: string; v: string; sub?: string }[]; sections: Section[]; t: number[];
};

const UNAVAILABLE_IF_ZERO = ["Temperature", "Clock", "Power", "Voltage", "Fan"];
const MAX_LINES = 16;

export async function buildModel(sel: Selection): Promise<Model> {
  const chosen = [...sensors.values()].filter((s) => sel.components.has(componentOf(s)) && sel.measures.has(measureOf(s)));
  const r: Range = await queryRange(sel.from, sel.to, chosen.map((s) => s.sid), 600);
  const stat = new Map(r.stats.map((s) => [s.sid, s]));
  const usable = chosen.filter((s) => {
    const st = stat.get(s.sid);
    return st && !(UNAVAILABLE_IF_ZERO.includes(s.kind) && st.max === 0 && st.min === 0);
  });

  const sections: Section[] = [];
  for (const c of COMPONENTS) {
    if (!sel.components.has(c.id)) continue;
    const inComp = usable.filter((s) => componentOf(s) === c.id);
    const hws = [...new Set(inComp.map((s) => s.hw))];
    for (const hw of hws) {
      const groups: Group[] = [];
      for (const m of MEASURES) {
        const ss = inComp.filter((s) => s.hw === hw && measureOf(s) === m.id);
        if (!ss.length) continue;
        const charts: ChartM[] = [];
        for (const unit of [...new Set(ss.map((s) => s.unit))]) {
          let us = ss.filter((s) => s.unit === unit);
          let note: string | undefined;
          if (us.length > MAX_LINES) {
            us = [...us].sort((a, b) => stat.get(b.sid)!.max - stat.get(a.sid)!.max).slice(0, MAX_LINES);
            note = `Showing the ${MAX_LINES} highest of ${ss.filter((s) => s.unit === unit).length}; the table lists all.`;
          }
          charts.push({
            title: `${m.label}${new Set(ss.map((s) => s.unit)).size > 1 ? ` (${unit})` : ""}`,
            unit,
            note,
            lines: us.map((s) => ({
              label: s.sh ? `${s.name} · ${s.sh}` : s.name,
              // temperatures plot each bucket's peak so short spikes are not averaged away
              data: (s.kind === "Temperature" ? r.series[s.sid]?.max : r.series[s.sid]?.avg) ?? [],
            })),
          });
        }
        const rows = [...ss].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((s) => {
          const st = stat.get(s.sid)!;
          return { name: s.sh ? `${s.name} · ${s.sh}` : s.name, unit: s.unit, min: st.min, avg: st.avg, max: st.max, max_t: st.max_t };
        });
        groups.push({ label: m.label, charts, rows });
      }
      if (groups.length) sections.push({ id: c.id, label: c.label, hw, groups });
    }
  }

  return {
    generated: Date.now(), label: sel.label, from: sel.from, to: sel.to,
    samples: r.samples, recorded_ms: r.recorded_ms, gaps: r.gaps,
    device: deviceLines(), highlights: highlights(sel, r, stat), sections, t: r.t,
  };
}

function deviceLines() {
  const names = (ht: (s: Sensor) => boolean) => [...new Set([...sensors.values()].filter(ht).map((s) => s.hw))];
  return [...names((s) => s.ht === "Cpu"), ...names((s) => s.ht.startsWith("Gpu")), ...names((s) => s.ht === "Storage"), ...names((s) => s.ht === "Battery").map((b) => `Battery ${b}`)];
}

function highlights(sel: Selection, r: Range, stat: Map<number, Range["stats"][number]>) {
  const out: Model["highlights"] = [];
  const all = [...sensors.values()];
  const pick = (pred: (s: Sensor) => boolean, ...res: RegExp[]) => {
    for (const re of res) {
      const s = all.find((x) => pred(x) && re.test(x.name) && stat.has(x.sid));
      if (s) return s;
    }
  };
  const has = (c: string, m: string) => sel.components.has(c) && sel.measures.has(m);
  const peak = (k: string, s: Sensor | undefined) => {
    const st = s && stat.get(s.sid);
    if (st && st.max > 0) out.push({ k, v: fmt(st.max, s!.unit), sub: `at ${fmtTime(st.max_t)} · avg ${fmt(st.avg, s!.unit)}` });
  };
  if (has("cpu", "temp")) peak("Hottest CPU", pick((s) => s.ht === "Cpu" && s.kind === "Temperature", /Tctl|Tdie|Package/i, /./));
  if (has("gpu", "temp")) peak("Hottest GPU", pick((s) => s.ht.startsWith("Gpu") && s.kind === "Temperature", /GPU Core/i));
  if (has("cpu", "load")) peak("Busiest CPU", pick((s) => s.ht === "Cpu" && s.kind === "Load", /CPU Total/i));
  if (has("gpu", "load")) peak("Busiest GPU", pick((s) => s.ht.startsWith("Gpu") && s.kind === "Load", /GPU Core/i));
  if (has("memory", "load")) peak("Most RAM in use", pick((s) => s.ht === "Memory" && s.kind === "Load" && !/Virtual/i.test(s.hw), /Memory/i));
  if (has("battery", "level")) {
    const s = pick((x) => x.ht === "Battery" && x.kind === "Level", /Charge Level/i);
    const a = s && (r.series[s.sid]?.avg ?? []).filter((v) => v != null);
    if (a && a.length > 1) out.push({ k: "Battery", v: `${a[0]!.toFixed(0)}% → ${a[a.length - 1]!.toFixed(0)}%`, sub: "charge at start → end" });
  }
  if (has("network", "data")) {
    let total = 0;
    for (const s of all.filter((x) => x.ht === "Network" && /Downloaded/i.test(x.name))) {
      const a = (r.series[s.sid]?.avg ?? []).filter((v) => v != null) as number[];
      if (a.length > 1 && a[a.length - 1] >= a[0]) total += a[a.length - 1] - a[0];
    }
    if (total > 0) out.push({ k: "Downloaded", v: fmt(total, "GB"), sub: "during this period" });
  }
  return out;
}

const fileStamp = (t: number) => new Date(t).toISOString().slice(0, 16).replace(/[:T]/g, "-");
export const fileName = (m: Model, ext: string) => `Sensiloop report ${fileStamp(m.from)} to ${fileStamp(m.to)}.${ext}`;

// ===================== HTML =====================

const LOGO = `<svg viewBox="0 0 100 100" width="40" height="40"><rect width="100" height="100" rx="26" fill="#111"/><circle cx="50" cy="50" r="25" fill="none" stroke="#ECEAE6" stroke-width="8.5"/><path d="M32.5 51.5H40.5L45.5 39L53.5 62L58.5 51.5H67.5" fill="none" stroke="#E0403B" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function toHtml(m: Model): string {
  const coverage = m.to > m.from ? Math.min(100, (m.recorded_ms / (m.to - m.from)) * 100) : 0;
  const charts: { id: string; unit: string; lines: ChartM["lines"] }[] = [];
  const sec = m.sections
    .map((s) => {
      const groups = s.groups
        .map((g) => {
          const ch = g.charts
            .map((c) => {
              const id = `c${charts.length}`;
              charts.push({ id, unit: c.unit, lines: c.lines });
              return `<div class="chart"><h4>${esc(c.title)}</h4>${c.note ? `<p class="note">${esc(c.note)}</p>` : ""}<div id="${id}"></div></div>`;
            })
            .join("");
          const rows = g.rows
            .map((r) => `<tr><td>${esc(r.name)}</td><td>${fmt(r.min, r.unit)}</td><td>${fmt(r.avg, r.unit)}</td><td><b>${fmt(r.max, r.unit)}</b></td><td>${fmtTime(r.max_t)}</td></tr>`)
            .join("");
          return `<div class="group"><h3>${esc(g.label)}</h3>${ch}<table><thead><tr><th>Sensor</th><th>Min</th><th>Avg</th><th>Max</th><th>Peak at</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        })
        .join("");
      return `<section><h2>${esc(s.label)} <span>${esc(s.hw)}</span></h2>${groups}</section>`;
    })
    .join("");

  const data = JSON.stringify({ t: m.t, charts, palette: PALETTE }).replace(/</g, "\\u003c");
  // BOM: makes every viewer read the file as UTF-8 (°, ·, →)
  return `\uFEFF<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sensiloop report · ${esc(m.label)}</title>
<style>${uPlotCss}
:root{--bg:#ECEAE6;--surface:#fff;--card:#F6F5F2;--text:#111;--muted:#66635E;--line:rgba(0,0,0,.09);--accent:#D63A35;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#0E0E0F;--surface:#1C1C1E;--card:#19191B;--text:#F2EFE8;--muted:#A09C96;--line:rgba(255,255,255,.1);--accent:#F0605A;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,"Segoe UI",system-ui,sans-serif;font-feature-settings:"tnum"}
.wrap{max-width:1100px;margin:0 auto;padding:36px 24px 60px}
header{display:flex;gap:14px;align-items:center;margin-bottom:6px}header h1{margin:0;font-size:28px;letter-spacing:-.02em}
.meta{color:var(--muted);margin:0 0 22px}
.hl{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;margin-bottom:22px}
.hl>div{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:14px 16px}.hl .k{color:var(--muted);font-size:12px;font-weight:600}.hl .v{font-size:24px;font-weight:750;letter-spacing:-.02em}.hl .s{color:var(--muted);font-size:12px}
.info{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:14px 18px;margin-bottom:26px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px 20px}.info b{display:block;font-size:12px;color:var(--muted);font-weight:600}
section{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:20px 22px;margin-bottom:18px}
section h2{margin:0 0 6px;font-size:20px}section h2 span{font-size:13px;color:var(--muted);font-weight:500;margin-left:6px}
h3{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:22px 0 8px}h4{margin:10px 0 4px;font-size:14px}.note{color:var(--muted);font-size:12px;margin:0 0 4px}
.group>table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}.group>table th{text-align:right;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;padding:6px 8px}.group>table td{text-align:right;padding:6px 8px;border-top:1px solid var(--line);white-space:nowrap}.group>table th:first-child,.group>table td:first-child{text-align:left;white-space:normal}
.u-legend{font-size:12px;color:var(--text)}.u-legend tr.u-off{opacity:.35}.u-select{background:rgba(224,64,59,.12)}
.hint{color:var(--muted);font-size:12px}footer{color:var(--muted);font-size:12px;text-align:center;margin-top:30px}
@media print{body{background:#fff}section,.hl div,.info{break-inside:avoid}}
</style></head><body><div class="wrap">
<header>${LOGO}<h1>Sensiloop report</h1></header>
<p class="meta">${esc(m.label)} · ${fmtDay(m.from)} → ${fmtDay(m.to)}</p>
${m.highlights.length ? `<div class="hl">${m.highlights.map((h) => `<div><div class="k">${esc(h.k)}</div><div class="v">${esc(h.v)}</div><div class="s">${esc(h.sub ?? "")}</div></div>`).join("")}</div>` : ""}
<div class="info">
<div><b>Period</b>${dur(m.to - m.from)}</div>
<div><b>Recorded</b>${dur(m.recorded_ms)} (${coverage.toFixed(0)}% of the period)${m.gaps.length ? ` · ${m.gaps.length} gap${m.gaps.length > 1 ? "s" : ""} while Sensiloop was closed` : ""}</div>
<div><b>Samples</b>${m.samples.toLocaleString()}</div>
<div><b>Hardware</b>${m.device.map(esc).join("<br>")}</div>
</div>
<p class="hint">Charts: hover for exact values · drag to zoom · double-click to reset · click a name to hide it.</p>
${sec || `<section><p>No data was recorded for this period and selection.</p></section>`}
<footer>Made with Sensiloop · ${fmtDay(m.generated)}</footer>
</div>
<script>${uPlotJs}</script>
<script>
const D=${data};
function f(v,u){if(v==null||isNaN(v))return"—";switch(u){case"°C":return v.toFixed(1)+" °C";case"%":return v.toFixed(1)+" %";case"MHz":return v>=1000?(v/1000).toFixed(2)+" GHz":v.toFixed(0)+" MHz";case"W":return v.toFixed(1)+" W";case"V":return v.toFixed(3)+" V";case"A":return v.toFixed(2)+" A";case"RPM":return v.toFixed(0)+" RPM";case"GB":return v.toFixed(2)+" GB";case"MB":return v>=1024?(v/1024).toFixed(2)+" GB":v.toFixed(0)+" MB";case"B/s":return v>=1048576?(v/1048576).toFixed(1)+" MB/s":v>=1024?(v/1024).toFixed(0)+" KB/s":v.toFixed(0)+" B/s";case"mWh":return(v/1000).toFixed(1)+" Wh";default:return(+v.toFixed(2))+(u?" "+u:"")}}
const dark=matchMedia("(prefers-color-scheme: dark)").matches,tx=dark?"#A09C96":"#66635E",gr=dark?"rgba(255,255,255,.08)":"rgba(0,0,0,.07)";
for(const c of D.charts){const el=document.getElementById(c.id);const w=()=>el.clientWidth||900;
const u=new uPlot({width:w(),height:240,ms:1,cursor:{drag:{x:true,y:false}},scales:{y:c.unit==="%"?{range:[0,100]}:{auto:true}},
axes:[{stroke:tx,grid:{show:false},ticks:{show:false},space:80},{stroke:tx,grid:{stroke:gr},ticks:{show:false},size:66,values:(u,vs)=>vs.map(v=>f(v,c.unit))}],
series:[{value:(u,v)=>v==null?"":new Date(v).toLocaleString()},...c.lines.map((l,i)=>({label:l.label,stroke:D.palette[i%D.palette.length],width:1.6,points:{show:false},value:(u,v)=>f(v,c.unit)}))]},
[D.t,...c.lines.map(l=>l.data)],el);
addEventListener("resize",()=>u.setSize({width:w(),height:240}));}
</script></body></html>`;
}

// ===================== PDF =====================

export async function toPdf(m: Model): Promise<string> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const W = 210, M = 14, CW = W - 2 * M;
  let y = M;
  const ink = [17, 17, 17] as const, muted = [102, 99, 94] as const, red = [214, 58, 53] as const, line = [225, 222, 216] as const;
  const color = (c: readonly number[]) => doc.setTextColor(c[0], c[1], c[2]);
  const need = (h: number) => {
    if (y + h > 297 - M) {
      footer();
      doc.addPage();
      y = M;
    }
  };
  let page = 1;
  const footer = () => {
    doc.setFontSize(8);
    color(muted);
    doc.text(`Sensiloop report · ${fmtDay(m.from)} to ${fmtDay(m.to)}`, M, 297 - 7);
    doc.text(`Page ${page++}`, W - M, 297 - 7, { align: "right" });
  };
  // jsPDF's built-in fonts only cover Latin-1; swap the few characters they lack.
  const t = (s: string) => s.replace(/→/g, "->").replace(/—/g, "-").replace(/·/g, "|");

  // Logo
  doc.setFillColor(17, 17, 17);
  doc.roundedRect(M, y, 12, 12, 3, 3, "F");
  doc.setDrawColor(236, 234, 230);
  doc.setLineWidth(1.1);
  doc.circle(M + 6, y + 6, 3.1, "S");
  doc.setDrawColor(224, 64, 59);
  doc.setLineWidth(0.75);
  doc.lines([[1, 0], [0.62, -1.55], [1, 2.85], [0.62, -1.3], [1.1, 0]], M + 3.9, y + 6.2, [1, 1], "S");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  color(ink);
  doc.text("Sensiloop report", M + 16, y + 8.5);
  y += 18;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  color(muted);
  doc.text(t(`${m.label} · ${fmtDay(m.from)} -> ${fmtDay(m.to)}`), M, y);
  y += 8;

  // Highlights grid
  if (m.highlights.length) {
    const cols = 3, gw = (CW - (cols - 1) * 4) / cols, gh = 19;
    m.highlights.forEach((h, i) => {
      const cx = M + (i % cols) * (gw + 4);
      if (i % cols === 0 && i) y += gh + 4;
      doc.setFillColor(246, 245, 242);
      doc.roundedRect(cx, y, gw, gh, 3, 3, "F");
      doc.setFontSize(8);
      color(muted);
      doc.text(t(h.k), cx + 4, y + 5.5);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      color(ink);
      doc.text(t(h.v), cx + 4, y + 12);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      color(muted);
      doc.text(t(h.sub ?? ""), cx + 4, y + 16.5, { maxWidth: gw - 6 });
    });
    y += gh + 8;
  }

  // Info
  const coverage = m.to > m.from ? Math.min(100, (m.recorded_ms / (m.to - m.from)) * 100) : 0;
  const info: [string, string][] = [
    ["Period", dur(m.to - m.from)],
    ["Recorded", `${dur(m.recorded_ms)} (${coverage.toFixed(0)}% of the period)${m.gaps.length ? `, ${m.gaps.length} gap(s) while Sensiloop was closed` : ""}`],
    ["Samples", m.samples.toLocaleString()],
    ["Hardware", m.device.join(", ")],
  ];
  doc.setFontSize(9);
  for (const [k, v] of info) {
    const lines = doc.splitTextToSize(t(v), CW - 30);
    need(lines.length * 4.4 + 1);
    color(muted);
    doc.text(k, M, y);
    color(ink);
    doc.text(lines, M + 30, y);
    y += lines.length * 4.4 + 1.2;
  }
  y += 4;

  if (!m.sections.length) {
    color(muted);
    doc.text("No data was recorded for this period and selection.", M, y);
  }

  for (const s of m.sections) {
    need(30);
    doc.setDrawColor(line[0], line[1], line[2]);
    doc.setLineWidth(0.3);
    doc.line(M, y, W - M, y);
    y += 8;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    color(ink);
    doc.text(t(s.label), M, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    color(muted);
    doc.text(t(s.hw), M + doc.getTextWidth(t(s.label)) * (15 / 9) + 3, y);
    y += 6;

    for (const g of s.groups) {
      need(16);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      color(red);
      doc.text(g.label.toUpperCase(), M, y + 3);
      doc.setFont("helvetica", "normal");
      y += 6;

      for (const c of g.charts) {
        const img = await renderChartImage(m.t, c);
        const legendRows = Math.ceil(c.lines.length / 3);
        const h = 52 + legendRows * 4.2 + (c.note ? 4 : 0);
        need(h + 6);
        doc.setFontSize(9.5);
        color(ink);
        doc.text(t(c.title), M, y + 3);
        y += 5;
        if (c.note) {
          doc.setFontSize(7.5);
          color(muted);
          doc.text(t(c.note), M, y + 2);
          y += 4;
        }
        if (img) doc.addImage(img, "JPEG", M, y, CW, 50, undefined, "FAST");
        y += 51;
        doc.setFontSize(7.5);
        c.lines.forEach((l, i) => {
          const lx = M + (i % 3) * (CW / 3), ly = y + Math.floor(i / 3) * 4.2 + 2.5;
          const col = hex(PALETTE[i % PALETTE.length]);
          doc.setFillColor(col[0], col[1], col[2]);
          doc.rect(lx, ly - 2.2, 3, 2.2, "F");
          color(ink);
          doc.text(t(l.label).slice(0, 48), lx + 4.5, ly);
        });
        y += legendRows * 4.2 + 4;
      }

      // Table
      const cols = [CW - 4 * 26, 26, 26, 26, 26];
      const head = ["Sensor", "Min", "Avg", "Max", "Peak at"];
      const drawHead = () => {
        doc.setFontSize(7.5);
        color(muted);
        let x = M;
        head.forEach((h, i) => {
          doc.text(h.toUpperCase(), i ? x + cols[i] : x, y, { align: i ? "right" : "left" });
          x += cols[i];
        });
        y += 2;
      };
      need(12);
      drawHead();
      doc.setFontSize(8.5);
      for (const r of g.rows) {
        const nameLines = doc.splitTextToSize(t(r.name), cols[0] - 3);
        const rh = Math.max(5.6, nameLines.length * 3.8 + 1.8);
        if (y + rh > 297 - M) {
          need(rh + 10);
          drawHead();
          doc.setFontSize(8.5);
        }
        doc.setDrawColor(line[0], line[1], line[2]);
        doc.line(M, y, W - M, y);
        const vals = [fmt(r.min, r.unit), fmt(r.avg, r.unit), fmt(r.max, r.unit), fmtTime(r.max_t)];
        color(ink);
        doc.text(nameLines, M, y + 4);
        let x = M + cols[0];
        vals.forEach((v, i) => {
          if (i === 2) doc.setFont("helvetica", "bold");
          if (i === 3) {
            doc.setFontSize(7);
            color(muted);
          }
          doc.text(t(v), x + cols[i + 1], y + 4, { align: "right" });
          doc.setFont("helvetica", "normal");
          doc.setFontSize(8.5);
          color(ink);
          x += cols[i + 1];
        });
        y += rh;
      }
      y += 6;
    }
  }
  footer();
  return doc.output("datauristring");
}

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Draw a chart offscreen with the light theme and grab it as a JPEG. */
async function renderChartImage(t: number[], c: ChartM): Promise<string | null> {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-20000px;top:0;width:1100px;background:#fff";
  document.body.appendChild(host);
  try {
    const ch = lineChart(host, t, c.lines.map((l, i) => ({ label: l.label, unit: c.unit, data: l.data, color: PALETTE[i % PALETTE.length] })), 300, { text: "#66635E", grid: "rgba(0,0,0,0.08)" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const canvas = host.querySelector("canvas");
    // paint on white (canvas is transparent)
    let url: string | null = null;
    if (canvas) {
      const out = document.createElement("canvas");
      out.width = canvas.width;
      out.height = canvas.height;
      const ctx = out.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(canvas, 0, 0);
      url = out.toDataURL("image/jpeg", 0.88);
    }
    ch.destroy();
    return url;
  } finally {
    host.remove();
  }
}
