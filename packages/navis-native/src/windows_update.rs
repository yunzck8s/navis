use napi::{Error, Result, Status};
use napi_derive::napi;
use std::{path::Path, ptr};
use windows_sys::core::w;
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

/// The main process has already verified the release digest and obtained consent.
/// Use the Windows shell so that normal downloaded-file checks still apply.
#[napi]
pub fn launch_windows_update(file: String) -> Result<()> {
  let path = Path::new(&file);
  if file.contains('\0')
    || !path.is_absolute()
    || path.extension().and_then(|ext| ext.to_str()) != Some("exe")
    || path.parent().and_then(Path::file_name).and_then(|name| name.to_str()) != Some("desktop-updates")
  {
    return Err(Error::new(Status::InvalidArg, "Invalid update path"));
  }
  let executable: Vec<u16> = file.encode_utf16().chain([0]).collect();
  // NSIS keeps the registered install scope and directory. --force-run
  // relaunches assisted installers even when the wizard is silent.
  let result = unsafe {
    ShellExecuteW(
      ptr::null_mut(),
      w!("open"),
      executable.as_ptr(),
      w!("/S --updated --force-run"),
      ptr::null(),
      SW_SHOWNORMAL,
    )
  };
  if (result as isize) <= 32 {
    return Err(Error::new(Status::GenericFailure, "Windows did not launch the update"));
  }
  Ok(())
}
