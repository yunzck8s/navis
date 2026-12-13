use napi::{Error, Result, Status};
use napi_derive::napi;

fn job_err(msg: impl Into<String>) -> Error {
  Error::new(Status::GenericFailure, msg.into())
}

#[cfg(windows)]
mod platform {
  use super::*;
  use std::collections::HashMap;
  use std::ptr;
  use std::sync::atomic::{AtomicU64, Ordering};
  use std::sync::{Mutex, OnceLock};

  use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, HANDLE, STILL_ACTIVE,
    WAIT_TIMEOUT,
  };
  use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
  use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
  };
  use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SET_QUOTA, PROCESS_TERMINATE,
  };

  struct SafeJobHandle(HANDLE);

  // Win32 HANDLEs are opaque kernel handles safe to transfer/access across threads when synchronized.
  unsafe impl Send for SafeJobHandle {}

  impl Drop for SafeJobHandle {
    fn drop(&mut self) {
      if !self.0.is_null() {
        unsafe {
          CloseHandle(self.0);
        }
      }
    }
  }

  static JOB_REGISTRY: OnceLock<Mutex<HashMap<String, SafeJobHandle>>> = OnceLock::new();
  static JOB_SEQ: AtomicU64 = AtomicU64::new(1);

  fn registry() -> &'static Mutex<HashMap<String, SafeJobHandle>> {
    JOB_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
  }

  pub fn create_process_job_impl(pid: u32, kill_on_close: bool) -> Result<String> {
    if pid == 0 {
      return Err(job_err("pid must be non-zero"));
    }

    let job_raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
    if job_raw.is_null() {
      let code = unsafe { GetLastError() };
      return Err(job_err(format!("CreateJobObjectW failed (win32 error {code})")));
    }
    let job_handle = SafeJobHandle(job_raw);

    if kill_on_close {
      let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
      info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      let ok = unsafe {
        SetInformationJobObject(
          job_handle.0,
          JobObjectExtendedLimitInformation,
          (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
          std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
      };
      if ok == 0 {
        let code = unsafe { GetLastError() };
        return Err(job_err(format!(
          "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed (win32 error {code})"
        )));
      }
    }

    let proc_handle = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
    if proc_handle.is_null() {
      let code = unsafe { GetLastError() };
      return Err(job_err(format!(
        "OpenProcess({pid}) failed (win32 error {code})"
      )));
    }

    let assign_ok = unsafe { AssignProcessToJobObject(job_handle.0, proc_handle) };
    let assign_err = if assign_ok == 0 {
      unsafe { GetLastError() }
    } else {
      0
    };
    unsafe {
      CloseHandle(proc_handle);
    }

    if assign_ok == 0 {
      return Err(job_err(format!(
        "AssignProcessToJobObject(pid={pid}) failed (win32 error {assign_err})"
      )));
    }

    let seq = JOB_SEQ.fetch_add(1, Ordering::Relaxed);
    let job_id = format!("job-{pid}-{seq}");
    let mut map = registry()
      .lock()
      .map_err(|_| job_err("process job registry mutex poisoned"))?;
    map.insert(job_id.clone(), job_handle);
    Ok(job_id)
  }

  pub fn terminate_process_job_impl(job_id: &str, exit_code: Option<u32>) -> Result<bool> {
    let map = registry()
      .lock()
      .map_err(|_| job_err("process job registry mutex poisoned"))?;
    let Some(handle) = map.get(job_id) else {
      return Ok(false);
    };
    let ok = unsafe { TerminateJobObject(handle.0, exit_code.unwrap_or(1)) };
    if ok == 0 {
      let code = unsafe { GetLastError() };
      return Err(job_err(format!(
        "TerminateJobObject({job_id}) failed (win32 error {code})"
      )));
    }
    Ok(true)
  }

  pub fn close_process_job_impl(job_id: &str) -> Result<bool> {
    let mut map = registry()
      .lock()
      .map_err(|_| job_err("process job registry mutex poisoned"))?;
    // Removing drops SafeJobHandle, closing the kernel handle (and terminating if kill_on_close was set).
    Ok(map.remove(job_id).is_some())
  }

  pub fn is_process_alive_impl(pid: u32) -> Result<bool> {
    if pid == 0 {
      return Ok(false);
    }

    // Prefer SYNCHRONIZE + PROCESS_QUERY_LIMITED_INFORMATION so WaitForSingleObject(0) is exact
    // even if a process exited with exit code 259 (STILL_ACTIVE).
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
    if !handle.is_null() {
      let wait = unsafe { WaitForSingleObject(handle, 0) };
      unsafe {
        CloseHandle(handle);
      }
      return Ok(wait == WAIT_TIMEOUT);
    }

    let err = unsafe { GetLastError() };
    if err == ERROR_INVALID_PARAMETER {
      return Ok(false);
    }

    // Fallback when SYNCHRONIZE is denied: try PROCESS_QUERY_LIMITED_INFORMATION only.
    let q_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if !q_handle.is_null() {
      let mut exit_code: u32 = 0;
      let ok = unsafe { GetExitCodeProcess(q_handle, &mut exit_code) };
      unsafe {
        CloseHandle(q_handle);
      }
      if ok == 0 {
        let q_err = unsafe { GetLastError() };
        return Err(job_err(format!(
          "GetExitCodeProcess({pid}) failed (win32 error {q_err})"
        )));
      }
      return Ok(exit_code == STILL_ACTIVE as u32);
    }

    let q_err = unsafe { GetLastError() };
    match q_err {
      ERROR_INVALID_PARAMETER => Ok(false),
      ERROR_ACCESS_DENIED => Ok(true),
      _ => Err(job_err(format!(
        "OpenProcess({pid}) failed (win32 error {q_err})"
      ))),
    }
  }
}

#[cfg(not(windows))]
mod platform {
  use super::*;

  pub fn create_process_job_impl(_pid: u32, _kill_on_close: bool) -> Result<String> {
    Err(job_err(
      "create_process_job is only supported on Windows (Job Objects)",
    ))
  }

  pub fn terminate_process_job_impl(_job_id: &str, _exit_code: Option<u32>) -> Result<bool> {
    Ok(false)
  }

  pub fn close_process_job_impl(_job_id: &str) -> Result<bool> {
    Ok(false)
  }

  pub fn is_process_alive_impl(pid: u32) -> Result<bool> {
    if pid == 0 {
      return Ok(false);
    }
    #[cfg(unix)]
    {
      let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
      if rc == 0 {
        return Ok(true);
      }
      let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
      if err == libc::EPERM {
        return Ok(true);
      }
      if err == libc::ESRCH {
        return Ok(false);
      }
      Err(job_err(format!("kill({pid}, 0) failed (errno {err})")))
    }
    #[cfg(not(unix))]
    {
      Err(job_err("is_process_alive is unsupported on this platform"))
    }
  }
}

/// Creates an OS process job (Windows Job Object) and assigns `pid` to it.
/// When `kill_on_close` is true, closing the job handle or exiting the parent process
/// automatically terminates all processes in the job tree.
#[napi]
pub fn create_process_job(pid: u32, kill_on_close: bool) -> Result<String> {
  platform::create_process_job_impl(pid, kill_on_close)
}

/// Terminates all processes assigned to `job_id`. Returns `true` if the job existed.
#[napi]
pub fn terminate_process_job(job_id: String, exit_code: Option<u32>) -> Result<bool> {
  platform::terminate_process_job_impl(&job_id, exit_code)
}

/// Closes the handle for `job_id` and removes it from the registry.
/// If the job was created with `kill_on_close = true`, Windows terminates any remaining processes.
#[napi]
pub fn close_process_job(job_id: String) -> Result<bool> {
  platform::close_process_job_impl(&job_id)
}

/// Checks whether a process with `pid` is currently running.
#[napi]
pub fn is_process_alive(pid: u32) -> Result<bool> {
  platform::is_process_alive_impl(pid)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn current_process_is_alive_and_pid_zero_is_not() {
    assert!(is_process_alive(std::process::id()).unwrap());
    assert!(!is_process_alive(0).unwrap());
    assert!(!close_process_job("nonexistent-job-id".into()).unwrap());
    assert!(!terminate_process_job("nonexistent-job-id".into(), Some(1)).unwrap());
  }

  #[cfg(windows)]
  #[test]
  fn windows_job_object_terminates_real_child_process() {
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    // Spawn a real long-running Windows child process (`ping -n 60 127.0.0.1`).
    let mut child = Command::new("ping")
      .args(["-n", "60", "127.0.0.1"])
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .spawn()
      .expect("spawn ping child");
    let pid = child.id();

    assert!(is_process_alive(pid).unwrap());

    let job_id = create_process_job(pid, true).expect("create_process_job");
    assert!(job_id.starts_with(&format!("job-{pid}-")));

    assert!(terminate_process_job(job_id.clone(), Some(42)).unwrap());

    // Wait briefly for OS termination & reap the child handle.
    let deadline = Instant::now() + Duration::from_secs(5);
    let exit_status = loop {
      if let Some(status) = child.try_wait().expect("try_wait") {
        break status;
      }
      assert!(
        Instant::now() < deadline,
        "child process did not terminate within 5s after TerminateJobObject"
      );
      thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(exit_status.code(), Some(42));
    assert!(!is_process_alive(pid).unwrap());

    assert!(close_process_job(job_id.clone()).unwrap());
    assert!(!close_process_job(job_id).unwrap());
  }

  #[cfg(windows)]
  #[test]
  fn windows_job_object_kill_on_close_terminates_on_close() {
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    let mut child = Command::new("cmd")
      .args(["/C", "ping -n 60 127.0.0.1 > nul"])
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .spawn()
      .expect("spawn cmd child");
    let pid = child.id();

    let job_id = create_process_job(pid, true).expect("create_process_job");
    assert!(is_process_alive(pid).unwrap());

    // Closing the job handle with kill_on_close=true must terminate the whole process tree.
    assert!(close_process_job(job_id).unwrap());

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
      if child.try_wait().expect("try_wait").is_some() {
        break;
      }
      assert!(
        Instant::now() < deadline,
        "child process did not exit after close_process_job(kill_on_close=true)"
      );
      thread::sleep(Duration::from_millis(20));
    }
    assert!(!is_process_alive(pid).unwrap());
  }
}
