use napi::{Error, Result, Status};
use napi_derive::napi;

fn cred_err(msg: impl Into<String>) -> Error {
  Error::new(Status::GenericFailure, msg.into())
}

#[cfg(windows)]
mod platform {
  use super::*;
  use std::ptr;

  use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
  use base64::Engine;
  use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
  use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
  };

  struct DpapiBlobGuard {
    ptr: *mut u8,
    len: usize,
    zeroize_on_drop: bool,
  }

  impl Drop for DpapiBlobGuard {
    fn drop(&mut self) {
      if !self.ptr.is_null() {
        unsafe {
          if self.zeroize_on_drop && self.len > 0 {
            ptr::write_volatile(self.ptr, 0);
            ptr::write_bytes(self.ptr, 0, self.len);
          }
          LocalFree(self.ptr.cast());
        }
      }
    }
  }

  pub fn encrypt_secret_impl(plaintext: &str) -> Result<String> {
    let bytes = plaintext.as_bytes();
    if bytes.len() > u32::MAX as usize {
      return Err(cred_err("plaintext exceeds maximum DPAPI input length"));
    }

    // Win32 CryptProtectData rejects pbData == NULL with ERROR_INVALID_PARAMETER (87)
    // even when cbData == 0, so pass a valid stack byte pointer for empty input.
    let mut empty_sentinel: u8 = 0;
    let in_blob = CRYPT_INTEGER_BLOB {
      cbData: bytes.len() as u32,
      pbData: if bytes.is_empty() {
        &mut empty_sentinel as *mut u8
      } else {
        bytes.as_ptr() as *mut u8
      },
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
      cbData: 0,
      pbData: ptr::null_mut(),
    };

    let ok = unsafe {
      CryptProtectData(
        &in_blob,
        ptr::null(),
        ptr::null(),
        ptr::null(),
        ptr::null(),
        CRYPTPROTECT_UI_FORBIDDEN,
        &mut out_blob,
      )
    };

    let _guard = DpapiBlobGuard {
      ptr: out_blob.pbData,
      len: out_blob.cbData as usize,
      zeroize_on_drop: false,
    };

    if ok == 0 {
      let code = unsafe { GetLastError() };
      return Err(cred_err(format!(
        "CryptProtectData failed (win32 error {code})"
      )));
    }

    let cipher = if out_blob.cbData == 0 || out_blob.pbData.is_null() {
      &[][..]
    } else {
      unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) }
    };

    Ok(BASE64_STANDARD.encode(cipher))
  }

  pub fn decrypt_secret_impl(ciphertext_b64: &str) -> Result<String> {
    let mut cipher_bytes = BASE64_STANDARD
      .decode(ciphertext_b64.trim())
      .map_err(|e| cred_err(format!("invalid base64 ciphertext: {e}")))?;

    if cipher_bytes.is_empty() {
      return Err(cred_err("ciphertext must not be empty"));
    }
    if cipher_bytes.len() > u32::MAX as usize {
      return Err(cred_err("ciphertext exceeds maximum DPAPI input length"));
    }

    let in_blob = CRYPT_INTEGER_BLOB {
      cbData: cipher_bytes.len() as u32,
      pbData: cipher_bytes.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
      cbData: 0,
      pbData: ptr::null_mut(),
    };

    let ok = unsafe {
      CryptUnprotectData(
        &in_blob,
        ptr::null_mut(),
        ptr::null(),
        ptr::null(),
        ptr::null(),
        CRYPTPROTECT_UI_FORBIDDEN,
        &mut out_blob,
      )
    };

    let _guard = DpapiBlobGuard {
      ptr: out_blob.pbData,
      len: out_blob.cbData as usize,
      zeroize_on_drop: true,
    };

    if ok == 0 {
      let code = unsafe { GetLastError() };
      return Err(cred_err(format!(
        "CryptUnprotectData failed (win32 error {code})"
      )));
    }

    let plain_bytes = if out_blob.cbData == 0 || out_blob.pbData.is_null() {
      Vec::new()
    } else {
      unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) }.to_vec()
    };

    String::from_utf8(plain_bytes)
      .map_err(|e| cred_err(format!("decrypted secret is not valid UTF-8: {e}")))
  }
}

#[cfg(not(windows))]
mod platform {
  use super::*;

  pub fn encrypt_secret_impl(_plaintext: &str) -> Result<String> {
    Err(cred_err(
      "DPAPI encrypt_secret is only supported on Windows; use OS Keychain / Secret Service on Unix",
    ))
  }

  pub fn decrypt_secret_impl(_ciphertext_b64: &str) -> Result<String> {
    Err(cred_err(
      "DPAPI decrypt_secret is only supported on Windows; use OS Keychain / Secret Service on Unix",
    ))
  }
}

/// Encrypts a UTF-8 secret using OS credential protection (Windows DPAPI with
/// `CRYPTPROTECT_UI_FORBIDDEN`) and returns a base64-encoded ciphertext blob.
#[napi]
pub fn encrypt_secret(plaintext: String) -> Result<String> {
  platform::encrypt_secret_impl(&plaintext)
}

/// Decrypts a base64-encoded secret produced by `encrypt_secret`.
#[napi]
pub fn decrypt_secret(ciphertext_b64: String) -> Result<String> {
  platform::decrypt_secret_impl(&ciphertext_b64)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[cfg(windows)]
  #[test]
  fn dpapi_round_trip_and_tamper_rejection() {
    let samples = [
      "",
      "sk-navis-ephemeral-test-secret-0123456789",
      "unicode-秘密-🔐-line1\nline2",
    ];

    for sample in samples {
      let encrypted = encrypt_secret(sample.to_string()).expect("encrypt_secret");
      assert!(!encrypted.is_empty());
      if !sample.is_empty() {
        assert_ne!(encrypted, sample);
      }
      let decrypted = decrypt_secret(encrypted).expect("decrypt_secret");
      assert_eq!(decrypted, sample);
    }

    // Invalid base64 must fail cleanly.
    assert!(decrypt_secret("!!!not-base64!!!".into()).is_err());

    // Tampered ciphertext must fail DPAPI integrity check.
    let mut raw = base64::Engine::decode(
      &base64::engine::general_purpose::STANDARD,
      encrypt_secret("integrity-check".into()).unwrap(),
    )
    .unwrap();
    if let Some(last) = raw.last_mut() {
      *last ^= 0xFF;
    }
    let tampered = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &raw);
    assert!(decrypt_secret(tampered).is_err());
  }
}
