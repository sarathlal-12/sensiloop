import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import type { Info, Settings } from "../data";
import { bytes, fmtDay } from "../format";
import { toast } from "../main";

export async function mountSettings(el: HTMLElement) {
  const [s, info] = await Promise.all([invoke<Settings>("get_settings"), invoke<Info>("get_info")]);
  el.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p>Sensiloop keeps logging while it's open or in the tray. Quit from the tray icon to stop.</p></div></div>
    <div class="settings-stack">
      <div class="card">
        <h3>Logging</h3>
        <div class="set-row"><div><b>Read sensors every</b><p>Faster = smoother charts, slightly more CPU and disk.</p></div>
          <select id="interval">${[1000, 2000, 5000, 10000].map((v) => `<option value="${v}" ${v === s.interval_ms ? "selected" : ""}>${v / 1000} second${v > 1000 ? "s" : ""}</option>`).join("")}</select></div>
        <div class="set-row"><div><b>History</b><p>Kept for ${info.retention_days} days, older data is deleted automatically. Using ${bytes(info.db_bytes)}${info.first ? `, oldest from ${fmtDay(info.first)}` : ""}.</p></div>
          <button class="btn" id="clear">Delete all history</button></div>
      </div>
      <div class="card">
        <h3>Temperature alerts</h3>
        <div class="set-row"><div><b>Warn me when it gets hot</b><p>A Windows notification, at most once every 2 minutes per part.</p></div>
          <label class="switch"><input type="checkbox" id="alerts" ${s.alerts ? "checked" : ""}><span></span></label></div>
        <div class="set-row"><div><b>CPU limit</b><p>Most laptop CPUs are fine up to 90–95 °C.</p></div><input type="number" id="cpu" min="50" max="110" value="${s.cpu_limit}"></div>
        <div class="set-row"><div><b>GPU limit</b><p>Most laptop GPUs are fine up to 85–87 °C.</p></div><input type="number" id="gpu" min="50" max="110" value="${s.gpu_limit}"></div>
      </div>
      <div class="card">
        <h3>About</h3>
        <div class="set-row"><div><b>Sensiloop ${await getVersion()}</b><p>Admin rights: ${info.admin ? "yes" : "no"} · PawnIO driver: ${info.pawnio ? "installed" : "not installed (CPU temperature, fans and voltages unavailable)"}</p></div></div>
      </div>
    </div>`;

  const $ = <T extends HTMLElement>(q: string) => el.querySelector<T>(q)!;
  const save = async () => {
    const next: Settings = {
      ...s,
      interval_ms: +$<HTMLSelectElement>("#interval").value,
      alerts: $<HTMLInputElement>("#alerts").checked,
      cpu_limit: Math.min(110, Math.max(50, +$<HTMLInputElement>("#cpu").value || 90)),
      gpu_limit: Math.min(110, Math.max(50, +$<HTMLInputElement>("#gpu").value || 85)),
    };
    await invoke("set_settings", { settings: next });
    Object.assign(s, next);
    toast("Saved");
  };
  ["#interval", "#alerts", "#cpu", "#gpu"].forEach((q) => $(q).addEventListener("change", save));
  $("#clear").addEventListener("click", async () => {
    if (!confirm("Delete all recorded history? This can't be undone.")) return;
    await invoke("clear_history");
    toast("History deleted");
    mountSettings(el);
  });
  return () => {};
}
