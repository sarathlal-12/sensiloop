// Interactive line charts (uPlot: tiny and fast). Hover shows exact values, drag to zoom,
// double-click to reset, click a legend item to hide/show a line.
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { fmt } from "./format";

export const PALETTE = ["#E0403B", "#3B82F6", "#22A06B", "#E5A50A", "#8B5CF6", "#06B6D4", "#EC4899", "#84CC16", "#F97316", "#64748B", "#14B8A6", "#A855F7", "#EAB308", "#0EA5E9", "#F43F5E", "#10B981"];

export type Line = { label: string; unit: string; data: (number | null)[]; color?: string };

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export type Chart = { update: (t: number[], lines: Line[]) => void; destroy: () => void };

export function lineChart(el: HTMLElement, t: number[], lines: Line[], height = 260, theme?: { text: string; grid: string }): Chart {
  const text = theme?.text ?? cssVar("--muted");
  const grid = theme?.grid ?? cssVar("--line");
  const units = [...new Set(lines.map((l) => l.unit))];
  let zoomed = false;

  const axisFor = (unit: string, side: number) => ({
    scale: unit,
    side,
    stroke: text,
    grid: { stroke: grid, width: 1, show: side === 3 },
    ticks: { show: false },
    size: 62,
    values: (_u: uPlot, vals: number[]) => vals.map((v) => fmt(v, unit)),
  });

  const opts: uPlot.Options = {
    width: el.clientWidth || 600,
    height,
    ms: 1,
    padding: [10, 8, 0, 0],
    cursor: { drag: { x: true, y: false }, points: { size: 6 } },
    scales: Object.fromEntries(units.map((u) => [u, u === "%" ? { range: [0, 100] } : { auto: true }])) as uPlot.Scales,
    axes: [
      { stroke: text, grid: { show: false }, ticks: { show: false }, space: 70 },
      axisFor(units[0], 3),
      ...(units[1] ? [axisFor(units[1], 1)] : []),
    ],
    series: [
      { value: (_u, v) => (v == null ? "" : new Date(v).toLocaleTimeString()) },
      ...lines.map((l, i) => ({
        label: l.label,
        scale: units.indexOf(l.unit) < 2 ? l.unit : units[1],
        stroke: l.color ?? PALETTE[i % PALETTE.length],
        width: 1.75,
        spanGaps: false,
        points: { show: false },
        value: (_u: uPlot, v: number | null) => fmt(v, l.unit),
      })),
    ],
    legend: { live: true },
    hooks: { setSelect: [() => (zoomed = true)] },
  };

  const u = new uPlot(opts, [t, ...lines.map((l) => l.data)] as uPlot.AlignedData, el);
  u.over.addEventListener("dblclick", () => (zoomed = false));
  const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height }));
  ro.observe(el);

  return {
    update(t2, l2) {
      u.setData([t2, ...l2.map((l) => l.data)] as uPlot.AlignedData, !zoomed);
    },
    destroy() {
      ro.disconnect();
      u.destroy();
    },
  };
}

/** Lightweight SVG sparkline for the overview tiles. */
export function spark(values: (number | null)[], color: string, fixedMax?: number): string {
  const pts = values.map((v, i) => [i, v] as const).filter((p) => p[1] != null) as [number, number][];
  if (pts.length < 2) return "";
  const n = values.length - 1 || 1;
  const vs = pts.map((p) => p[1]);
  const max = fixedMax ?? Math.max(...vs);
  const min = fixedMax != null ? 0 : Math.min(...vs);
  const span = max - min || 1;
  const xy = pts.map(([i, v]) => `${((i / n) * 100).toFixed(2)},${(36 - ((v - min) / span) * 32).toFixed(2)}`);
  const line = `M${xy.join("L")}`;
  const area = `${line}L${xy[xy.length - 1].split(",")[0]},38L${xy[0].split(",")[0]},38Z`;
  return `<svg class="spark" viewBox="0 0 100 38" preserveAspectRatio="none"><path class="fill" d="${area}" fill="${color}"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
}
