//! One Quay per data folder (#1136).

use std::path::Path;
use std::time::Duration;

/// What a launch found when it claimed its data folder.
pub enum Claim {
    /// This process is the first Quay for the folder and holds the guard until it is dropped.
    First(InstanceGuard),
    /// Another live Quay uses the folder and was asked to show its window: exit now.
    AnotherInstance,
}

/// Held by the first Quay for a data folder. While it lives, a later launch for the same folder
/// finds it, asks this process to show its window and exits. Dropping it stops answering those
/// requests and releases the folder for the next Quay.
pub struct InstanceGuard {
    #[cfg(windows)]
    _inner: windows::Guard,
}

/// Claims `data_folder` for this process.
///
/// The first claim on a folder gets [`Claim::First`], and its listener calls `on_show` each time
/// a later launch asks for the window. A later claim asks the holder to show its window, giving
/// it the right to take the foreground, and gets [`Claim::AnotherInstance`] once the holder
/// answers. A holder that does not answer is taken to be exiting, as one does when an update
/// relaunches Quay: the claim tries again until the holder lets go or `relaunch_wait` runs out,
/// and in the second case gets [`Claim::AnotherInstance`] all the same. An answering holder
/// answers at once, so a plain second launch does not wait.
///
/// `on_show` runs on the listener's own thread and must not block on the app's main thread.
/// An error means the guard could not be made or checked at all.
///
/// Outside Windows there is no guard: every claim gets [`Claim::First`].
pub fn claim(
    data_folder: &Path,
    relaunch_wait: Duration,
    on_show: impl Fn() + Send + 'static,
) -> std::io::Result<Claim> {
    #[cfg(windows)]
    {
        windows::claim(&instance_key(data_folder), relaunch_wait, Box::new(on_show))
    }
    #[cfg(not(windows))]
    {
        let _ = (data_folder, relaunch_wait, on_show);
        Ok(Claim::First(InstanceGuard {}))
    }
}

/// The guard's key for a data folder: a hash of its normalized path, as 16 hex digits.
///
/// The path is made canonical when the folder exists, loses any trailing separator and, on
/// Windows, any `\\?\` prefix, uses `\` throughout and is folded to lower case, so two spellings
/// of one folder give one key. The hash is FNV-1a 64, written out here rather than taken from
/// `std`, whose hasher may change between Rust releases: an update's new Quay must find the guard
/// the old one holds.
pub fn instance_key(data_folder: &Path) -> String {
    format!("{:016x}", fnv1a_64(normalized_path(data_folder).as_bytes()))
}

fn normalized_path(data_folder: &Path) -> String {
    let path = std::fs::canonicalize(data_folder).unwrap_or_else(|_| data_folder.to_path_buf());
    let path = path.to_string_lossy();
    #[cfg(windows)]
    let path = {
        let path = path.replace('/', "\\");
        let path = match path.strip_prefix(r"\\?\UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => path.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(path),
        };
        path.to_lowercase()
    };
    let trimmed = path.trim_end_matches(std::path::MAIN_SEPARATOR);
    if trimmed.is_empty() { path.to_string() } else { trimmed.to_string() }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// The Win32 side: a named mutex marks the holder, and two named auto-reset events carry a
/// launch's request to show the window and the holder's answer. All three live in the session's
/// `Local\` namespace, named after the folder's key.
#[cfg(windows)]
mod windows {
    use std::io;
    use std::sync::Arc;
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, CreateMutexW, INFINITE, ResetEvent, SetEvent, WaitForMultipleObjects, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};

    use super::{Claim, InstanceGuard};

    /// How long a launch waits for the holder's answer before it takes the holder to be exiting.
    const ANSWER_WAIT: Duration = Duration::from_millis(500);

    /// A kernel handle this process owns, closed when dropped.
    pub(super) struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: the handle came from a successful Create call and is closed only here.
            unsafe { CloseHandle(self.0) };
        }
    }

    fn wide(name: &str) -> Vec<u16> {
        name.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Creates or opens the named mutex, saying whether it already existed. The mutex is never
    /// owned: holding a handle is what marks the holder, and the OS closes it when a process dies.
    pub(super) fn mutex(name: &[u16]) -> io::Result<(Handle, bool)> {
        // SAFETY: `name` is a NUL-terminated UTF-16 string that outlives the call.
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        // Read before any other call can change it
        // SAFETY: no arguments; reads this thread's last-error value.
        let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        if handle == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((Handle(handle), existed))
    }

    /// Creates or opens an auto-reset event, named or not.
    fn event(name: Option<&[u16]>) -> io::Result<Handle> {
        let name = name.map_or(std::ptr::null(), <[u16]>::as_ptr);
        // SAFETY: `name` is null or a NUL-terminated UTF-16 string that outlives the call.
        let handle = unsafe { CreateEventW(std::ptr::null(), 0, 0, name) };
        if handle == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Handle(handle))
    }

    fn set(event: &Handle) -> io::Result<()> {
        // SAFETY: a live event handle.
        if unsafe { SetEvent(event.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn reset(event: &Handle) -> io::Result<()> {
        // SAFETY: a live event handle.
        if unsafe { ResetEvent(event.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) struct Guard {
        stop: Arc<Handle>,
        listener: Option<JoinHandle<()>>,
        // Closed only after the listener has stopped, so a later launch is never answered by a
        // process that has let go of the folder. If the listener cannot be stopped, the handle is
        // left open and the folder stays held until this process exits.
        mutex: Option<Handle>,
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            if let Err(e) = set(&self.stop) {
                tracing::warn!(
                    "The single-instance listener could not be stopped; the data folder stays held until Quay exits: {e}"
                );
                std::mem::forget(self.mutex.take());
                return;
            }
            if let Some(listener) = self.listener.take()
                && listener.join().is_err()
            {
                tracing::warn!("The single-instance listener panicked");
            }
        }
    }

    /// One of the folder's kernel objects.
    #[derive(Clone, Copy)]
    pub(super) enum Object {
        /// The mutex that marks the holder.
        Instance,
        /// The event that carries a launch's request to show the window.
        Show,
        /// The event that carries the holder's answer.
        Shown,
    }

    /// The name of one of the folder's kernel objects in the session's `Local\` namespace.
    pub(super) fn object_name(key: &str, object: Object) -> Vec<u16> {
        let object = match object {
            Object::Instance => "instance",
            Object::Show => "show",
            Object::Shown => "shown",
        };
        wide(&format!(r"Local\Quay2-{key}-{object}"))
    }

    /// Clears a signal left over from an earlier launch, logging a failure: a stale signal only
    /// wakes a waiter early, so it is not a reason to start without a guard.
    fn reset_stale(event: &Handle) {
        if let Err(e) = reset(event) {
            tracing::warn!("A single-instance event could not be reset: {e}");
        }
    }

    pub(super) fn claim(
        key: &str,
        relaunch_wait: Duration,
        on_show: Box<dyn Fn() + Send>,
    ) -> io::Result<Claim> {
        let instance = object_name(key, Object::Instance);
        let show = event(Some(&object_name(key, Object::Show)))?;
        let shown = event(Some(&object_name(key, Object::Shown)))?;
        let deadline = Instant::now() + relaunch_wait;
        loop {
            let (mutex, existed) = mutex(&instance)?;
            if !existed {
                // A request left by a launch that found no one answering is not this process's
                reset_stale(&show);
                reset_stale(&shown);
                return Ok(Claim::First(InstanceGuard { _inner: listen(mutex, show, shown, on_show)? }));
            }
            // This process's own handle must not keep the folder held for an exiting holder
            drop(mutex);
            reset_stale(&shown);
            // The operator's click gave this process the foreground; let the holder take it.
            // SAFETY: no pointers; a refusal only means the window may flash instead of rising.
            unsafe { AllowSetForegroundWindow(ASFW_ANY) };
            set(&show)?;
            // SAFETY: a live event handle.
            match unsafe { WaitForSingleObject(shown.0, ANSWER_WAIT.as_millis() as u32) } {
                WAIT_OBJECT_0 => return Ok(Claim::AnotherInstance),
                WAIT_TIMEOUT => {}
                _ => return Err(io::Error::last_os_error()),
            }
            if Instant::now() >= deadline {
                tracing::warn!(
                    "Another Quay holds this data folder and did not answer within {} ms; this launch exits",
                    relaunch_wait.as_millis()
                );
                return Ok(Claim::AnotherInstance);
            }
        }
    }

    /// Starts the thread that answers each request to show the window, then calls `on_show`.
    fn listen(mutex: Handle, show: Handle, shown: Handle, on_show: Box<dyn Fn() + Send>) -> io::Result<Guard> {
        let stop = Arc::new(event(None)?);
        let stop_wait = Arc::clone(&stop);
        let listener = std::thread::Builder::new().name("single-instance".into()).spawn(move || {
            // Moves the handles themselves in, not just the raw values `handles` copies, so they
            // stay open as long as this thread waits on them
            let (stop_wait, show) = (stop_wait, show);
            // The stop event first, so it wins when both are set
            let handles = [stop_wait.0, show.0];
            loop {
                // SAFETY: both handles stay open for the life of this thread.
                let woke = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
                if woke == WAIT_OBJECT_0 + 1 {
                    // Answer first, so the launch exits without waiting on the window
                    if let Err(e) = set(&shown) {
                        tracing::warn!("A later launch could not be answered: {e}");
                    }
                    on_show();
                } else {
                    if woke != WAIT_OBJECT_0 {
                        tracing::warn!("The single-instance listener stopped: {}", io::Error::last_os_error());
                    }
                    return;
                }
            }
        })?;
        Ok(Guard { stop, listener: Some(listener), mutex: Some(mutex) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::mpsc;

    const WAIT: Duration = Duration::from_secs(2);

    /// A data folder of this test's own, so parallel tests and the installed Quay never share a key.
    fn test_folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("quay2-instance-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[cfg(windows)]
    #[test]
    fn a_second_claim_on_the_same_folder_asks_the_first_to_show_and_is_turned_away() {
        let folder = test_folder("second");
        let (shown, show_requests) = mpsc::channel();
        let first = claim(&folder, WAIT, move || {
            let _ = shown.send(());
        })
        .unwrap();
        assert!(matches!(first, Claim::First(_)));

        let started = std::time::Instant::now();
        let second = claim(&folder, WAIT, || {}).unwrap();

        assert!(matches!(second, Claim::AnotherInstance));
        // An answering holder answers at once: the relaunch wait is not spent
        assert!(started.elapsed() < Duration::from_secs(1), "took {:?}", started.elapsed());
        show_requests.recv_timeout(WAIT).expect("the first instance was asked to show its window");
    }

    #[cfg(windows)]
    #[test]
    fn a_dropped_guard_lets_the_next_claim_be_first() {
        let folder = test_folder("dropped");
        let first = claim(&folder, WAIT, || {}).unwrap();
        drop(first);

        assert!(matches!(claim(&folder, WAIT, || {}).unwrap(), Claim::First(_)));
    }

    #[cfg(windows)]
    #[test]
    fn spellings_of_one_folder_that_differ_in_case_or_a_trailing_separator_share_one_guard() {
        let folder = test_folder("Spelling");
        let _first = claim(&folder, WAIT, || {}).unwrap();

        let upper = PathBuf::from(folder.to_string_lossy().to_uppercase());
        let trailing = PathBuf::from(format!("{}\\", folder.to_string_lossy()));

        assert!(matches!(claim(&upper, WAIT, || {}).unwrap(), Claim::AnotherInstance));
        assert!(matches!(claim(&trailing, WAIT, || {}).unwrap(), Claim::AnotherInstance));
    }

    #[cfg(windows)]
    #[test]
    fn a_claim_on_another_folder_is_first_while_the_first_folder_is_held() {
        let _held = claim(&test_folder("held"), WAIT, || {}).unwrap();

        assert!(matches!(claim(&test_folder("other"), WAIT, || {}).unwrap(), Claim::First(_)));
    }

    /// Holds a folder's guard the way an exiting Quay does: the mutex is still open but nothing
    /// answers a request to show the window.
    #[cfg(windows)]
    fn hold_without_answering(folder: &Path) -> windows::Handle {
        windows::mutex(&windows::object_name(&instance_key(folder), windows::Object::Instance)).unwrap().0
    }

    #[cfg(windows)]
    #[test]
    fn a_relaunch_while_the_holder_exits_becomes_first_once_the_holder_lets_go() {
        let folder = test_folder("relaunch");
        let exiting = hold_without_answering(&folder);
        let exit = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            drop(exiting);
        });

        let relaunched = claim(&folder, Duration::from_secs(5), || {}).unwrap();

        exit.join().unwrap();
        assert!(matches!(relaunched, Claim::First(_)));
    }

    #[cfg(windows)]
    #[test]
    fn a_holder_that_never_answers_or_lets_go_turns_the_launch_away_once_the_wait_runs_out() {
        let folder = test_folder("stuck");
        let _stuck = hold_without_answering(&folder);
        let started = std::time::Instant::now();

        let launch = claim(&folder, Duration::from_millis(1200), || {}).unwrap();

        assert!(matches!(launch, Claim::AnotherInstance));
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(1200), "gave up after {waited:?}");
        assert!(waited < Duration::from_secs(3), "waited {waited:?}");
    }

    #[cfg(windows)]
    #[test]
    fn the_key_of_a_folder_is_a_stable_hash_of_its_normalized_path() {
        // FNV-1a 64 of "c:\no-such-quay-folder\data", worked out apart from this code
        assert_eq!(instance_key(Path::new(r"C:\No-Such-Quay-Folder\Data\")), "cd9feef7b5ac1dd1");
    }
}
