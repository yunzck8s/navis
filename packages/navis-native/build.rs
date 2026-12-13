fn main() {
  // On Windows MinGW-GNU with `napi` v2 (`napi-sys` uses runtime `libloading`
  // dynamic symbol resolution against the host `node.exe`), we do NOT link
  // against MSYS2's `libnode.dll`. On MSVC, macOS, Linux, and WASI we delegate
  // directly to `napi_build::setup()`.
  let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
  let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
  if target_os == "windows" && target_env == "gnu" {
    println!("cargo:rerun-if-env-changed=NAPI_FORCE_BUILD_NAVIS_NATIVE");
    return;
  }
  napi_build::setup();
}
