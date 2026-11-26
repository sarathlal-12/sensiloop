# Third-party notices

Sensiloop includes or is built with the following open-source software. Each keeps its own licence.

| Component | Used for | Licence |
|---|---|---|
| [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) (LibreHardwareMonitorLib) | Reading hardware sensors (compiled into `SensorHelper.exe`) | MPL-2.0 |
| [HidSharp](https://www.zer7.com/software/hidsharp) | Used by LibreHardwareMonitor | Apache-2.0 |
| [.NET runtime](https://github.com/dotnet/runtime) incl. System.Management | Native AOT runtime of `SensorHelper.exe` | MIT |
| [Tauri](https://tauri.app) and its plugins | App shell, tray, dialogs, notifications | MIT or Apache-2.0 |
| [rusqlite](https://github.com/rusqlite/rusqlite) / [SQLite](https://sqlite.org) | History database | MIT / public domain |
| [serde](https://serde.rs), [windows-sys](https://github.com/microsoft/windows-rs) | Rust support crates | MIT or Apache-2.0 |
| [uPlot](https://github.com/leeoniya/uPlot) | Charts in the app and in HTML reports | MIT |
| [jsPDF](https://github.com/parallax/jsPDF) | PDF reports | MIT |
| [Inter](https://rsms.me/inter/) via @fontsource-variable/inter | Interface font | SIL Open Font License 1.1 |
| [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) | Installed by the setup if missing | Microsoft redistributable licence |

LibreHardwareMonitor is used unmodified from its NuGet package. Its source is available at the link above, as MPL-2.0 requires.

**PawnIO is not included.** CPU temperature, fans and voltages are read through the free
[PawnIO](https://pawnio.eu/) driver by namazso. Its installer has no redistribution licence, so Sensiloop's
setup offers to download it from the official release with `winget` instead of bundling it.
