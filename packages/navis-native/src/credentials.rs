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

#[cfg(any(target_os = "macos", test))]
mod keychain_aead {
  use super::*;
  use aes_gcm::aead::{Aead, KeyInit, Payload};
  use aes_gcm::{Aes256Gcm, Key, Nonce};
  use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
  use base64::Engine;
  use zeroize::Zeroizing;

  pub const WRAPPING_KEY_LEN: usize = 32;
  const ENVELOPE_MAGIC: &[u8; 4] = b"NVKC";
  const ENVELOPE_VERSION: u8 = 1;
  const NONCE_LEN: usize = 12;
  const TAG_LEN: usize = 16;
  const HEADER_LEN: usize = 4 + 1 + NONCE_LEN;
  const MIN_ENVELOPE_LEN: usize = HEADER_LEN + TAG_LEN;
  const KEYCHAIN_SEAL_AAD: &[u8] = b"navis-keychain-seal-v1";

  pub fn generate_wrapping_key() -> Result<Zeroizing<[u8; WRAPPING_KEY_LEN]>> {
    let mut key = Zeroizing::new([0u8; WRAPPING_KEY_LEN]);
    getrandom::getrandom(&mut key[..])
      .map_err(|e| cred_err(format!("failed to generate Keychain wrapping key: {e}")))?;
    Ok(key)
  }

  pub fn seal_with_wrapping_key(
    key: &[u8; WRAPPING_KEY_LEN],
    plaintext: &str,
  ) -> Result<String> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce_bytes)
      .map_err(|e| cred_err(format!("failed to generate AEAD nonce: {e}")))?;

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
      .encrypt(
        nonce,
        Payload {
          msg: plaintext.as_bytes(),
          aad: KEYCHAIN_SEAL_AAD,
        },
      )
      .map_err(|_| cred_err("AES-256-GCM encryption failed"))?;

    let mut blob = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    blob.extend_from_slice(ENVELOPE_MAGIC);
    blob.push(ENVELOPE_VERSION);
    blob.extend_from_slice(&nonce_bytes);
    blob.extend_from_slice(&ciphertext);

    Ok(BASE64_STANDARD.encode(&blob))
  }

  pub fn unseal_with_wrapping_key(
    key: &[u8; WRAPPING_KEY_LEN],
    ciphertext_b64: &str,
  ) -> Result<String> {
    let raw = BASE64_STANDARD
      .decode(ciphertext_b64.trim())
      .map_err(|e| cred_err(format!("invalid base64 ciphertext: {e}")))?;

    if raw.len() < MIN_ENVELOPE_LEN {
      return Err(cred_err("ciphertext envelope is truncated or empty"));
    }
    if &raw[..4] != ENVELOPE_MAGIC {
      return Err(cred_err("invalid macOS Keychain ciphertext header"));
    }
    if raw[4] != ENVELOPE_VERSION {
      return Err(cred_err(format!(
        "unsupported macOS Keychain ciphertext version {}",
        raw[4]
      )));
    }

    let nonce = Nonce::from_slice(&raw[5..HEADER_LEN]);
    let ciphertext = &raw[HEADER_LEN..];
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));

    let plain_bytes = Zeroizing::new(
      cipher
        .decrypt(
          nonce,
          Payload {
            msg: ciphertext,
            aad: KEYCHAIN_SEAL_AAD,
          },
        )
        .map_err(|_| cred_err("macOS Keychain ciphertext authentication failed"))?,
    );

    let plain_utf8 = std::str::from_utf8(&plain_bytes)
      .map_err(|e| cred_err(format!("decrypted secret is not valid UTF-8: {e}")))?
      .to_owned();

    Ok(plain_utf8)
  }
}

#[cfg(target_os = "macos")]
mod platform {
  use super::keychain_aead::{
    generate_wrapping_key, seal_with_wrapping_key, unseal_with_wrapping_key, WRAPPING_KEY_LEN,
  };
  use super::*;
  use security_framework::passwords::{get_generic_password, set_generic_password};
  use std::sync::Mutex;
  use zeroize::Zeroizing;

  const KEYCHAIN_SERVICE: &str = "com.navis.desktop.credentials";
  const KEYCHAIN_ACCOUNT: &str = "vault-wrapping-key-v1";
  const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

  static KEYCHAIN_INIT_LOCK: Mutex<()> = Mutex::new(());

  fn load_wrapping_key(create_if_missing: bool) -> Result<Zeroizing<[u8; WRAPPING_KEY_LEN]>> {
    let _guard = KEYCHAIN_INIT_LOCK
      .lock()
      .unwrap_or_else(|poisoned| poisoned.into_inner());

    match get_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
      Ok(raw_bytes) => {
        let raw = Zeroizing::new(raw_bytes);
        if raw.len() != WRAPPING_KEY_LEN {
          return Err(cred_err(format!(
            "macOS Keychain wrapping key has invalid length {} (expected {WRAPPING_KEY_LEN})",
            raw.len()
          )));
        }
        let mut key = Zeroizing::new([0u8; WRAPPING_KEY_LEN]);
        key.copy_from_slice(&raw);
        Ok(key)
      }
      Err(err) if err.code() == ERR_SEC_ITEM_NOT_FOUND => {
        if !create_if_missing {
          return Err(cred_err(
            "macOS Keychain wrapping key not found; cannot decrypt secret",
          ));
        }
        let key = generate_wrapping_key()?;
        set_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, &key[..]).map_err(|e| {
          cred_err(format!(
            "failed to store macOS Keychain wrapping key (OSStatus {}): {e}",
            e.code()
          ))
        })?;
        Ok(key)
      }
      Err(err) => Err(cred_err(format!(
        "failed to read macOS Keychain wrapping key (OSStatus {}): {err}",
        err.code()
      ))),
    }
  }

  pub fn encrypt_secret_impl(plaintext: &str) -> Result<String> {
    let key = load_wrapping_key(true)?;
    seal_with_wrapping_key(&key, plaintext)
  }

  pub fn decrypt_secret_impl(ciphertext_b64: &str) -> Result<String> {
    let key = load_wrapping_key(false)?;
    unseal_with_wrapping_key(&key, ciphertext_b64)
  }
}

#[cfg(all(not(windows), not(target_os = "macos")))]
mod platform {
  use super::*;

  pub fn encrypt_secret_impl(_plaintext: &str) -> Result<String> {
    Err(cred_err(
      "OS credential encryption (encrypt_secret) is not supported on this platform yet; Windows DPAPI and macOS Keychain are supported. Use Secret Service or an external vault instead of plaintext storage",
    ))
  }

  pub fn decrypt_secret_impl(_ciphertext_b64: &str) -> Result<String> {
    Err(cred_err(
      "OS credential decryption (decrypt_secret) is not supported on this platform yet; Windows DPAPI and macOS Keychain are supported. Use Secret Service or an external vault instead of plaintext storage",
    ))
  }
}

/// Encrypts a UTF-8 secret using OS credential protection (Windows DPAPI with
/// `CRYPTPROTECT_UI_FORBIDDEN`, or macOS Keychain-stored 256-bit wrapping key
/// with AES-256-GCM) and returns a base64-encoded ciphertext blob.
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

  #[test]
  fn keychain_aead_round_trip_nonce_uniqueness_and_tamper_rejection() {
    let key = keychain_aead::generate_wrapping_key().expect("generate_wrapping_key");
    let other_key = keychain_aead::generate_wrapping_key().expect("generate_wrapping_key");
    assert_ne!(&*key, &*other_key);

    let samples = [
      "",
      "dek-base64-32-byte-secret-material-0123456789",
      "unicode-秘密-🔐-line1\nline2",
    ];

    for sample in samples {
      let sealed_a =
        keychain_aead::seal_with_wrapping_key(&key, sample).expect("seal_with_wrapping_key");
      let sealed_b =
        keychain_aead::seal_with_wrapping_key(&key, sample).expect("seal_with_wrapping_key");
      assert!(!sealed_a.is_empty());
      // Fresh random 96-bit nonce must produce distinct ciphertexts each call.
      assert_ne!(sealed_a, sealed_b);
      if !sample.is_empty() {
        assert_ne!(sealed_a, sample);
      }

      let plain_a =
        keychain_aead::unseal_with_wrapping_key(&key, &sealed_a).expect("unseal_with_wrapping_key");
      let plain_b =
        keychain_aead::unseal_with_wrapping_key(&key, &sealed_b).expect("unseal_with_wrapping_key");
      assert_eq!(plain_a, sample);
      assert_eq!(plain_b, sample);

      // Wrong wrapping key must fail GCM authentication.
      assert!(keychain_aead::unseal_with_wrapping_key(&other_key, &sealed_a).is_err());
    }

    // Invalid base64 & empty/truncated blobs must fail cleanly.
    assert!(keychain_aead::unseal_with_wrapping_key(&key, "!!!not-base64!!!").is_err());
    assert!(keychain_aead::unseal_with_wrapping_key(&key, "").is_err());
    assert!(keychain_aead::unseal_with_wrapping_key(&key, "TlZLQwk=").is_err());

    // Tampered ciphertext byte, header magic, and version must all fail.
    let valid = keychain_aead::seal_with_wrapping_key(&key, "integrity-check").unwrap();
    let raw = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &valid).unwrap();

    let mut bad_tag = raw.clone();
    *bad_tag.last_mut().unwrap() ^= 0xFF;
    let bad_tag_b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bad_tag);
    assert!(keychain_aead::unseal_with_wrapping_key(&key, &bad_tag_b64).is_err());

    let mut bad_magic = raw.clone();
    bad_magic[0] ^= 0x01;
    let bad_magic_b64 =
      base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bad_magic);
    assert!(keychain_aead::unseal_with_wrapping_key(&key, &bad_magic_b64).is_err());

    let mut bad_ver = raw;
    bad_ver[4] = 99;
    let bad_ver_b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bad_ver);
    assert!(keychain_aead::unseal_with_wrapping_key(&key, &bad_ver_b64).is_err());
  }
}
