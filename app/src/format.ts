export function fmt(v: number | null | undefined, unit: string): string {
  if (v == null || Number.isNaN(v)) return "—";
  switch (unit) {
    case "°C": return `${v.toFixed(1)} °C`;
    case "%": return `${v.toFixed(1)} %`;
    case "MHz": return v >= 1000 ? `${(v / 1000).toFixed(2)} GHz` : `${v.toFixed(0)} MHz`;
    case "W": return `${v.toFixed(1)} W`;
    case "V": return `${v.toFixed(3)} V`;
    case "A": return `${v.toFixed(2)} A`;
    case "RPM": return `${v.toFixed(0)} RPM`;
    case "GB": return `${v.toFixed(2)} GB`;
    case "MB": return v >= 1024 ? `${(v / 1024).toFixed(2)} GB` : `${v.toFixed(0)} MB`;
    case "B/s": return rate(v);
    case "mWh": return `${(v / 1000).toFixed(1)} Wh`;
    case "s": return dur(v * 1000);
    case "Hz": return `${v.toFixed(0)} Hz`;
    default: return `${+v.toFixed(2)}${unit ? " " + unit : ""}`;
  }
}

export function rate(bps: number): string {
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${bps.toFixed(0)} B/s`;
}

export function dur(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 1) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const fmtDay = (t: number) =>
  new Date(t).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function bytes(n: number): string {
  if (n > 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n > 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
