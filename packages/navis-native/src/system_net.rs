use napi::{Error, Result, Status};
use napi_derive::napi;

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemProxyConfig {
  pub enabled: bool,
  pub server: Option<String>,
  pub bypass: Option<String>,
  pub pac_url: Option<String>,
}

fn net_err(msg: impl Into<String>) -> Error {
  Error::new(Status::GenericFailure, msg.into())
}

#[cfg(windows)]
mod platform {
  use super::*;
  use std::ptr;

  use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
  use base64::Engine;
  use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS,
  };
  use windows_sys::Win32::Security::Cryptography::{
    CertCloseStore, CertEnumCertificatesInStore, CertOpenSystemStoreW, HCERTSTORE,
  };
  use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD,
    REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
  };

  fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
  }

  struct RegKeyGuard(HKEY);

  impl Drop for RegKeyGuard {
    fn drop(&mut self) {
      if !self.0.is_null() {
        unsafe {
          RegCloseKey(self.0);
        }
      }
    }
  }

  struct CertStoreGuard(HCERTSTORE);

  impl Drop for CertStoreGuard {
    fn drop(&mut self) {
      if !self.0.is_null() {
        unsafe {
          CertCloseStore(self.0, 0);
        }
      }
    }
  }

  fn query_reg_dword(hkey: HKEY, value_name: &str) -> Result<Option<u32>> {
    let wide_name = to_wide_null(value_name);
    let mut val_type: REG_VALUE_TYPE = 0;
    let mut data: [u8; 4] = [0; 4];
    let mut cb_data: u32 = data.len() as u32;

    let rc = unsafe {
      RegQueryValueExW(
        hkey,
        wide_name.as_ptr(),
        ptr::null(),
        &mut val_type,
        data.as_mut_ptr(),
        &mut cb_data,
      )
    };
    if rc == ERROR_FILE_NOT_FOUND {
      return Ok(None);
    }
    if rc != ERROR_SUCCESS {
      return Err(net_err(format!(
        "RegQueryValueExW('{value_name}') failed (win32 error {rc})"
      )));
    }
    if val_type != REG_DWORD || cb_data != 4 {
      return Ok(None);
    }
    Ok(Some(u32::from_le_bytes(data)))
  }

  fn query_reg_string(hkey: HKEY, value_name: &str) -> Result<Option<String>> {
    let wide_name = to_wide_null(value_name);
    let mut val_type: REG_VALUE_TYPE = 0;
    let mut cb_data: u32 = 0;

    let rc = unsafe {
      RegQueryValueExW(
        hkey,
        wide_name.as_ptr(),
        ptr::null(),
        &mut val_type,
        ptr::null_mut(),
        &mut cb_data,
      )
    };
    if rc == ERROR_FILE_NOT_FOUND {
      return Ok(None);
    }
    if rc != ERROR_SUCCESS && rc != ERROR_MORE_DATA {
      return Err(net_err(format!(
        "RegQueryValueExW('{value_name}') sizing failed (win32 error {rc})"
      )));
    }
    if (val_type != REG_SZ && val_type != REG_EXPAND_SZ) || cb_data == 0 {
      return Ok(None);
    }

    let u16_len = (cb_data as usize).div_ceil(2);
    let mut buf = vec![0u16; u16_len];
    let mut actual_bytes = (buf.len() * 2) as u32;
    let rc2 = unsafe {
      RegQueryValueExW(
        hkey,
        wide_name.as_ptr(),
        ptr::null(),
        &mut val_type,
        buf.as_mut_ptr().cast::<u8>(),
        &mut actual_bytes,
      )
    };
    if rc2 != ERROR_SUCCESS {
      return Err(net_err(format!(
        "RegQueryValueExW('{value_name}') read failed (win32 error {rc2})"
      )));
    }

    let units = (actual_bytes as usize) / 2;
    let slice = &buf[..units.min(buf.len())];
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    let text = String::from_utf16_lossy(&slice[..end]).trim().to_string();
    if text.is_empty() {
      Ok(None)
    } else {
      Ok(Some(text))
    }
  }

  pub fn get_system_proxy_impl() -> Result<SystemProxyConfig> {
    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut hkey: HKEY = ptr::null_mut();
    let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
    if rc == ERROR_FILE_NOT_FOUND {
      return Ok(SystemProxyConfig {
        enabled: false,
        server: None,
        bypass: None,
        pac_url: None,
      });
    }
    if rc != ERROR_SUCCESS {
      return Err(net_err(format!(
        "RegOpenKeyExW(Internet Settings) failed (win32 error {rc})"
      )));
    }
    let _guard = RegKeyGuard(hkey);

    let enabled = query_reg_dword(hkey, "ProxyEnable")?.unwrap_or(0) != 0;
    let server = query_reg_string(hkey, "ProxyServer")?;
    let bypass = query_reg_string(hkey, "ProxyOverride")?;
    let pac_url = query_reg_string(hkey, "AutoConfigURL")?;

    Ok(SystemProxyConfig {
      enabled,
      server,
      bypass,
      pac_url,
    })
  }

  fn der_to_pem(der: &[u8]) -> String {
    let b64 = BASE64_STANDARD.encode(der);
    let mut pem = String::with_capacity(b64.len() + b64.len() / 64 + 64);
    pem.push_str("-----BEGIN CERTIFICATE-----\n");
    for chunk in b64.as_bytes().chunks(64) {
      // Base64 output is strictly ASCII.
      pem.push_str(std::str::from_utf8(chunk).unwrap_or_default());
      pem.push('\n');
    }
    pem.push_str("-----END CERTIFICATE-----\n");
    pem
  }

  pub fn get_trusted_root_cas_impl() -> Result<Vec<String>> {
    let store_name = to_wide_null("ROOT");
    let store = unsafe { CertOpenSystemStoreW(0, store_name.as_ptr()) };
    if store.is_null() {
      let code = unsafe { GetLastError() };
      return Err(net_err(format!(
        "CertOpenSystemStoreW('ROOT') failed (win32 error {code})"
      )));
    }
    let _guard = CertStoreGuard(store);

    let mut certs = Vec::new();
    let mut prev = ptr::null();
    loop {
      let ctx = unsafe { CertEnumCertificatesInStore(store, prev) };
      if ctx.is_null() {
        break;
      }
      let (ptr_bytes, len_bytes) = unsafe { ((*ctx).pbCertEncoded, (*ctx).cbCertEncoded as usize) };
      if !ptr_bytes.is_null() && len_bytes > 0 {
        let der = unsafe { std::slice::from_raw_parts(ptr_bytes, len_bytes) };
        certs.push(der_to_pem(der));
      }
      prev = ctx.cast_const();
    }

    Ok(certs)
  }
}

#[cfg(not(windows))]
mod platform {
  use super::*;

  pub fn get_system_proxy_impl() -> Result<SystemProxyConfig> {
    let server = std::env::var("HTTPS_PROXY")
      .or_else(|_| std::env::var("https_proxy"))
      .or_else(|_| std::env::var("HTTP_PROXY"))
      .or_else(|_| std::env::var("http_proxy"))
      .ok()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty());
    let bypass = std::env::var("NO_PROXY")
      .or_else(|_| std::env::var("no_proxy"))
      .ok()
      .map(|s| s.trim().to_string())
      .filter(|s| !s.is_empty());

    Ok(SystemProxyConfig {
      enabled: server.is_some(),
      server,
      bypass,
      pac_url: None,
    })
  }

  pub fn get_trusted_root_cas_impl() -> Result<Vec<String>> {
    Ok(Vec::new())
  }
}

/// Reads the host OS proxy configuration (Windows HKCU Internet Settings;
/// environment variable fallback on non-Windows).
#[napi]
pub fn get_system_proxy() -> Result<SystemProxyConfig> {
  platform::get_system_proxy_impl()
}

/// Enumerates trusted root CA certificates from the OS certificate store
/// (Windows CryptoAPI `"ROOT"` store) and returns PEM-encoded blocks.
#[napi]
pub fn get_trusted_root_cas() -> Result<Vec<String>> {
  platform::get_trusted_root_cas_impl()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn reads_system_proxy_without_error() {
    let cfg = get_system_proxy().expect("get_system_proxy");
    if let Some(ref server) = cfg.server {
      assert!(!server.is_empty());
    }
    if let Some(ref pac) = cfg.pac_url {
      assert!(!pac.is_empty());
    }
  }

  #[cfg(windows)]
  #[test]
  fn enumerates_windows_root_cas_as_valid_pem() {
    let cas = get_trusted_root_cas().expect("get_trusted_root_cas");
    assert!(
      !cas.is_empty(),
      "expected at least one trusted root CA in Windows ROOT store"
    );
    for pem in &cas {
      assert!(pem.starts_with("-----BEGIN CERTIFICATE-----\n"));
      assert!(pem.ends_with("-----END CERTIFICATE-----\n"));
    }
  }
}
