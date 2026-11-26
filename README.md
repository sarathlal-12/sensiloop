# Sensiloop

**See what your PC is really doing.** Sensiloop is a free, light hardware monitor for Windows, in the spirit of
HWiNFO but much easier to read. It shows every temperature, clock and load in plain cards, keeps a 7-day
history while it sits in the tray, and turns any stretch of that history into a PDF or an interactive web report.

Website: https://sarath-apps.vercel.app/sensiloop/

## Download

Get **`Sensiloop_1.0.0_x64-setup.exe`** from [Releases](https://github.com/sarathlal-12/sensiloop/releases/latest).

- Windows 10 or 11, 64-bit. Everything Sensiloop needs is in the installer, including the WebView2 runtime,
  so it works offline on a fresh PC.
- At the end, the installer offers to install **PawnIO**, the free signed driver Sensiloop uses for CPU temperature,
  fans and voltages, from its official release. You can skip it; everything else still works.
- Windows may say *"Windows protected your PC"* because the app isn't code-signed. Click **More info › Run anyway**.

## What it does

- **Overview**: one card each for the CPU (temperature, usage, clock, power, a bar per core), graphics, RAM, drives,
  battery and network. Temperatures turn amber and red near your limit, and a badge says "All good" or "Running hot".
  A chart shows the last 15 minutes.
- **All sensors**: every reading grouped by part, with now / min / avg / max. Search, filter by type, and tick up to
  12 sensors to chart them together.
- **Reports**: pick the last 15 min, hour, 6 h, 24 h, *since the PC started*, everything recorded, or a custom range.
  Tick the parts and measurements, then save a **PDF** or an **interactive web page**. Reports include highlights
  (hottest moment, busiest moment), a chart per measurement and a min / avg / max / peak-time table, and say how much
  of the range was actually recorded.
- **Charts**: hover for exact values, drag to zoom, double-click to reset, click a name to hide that line.
- **Tray logging**: closing the window keeps Sensiloop logging in the tray (about 45 MB). Right-click the tray icon
  and pick **Quit** to stop.
- **Heat alerts**: a Windows notification when the CPU or GPU passes your limit.
- **Private**: no account, no analytics, no internet. History lives in
  `%APPDATA%\com.sensiloop.app\history.db` and is deleted after 7 days. Sensiloop only reads sensors; it never
  changes clocks, fans or settings.

## Troubleshooting

| Problem | Fix |
|---|---|
| CPU temperature shows "—" | Install [PawnIO](https://pawnio.eu/) (or click **Get PawnIO** on the banner), then restart Sensiloop. |
| Windows asks for admin every time | Expected. Windows only lets admin apps read CPU temperatures and voltages. |
| No fans listed | Many laptops don't share fan speeds with Windows apps. |
| A report has gaps | Sensiloop only records while it's running. The report shows the gaps and how much was recorded. |

## How it's built

| Part | What |
|---|---|
| `sensor-helper/` | .NET 10 + [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor), compiled with Native AOT to one ~7 MB exe that prints a JSON line of readings per tick |
| `app/src-tauri/` | Rust (Tauri 2): runs the helper, stores history in SQLite, tray, alerts, report queries |
| `app/src/` | TypeScript + [uPlot](https://github.com/leeoniya/uPlot) charts + [jsPDF](https://github.com/parallax/jsPDF) for reports |

Closing the window destroys the web view, so in the tray only the Rust app and the helper run.

## Build from source

Needs Node 20+, Rust (MSVC), the .NET 10 SDK and Visual Studio's C++ build tools (for Native AOT).

```powershell
.\build-helper.ps1          # publishes the sensor helper into app\src-tauri\resources
cd app
npm install
npm run tauri dev           # dev build (runs without admin, so CPU temps are blank)
npm run tauri build         # installer in app\src-tauri\target\release\bundle\nsis
```

## Licence

MIT, see [LICENSE](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
