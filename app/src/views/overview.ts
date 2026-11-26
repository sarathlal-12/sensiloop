import { invoke } from "@tauri-apps/api/core";
import { lineChart, spark, type Line } from "../charts";
import { find, hist, onTick, sensors, val, type Info, type Sensor, type Settings } from "../data";
import { esc, fmt } from "../format";

const ICONS: Record<string, string> = {
  cpu: '<path d="M9 9h6v6H9zM7 3h2v2h2V3h2v2h2V3h2v2h2v2h2v2h-2v2h2v2h-2v2h2v2h-2v2h-2v2h-2v-2h-2v2h-2v-2H9v2H7v-2H5v-2H3v-2h2v-2H3v-2h2V9H3V7h2V5h2zm0 4v10h10V7z"/>',
  gpu: '<path d="M2 6h20v11h-2v2h-2v-2H8v2H6v-2H4v2H2zm2 2v7h16V8zm4 1.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0h4V11h-4zm0 2.5h4v1.5h-4z"/>',
  memory: '<path d="M2 7h20v9h-2v2h-2v-2h-2v2h-2v-2h-4v2H8v-2H6v2H4v-2H2zm2 2v5h16V9zm2 1h2v3H6zm4 0h2v3h-2zm4 0h2v3h-2z"/>',
  battery: '<path d="M3 7h16v3h2v4h-2v3H3zm2 2v6h12V9zm1 1h6v4H6z"/>',
  storage: '<path d="M4 4h16v16H4zm2 2v12h12V6zm6 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0 3a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/>',
  network: '<path d="M12 18a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM12 13c2 0 3.8.8 5 2.1l-1.4 1.4A5 5 0 0 0 12 15a5 5 0 0 0-3.6 1.5L7 15.1A7 7 0 0 1 12 13zm0-4.5c3.2 0 6.1 1.3 8.2 3.4l-1.4 1.4A9.5 9.5 0 0 0 12 10.5a9.5 9.5 0 0 0-6.8 2.8l-1.4-1.4A11.5 11.5 0 0 1 12 8.5zm0-4.5c4.4 0 8.4 1.8 11.3 4.7L21.9 10A14 14 0 0 0 12 6a14 14 0 0 0-9.9 4L.7 8.7A16 16 0 0 1 12 4z"/>',
};

type Tile = { id: string; title: string; sub: string; big: string; bigCls?: string; lbl: string; metrics: [string, string][]; extra?: string; sparkData?: (number | null)[]; sparkMax?: number };

const isCpu = (s: Sensor) => s.ht === "Cpu";
const series = (s?: Sensor) => (s ? hist.v.get(s.sid) ?? [] : []);
/** Last 5 minutes for the tile sparklines, without the empty stretch before the app started. */
function recent(s?: Sensor) {
  const cutoff = Date.now() - 5 * 60e3;
  let i = hist.t.findIndex((t) => t >= cutoff);
  const a = series(s);
  if (i < 0) i = a.length;
  while (i < a.length && a[i] == null) i++;
  return a.slice(i);
}
const tempCls = (v: number | null, limit: number) => (v == null ? "" : v >= limit ? "hot" : v >= limit - 12 ? "warm" : "");

function hardwareOf(pred: (s: Sensor) => boolean) {
  return [...new Set([...sensors.values()].filter(pred).map((s) => s.hw))];
}

function buildTiles(st: Settings): Tile[] {
  const tiles: Tile[] = [];

  // CPU
  const cpuName = hardwareOf(isCpu)[0];
  if (cpuName) {
    const temp = find(isCpu, "Temperature", /Tctl|Tdie|Package/i, /Core Max/i, /./);
    const load = find(isCpu, "Load", /CPU Total/i);
    const clock = find(isCpu, "Clock", /Cores \(Average\)$/i, /Core #1/i);
    const power = find(isCpu, "Power", /Package/i);
    const cores = [...sensors.values()].filter((s) => isCpu(s) && s.kind === "Load" && /^CPU Core #\d+$/.test(s.name));
    cores.sort((a, b) => +a.name.split("#")[1] - +b.name.split("#")[1]);
    const t = val(temp);
    tiles.push({
      id: "cpu", title: "CPU", sub: cpuName,
      big: t != null ? t.toFixed(0) : fmt(val(load), "%").replace(" %", ""), bigCls: tempCls(t, st.cpu_limit),
      lbl: t != null ? "°C  temperature" : "%  in use",
      metrics: [["Usage", fmt(val(load), "%")], ["Clock", fmt(val(clock), "MHz")], ["Power", fmt(val(power), "W")]],
      extra: cores.length
        ? `<div><h3 style="margin-bottom:6px">Each core / thread</h3><div class="cores">${cores
            .map((c) => `<div class="c" title="${esc(c.name)}: ${fmt(val(c), "%")}"><i style="height:${Math.min(100, val(c) ?? 0)}%"></i></div>`)
            .join("")}</div></div>`
        : "",
      sparkData: recent(load), sparkMax: 100,
    });
  }

  // GPUs (one tile each)
  for (const name of hardwareOf((s) => s.ht.startsWith("Gpu"))) {
    const g = (s: Sensor) => s.hw === name;
    const temp = find(g, "Temperature", /GPU Core/i, /./);
    const load = find(g, "Load", /GPU Core/i, /D3D 3D/i);
    const clock = find(g, "Clock", /GPU Core/i);
    const power = find(g, "Power", /Package|Power|Total/i, /./);
    const used = find(g, "SmallData", /GPU Memory Used/i, /Dedicated Memory Used/i);
    const total = find(g, "SmallData", /GPU Memory Total/i);
    const t = val(temp);
    const vram = val(used) != null && val(total) ? `${fmt(val(used), "MB")} of ${fmt(val(total), "MB")}` : fmt(val(used), "MB");
    tiles.push({
      id: "gpu", title: "Graphics", sub: name,
      big: t != null ? t.toFixed(0) : (val(load) ?? 0).toFixed(0), bigCls: tempCls(t, st.gpu_limit),
      lbl: t != null ? "°C  temperature" : "%  in use",
      metrics: [["Usage", fmt(val(load), "%")], ["Clock", fmt(val(clock), "MHz")], ["Power", fmt(val(power), "W")]],
      extra: `<div class="small muted">Video memory: <b style="color:var(--text)">${vram}</b></div>`,
      sparkData: recent(load), sparkMax: 100,
    });
  }

  // Memory
  const memList = hardwareOf((s) => s.ht === "Memory");
  const memHw = memList.find((h) => !/Virtual/i.test(h)) ?? memList[0];
  if (memHw) {
    const m = (s: Sensor) => s.hw === memHw;
    const load = find(m, "Load", /Memory/i);
    const used = find(m, "Data", /Used/i);
    const avail = find(m, "Data", /Available/i);
    const total = (val(used) ?? 0) + (val(avail) ?? 0);
    tiles.push({
      id: "memory", title: "Memory (RAM)", sub: total ? `${total.toFixed(1)} GB total` : "",
      big: (val(load) ?? 0).toFixed(0), lbl: "%  in use",
      metrics: [["Used", fmt(val(used), "GB")], ["Free", fmt(val(avail), "GB")], ["Total", total ? fmt(total, "GB") : "—"]],
      extra: `<div class="bar"><i style="width:${val(load) ?? 0}%"></i></div>`,
      sparkData: recent(load), sparkMax: 100,
    });
  }

  // Storage drives
  for (const name of hardwareOf((s) => s.ht === "Storage")) {
    const d = (s: Sensor) => s.hw === name;
    const temp = find(d, "Temperature", /./);
    const used = find(d, "Load", /Used Space/i);
    const act = find(d, "Load", /Total Activity/i);
    const rd = find(d, "Throughput", /Read/i);
    const wr = find(d, "Throughput", /Write/i);
    tiles.push({
      id: "storage", title: "Storage", sub: name,
      big: val(temp) != null ? val(temp)!.toFixed(0) : (val(used) ?? 0).toFixed(0),
      lbl: val(temp) != null ? "°C  temperature" : "%  full",
      metrics: [["Space used", fmt(val(used), "%")], ["Read", fmt(val(rd), "B/s")], ["Write", fmt(val(wr), "B/s")]],
      sparkData: recent(act ?? used), sparkMax: 100,
    });
  }

  // Battery
  const batHw = hardwareOf((s) => s.ht === "Battery")[0];
  if (batHw) {
    const b = (s: Sensor) => s.hw === batHw;
    const level = find(b, "Level", /Charge Level/i);
    const wear = find(b, "Level", /Degradation/i);
    const rate = find(b, "Power", /Rate/i);
    const r = val(rate);
    const state = r == null || Math.abs(r) < 0.05 ? "Plugged in / idle" : r > 0 ? "Charging" : "On battery";
    tiles.push({
      id: "battery", title: "Battery", sub: state,
      big: (val(level) ?? 0).toFixed(0), lbl: "%  charged",
      metrics: [["Power flow", r == null ? "—" : `${r > 0 ? "+" : ""}${r.toFixed(1)} W`], ["Wear", fmt(val(wear), "%")], ["Model", batHw]],
      extra: `<div class="bar"><i style="width:${val(level) ?? 0}%;background:var(--ok)"></i></div>`,
      sparkData: recent(level), sparkMax: 100,
    });
  }

  // Network adapters
  for (const name of hardwareOf((s) => s.ht === "Network")) {
    const n = (s: Sensor) => s.hw === name;
    const down = find(n, "Throughput", /Download/i);
    const up = find(n, "Throughput", /Upload/i);
    const dl = find(n, "Data", /Downloaded/i);
    const ul = find(n, "Data", /Uploaded/i);
    tiles.push({
      id: "network", title: "Network", sub: name,
      big: fmt(val(down) ?? 0, "B/s").split(" ")[0], lbl: `${fmt(val(down) ?? 0, "B/s").split(" ")[1]}  download`,
      metrics: [["Upload", fmt(val(up), "B/s")], ["Downloaded", fmt(val(dl), "GB")], ["Uploaded", fmt(val(ul), "GB")]],
      sparkData: recent(down),
    });
  }
  return tiles;
}

function tileHtml(t: Tile) {
  return `<div class="card tile">
    <div class="tile-head"><div class="ic"><svg viewBox="0 0 24 24">${ICONS[t.id] ?? ""}</svg></div>
      <div><h2>${esc(t.title)}</h2><div class="sub" title="${esc(t.sub)}">${esc(t.sub)}</div></div></div>
    <div class="big"><span class="num ${t.bigCls ?? ""}">${t.big}</span><span class="unit">${esc(t.lbl.split("  ")[0])}</span><span class="lbl">${esc(t.lbl.split("  ")[1] ?? "")}</span></div>
    <div class="metrics">${t.metrics.map(([k, v]) => `<div class="metric"><div class="k">${esc(k)}</div><div class="v" title="${esc(v)}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(v)}</div></div>`).join("")}</div>
    ${t.extra ?? ""}
    ${t.sparkData ? spark(t.sparkData, "var(--accent)", t.sparkMax) : ""}
  </div>`;
}

function chartLines(): Line[] {
  const lines: Line[] = [];
  const add = (label: string, s: Sensor | undefined, unit: string, color: string) => {
    if (s && series(s).some((v) => v != null && v !== 0)) lines.push({ label, unit, data: series(s), color });
  };
  const gpuHw = hardwareOf((s) => s.ht === "GpuNvidia" || s.ht === "GpuAmd")[0] ?? hardwareOf((s) => s.ht.startsWith("Gpu"))[0];
  const g = (s: Sensor) => s.hw === gpuHw;
  add("CPU temp", find(isCpu, "Temperature", /Tctl|Tdie|Package/i, /./), "°C", "#E0403B");
  add("GPU temp", find(g, "Temperature", /GPU Core/i), "°C", "#F97316");
  add("CPU usage", find(isCpu, "Load", /CPU Total/i), "%", "#3B82F6");
  add("GPU usage", find(g, "Load", /GPU Core/i), "%", "#8B5CF6");
  return lines;
}

export async function mountOverview(el: HTMLElement) {
  const [info, settings] = await Promise.all([invoke<Info>("get_info"), invoke<Settings>("get_settings")]);
  const banner = !info.admin
    ? `<div class="banner"><div><b>Run Sensiloop as administrator</b><p>Windows only lets admin apps read CPU temperatures, fans and voltages.</p></div></div>`
    : !info.pawnio
      ? `<div class="banner"><div><b>CPU temperature, fans and voltages need the free PawnIO driver</b><p>Sensiloop reads these through PawnIO, a small signed driver. Install it once, then restart Sensiloop.</p></div><button class="btn accent" id="get-pawnio">Get PawnIO</button></div>`
      : "";

  el.innerHTML = `
    <div class="page-head"><div><h1>Overview</h1><p>Your PC right now, updated every ${(settings.interval_ms / 1000).toFixed(settings.interval_ms % 1000 ? 1 : 0)} s.</p></div><span id="health" class="pill"><span class="dot"></span>Checking…</span></div>
    ${banner}
    <div class="tiles" id="tiles"></div>
    <div class="card chart-card"><div class="chart-head"><h2>Last 15 minutes</h2><span class="hint">Hover for exact values · drag to zoom · double-click to reset · click a name to hide it</span></div><div id="ov-chart"></div></div>`;
  el.querySelector("#get-pawnio")?.addEventListener("click", () => invoke("open_path", { path: "https://pawnio.eu/" }));

  const tilesEl = el.querySelector<HTMLElement>("#tiles")!;
  const health = el.querySelector<HTMLElement>("#health")!;
  const chartEl = el.querySelector<HTMLElement>("#ov-chart")!;
  let chart: ReturnType<typeof lineChart> | null = null;
  let chartKey = "";

  const render = () => {
    const tiles = buildTiles(settings);
    tilesEl.innerHTML = tiles.length ? tiles.map(tileHtml).join("") : `<div class="card empty">Waiting for the first sensor reading…</div>`;

    const cpuT = val(find(isCpu, "Temperature", /Tctl|Tdie|Package/i, /./));
    const gpuT = val(find((s) => s.ht.startsWith("Gpu"), "Temperature", /GPU Core/i));
    const hot = (cpuT ?? 0) >= settings.cpu_limit || (gpuT ?? 0) >= settings.gpu_limit;
    const warm = (cpuT ?? 0) >= settings.cpu_limit - 12 || (gpuT ?? 0) >= settings.gpu_limit - 12;
    health.className = `pill ${hot ? "hot" : warm ? "warn" : ""}`;
    health.innerHTML = `<span class="dot"></span>${hot ? "Running hot" : warm ? "Getting warm" : "All good"}`;

    const lines = chartLines();
    const key = lines.map((l) => l.label).join();
    if (!lines.length) return;
    if (!chart || key !== chartKey) {
      chart?.destroy();
      chartEl.innerHTML = "";
      chart = lineChart(chartEl, hist.t, lines, 260);
      chartKey = key;
    } else chart.update(hist.t, lines);
  };
  render();
  const off = onTick(render);
  return () => {
    off();
    chart?.destroy();
  };
}
