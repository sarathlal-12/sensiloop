// Sensiloop sensor helper.
// Reads every hardware sensor through LibreHardwareMonitor and prints one JSON line per tick to stdout.
// Usage: SensorHelper.exe [intervalMs]   (default 2000). Exits when stdin closes (parent app quit).
using System.Globalization;
using System.Text;
using System.Text.Json;
using LibreHardwareMonitor.Hardware;

int interval = args.Length > 0 && int.TryParse(args[0], out var ms) ? Math.Clamp(ms, 250, 60000) : 2000;

var computer = new Computer
{
    IsCpuEnabled = true,
    IsGpuEnabled = true,
    IsMemoryEnabled = true,
    IsMotherboardEnabled = true,
    IsStorageEnabled = true,
    IsNetworkEnabled = true,
    IsBatteryEnabled = true,
    IsControllerEnabled = true,
    IsPsuEnabled = true,
};
computer.Open();

// Quit when the parent closes our stdin, so the helper never outlives the app.
// --standalone skips this (for testing from a shell with no stdin).
if (!args.Contains("--standalone")) new Thread(() =>
{
    try { while (Console.In.ReadLine() is not null) { } } catch { }
    try { computer.Close(); } catch { }
    Environment.Exit(0);
}) { IsBackground = true }.Start();

var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = false };

while (true)
{
    var started = DateTime.UtcNow;
    try
    {
        stdout.WriteLine(Tick());
        stdout.Flush();
    }
    catch (IOException) { return; } // parent pipe gone
    catch (Exception e)
    {
        Console.Error.WriteLine(e.Message);
    }
    var wait = interval - (int)(DateTime.UtcNow - started).TotalMilliseconds;
    if (wait > 0) Thread.Sleep(wait);
}

string Tick()
{
    using var buf = new MemoryStream();
    using (var w = new Utf8JsonWriter(buf))
    {
        w.WriteStartObject();
        w.WriteNumber("t", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        w.WriteStartArray("s");
        foreach (var hw in computer.Hardware)
        {
            if (hw.HardwareType == HardwareType.Network && !HasTraffic(hw)) continue;
            Write(w, hw, hw);
        }
        w.WriteEndArray();
        w.WriteEndObject();
    }
    return Encoding.UTF8.GetString(buf.ToArray());
}

void Write(Utf8JsonWriter w, IHardware root, IHardware hw)
{
    try { hw.Update(); } catch { return; }
    foreach (var sub in hw.SubHardware) Write(w, root, sub);
    foreach (var s in hw.Sensors)
    {
        if (s.Value is not float v || float.IsNaN(v) || float.IsInfinity(v)) continue;
        if (IsFixedLimit(s)) continue;
        w.WriteStartObject();
        w.WriteString("id", s.Identifier.ToString());
        w.WriteString("n", s.Name);
        w.WriteString("k", s.SensorType.ToString());
        w.WriteString("u", Unit(s.SensorType));
        w.WriteString("h", root.Name);
        w.WriteString("ht", root.HardwareType.ToString());
        if (!ReferenceEquals(root, hw)) w.WriteString("sh", hw.Name);
        w.WriteNumber("v", Math.Round(v, 3));
        w.WriteEndObject();
    }
}

// RAM and SSDs report fixed thresholds ("Thermal Sensor High Limit", "Critical Temperature") as if they
// were temperatures. They never change, so they only clutter charts and reports.
static bool IsFixedLimit(ISensor s) =>
    s.SensorType == SensorType.Temperature &&
    (s.Name.Contains("Limit", StringComparison.OrdinalIgnoreCase) ||
     s.Name.Contains("Resolution", StringComparison.OrdinalIgnoreCase) ||
     s.Name is "Warning Temperature" or "Critical Temperature");

// Windows lists many virtual/filter adapters (WFP, QoS, filter drivers) that duplicate the real one; skip those.
static bool HasTraffic(IHardware hw)
{
    string[] layers = ["-WFP", "-QoS", "Filter", "Scheduler", "-Native", "Virtual", "Loopback", "Teredo", "6to4", "IP-HTTPS", "Kernel Debug"];
    if (layers.Any(l => hw.Name.Contains(l, StringComparison.OrdinalIgnoreCase))) return false;
    try { hw.Update(); } catch { return false; }
    return hw.Sensors.Any(s => s.SensorType == SensorType.Data && s.Value > 0);
}

static string Unit(SensorType t) => t switch
{
    SensorType.Voltage => "V",
    SensorType.Current => "A",
    SensorType.Power => "W",
    SensorType.Clock => "MHz",
    SensorType.Temperature => "°C",
    SensorType.Load => "%",
    SensorType.Frequency => "Hz",
    SensorType.Fan => "RPM",
    SensorType.Flow => "L/h",
    SensorType.Control => "%",
    SensorType.Level => "%",
    SensorType.Humidity => "%",
    SensorType.Data => "GB",
    SensorType.SmallData => "MB",
    SensorType.Throughput => "B/s",
    SensorType.TimeSpan => "s",
    SensorType.Energy => "mWh",
    SensorType.Noise => "dBA",
    _ => "",
};
