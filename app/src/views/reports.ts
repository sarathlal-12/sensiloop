import { invoke } from "@tauri-apps/api/core";
import { COMPONENTS, componentOf, MEASURES, measureOf, sensors, type Info } from "../data";
import { bytes, dur, fmtDay } from "../format";
import { buildModel, fileName, toHtml, toPdf, type Selection } from "../report";
import { toast } from "../main";

const PRESETS = [
  { id: "15m", label: "Last 15 min", ms: 15 * 60e3 },
  { id: "1h", label: "Last hour", ms: 3600e3 },
  { id: "6h", label: "Last 6 hours", ms: 6 * 3600e3 },
  { id: "24h", label: "Last 24 hours", ms: 24 * 3600e3 },
  { id: "boot", label: "Since PC started" },
  { id: "all", label: "Everything recorded" },
  { id: "custom", label: "Custom…" },
];

// remembered between visits
const state = { preset: "1h", comps: null as Set<string> | null, meas: new Set(MEASURES.map((m) => m.id)), from: "", to: "" };

const localInput = (t: number) => {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};

export async function mountReports(el: HTMLElement) {
  const info = await invoke<Info>("get_info");
  const present = COMPONENTS.filter((c) => [...sensors.values()].some((s) => componentOf(s) === c.id));
  const presentMeasures = new Set([...sensors.values()].map(measureOf));
  if (!state.comps) state.comps = new Set(present.map((c) => c.id));
  if (!state.from) {
    state.from = localInput(Date.now() - 3600e3);
    state.to = localInput(Date.now());
  }

  el.innerHTML = `
    <div class="page-head"><div><h1>Reports</h1><p>Pick a time range and what to include, then save it as a PDF or an interactive web page.</p></div></div>
    <div class="report-grid">
      <div>
        <div class="card step"><h2><span class="n">1</span>Time range</h2>
          <div class="chips" id="presets">${PRESETS.map((p) => `<button class="chip" data-p="${p.id}">${p.label}</button>`).join("")}</div>
          <div class="custom" id="custom" hidden>
            <label>From <input type="datetime-local" id="from" value="${state.from}"></label>
            <label>To <input type="datetime-local" id="to" value="${state.to}"></label>
          </div>
          <p class="small muted" style="margin:12px 0 0">Sensiloop keeps the last ${info.retention_days} days and only records while it is running (window or tray).</p>
        </div>
        <div class="card step"><h2><span class="n">2</span>Parts of the PC</h2>
          <div class="checks" id="comps">${present.map((c) => `<label class="check"><input type="checkbox" value="${c.id}" ${state.comps!.has(c.id) ? "checked" : ""}>${c.label}</label>`).join("")}</div>
        </div>
        <div class="card step"><h2><span class="n">3</span>What to measure</h2>
          <div class="checks" id="meas">${MEASURES.map((m) => `<label class="check ${presentMeasures.has(m.id) ? "" : "dim"}"><input type="checkbox" value="${m.id}" ${state.meas.has(m.id) ? "checked" : ""}>${m.label}</label>`).join("")}</div>
          <div style="margin-top:10px;display:flex;gap:8px"><button class="btn" id="all">Select all</button><button class="btn" id="none">Clear</button></div>
        </div>
      </div>
      <div class="card summary" style="position:sticky;top:0">
        <h2>Your report</h2>
        <dl id="sum"></dl>
        <div class="export">
          <button class="btn primary" id="pdf">Save as PDF</button>
          <button class="btn" id="html">Save as web page (interactive)</button>
        </div>
        <p class="small muted" style="margin:14px 0 0">History on disk: ${bytes(info.db_bytes)} · ${info.samples.toLocaleString()} samples${info.first ? ` since ${fmtDay(info.first)}` : ""}.</p>
      </div>
    </div>`;

  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const presetsEl = $("#presets"), custom = $("#custom"), sum = $("#sum");

  function range(): { from: number; to: number; label: string } {
    const now = Date.now();
    const p = PRESETS.find((x) => x.id === state.preset)!;
    if (p.ms) return { from: now - p.ms, to: now, label: p.label };
    if (p.id === "boot") return { from: info.boot, to: now, label: `Since PC started (${fmtDay(info.boot)})` };
    if (p.id === "all") return { from: info.first ?? now - 60e3, to: now, label: "Everything recorded" };
    const from = new Date(state.from).getTime(), to = new Date(state.to).getTime();
    return { from, to, label: "Custom range" };
  }

  function refresh() {
    presetsEl.querySelectorAll<HTMLElement>("button").forEach((b) => b.classList.toggle("on", b.dataset.p === state.preset));
    custom.hidden = state.preset !== "custom";
    const r = range();
    const valid = r.to > r.from;
    const n = [...sensors.values()].filter((s) => state.comps!.has(componentOf(s)) && state.meas.has(measureOf(s))).length;
    sum.innerHTML = `<dt>Range</dt><dd>${r.label}</dd><dt>From</dt><dd>${valid ? fmtDay(r.from) : "—"}</dd><dt>To</dt><dd>${valid ? fmtDay(r.to) : "—"}</dd>
      <dt>Length</dt><dd>${valid ? dur(r.to - r.from) : "End must be after start"}</dd><dt>Sensors</dt><dd>${n}</dd>`;
    $<HTMLButtonElement>("#pdf").disabled = $<HTMLButtonElement>("#html").disabled = !valid || !n;
  }

  presetsEl.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b) (state.preset = b.dataset.p!), refresh();
  });
  $("#from").addEventListener("change", (e) => ((state.from = (e.target as HTMLInputElement).value), refresh()));
  $("#to").addEventListener("change", (e) => ((state.to = (e.target as HTMLInputElement).value), refresh()));
  const syncChecks = (box: HTMLElement, set: Set<string>) =>
    box.addEventListener("change", (e) => {
      const c = e.target as HTMLInputElement;
      c.checked ? set.add(c.value) : set.delete(c.value);
      refresh();
    });
  syncChecks($("#comps"), state.comps);
  syncChecks($("#meas"), state.meas);
  const setAll = (on: boolean) => {
    el.querySelectorAll<HTMLInputElement>("#comps input, #meas input").forEach((c) => (c.checked = on));
    state.comps!.clear();
    state.meas.clear();
    if (on) {
      present.forEach((c) => state.comps!.add(c.id));
      MEASURES.forEach((m) => state.meas.add(m.id));
    }
    refresh();
  };
  $("#all").addEventListener("click", () => setAll(true));
  $("#none").addEventListener("click", () => setAll(false));

  async function exportAs(kind: "pdf" | "html") {
    const btn = $<HTMLButtonElement>(`#${kind}`);
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Building report…";
    try {
      const r = range();
      const sel: Selection = { ...r, components: state.comps!, measures: state.meas };
      const model = await buildModel(sel);
      const data = kind === "pdf" ? await toPdf(model) : toHtml(model);
      const path = await invoke<string | null>("save_report", { name: fileName(model, kind), ext: kind, data, base64: kind === "pdf" });
      if (path) toast(`Report saved`, "Open", () => invoke("open_path", { path }));
    } catch (e) {
      toast(`Couldn't build the report: ${e}`);
    } finally {
      btn.textContent = old;
      btn.disabled = false;
    }
  }
  $("#pdf").addEventListener("click", () => exportAs("pdf"));
  $("#html").addEventListener("click", () => exportAs("html"));
  refresh();
  return () => {};
}
