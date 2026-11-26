import "@fontsource-variable/inter";
import "./styles.css";
import { init, lastTick, onTick } from "./data";
import { dur } from "./format";
import { invoke } from "@tauri-apps/api/core";
import type { Info } from "./data";
import { mountOverview } from "./views/overview";
import { mountSensors } from "./views/sensors";
import { mountReports } from "./views/reports";
import { mountSettings } from "./views/settings";

type Mount = (el: HTMLElement) => Promise<() => void>;
const VIEWS: Record<string, Mount> = { overview: mountOverview, sensors: mountSensors, reports: mountReports, settings: mountSettings };

const viewEl = document.getElementById("view")!;
let unmount: (() => void) | null = null;
let seq = 0;

async function show(name: string) {
  const my = ++seq;
  unmount?.();
  unmount = null;
  document.querySelectorAll<HTMLButtonElement>("nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  viewEl.scrollTop = 0;
  const off = await VIEWS[name](viewEl);
  if (my === seq) unmount = off;
  else off();
}

let toastTimer = 0;
export function toast(msg: string, action?: string, onAction?: () => void) {
  const el = document.getElementById("toast")!;
  el.innerHTML = "";
  el.append(msg);
  if (action) {
    const b = document.createElement("button");
    b.textContent = action;
    b.onclick = () => {
      onAction?.();
      el.hidden = true;
    };
    el.append(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), action ? 8000 : 2500);
}

async function start() {
  document.querySelector("nav")!.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b?.dataset.view) show(b.dataset.view);
  });
  await init();
  const info = await invoke<Info>("get_info");
  const rec = document.querySelector(".rec")!;
  const recText = document.getElementById("rec-text")!;
  const up = document.getElementById("uptime")!;
  const status = () => {
    const live = Date.now() - lastTick < 15000;
    rec.classList.toggle("off", !live);
    recText.textContent = live ? "Recording" : "Waiting for sensors…";
    up.textContent = `PC on for ${dur(Date.now() - info.boot)}`;
  };
  status();
  onTick(status);
  setInterval(status, 10000);
  await show("overview");
}

start();
