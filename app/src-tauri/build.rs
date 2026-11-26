fn main() {
    // Release builds ask for admin (needed for CPU temps). Dev builds don't,
    // because `tauri dev` can't launch an exe that requires elevation.
    let release = std::env::var("PROFILE").map(|p| p == "release").unwrap_or(false);
    let mut attrs = tauri_build::Attributes::new();
    if release {
        attrs = attrs.windows_attributes(
            tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest")),
        );
    }
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
    println!("cargo:rerun-if-changed=app.manifest");
}
