//! Local only. A desktop host owns one manual-reset event for the
//! lifetime of its process, including while outstanding jobs drain.
use std::{
    env, io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
    sync::Arc,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{CreateEventW, WaitForSingleObject},
};

pub fn register() -> io::Result<Option<Arc<OwnedHandle>>> {
    let Ok(id) = env::var("FAMILY_DESKTOP_INSTANCE") else {
        return Ok(None);
    };
    if env::var_os("FAMILY_VOLUME_MARKER").is_none() {
        return Ok(None);
    }
    // Older non-desktop fixtures may supply a non-GUID identifier.
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
    {
        return Ok(None);
    }
    let name: Vec<u16> = format!(
        r"Local\FamilyMediaLibrary.Stop.{}.{}",
        id.to_ascii_lowercase(),
        std::process::id()
    )
    .encode_utf16()
    .chain([0])
    .collect();
    // SAFETY: the name is NUL-terminated and valid for this call. A null
    // security descriptor uses the process token's default access control.
    let raw = unsafe { CreateEventW(ptr::null(), 1, 0, name.as_ptr()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: check the result of this thread's previous CreateEventW.
    let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    // SAFETY: a successful CreateEventW returns an owned, closable handle.
    let event = unsafe { OwnedHandle::from_raw_handle(raw) };
    if existed {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Desktop stop event already exists",
        ));
    }
    Ok(Some(Arc::new(event)))
}

pub async fn wait(event: Option<Arc<OwnedHandle>>) {
    let Some(event) = event else {
        return std::future::pending().await;
    };
    loop {
        // SAFETY: the Arc keeps the event open. The zero timeout never
        // blocks an executor thread and leaves Ctrl-C available.
        match unsafe { WaitForSingleObject(event.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 => return,
            WAIT_TIMEOUT => tokio::time::sleep(Duration::from_millis(300)).await,
            _ => {
                eprintln!(
                    "Cannot monitor desktop stop event: {}",
                    io::Error::last_os_error()
                );
                return std::future::pending().await;
            }
        }
    }
}
