pub mod credentials;
pub mod process_job;
pub mod safe_fs;
pub mod system_net;
#[cfg(windows)]
mod windows_update;

use napi_derive::napi;

pub use credentials::{decrypt_secret, encrypt_secret};
pub use process_job::{
  close_process_job, create_process_job, is_process_alive, terminate_process_job,
};
pub use safe_fs::{read_safe_file, safe_delete_file, safe_delete_path, validate_path_within_root, write_safe_file};
pub use system_net::{get_system_proxy, get_trusted_root_cas, SystemProxyConfig};

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeInfo {
  pub version: String,
  pub platform: String,
  pub arch: String,
  pub capabilities: Vec<String>,
}

/// Returns build metadata and supported native capabilities for this platform.
#[napi]
pub fn native_info() -> NativeInfo {
  #[cfg(windows)]
  let capabilities = vec![
    "safe_fs".to_string(),
    "process_job".to_string(),
    "dpapi_credentials".to_string(),
    "wininet_proxy".to_string(),
    "cryptoapi_root_cas".to_string(),
  ];

  #[cfg(target_os = "macos")]
  let capabilities = vec![
    "safe_fs".to_string(),
    "keychain_credentials".to_string(),
    "env_proxy".to_string(),
  ];

  #[cfg(all(not(windows), not(target_os = "macos")))]
  let capabilities = vec!["safe_fs".to_string(), "env_proxy".to_string()];

  NativeInfo {
    version: env!("CARGO_PKG_VERSION").to_string(),
    platform: std::env::consts::OS.to_string(),
    arch: std::env::consts::ARCH.to_string(),
    capabilities,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn native_info_reports_version_and_capabilities() {
    let info = native_info();
    assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    assert!(!info.platform.is_empty());
    assert!(!info.arch.is_empty());
    assert!(info.capabilities.iter().any(|c| c == "safe_fs"));
    #[cfg(windows)]
    {
      assert!(info.capabilities.iter().any(|c| c == "process_job"));
      assert!(info.capabilities.iter().any(|c| c == "dpapi_credentials"));
      assert!(info.capabilities.iter().any(|c| c == "wininet_proxy"));
      assert!(info.capabilities.iter().any(|c| c == "cryptoapi_root_cas"));
    }
    #[cfg(target_os = "macos")]
    {
      assert!(info.capabilities.iter().any(|c| c == "keychain_credentials"));
    }
  }
}
