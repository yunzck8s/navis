use std::path::{Component, Path, PathBuf};

use napi::bindgen_prelude::Buffer;
use napi::{Error, Result, Status};
use napi_derive::napi;

const DEFAULT_MAX_READ_BYTES: usize = 64 * 1024 * 1024; // 64 MiB safety cap if caller omits max_bytes

fn fs_err(msg: impl Into<String>) -> Error {
  Error::new(Status::GenericFailure, msg.into())
}

fn check_no_nul(s: &str, label: &str) -> Result<()> {
  if s.contains('\0') {
    return Err(fs_err(format!("{label} contains NUL byte")));
  }
  Ok(())
}

/// Validates a strictly-relative path (no empty path, no absolute/rooted/prefix path,
/// no `..` traversal, no NUL, no Windows ADS `:`). Returns clean normal components.
fn parse_safe_relative_components(relative_path: &str) -> Result<Vec<String>> {
  check_no_nul(relative_path, "relative_path")?;
  if relative_path.is_empty() {
    return Err(fs_err("relative_path must not be empty"));
  }

  let mut parts = Vec::new();
  for comp in Path::new(relative_path).components() {
    match comp {
      Component::Prefix(_) | Component::RootDir => {
        return Err(fs_err(format!(
          "relative_path must be relative, got: {relative_path}"
        )));
      }
      Component::ParentDir => {
        return Err(fs_err(format!(
          "path traversal ('..') is forbidden in relative_path: {relative_path}"
        )));
      }
      Component::CurDir => {}
      Component::Normal(seg) => {
        let seg_str = seg
          .to_str()
          .ok_or_else(|| fs_err("relative_path contains invalid UTF-8"))?;
        if seg_str.is_empty() {
          continue;
        }
        #[cfg(windows)]
        if seg_str.contains(':') {
          return Err(fs_err(format!(
            "colon / alternate data stream forbidden in relative_path: {relative_path}"
          )));
        }
        parts.push(seg_str.to_string());
      }
    }
  }

  if parts.is_empty() {
    return Err(fs_err("relative_path resolves to root directory"));
  }

  Ok(parts)
}

#[cfg(windows)]
fn normalize_win_path_str(raw: &str) -> String {
  let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
    format!(r"\\{rest}")
  } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
    rest.to_string()
  } else {
    raw.to_string()
  };

  // Trim trailing backslashes unless it is a drive root like "C:\".
  let bytes = stripped.as_bytes();
  if bytes.len() == 3 && bytes[1] == b':' && bytes[2] == b'\\' {
    return stripped;
  }
  stripped.trim_end_matches('\\').to_string()
}

/// Component-boundary containment check: `candidate` must be inside `canonical_root`
/// (or equal if `allow_equal` is true).
fn is_path_within_root(canonical_root: &str, canonical_candidate: &str, allow_equal: bool) -> bool {
  #[cfg(windows)]
  {
    let root = normalize_win_path_str(canonical_root).to_lowercase();
    let cand = normalize_win_path_str(canonical_candidate).to_lowercase();
    if cand == root {
      return allow_equal;
    }
    if root.ends_with('\\') {
      cand.starts_with(&root)
    } else {
      cand.starts_with(&root) && cand.as_bytes().get(root.len()) == Some(&b'\\')
    }
  }
  #[cfg(not(windows))]
  {
    let root = if canonical_root == "/" {
      "/"
    } else {
      canonical_root.trim_end_matches('/')
    };
    let cand = if canonical_candidate == "/" {
      "/"
    } else {
      canonical_candidate.trim_end_matches('/')
    };
    if cand == root {
      return allow_equal;
    }
    if root == "/" {
      cand.starts_with('/')
    } else {
      cand.starts_with(root) && cand.as_bytes().get(root.len()) == Some(&b'/')
    }
  }
}

#[cfg(windows)]
mod platform {
  use super::*;
  use std::ffi::OsStr;
  use std::fs;
  use std::os::windows::ffi::OsStrExt;
  use std::ptr;

  use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, GENERIC_READ,
    GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
  };
  use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, DeleteFileW, GetFileAttributesW, GetFileInformationByHandle, GetFileSizeEx,
    GetFinalPathNameByHandleW, ReadFile, RemoveDirectoryW, SetEndOfFile, SetFileAttributesW,
    SetFilePointerEx, WriteFile, BY_HANDLE_FILE_INFORMATION, CREATE_NEW, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_BEGIN, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, INVALID_FILE_ATTRIBUTES, OPEN_ALWAYS, OPEN_EXISTING,
    VOLUME_NAME_DOS,
  };

  struct OwnedHandle(HANDLE);

  impl Drop for OwnedHandle {
    fn drop(&mut self) {
      if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
        unsafe {
          CloseHandle(self.0);
        }
      }
    }
  }

  fn to_wide_null(path: &Path) -> Vec<u16> {
    path
      .as_os_str()
      .encode_wide()
      .chain(std::iter::once(0))
      .collect()
  }

  fn to_wide_str(s: &str) -> Vec<u16> {
    OsStr::new(s)
      .encode_wide()
      .chain(std::iter::once(0))
      .collect()
  }

  fn last_err_msg(action: &str, path: &Path) -> Error {
    let code = unsafe { GetLastError() };
    fs_err(format!(
      "{action} failed for '{}' (win32 error {code})",
      path.display()
    ))
  }

  fn final_path_from_handle(handle: HANDLE) -> Result<String> {
    let flags = FILE_NAME_NORMALIZED | VOLUME_NAME_DOS;
    let required = unsafe { GetFinalPathNameByHandleW(handle, ptr::null_mut(), 0, flags) };
    if required == 0 {
      let code = unsafe { GetLastError() };
      return Err(fs_err(format!(
        "GetFinalPathNameByHandleW sizing failed (win32 error {code})"
      )));
    }
    let mut buf = vec![0u16; required as usize + 1];
    let written =
      unsafe { GetFinalPathNameByHandleW(handle, buf.as_mut_ptr(), buf.len() as u32, flags) };
    if written == 0 || (written as usize) >= buf.len() {
      let code = unsafe { GetLastError() };
      return Err(fs_err(format!(
        "GetFinalPathNameByHandleW failed (win32 error {code})"
      )));
    }
    let raw = String::from_utf16(&buf[..written as usize])
      .map_err(|_| fs_err("GetFinalPathNameByHandleW returned invalid UTF-16"))?;
    Ok(normalize_win_path_str(&raw))
  }

  fn file_info(handle: HANDLE, path: &Path) -> Result<BY_HANDLE_FILE_INFORMATION> {
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
    if ok == 0 {
      return Err(last_err_msg("GetFileInformationByHandle", path));
    }
    Ok(info)
  }

  fn get_attrs(path: &Path) -> std::result::Result<u32, u32> {
    let wide = to_wide_null(path);
    let attrs = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if attrs == INVALID_FILE_ATTRIBUTES {
      Err(unsafe { GetLastError() })
    } else {
      Ok(attrs)
    }
  }

  /// Opens an existing path following links (used for canonicalizing root and checking
  /// resolved destinations) and returns `(final_path, file_attributes)`.
  fn canonicalize_existing(path: &Path) -> Result<(String, u32)> {
    let wide = to_wide_null(path);
    let handle = unsafe {
      CreateFileW(
        wide.as_ptr(),
        FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        ptr::null(),
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        ptr::null_mut(),
      )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
      return Err(last_err_msg("open path for canonicalization", path));
    }
    let guard = OwnedHandle(handle);
    let info = file_info(guard.0, path)?;
    let final_path = final_path_from_handle(guard.0)?;
    Ok((final_path, info.dwFileAttributes))
  }

  pub fn canonicalize_root_dir(root: &str) -> Result<String> {
    check_no_nul(root, "root")?;
    if root.is_empty() {
      return Err(fs_err("root must not be empty"));
    }
    let root_path = Path::new(root);
    let (canonical, attrs) = canonicalize_existing(root_path)?;
    if (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0 {
      return Err(fs_err(format!("root is not a directory: {root}")));
    }
    Ok(canonical)
  }

  pub fn validate_path_within_root_impl(root: &str, target: &str) -> Result<String> {
    let canonical_root = canonicalize_root_dir(root)?;
    check_no_nul(target, "target")?;

    if target.is_empty() || target == "." {
      return Ok(canonical_root);
    }

    let target_path = Path::new(target);
    let mut has_prefix = false;
    let mut has_root_dir = false;
    let mut rel_parts: Vec<String> = Vec::new();

    for comp in target_path.components() {
      match comp {
        Component::Prefix(_) => {
          has_prefix = true;
        }
        Component::RootDir => {
          has_root_dir = true;
        }
        Component::ParentDir => {
          return Err(fs_err(format!(
            "path traversal ('..') is forbidden: {target}"
          )));
        }
        Component::CurDir => {}
        Component::Normal(seg) => {
          let s = seg
            .to_str()
            .ok_or_else(|| fs_err("target contains invalid UTF-8"))?;
          if s.contains(':') {
            return Err(fs_err(format!(
              "colon / alternate data stream forbidden in target: {target}"
            )));
          }
          rel_parts.push(s.to_string());
        }
      }
    }

    let candidate: PathBuf = match (has_prefix, has_root_dir) {
      (true, true) => PathBuf::from(target),
      (false, false) => {
        let mut p = PathBuf::from(&canonical_root);
        for part in &rel_parts {
          p.push(part);
        }
        p
      }
      _ => {
        return Err(fs_err(format!(
          "ambiguous rooted or drive-relative target path forbidden: {target}"
        )));
      }
    };

    // Walk up from candidate to find the deepest existing path on disk.
    let mut existing = candidate.clone();
    let mut missing_tail: Vec<String> = Vec::new();

    loop {
      match get_attrs(&existing) {
        Ok(attrs) => {
          // Exists! If it's a reparse point (or contains one), canonicalize_existing resolves it.
          // If it's a dangling/broken reparse point, canonicalize_existing fails -> rejected.
          let (resolved_existing, _) = canonicalize_existing(&existing).map_err(|e| {
            if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
              fs_err(format!(
                "reparse point / symlink could not be resolved safely: {target} ({e})"
              ))
            } else {
              e
            }
          })?;

          if !is_path_within_root(&canonical_root, &resolved_existing, true) {
            return Err(fs_err(format!(
              "path escapes root boundary: target '{target}' resolves to '{resolved_existing}' outside '{canonical_root}'"
            )));
          }

          let mut final_path = PathBuf::from(&resolved_existing);
          for seg in missing_tail.iter().rev() {
            final_path.push(seg);
          }
          let final_str = normalize_win_path_str(&final_path.to_string_lossy());
          if !is_path_within_root(&canonical_root, &final_str, true) {
            return Err(fs_err(format!(
              "path escapes root boundary: '{final_str}' outside '{canonical_root}'"
            )));
          }
          return Ok(final_str);
        }
        Err(code) if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND => {
          let name = existing
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| {
              fs_err(format!(
                "path escapes root boundary (no existing ancestor inside root): {target}"
              ))
            })?
            .to_string();
          missing_tail.push(name);
          if !existing.pop() {
            return Err(fs_err(format!(
              "path escapes root boundary: {target}"
            )));
          }
        }
        Err(code) => {
          return Err(fs_err(format!(
            "failed to inspect path '{}' (win32 error {code})",
            existing.display()
          )));
        }
      }
    }
  }

  /// Verifies every intermediate ancestor from `canonical_root` down through `dirs`
  /// is NOT a reparse point and resolves inside `canonical_root`.
  /// If `create_missing` is true, creates missing directories safely.
  fn walk_and_verify_dirs(
    canonical_root: &str,
    dirs: &[String],
    create_missing: bool,
  ) -> Result<PathBuf> {
    let mut cur = PathBuf::from(canonical_root);
    for seg in dirs {
      cur.push(seg);
      match get_attrs(&cur) {
        Ok(attrs) => {
          if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(fs_err(format!(
              "reparse point / symlink ancestor rejected: '{}'",
              cur.display()
            )));
          }
          if (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0 {
            return Err(fs_err(format!(
              "ancestor path is not a directory: '{}'",
              cur.display()
            )));
          }
          let (resolved, _) = canonicalize_existing(&cur)?;
          if !is_path_within_root(canonical_root, &resolved, false) {
            return Err(fs_err(format!(
              "ancestor directory escapes root: '{resolved}' outside '{canonical_root}'"
            )));
          }
        }
        Err(code) if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND) && create_missing => {
          fs::create_dir(&cur).map_err(|e| {
            fs_err(format!("failed to create directory '{}': {e}", cur.display()))
          })?;
          let attrs = get_attrs(&cur).map_err(|c| {
            fs_err(format!(
              "failed to verify created directory '{}' (win32 error {c})",
              cur.display()
            ))
          })?;
          if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(fs_err(format!(
              "reparse point detected after directory creation: '{}'",
              cur.display()
            )));
          }
          let (resolved, _) = canonicalize_existing(&cur)?;
          if !is_path_within_root(canonical_root, &resolved, false) {
            return Err(fs_err(format!(
              "created directory escapes root: '{resolved}' outside '{canonical_root}'"
            )));
          }
        }
        Err(code) if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND => {
          return Err(fs_err(format!(
            "parent directory does not exist: '{}'",
            cur.display()
          )));
        }
        Err(code) => {
          return Err(fs_err(format!(
            "failed to stat ancestor directory '{}' (win32 error {code})",
            cur.display()
          )));
        }
      }
    }
    Ok(cur)
  }

  pub fn read_safe_file_impl(
    root: &str,
    relative_path: &str,
    max_bytes: Option<u32>,
  ) -> Result<Vec<u8>> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let limit = max_bytes
      .map(|m| m as usize)
      .unwrap_or(DEFAULT_MAX_READ_BYTES);

    let mut target = PathBuf::from(&canonical_root);
    for p in &parts {
      target.push(p);
    }

    // Open target directly with FILE_FLAG_OPEN_REPARSE_POINT so symlinks at leaf are not followed.
    let wide = to_wide_null(&target);
    let handle = unsafe {
      CreateFileW(
        wide.as_ptr(),
        GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        ptr::null(),
        OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT,
        ptr::null_mut(),
      )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
      return Err(last_err_msg("open file for safe read", &target));
    }
    let guard = OwnedHandle(handle);

    let info = file_info(guard.0, &target)?;
    if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
      return Err(fs_err(format!(
        "refusing to read symlink/reparse point: {relative_path}"
      )));
    }
    if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
      return Err(fs_err(format!(
        "refusing to read directory as file: {relative_path}"
      )));
    }

    // Kernel-resolved final path of the exact open handle catches any intermediate junction/symlink!
    let final_path = final_path_from_handle(guard.0)?;
    if !is_path_within_root(&canonical_root, &final_path, false) {
      return Err(fs_err(format!(
        "open handle escapes root: '{final_path}' outside '{canonical_root}'"
      )));
    }

    let mut file_size: i64 = 0;
    if unsafe { GetFileSizeEx(guard.0, &mut file_size) } == 0 {
      return Err(last_err_msg("GetFileSizeEx", &target));
    }
    if file_size < 0 || (file_size as u64) > (limit as u64) {
      return Err(fs_err(format!(
        "file size ({file_size} bytes) exceeds max_bytes limit ({limit})"
      )));
    }

    let mut out = Vec::with_capacity(file_size as usize);
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
      let mut bytes_read: u32 = 0;
      let ok = unsafe {
        ReadFile(
          guard.0,
          chunk.as_mut_ptr(),
          chunk.len() as u32,
          &mut bytes_read,
          ptr::null_mut(),
        )
      };
      if ok == 0 {
        return Err(last_err_msg("ReadFile", &target));
      }
      if bytes_read == 0 {
        break;
      }
      if out.len().saturating_add(bytes_read as usize) > limit {
        return Err(fs_err(format!(
          "file content exceeded max_bytes limit ({limit}) during read"
        )));
      }
      out.extend_from_slice(&chunk[..bytes_read as usize]);
    }

    Ok(out)
  }

  pub fn write_safe_file_impl(
    root: &str,
    relative_path: &str,
    content: &[u8],
    allow_overwrite: bool,
  ) -> Result<String> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let (file_name, parent_parts) = parts
      .split_last()
      .ok_or_else(|| fs_err("relative_path has no file name"))?;

    // Verify & create parent directories safely before touching the leaf file.
    let parent_dir = walk_and_verify_dirs(&canonical_root, parent_parts, true)?;
    let target = parent_dir.join(file_name);

    // IMPORTANT: Use OPEN_ALWAYS (never CREATE_ALWAYS!) with FILE_FLAG_OPEN_REPARSE_POINT
    // so if target is an existing symlink/reparse point we inspect it WITHOUT truncating its destination.
    let creation = if allow_overwrite {
      OPEN_ALWAYS
    } else {
      CREATE_NEW
    };

    let wide = to_wide_null(&target);
    let handle = unsafe {
      CreateFileW(
        wide.as_ptr(),
        GENERIC_WRITE | FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ,
        ptr::null(),
        creation,
        FILE_FLAG_OPEN_REPARSE_POINT,
        ptr::null_mut(),
      )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
      return Err(last_err_msg("open file for safe write", &target));
    }
    let guard = OwnedHandle(handle);

    let info = file_info(guard.0, &target)?;
    if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
      return Err(fs_err(format!(
        "refusing to write through symlink/reparse point: {relative_path}"
      )));
    }
    if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
      return Err(fs_err(format!(
        "refusing to overwrite directory as file: {relative_path}"
      )));
    }

    let final_path = final_path_from_handle(guard.0)?;
    if !is_path_within_root(&canonical_root, &final_path, false) {
      return Err(fs_err(format!(
        "write handle escapes root: '{final_path}' outside '{canonical_root}'"
      )));
    }

    // Truncate only AFTER the handle has been proven non-reparse and within root.
    if unsafe { SetFilePointerEx(guard.0, 0, ptr::null_mut(), FILE_BEGIN) } == 0 {
      return Err(last_err_msg("SetFilePointerEx", &target));
    }
    if unsafe { SetEndOfFile(guard.0) } == 0 {
      return Err(last_err_msg("SetEndOfFile", &target));
    }

    let mut written_total: usize = 0;
    while written_total < content.len() {
      let remaining = &content[written_total..];
      let chunk_len = remaining.len().min(u32::MAX as usize) as u32;
      let mut bytes_written: u32 = 0;
      let ok = unsafe {
        WriteFile(
          guard.0,
          remaining.as_ptr(),
          chunk_len,
          &mut bytes_written,
          ptr::null_mut(),
        )
      };
      if ok == 0 {
        return Err(last_err_msg("WriteFile", &target));
      }
      if bytes_written == 0 {
        return Err(fs_err("WriteFile wrote 0 bytes unexpectedly"));
      }
      written_total += bytes_written as usize;
    }

    Ok(final_path)
  }

  fn strip_readonly_if_needed(path: &Path, attrs: u32) -> Result<()> {
    if (attrs & FILE_ATTRIBUTE_READONLY) != 0 {
      let wide = to_wide_null(path);
      let new_attrs = attrs & !FILE_ATTRIBUTE_READONLY;
      let ok = unsafe { SetFileAttributesW(wide.as_ptr(), new_attrs) };
      if ok == 0 {
        return Err(last_err_msg("SetFileAttributesW (strip readonly)", path));
      }
    }
    Ok(())
  }

  fn delete_dir_recursive_safe(canonical_root: &str, dir_path: &Path) -> Result<()> {
    // Check raw (non-following) attributes first so we never traverse into a reparse point.
    let raw_attrs = get_attrs(dir_path).map_err(|code| {
      fs_err(format!(
        "failed to stat directory '{}' (win32 error {code})",
        dir_path.display()
      ))
    })?;
    if (raw_attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
      return Err(fs_err(format!(
        "refusing to recurse into reparse point directory: '{}'",
        dir_path.display()
      )));
    }
    // Verify this directory handle resolves strictly inside root before touching children.
    let (resolved_dir, dir_attrs) = canonicalize_existing(dir_path)?;
    if !is_path_within_root(canonical_root, &resolved_dir, false) {
      return Err(fs_err(format!(
        "directory to delete escapes root: '{resolved_dir}' outside '{canonical_root}'"
      )));
    }

    for entry_res in fs::read_dir(dir_path)
      .map_err(|e| fs_err(format!("read_dir failed for '{}': {e}", dir_path.display())))?
    {
      let entry = entry_res
        .map_err(|e| fs_err(format!("read_dir entry error in '{}': {e}", dir_path.display())))?;
      let child_path = entry.path();
      let child_attrs = match get_attrs(&child_path) {
        Ok(a) => a,
        Err(code) if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND => continue,
        Err(code) => {
          return Err(fs_err(format!(
            "failed to stat child '{}' (win32 error {code})",
            child_path.display()
          )));
        }
      };

      strip_readonly_if_needed(&child_path, child_attrs)?;

      if (child_attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        // Unlink ONLY the reparse point itself; NEVER recurse into its target!
        let wide = to_wide_null(&child_path);
        let ok = if (child_attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 {
          unsafe { RemoveDirectoryW(wide.as_ptr()) }
        } else {
          unsafe { DeleteFileW(wide.as_ptr()) }
        };
        if ok == 0 {
          return Err(last_err_msg("unlink reparse point child", &child_path));
        }
      } else if (child_attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 {
        delete_dir_recursive_safe(canonical_root, &child_path)?;
      } else {
        let wide = to_wide_null(&child_path);
        if unsafe { DeleteFileW(wide.as_ptr()) } == 0 {
          return Err(last_err_msg("DeleteFileW", &child_path));
        }
      }
    }

    strip_readonly_if_needed(dir_path, dir_attrs)?;
    let wide = to_wide_null(dir_path);
    if unsafe { RemoveDirectoryW(wide.as_ptr()) } == 0 {
      return Err(last_err_msg("RemoveDirectoryW", dir_path));
    }
    Ok(())
  }

  pub fn safe_delete_path_impl(root: &str, relative_path: &str) -> Result<bool> {
    delete_impl(root, relative_path, false)
  }

  pub fn delete_impl(root: &str, relative_path: &str, file_only: bool) -> Result<bool> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let (leaf, parent_parts) = parts
      .split_last()
      .ok_or_else(|| fs_err("refusing to delete root directory"))?;

    // Check ancestors: never traverse a symlink/junction ancestor!
    let parent_dir = match walk_and_verify_dirs(&canonical_root, parent_parts, false) {
      Ok(p) => p,
      Err(e) => {
        // Distinguish non-existent ordinary parent vs symlink escape error.
        let msg = e.reason.as_str();
        if msg.contains("parent directory does not exist") {
          return Ok(false);
        }
        return Err(e);
      }
    };

    let target = parent_dir.join(leaf);
    let attrs = match get_attrs(&target) {
      Ok(a) => a,
      Err(code) if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND => {
        return Ok(false);
      }
      Err(code) => {
        return Err(fs_err(format!(
          "failed to stat delete target '{}' (win32 error {code})",
          target.display()
        )));
      }
    };

    if file_only && (attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0 {
      return Err(fs_err("expected a regular file for deletion"));
    }

    // Refuse if target is a reparse point escaping root (or dangling).
    if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
      match canonicalize_existing(&target) {
        Ok((resolved, _)) if is_path_within_root(&canonical_root, &resolved, false) => {
          // Even for an internal symlink, unlink only the link itself.
          strip_readonly_if_needed(&target, attrs)?;
          let wide = to_wide_null(&target);
          let ok = if (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            unsafe { RemoveDirectoryW(wide.as_ptr()) }
          } else {
            unsafe { DeleteFileW(wide.as_ptr()) }
          };
          if ok == 0 {
            return Err(last_err_msg("unlink internal reparse point", &target));
          }
          return Ok(true);
        }
        _ => {
          return Err(fs_err(format!(
            "refusing to delete reparse point / symlink escaping root: {relative_path}"
          )));
        }
      }
    }

    // Confirm canonical target is strictly inside root (never root itself!).
    let (resolved, _) = canonicalize_existing(&target)?;
    if !is_path_within_root(&canonical_root, &resolved, false) {
      return Err(fs_err(format!(
        "refusing to delete path outside or equal to root: '{resolved}'"
      )));
    }

    if (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0 {
      delete_dir_recursive_safe(&canonical_root, &target)?;
    } else {
      strip_readonly_if_needed(&target, attrs)?;
      let wide = to_wide_str(&resolved);
      if unsafe { DeleteFileW(wide.as_ptr()) } == 0 {
        return Err(last_err_msg("DeleteFileW", &target));
      }
    }

    Ok(true)
  }
}

#[cfg(unix)]
mod platform {
  use super::*;
  use std::fs::{self, OpenOptions};
  use std::io::{Read, Write};
  use std::os::unix::fs::OpenOptionsExt;

  pub fn canonicalize_root_dir(root: &str) -> Result<String> {
    check_no_nul(root, "root")?;
    if root.is_empty() {
      return Err(fs_err("root must not be empty"));
    }
    let meta = fs::metadata(root).map_err(|e| fs_err(format!("root not accessible: {e}")))?;
    if !meta.is_dir() {
      return Err(fs_err(format!("root is not a directory: {root}")));
    }
    let canon = fs::canonicalize(root).map_err(|e| fs_err(format!("canonicalize root failed: {e}")))?;
    Ok(canon.to_string_lossy().to_string())
  }

  pub fn validate_path_within_root_impl(root: &str, target: &str) -> Result<String> {
    let canonical_root = canonicalize_root_dir(root)?;
    check_no_nul(target, "target")?;

    if target.is_empty() || target == "." {
      return Ok(canonical_root);
    }

    for comp in Path::new(target).components() {
      if matches!(comp, Component::ParentDir) {
        return Err(fs_err(format!("path traversal ('..') is forbidden: {target}")));
      }
    }

    let candidate = if Path::new(target).is_absolute() {
      PathBuf::from(target)
    } else {
      PathBuf::from(&canonical_root).join(target)
    };

    let mut existing = candidate.clone();
    let mut missing_tail = Vec::new();
    loop {
      match fs::symlink_metadata(&existing) {
        Ok(meta) => {
          let resolved = fs::canonicalize(&existing).map_err(|e| {
            if meta.file_type().is_symlink() {
              fs_err(format!("dangling or unreadable symlink rejected: {target} ({e})"))
            } else {
              fs_err(format!("canonicalize failed: {e}"))
            }
          })?;
          let resolved_str = resolved.to_string_lossy().to_string();
          if !is_path_within_root(&canonical_root, &resolved_str, true) {
            return Err(fs_err(format!(
              "path escapes root boundary: '{resolved_str}' outside '{canonical_root}'"
            )));
          }
          let mut final_path = resolved;
          for seg in missing_tail.iter().rev() {
            final_path.push(seg);
          }
          let final_str = final_path.to_string_lossy().to_string();
          if !is_path_within_root(&canonical_root, &final_str, true) {
            return Err(fs_err(format!(
              "path escapes root boundary: '{final_str}' outside '{canonical_root}'"
            )));
          }
          return Ok(final_str);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
          let name = existing
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| fs_err(format!("path escapes root boundary: {target}")))?
            .to_string();
          missing_tail.push(name);
          if !existing.pop() {
            return Err(fs_err(format!("path escapes root boundary: {target}")));
          }
        }
        Err(e) => return Err(fs_err(format!("stat failed: {e}"))),
      }
    }
  }

  fn walk_and_verify_dirs(
    canonical_root: &str,
    dirs: &[String],
    create_missing: bool,
  ) -> Result<PathBuf> {
    let mut cur = PathBuf::from(canonical_root);
    for seg in dirs {
      cur.push(seg);
      match fs::symlink_metadata(&cur) {
        Ok(meta) => {
          if meta.file_type().is_symlink() {
            return Err(fs_err(format!("symlink ancestor rejected: '{}'", cur.display())));
          }
          if !meta.is_dir() {
            return Err(fs_err(format!("ancestor is not a directory: '{}'", cur.display())));
          }
          let resolved = fs::canonicalize(&cur)
            .map_err(|e| fs_err(format!("canonicalize ancestor failed: {e}")))?;
          if !is_path_within_root(canonical_root, &resolved.to_string_lossy(), false) {
            return Err(fs_err("ancestor directory escapes root"));
          }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && create_missing => {
          fs::create_dir(&cur).map_err(|e| fs_err(format!("create_dir failed: {e}")))?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
          return Err(fs_err("parent directory does not exist"));
        }
        Err(e) => return Err(fs_err(format!("stat ancestor failed: {e}"))),
      }
    }
    Ok(cur)
  }

  pub fn read_safe_file_impl(
    root: &str,
    relative_path: &str,
    max_bytes: Option<u32>,
  ) -> Result<Vec<u8>> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let (leaf, parent_parts) = parts
      .split_last()
      .ok_or_else(|| fs_err("relative_path has no file name"))?;
    let parent = walk_and_verify_dirs(&canonical_root, parent_parts, false)?;
    let target = parent.join(leaf);
    let limit = max_bytes
      .map(|m| m as usize)
      .unwrap_or(DEFAULT_MAX_READ_BYTES);

    let mut file = OpenOptions::new()
      .read(true)
      .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
      .open(&target)
      .map_err(|e| fs_err(format!("safe open failed for '{relative_path}': {e}")))?;

    let meta = file.metadata().map_err(|e| fs_err(format!("fstat failed: {e}")))?;
    if !meta.is_file() {
      return Err(fs_err(format!("target is not a regular file: {relative_path}")));
    }
    if meta.len() > limit as u64 {
      return Err(fs_err(format!(
        "file size ({}) exceeds max_bytes limit ({limit})",
        meta.len()
      )));
    }

    let mut buf = Vec::new();
    let mut limited = Read::by_ref(&mut file).take((limit as u64).saturating_add(1));
    limited
      .read_to_end(&mut buf)
      .map_err(|e| fs_err(format!("read failed: {e}")))?;
    if buf.len() > limit {
      return Err(fs_err(format!("file exceeded max_bytes limit ({limit})")));
    }
    Ok(buf)
  }

  pub fn write_safe_file_impl(
    root: &str,
    relative_path: &str,
    content: &[u8],
    allow_overwrite: bool,
  ) -> Result<String> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let (leaf, parent_parts) = parts
      .split_last()
      .ok_or_else(|| fs_err("relative_path has no file name"))?;
    let parent = walk_and_verify_dirs(&canonical_root, parent_parts, true)?;
    let target = parent.join(leaf);

    let mut opts = OpenOptions::new();
    opts.write(true).custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    if allow_overwrite {
      opts.create(true).truncate(true);
    } else {
      opts.create_new(true);
    }

    let mut file = opts
      .open(&target)
      .map_err(|e| fs_err(format!("safe write open failed for '{relative_path}': {e}")))?;
    file
      .write_all(content)
      .map_err(|e| fs_err(format!("write failed: {e}")))?;

    let resolved = fs::canonicalize(&target)
      .map_err(|e| fs_err(format!("canonicalize written file failed: {e}")))?;
    let resolved_str = resolved.to_string_lossy().to_string();
    if !is_path_within_root(&canonical_root, &resolved_str, false) {
      return Err(fs_err("written path escapes root"));
    }
    Ok(resolved_str)
  }

  pub fn safe_delete_path_impl(root: &str, relative_path: &str) -> Result<bool> {
    delete_impl(root, relative_path, false)
  }

  pub fn delete_impl(root: &str, relative_path: &str, file_only: bool) -> Result<bool> {
    let canonical_root = canonicalize_root_dir(root)?;
    let parts = parse_safe_relative_components(relative_path)?;
    let (leaf, parent_parts) = parts
      .split_last()
      .ok_or_else(|| fs_err("refusing to delete root directory"))?;
    let parent = match walk_and_verify_dirs(&canonical_root, parent_parts, false) {
      Ok(p) => p,
      Err(e) if e.reason.contains("parent directory does not exist") => return Ok(false),
      Err(e) => return Err(e),
    };
    let target = parent.join(leaf);
    let meta = match fs::symlink_metadata(&target) {
      Ok(m) => m,
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
      Err(e) => return Err(fs_err(format!("lstat failed: {e}"))),
    };
    if file_only && !meta.is_file() {
      return Err(fs_err("expected a regular file for deletion"));
    }
    if meta.file_type().is_symlink() {
      match fs::canonicalize(&target) {
        Ok(r) if is_path_within_root(&canonical_root, &r.to_string_lossy(), false) => {
          fs::remove_file(&target).map_err(|e| fs_err(format!("unlink failed: {e}")))?;
          return Ok(true);
        }
        _ => return Err(fs_err("refusing to delete symlink escaping root")),
      }
    }
    if meta.is_dir() {
      fs::remove_dir_all(&target).map_err(|e| fs_err(format!("remove_dir_all failed: {e}")))?;
    } else {
      fs::remove_file(&target).map_err(|e| fs_err(format!("remove_file failed: {e}")))?;
    }
    Ok(true)
  }
}

/// Resolves canonical paths and verifies `target` stays strictly within `root`,
/// rejecting `..` traversal and symlinks/reparse points escaping `root`.
#[napi]
pub fn validate_path_within_root(root: String, target: String) -> Result<String> {
  platform::validate_path_within_root_impl(&root, &target)
}

/// Safely reads a file within `root` without following symlinks/reparse points
/// and verifying the kernel-resolved handle path stays within `root`.
#[napi]
pub fn read_safe_file(
  root: String,
  relative_path: String,
  max_bytes: Option<u32>,
) -> Result<Buffer> {
  let bytes = platform::read_safe_file_impl(&root, &relative_path, max_bytes)?;
  Ok(Buffer::from(bytes))
}

/// Safely writes a file within `root`, creating missing parent directories inside `root`
/// while refusing symlinks/reparse points and honoring `allow_overwrite` (default `true`).
#[napi]
pub fn write_safe_file(
  root: String,
  relative_path: String,
  content: Buffer,
  allow_overwrite: Option<bool>,
) -> Result<String> {
  platform::write_safe_file_impl(&root, &relative_path, content.as_ref(), allow_overwrite.unwrap_or(true))
}

/// Delete a regular file only. Never recurse into a directory or follow a link.
#[napi]
pub fn safe_delete_file(root: String, relative_path: String) -> Result<bool> {
  platform::delete_impl(&root, &relative_path, true)
}

/// Safely deletes a file or directory strictly inside `root`, refusing to delete `root`
/// itself or follow symlinks/reparse points escaping `root`, and stripping Windows read-only attributes.
#[napi]
pub fn safe_delete_path(root: String, relative_path: String) -> Result<bool> {
  platform::safe_delete_path_impl(&root, &relative_path)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::fs;
  use std::sync::atomic::{AtomicU64, Ordering};

  static COUNTER: AtomicU64 = AtomicU64::new(0);

  struct TempDir(PathBuf);

  impl TempDir {
    fn new(prefix: &str) -> Self {
      let id = COUNTER.fetch_add(1, Ordering::Relaxed);
      let dir = std::env::temp_dir().join(format!(
        "navis-native-{prefix}-{}-{id}",
        std::process::id()
      ));
      let _ = fs::remove_dir_all(&dir);
      fs::create_dir_all(&dir).expect("create temp dir");
      Self(dir)
    }

    fn path(&self) -> &Path {
      &self.0
    }
  }

  impl Drop for TempDir {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn validates_paths_inside_root_and_rejects_traversal() {
    let tmp = TempDir::new("validate");
    let root = tmp.path().join("workspace");
    let sibling = tmp.path().join("workspace2");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&sibling).unwrap();
    fs::write(root.join("hello.txt"), b"hi").unwrap();
    fs::write(sibling.join("secret.txt"), b"nope").unwrap();

    let root_s = root.to_string_lossy().to_string();

    // Valid relative existing and non-existing paths.
    let ok_existing = validate_path_within_root(root_s.clone(), "hello.txt".into()).unwrap();
    assert!(ok_existing.to_lowercase().ends_with("hello.txt"));

    let ok_new = validate_path_within_root(root_s.clone(), "sub/dir/new.txt".into()).unwrap();
    assert!(ok_new.to_lowercase().ends_with("new.txt"));

    // Valid absolute path inside root.
    let ok_abs = validate_path_within_root(
      root_s.clone(),
      root.join("hello.txt").to_string_lossy().to_string(),
    )
    .unwrap();
    assert!(ok_abs.to_lowercase().ends_with("hello.txt"));

    // Traversal attempts must be rejected.
    assert!(validate_path_within_root(root_s.clone(), "../workspace2/secret.txt".into()).is_err());
    assert!(validate_path_within_root(root_s.clone(), "sub/../../outside.txt".into()).is_err());
    assert!(validate_path_within_root(root_s.clone(), "..".into()).is_err());

    // Prefix-collision sibling directory must be rejected.
    assert!(validate_path_within_root(
      root_s.clone(),
      sibling.join("secret.txt").to_string_lossy().to_string(),
    )
    .is_err());

    // NUL byte rejected.
    assert!(validate_path_within_root(root_s, "bad\0name.txt".into()).is_err());
  }

  #[test]
  fn write_read_overwrite_max_bytes_and_delete() {
    let tmp = TempDir::new("rwdel");
    let root = tmp.path().to_string_lossy().to_string();

    let written_path = platform::write_safe_file_impl(&root, "nested/data.txt", b"hello navis", false).unwrap();
    assert!(written_path.to_lowercase().ends_with("data.txt"));

    // Overwrite forbidden when allow_overwrite = false.
    assert!(platform::write_safe_file_impl(&root, "nested/data.txt", b"second", false).is_err());

    // Overwrite allowed when allow_overwrite = true.
    platform::write_safe_file_impl(&root, "nested/data.txt", b"updated content", true).unwrap();

    let data = platform::read_safe_file_impl(&root, "nested/data.txt", Some(1024)).unwrap();
    assert_eq!(data, b"updated content");

    // max_bytes enforcement.
    assert!(platform::read_safe_file_impl(&root, "nested/data.txt", Some(4)).is_err());

    // Traversal rejected on read/write/delete.
    assert!(platform::read_safe_file_impl(&root, "../escape.txt", None).is_err());
    assert!(platform::write_safe_file_impl(&root, "../escape.txt", b"x", true).is_err());
    assert!(platform::safe_delete_path_impl(&root, "../escape.txt").is_err());

    // Refuses deleting root itself.
    assert!(platform::safe_delete_path_impl(&root, ".").is_err());
    assert!(platform::safe_delete_path_impl(&root, "").is_err());

    // Nonexistent delete returns Ok(false).
    assert!(!platform::safe_delete_path_impl(&root, "does/not/exist.txt").unwrap());

    // Valid delete returns Ok(true).
    assert!(platform::safe_delete_path_impl(&root, "nested/data.txt").unwrap());
    assert!(!tmp.path().join("nested/data.txt").exists());
  }

  #[cfg(windows)]
  #[test]
  fn rejects_windows_junction_escape_and_strips_readonly_on_delete() {
    use std::process::Command;
    use windows_sys::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_READONLY};
    use std::os::windows::ffi::OsStrExt;

    let tmp = TempDir::new("winsec");
    let root = tmp.path().join("root");
    let outside = tmp.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let secret = outside.join("secret.txt");
    fs::write(&secret, b"top-secret").unwrap();

    // Create an NTFS directory junction inside root pointing to `outside` (works unprivileged!).
    let junction = root.join("escape_junc");
    let status = Command::new("cmd")
      .args([
        "/C",
        "mklink",
        "/J",
        &junction.to_string_lossy(),
        &outside.to_string_lossy(),
      ])
      .status()
      .expect("spawn mklink /J");
    assert!(status.success(), "mklink /J must succeed on NTFS");

    let root_s = root.to_string_lossy().to_string();

    // 1. validate_path_within_root rejects both existing & non-existing paths through the junction!
    assert!(validate_path_within_root(root_s.clone(), "escape_junc".into()).is_err());
    assert!(validate_path_within_root(root_s.clone(), "escape_junc/secret.txt".into()).is_err());
    assert!(validate_path_within_root(root_s.clone(), "escape_junc/new_file.txt".into()).is_err());

    // 2. read_safe_file rejects reading through the junction!
    assert!(platform::read_safe_file_impl(&root_s, "escape_junc/secret.txt", None).is_err());

    // 3. write_safe_file rejects writing through the junction AND does NOT create the file outside!
    assert!(platform::write_safe_file_impl(&root_s, "escape_junc/pwned.txt", b"bad", true).is_err());
    assert!(!outside.join("pwned.txt").exists());

    // 4. safe_delete_path refuses deleting through the junction AND outside secret survives!
    assert!(platform::safe_delete_path_impl(&root_s, "escape_junc/secret.txt").is_err());
    assert!(platform::safe_delete_path_impl(&root_s, "escape_junc").is_err());
    assert!(secret.exists());

    // 5. Rejects Windows ADS colon syntax.
    assert!(platform::write_safe_file_impl(&root_s, "note.txt:hidden", b"ads", true).is_err());

    // 6. Cleanly strips FILE_ATTRIBUTE_READONLY on delete (both single file and directory).
    let ro_dir = root.join("ro_dir");
    fs::create_dir_all(&ro_dir).unwrap();
    let ro_file = ro_dir.join("locked.txt");
    fs::write(&ro_file, b"readonly data").unwrap();
    let wide: Vec<u16> = ro_file
      .as_os_str()
      .encode_wide()
      .chain(std::iter::once(0))
      .collect();
    assert_ne!(unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_READONLY) }, 0);

    assert!(platform::safe_delete_path_impl(&root_s, "ro_dir").unwrap());
    assert!(!ro_dir.exists());

    // 7. Deleting a parent dir containing a nested junction unlinks ONLY the junction,
    //    never recursing into the outside directory!
    let container = root.join("container_with_junc");
    fs::create_dir_all(&container).unwrap();
    let nested_junc = container.join("nested_escape");
    let status2 = Command::new("cmd")
      .args([
        "/C",
        "mklink",
        "/J",
        &nested_junc.to_string_lossy(),
        &outside.to_string_lossy(),
      ])
      .status()
      .expect("spawn nested mklink /J");
    assert!(status2.success());
    assert!(platform::safe_delete_path_impl(&root_s, "container_with_junc").unwrap());
    assert!(!container.exists());
    assert!(secret.exists(), "outside secret must survive parent dir deletion");

    // Clean up junction before TempDir drop so outside dir isn't touched.
    let _ = fs::remove_dir(&junction);
  }
}
