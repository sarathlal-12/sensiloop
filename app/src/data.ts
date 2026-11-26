// Live data layer: sensor metadata, latest values and a rolling 15-minute history.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Sensor = { sid: number; key: string; name: string; kind: string; unit: string; hw: string; ht: string; sh: string };
export type Stat = { sid: number; min: number; max: number; avg: number; min_t: number; max_t: number };
export type Range = {
  from: number; to: number; samples: number; recorded_ms: number;
  gaps: [number, number][]; stats: Stat[]; t: number[];
  series: Record<string, { avg: (number | null)[]; max: (number | null)[] }>;
};
export type Info = {
  boot: number; app_start: number; first: number | null; last: number | null; samples: number;
  db_bytes: number; admin: boolean; pawnio: boolean; retention_days: number;
};
export type Settings = { interval_ms: number; alerts: boolean; cpu_limit: number; gpu_limit: number; tray_hint_shown: boolean };

export const WINDOW_MS = 15 * 60 * 1000;
export const sensors = new Map<number, Sensor>();
export const latest = new Map<number, number>();
export const hist = { t: [] as number[], v: new Map<number, (number | null)[]>() };
export let lastTick = 0;

const subs = new Set<() => void>();
export function onTick(f: () => void) {
  subs.add(f);
  return () => subs.delete(f);
}

async function loadSensors() {
  const list = await invoke<Sensor[]>("get_sensors");
  for (const s of list) sensors.set(s.sid, s);
}

export const queryRange = (from: number, to: number, sids: number[] | null, buckets: number) =>
  invoke<Range>("query_range", { from, to, sids, buckets });

export async function init() {
  await loadSensors();
  const now = Date.now();
  const r = await queryRange(now - WINDOW_MS, now, null, 450);
  hist.t = r.t.slice();
  for (const [sid, s] of Object.entries(r.series)) hist.v.set(+sid, s.avg.slice());
  const live = await invoke<{ t: number; values: [number, number][] }>("get_live");
  for (const [sid, v] of live.values) latest.set(sid, v);
  lastTick = live.t;

  await listen<{ t: number; v: [number, number][]; new_sensors: boolean }>("tick", async (e) => {
    const { t, v, new_sensors } = e.payload;
    if (new_sensors) await loadSensors();
    lastTick = t;
    latest.clear();
    for (const [sid, val] of v) latest.set(sid, val);
    hist.t.push(t);
    const n = hist.t.length;
    for (const [sid, val] of v) {
      let arr = hist.v.get(sid);
      if (!arr) hist.v.set(sid, (arr = new Array(n - 1).fill(null)));
      arr.push(val);
    }
    for (const [sid, arr] of hist.v) if (arr.length < n) arr.push(latest.has(sid) ? latest.get(sid)! : null);
    // Trim to the window
    let cut = 0;
    while (cut < hist.t.length && hist.t[cut] < t - WINDOW_MS) cut++;
    if (cut) {
      hist.t.splice(0, cut);
      for (const arr of hist.v.values()) arr.splice(0, cut);
    }
    subs.forEach((f) => f());
  });
}

// ---------- classification ----------

export type Component = { id: string; label: string; match: (s: Sensor) => boolean };
export const COMPONENTS: Component[] = [
  { id: "cpu", label: "CPU", match: (s) => s.ht === "Cpu" },
  { id: "gpu", label: "Graphics (GPU)", match: (s) => s.ht.startsWith("Gpu") },
  { id: "memory", label: "Memory (RAM)", match: (s) => s.ht === "Memory" },
  { id: "storage", label: "Storage", match: (s) => s.ht === "Storage" },
  { id: "battery", label: "Battery", match: (s) => s.ht === "Battery" },
  { id: "network", label: "Network", match: (s) => s.ht === "Network" },
  { id: "board", label: "Motherboard & fans", match: (s) => ["Motherboard", "SuperIO", "EmbeddedController", "Cooler", "Psu"].includes(s.ht) },
  { id: "other", label: "Other", match: () => true },
];
export const componentOf = (s: Sensor) => COMPONENTS.find((c) => c.match(s))!.id;

export type Measure = { id: string; label: string; kinds: string[] };
export const MEASURES: Measure[] = [
  { id: "temp", label: "Temperatures", kinds: ["Temperature"] },
  { id: "load", label: "Usage", kinds: ["Load"] },
  { id: "clock", label: "Clock speeds", kinds: ["Clock", "Frequency"] },
  { id: "power", label: "Power & voltage", kinds: ["Power", "Voltage", "Current"] },
  { id: "fan", label: "Fans & cooling", kinds: ["Fan", "Control", "Flow"] },
  { id: "data", label: "Memory & data used", kinds: ["Data", "SmallData"] },
  { id: "net", label: "Transfer speed", kinds: ["Throughput"] },
  { id: "level", label: "Battery & levels", kinds: ["Level", "Energy", "Factor", "TimeSpan", "Humidity", "Noise", "Conductivity"] },
];
export const measureOf = (s: Sensor) => (MEASURES.find((m) => m.kinds.includes(s.kind)) ?? MEASURES[MEASURES.length - 1]).id;

export const hwLabel = (s: Sensor) => (s.sh ? `${s.hw} · ${s.sh}` : s.hw);

/** Find a sensor by component predicate, kind and name regex (first match in priority order). */
export function find(pred: (s: Sensor) => boolean, kind: string, ...names: RegExp[]): Sensor | undefined {
  const pool = [...sensors.values()].filter((s) => pred(s) && s.kind === kind);
  for (const re of names) {
    const hit = pool.find((s) => re.test(s.name));
    if (hit) return hit;
  }
  return names.length ? undefined : pool[0];
}

/** A value that is really "not available" (sensors that need the driver report 0). */
export function val(s: Sensor | undefined): number | null {
  if (!s) return null;
  const v = latest.get(s.sid);
  if (v == null) return null;
  if (v === 0 && ["Temperature", "Clock", "Power", "Voltage", "Fan"].includes(s.kind)) return null;
  return v;
}
