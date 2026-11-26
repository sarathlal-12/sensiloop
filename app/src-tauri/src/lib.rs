mod store;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use store::{Range, Sensor, Store};
use tauri::menu::{Menu, MenuItem};
use tauri::path::BaseDirectory;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const RETENTION_MS: i64 = 7 * 24 * 3600 * 1000;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Settings {
    interval_ms: u32,
    alerts: bool,
    cpu_limit: f32,
    gpu_limit: f32,
    tray_hint_shown: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { interval_ms: 2000, alerts: true, cpu_limit: 90.0, gpu_limit: 85.0, tray_hint_shown: false }
    }
}

#[derive(Default)]
struct Live {
    t: i64,
    values: Vec<(u16, f32)>,
    /// Since the app started: sid -> (min, max, sum, n)
    session: HashMap<u16, (f32, f32, f64, u64)>,
    last_cpu_alert: i64,
    last_gpu_alert: i64,
}

struct Shared {
    store: Mutex<Store>,
    live: Mutex<Live>,
    settings: Mutex<Settings>,
    child: Mutex<Option<Child>>,
    sensors: Mutex<HashMap<u16, Sensor>>,
    settings_path: PathBuf,
    db_path: PathBuf,
    app_start: i64,
    boot: i64,
    admin: bool,
    pawnio: bool,
}

type S<'a> = State<'a, Arc<Shared>>;

// ---------- helper process ----------

#[derive(Deserialize)]
struct RawTick {
    t: i64,
    s: Vec<RawSensor>,
}

#[derive(Deserialize)]
struct RawSensor {
    id: String,
    n: String,
    k: String,
    u: String,
    h: String,
    ht: String,
    #[serde(default)]
    sh: String,
    v: f32,
}

#[derive(Serialize, Clone)]
struct TickEvent {
    t: i64,
    v: Vec<(u16, f32)>,
    new_sensors: bool,
}

fn run_helper(app: AppHandle, shared: Arc<Shared>, exe: PathBuf) {
    let mut last_prune = 0i64;
    loop {
        let interval = shared.settings.lock().unwrap().interval_ms;
        let mut cmd = Command::new(&exe);
        cmd.arg(interval.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                eprintln!("helper spawn failed: {e} ({})", exe.display());
                std::thread::sleep(Duration::from_secs(5));
                continue;
            }
        };
        let stdout = child.stdout.take().unwrap();
        *shared.child.lock().unwrap() = Some(child);

        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(tick) = serde_json::from_str::<RawTick>(&line) else { continue };
            handle_tick(&app, &shared, tick);
            let now = now_ms();
            if now - last_prune > 3600_000 {
                last_prune = now;
                let _ = shared.store.lock().unwrap().prune(now - RETENTION_MS);
            }
        }
        // Helper exited (crashed, or killed to apply a new interval). Restart shortly.
        if let Some(mut c) = shared.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn handle_tick(app: &AppHandle, shared: &Shared, tick: RawTick) {
    let mut values = Vec::with_capacity(tick.s.len());
    let mut new_sensors = false;
    {
        let mut store = shared.store.lock().unwrap();
        let mut sensors = shared.sensors.lock().unwrap();
        for r in tick.s {
            let s = Sensor { sid: 0, key: r.id, name: r.n, kind: r.k, unit: r.u, hw: r.h, ht: r.ht, sh: r.sh };
            let Ok((sid, is_new)) = store.sensor_id(&s) else { continue };
            if is_new || !sensors.contains_key(&sid) {
                new_sensors = true;
                sensors.insert(sid, Sensor { sid, ..s });
            }
            values.push((sid, r.v));
        }
        let _ = store.insert_tick(tick.t, &values);
    }

    // Live state + alerts
    let settings = shared.settings.lock().unwrap().clone();
    let (cpu, gpu) = hottest(shared, &values);
    {
        let mut live = shared.live.lock().unwrap();
        live.t = tick.t;
        for (sid, v) in &values {
            let e = live.session.entry(*sid).or_insert((*v, *v, 0.0, 0));
            e.0 = e.0.min(*v);
            e.1 = e.1.max(*v);
            e.2 += *v as f64;
            e.3 += 1;
        }
        live.values = values.clone();
        if settings.alerts {
            if let Some(c) = cpu.filter(|c| *c >= settings.cpu_limit) {
                if tick.t - live.last_cpu_alert > 120_000 {
                    live.last_cpu_alert = tick.t;
                    notify(app, "CPU is running hot", &format!("CPU temperature is {c:.0} °C (your limit is {:.0} °C).", settings.cpu_limit));
                }
            }
            if let Some(g) = gpu.filter(|g| *g >= settings.gpu_limit) {
                if tick.t - live.last_gpu_alert > 120_000 {
                    live.last_gpu_alert = tick.t;
                    notify(app, "GPU is running hot", &format!("GPU temperature is {g:.0} °C (your limit is {:.0} °C).", settings.gpu_limit));
                }
            }
        }
    }
    // Only bother the webview when it exists (closed to tray = no window).
    if app.get_webview_window("main").is_some() {
        let _ = app.emit("tick", TickEvent { t: tick.t, v: values, new_sensors });
    }
}

/// Main CPU and GPU temperatures, ignoring hot-spot / memory-junction style sensors.
fn hottest(shared: &Shared, values: &[(u16, f32)]) -> (Option<f32>, Option<f32>) {
    let sensors = shared.sensors.lock().unwrap();
    let (mut cpu, mut gpu): (Option<f32>, Option<f32>) = (None, None);
    for (sid, v) in values {
        let Some(s) = sensors.get(sid) else { continue };
        if s.kind != "Temperature" || *v <= 1.0 {
            continue;
        }
        if s.ht == "Cpu" && !s.name.contains("Distance") {
            cpu = Some(cpu.map_or(*v, |c| c.max(*v)));
        } else if s.ht.starts_with("Gpu") && s.name.contains("Core") {
            gpu = Some(gpu.map_or(*v, |g| g.max(*v)));
        }
    }
    (cpu, gpu)
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

// ---------- window / tray ----------

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // On Windows, building a webview inside an event handler deadlocks (wry#583), so do it off-thread.
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .title("Sensiloop")
            .inner_size(1240.0, 820.0)
            .min_inner_size(900.0, 600.0)
            .build();
    });
}

fn stop_helper(shared: &Shared) {
    if let Some(mut c) = shared.child.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

// ---------- commands ----------

#[derive(Serialize)]
struct LiveOut {
    t: i64,
    values: Vec<(u16, f32)>,
    session: Vec<(u16, f32, f32, f32)>,
}

#[tauri::command]
fn get_sensors(s: S) -> Vec<Sensor> {
    s.sensors.lock().unwrap().values().cloned().collect()
}

#[tauri::command]
fn get_live(s: S) -> LiveOut {
    let live = s.live.lock().unwrap();
    LiveOut {
        t: live.t,
        values: live.values.clone(),
        session: live
            .session
            .iter()
            .map(|(sid, (mn, mx, sum, n))| (*sid, *mn, *mx, (*sum / (*n).max(1) as f64) as f32))
            .collect(),
    }
}

#[tauri::command]
async fn query_range(s: S<'_>, from: i64, to: i64, sids: Option<Vec<u16>>, buckets: usize) -> Result<Range, String> {
    s.store.lock().unwrap().range(from, to, sids.as_deref(), buckets).map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct Info {
    boot: i64,
    app_start: i64,
    first: Option<i64>,
    last: Option<i64>,
    samples: i64,
    db_bytes: u64,
    admin: bool,
    pawnio: bool,
    retention_days: u32,
}

#[tauri::command]
fn get_info(s: S) -> Info {
    let (first, last, samples) = s.store.lock().unwrap().bounds().unwrap_or((None, None, 0));
    let db_bytes = ["", "-wal"]
        .iter()
        .filter_map(|x| std::fs::metadata(format!("{}{x}", s.db_path.display())).ok())
        .map(|m| m.len())
        .sum();
    Info { boot: s.boot, app_start: s.app_start, first, last, samples, db_bytes, admin: s.admin, pawnio: s.pawnio, retention_days: 7 }
}

#[tauri::command]
fn get_settings(s: S) -> Settings {
    s.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(s: S, settings: Settings) -> Result<(), String> {
    let restart = {
        let mut cur = s.settings.lock().unwrap();
        let restart = cur.interval_ms != settings.interval_ms;
        *cur = Settings { interval_ms: settings.interval_ms.clamp(500, 10_000), ..settings };
        let _ = std::fs::write(&s.settings_path, serde_json::to_vec_pretty(&*cur).unwrap());
        restart
    };
    if restart {
        stop_helper(&s); // the helper loop restarts it with the new interval
    }
    Ok(())
}

#[tauri::command]
fn clear_history(s: S) -> Result<(), String> {
    s.store.lock().unwrap().clear().map_err(|e| e.to_string())
}

/// Asks where to save, then writes the report. `data` is text, or base64 when `base64` is true.
#[tauri::command]
async fn save_report(app: AppHandle, name: String, ext: String, data: String, base64: bool) -> Result<Option<String>, String> {
    let label = if ext == "pdf" { "PDF document" } else { "Web page" };
    let Some(path) = app.dialog().file().set_file_name(&name).add_filter(label, &[ext.as_str()]).blocking_save_file() else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let bytes = if base64 { decode_b64(&data)? } else { data.into_bytes() };
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
fn open_path(path: String) {
    let mut c = Command::new("explorer");
    c.arg(path);
    let _ = c.spawn();
}

#[tauri::command]
fn hide_tray_hint(s: S) {
    let mut cur = s.settings.lock().unwrap();
    cur.tray_hint_shown = true;
    let _ = std::fs::write(&s.settings_path, serde_json::to_vec_pretty(&*cur).unwrap());
}

fn decode_b64(s: &str) -> Result<Vec<u8>, String> {
    let s = s.split(',').next_back().unwrap_or(s); // allow data: URIs
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\r' | b'\n' | b' ' => continue,
            _ => return Err("bad base64".into()),
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

// ---------- system checks ----------

#[cfg(windows)]
fn boot_time() -> i64 {
    now_ms() - unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount64() } as i64
}
#[cfg(not(windows))]
fn boot_time() -> i64 {
    now_ms()
}

#[cfg(windows)]
fn is_admin() -> bool {
    unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 }
}
#[cfg(not(windows))]
fn is_admin() -> bool {
    false
}

/// LibreHardwareMonitor needs the PawnIO driver for CPU temps, fans and voltages.
fn pawnio_installed() -> bool {
    let mut c = Command::new("reg");
    c.args(["query", r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c.status().map(|s| s.success()).unwrap_or(false)
}

// ---------- app ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let settings_path = dir.join("settings.json");
            let settings: Settings = std::fs::read(&settings_path)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            let db_path = dir.join("history.db");
            let store = Store::open(&db_path)?;
            let _ = store.prune(now_ms() - RETENTION_MS);
            let sensors = store.sensors()?.into_iter().map(|s| (s.sid, s)).collect();

            let shared = Arc::new(Shared {
                store: Mutex::new(store),
                live: Mutex::new(Live::default()),
                settings: Mutex::new(settings),
                child: Mutex::new(None),
                sensors: Mutex::new(sensors),
                settings_path,
                db_path,
                app_start: now_ms(),
                boot: boot_time(),
                admin: is_admin(),
                pawnio: pawnio_installed(),
            });
            app.manage(shared.clone());

            let exe = app.path().resolve("resources/SensorHelper.exe", BaseDirectory::Resource)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || run_helper(handle, shared, exe));

            // Tray
            let open = MenuItem::with_id(app, "open", "Open Sensiloop", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit (stop logging)", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Sensiloop - logging")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_sensors,
            get_live,
            query_range,
            get_info,
            get_settings,
            set_settings,
            clear_history,
            save_report,
            open_path,
            hide_tray_hint
        ])
        .build(tauri::generate_context!())
        .expect("error while building Sensiloop");

    app.run(|app, event| match event {
        // Closing the window destroys the webview (frees its memory) but keeps logging in the tray.
        RunEvent::ExitRequested { api, code, .. } if code.is_none() => {
            api.prevent_exit();
            let shared = app.state::<Arc<Shared>>();
            let first_time = !shared.settings.lock().unwrap().tray_hint_shown;
            if first_time {
                notify(app, "Sensiloop is still logging", "It's in the system tray. Right-click the tray icon and pick Quit to stop.");
                hide_tray_hint(shared);
            }
        }
        RunEvent::Exit => stop_helper(&app.state::<Arc<Shared>>()),
        _ => {}
    });
}
