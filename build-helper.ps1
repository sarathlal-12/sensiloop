# Publishes the sensor helper (Native AOT) into the Tauri app's resources folder.
$ErrorActionPreference = 'Stop'
$env:PATH = "C:\Program Files (x86)\Microsoft Visual Studio\Installer;$env:PATH"  # AOT linker needs vswhere
$out = "$PSScriptRoot\app\src-tauri\resources"
dotnet publish "$PSScriptRoot\sensor-helper\SensorHelper.csproj" -c Release -o "$PSScriptRoot\sensor-helper\publish"
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item "$PSScriptRoot\sensor-helper\publish\SensorHelper.exe" $out -Force
Write-Host "Helper copied to $out"
