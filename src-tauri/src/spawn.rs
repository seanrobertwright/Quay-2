//! The one place Quay builds a child process. Quay's release build is a GUI app with no
//! console, so on Windows any console program it starts without `CREATE_NO_WINDOW` gets a
//! console window of its own that flashes up and closes. Every spawn goes through
//! [`hidden_command`]; a test below fails if a `Command::new` appears anywhere else.
//! [`spawn_tree`] starts a child that [`ProcessTree::kill`] can stop along with everything it
//! started, for Machina's deadlines and Topos's Cancel. [`spawn_tree_tied`] starts one that also
//! ends when Quay does, for a helper that must not outlive it.

use std::ffi::OsStr;
use std::process::{Child, Command, Stdio};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// A `Command` for `program` that never opens a console window on Windows.
pub fn hidden_command(program: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// A child process and everything it starts, which [`ProcessTree::kill`] stops together.
///
/// On Windows the child runs in a job object: it starts suspended, joins the job, then resumes,
/// so nothing it starts can escape. Following parent ids (`taskkill /T`) isn't enough, because a
/// shell from Git for Windows execs its commands as processes whose parent has already exited.
/// On Unix the child leads its own process group.
pub struct ProcessTree {
    child: Child,
    #[cfg(windows)]
    job: Option<windows::Job>,
}

/// Spawns `cmd`, which should come from [`hidden_command`], as the root of a [`ProcessTree`].
pub fn spawn_tree(cmd: &mut Command) -> std::io::Result<ProcessTree> {
    spawn_tree_with(cmd, false, false)
}

/// [`spawn_tree`], for a tree that must not outlive Quay. On Windows its job kills it when the
/// last handle to the job closes, which Quay exiting or crashing does, as dropping the
/// [`ProcessTree`] unkilled also does. Elsewhere it is [`spawn_tree`].
pub fn spawn_tree_tied(cmd: &mut Command) -> std::io::Result<ProcessTree> {
    spawn_tree_with(cmd, true, false)
}

/// [`spawn_tree_tied`], for a tree that must never run untied. On Windows, when the child can't
/// join a job that ends it with Quay, the child is killed while still suspended, before it runs
/// any of its code, and this fails. Elsewhere it is [`spawn_tree_tied`].
pub fn spawn_tree_tied_or_refuse(cmd: &mut Command) -> std::io::Result<ProcessTree> {
    spawn_tree_with(cmd, true, true)
}

fn spawn_tree_with(cmd: &mut Command, tied: bool, refuse_untied: bool) -> std::io::Result<ProcessTree> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_SUSPENDED: u32 = 0x00000004;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let mut child = cmd.spawn()?;
        // Without a job, Cancel falls back to `taskkill /T`, which still reaches most trees.
        let job = windows::Job::new()
            .filter(|job| !tied || job.kill_on_close())
            .filter(|job| job.assign(&child));
        if refuse_untied && job.is_none() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::other("it couldn't be tied to Quay, so it was ended before it ran"));
        }
        if let Err(e) = windows::resume(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        Ok(ProcessTree { child, job })
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        let _ = (tied, refuse_untied);
        cmd.process_group(0);
        Ok(ProcessTree { child: cmd.spawn()? })
    }
}

impl ProcessTree {
    /// The root process, for its pipes, `wait` and `try_wait`.
    pub fn child(&mut self) -> &mut Child {
        &mut self.child
    }

    /// Kills the root process and everything it started, then reaps the root. In a job object, and
    /// on Unix, it returns only once every killed process has exited, or after [`KILL_PATIENCE`]
    /// if some never do, so nothing of the tree still holds a file or a lock when it returns.
    pub fn kill(&mut self) {
        #[cfg(windows)]
        {
            match &self.job {
                Some(job) => {
                    job.terminate();
                    // Termination is asynchronous: each process exits a little after the call
                    // returns, later still on a busy machine.
                    wait_until(|| job.active_processes() == Some(0));
                }
                None => {
                    let _ = hidden_command("taskkill")
                        .args(["/T", "/F", "/PID", &self.child.id().to_string()])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                }
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        #[cfg(not(windows))]
        {
            let group = format!("-{}", self.child.id());
            let signal = |sig: &str| {
                hidden_command("kill").args([sig, "--", &group]).stdout(Stdio::null()).stderr(Stdio::null()).status()
            };
            let _ = signal("-KILL");
            // The group lasts until each of its processes has exited and been reaped; the root is
            // ours to reap, so it is reaped first.
            let _ = self.child.kill();
            let _ = self.child.wait();
            wait_until(|| !signal("-0").is_ok_and(|s| s.success()));
        }
    }
}

impl ProcessTree {
    /// Whether the root or anything it started is still running. In a job object every process
    /// of the tree counts; elsewhere the root and its process group do.
    pub fn alive(&mut self) -> bool {
        #[cfg(windows)]
        if let Some(active) = self.job.as_ref().and_then(|job| job.active_processes()) {
            return active > 0;
        }
        if matches!(self.child.try_wait(), Ok(None)) {
            return true;
        }
        #[cfg(not(windows))]
        {
            let group = format!("-{}", self.child.id());
            return hidden_command("kill")
                .args(["-0", "--", &group])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
        }
        #[cfg(windows)]
        false
    }
}

/// What a child that [`output_within`] ran to the end printed, and how it exited.
pub struct Finished {
    pub status: std::process::ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// Why [`output_within`] has no output to give.
#[derive(Debug)]
pub enum RunError {
    /// The child couldn't be started.
    Start(std::io::Error),
    /// The child outlasted its timeout, and its tree was killed.
    TimedOut,
    /// The child couldn't be waited for, and its tree was killed.
    Wait(std::io::Error),
}

/// Spawns `cmd` as a [`ProcessTree`] with `input`, if any, on its standard input, and returns
/// what it printed once it exits, or kills its tree once `timeout` passes. Both pipes are read
/// while it runs, so a child that prints a lot never blocks on a full pipe.
///
/// Once the root exits, its pipes are read to the end, so a grandchild that still holds one open
/// delays the return until it closes it. After a kill they are not read, because a surviving
/// grandchild could hold them open for good.
pub fn output_within(cmd: &mut Command, timeout: std::time::Duration, input: Option<Vec<u8>>) -> Result<Finished, RunError> {
    use std::io::{Read, Write};
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut tree = spawn_tree(cmd).map_err(RunError::Start)?;
    if let (Some(input), Some(mut stdin)) = (input, tree.child().stdin.take()) {
        // Written beside the readers, so a child that answers before it has read everything
        // can't stall on a full output pipe while Quay stalls on a full input pipe.
        std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let pump = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut buf);
            }
            buf
        })
    };
    let stdout = pump(tree.child().stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = pump(tree.child().stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = std::time::Instant::now();
    let status = loop {
        match tree.child().try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => std::thread::sleep(std::time::Duration::from_millis(10)),
            Ok(None) => {
                tree.kill();
                return Err(RunError::TimedOut);
            }
            Err(e) => {
                tree.kill();
                return Err(RunError::Wait(e));
            }
        }
    };
    Ok(Finished { status, stdout: stdout.join().unwrap_or_default(), stderr: stderr.join().unwrap_or_default() })
}

/// The longest [`ProcessTree::kill`] waits for the killed processes to exit.
const KILL_PATIENCE: std::time::Duration = std::time::Duration::from_secs(10);

/// Polls `done` until it holds or [`KILL_PATIENCE`] has passed.
fn wait_until(done: impl Fn() -> bool) {
    let since = std::time::Instant::now();
    while !done() && since.elapsed() < KILL_PATIENCE {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    type Handle = *mut c_void;

    const TH32CS_SNAPTHREAD: u32 = 0x00000004;
    const THREAD_SUSPEND_RESUME: u32 = 0x0002;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;

    #[repr(C)]
    struct ThreadEntry32 {
        size: u32,
        usage: u32,
        thread_id: u32,
        owner_process_id: u32,
        base_priority: i32,
        delta_priority: i32,
        flags: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn TerminateJobObject(job: Handle, exit_code: u32) -> i32;
        fn QueryInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, length: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
        fn Thread32First(snapshot: Handle, entry: *mut ThreadEntry32) -> i32;
        fn Thread32Next(snapshot: Handle, entry: *mut ThreadEntry32) -> i32;
        fn OpenThread(access: u32, inherit: i32, thread_id: u32) -> Handle;
        fn ResumeThread(thread: Handle) -> u32;
    }

    const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: i32 = 1;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

    /// `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`, with its `JOBOBJECT_BASIC_LIMIT_INFORMATION` and
    /// `IO_COUNTERS` laid out in place.
    #[repr(C)]
    #[derive(Default)]
    struct JobLimits {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
        io_counters: [u64; 6],
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    /// `JOBOBJECT_BASIC_ACCOUNTING_INFORMATION`.
    #[repr(C)]
    #[derive(Default)]
    struct JobAccounting {
        total_user_time: i64,
        total_kernel_time: i64,
        this_period_total_user_time: i64,
        this_period_total_kernel_time: i64,
        total_page_fault_count: u32,
        total_processes: u32,
        active_processes: u32,
        total_terminated_processes: u32,
    }

    /// An unnamed job object, closed on drop. Closing it leaves its processes running.
    pub struct Job(Handle);

    // SAFETY: a job handle is valid on any thread of the process that opened it.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> Option<Job> {
            // SAFETY: null attributes and name ask for a default, unnamed job.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            (!handle.is_null()).then_some(Job(handle))
        }

        /// Has the job kill its processes when its last handle closes. Returns whether it took.
        pub fn kill_on_close(&self) -> bool {
            let limits = JobLimits { limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, ..Default::default() };
            // SAFETY: the job handle is open until drop, and `limits` is the struct this class reads.
            unsafe {
                SetInformationJobObject(
                    self.0,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&limits as *const JobLimits).cast(),
                    std::mem::size_of::<JobLimits>() as u32,
                ) != 0
            }
        }

        /// Puts `child` in the job. Everything it starts from then on joins the job too.
        pub fn assign(&self, child: &Child) -> bool {
            // SAFETY: both handles are open; `child` owns its process handle.
            unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as Handle) != 0 }
        }

        pub fn terminate(&self) {
            // SAFETY: the job handle is open until drop.
            unsafe { TerminateJobObject(self.0, 1) };
        }

        /// How many processes in the job are still running, or `None` if the job can't be read.
        pub fn active_processes(&self) -> Option<u32> {
            let mut info = JobAccounting::default();
            // SAFETY: the job handle is open until drop, and `info` is the struct this class fills.
            let ok = unsafe {
                QueryInformationJobObject(
                    self.0,
                    JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
                    (&mut info as *mut JobAccounting).cast(),
                    std::mem::size_of::<JobAccounting>() as u32,
                    std::ptr::null_mut(),
                )
            };
            (ok != 0).then_some(info.active_processes)
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is open and closed only here.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Resumes the threads of `child`, which was created suspended.
    pub fn resume(child: &Child) -> std::io::Result<()> {
        let pid = child.id();
        // SAFETY: the snapshot handle is checked, read with a sized entry, and closed below.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(std::io::Error::last_os_error());
            }
            let mut entry = ThreadEntry32 {
                size: std::mem::size_of::<ThreadEntry32>() as u32,
                usage: 0,
                thread_id: 0,
                owner_process_id: 0,
                base_priority: 0,
                delta_priority: 0,
                flags: 0,
            };
            let mut resumed = 0;
            let mut more = Thread32First(snapshot, &mut entry) != 0;
            while more {
                if entry.owner_process_id == pid {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.thread_id);
                    if !thread.is_null() {
                        if ResumeThread(thread) != u32::MAX {
                            resumed += 1;
                        }
                        CloseHandle(thread);
                    }
                }
                more = Thread32Next(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
            match resumed {
                0 => Err(std::io::Error::other(format!("could not resume process {pid}"))),
                _ => Ok(()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    fn rust_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// `output_within` hands its input to the child and returns what the child printed.
    #[test]
    fn output_within_passes_input_and_returns_what_was_printed() {
        let mut cmd = super::hidden_command("git");
        cmd.args(["hash-object", "--stdin"]);
        let out = super::output_within(&mut cmd, std::time::Duration::from_secs(30), Some(b"hello\n".to_vec()))
            .expect("git ran");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ce013625030ba8dba906f756967f9e9ca394464a");
    }

    /// A tree that can be tied runs as `spawn_tree_tied`'s does when untied trees are refused.
    #[cfg(windows)]
    #[test]
    fn a_tree_that_can_be_tied_runs_when_untied_trees_are_refused() {
        use std::io::Read;
        let mut cmd = super::hidden_command("cmd.exe");
        cmd.args(["/c", "echo tied"]).stdout(std::process::Stdio::piped());
        let mut tree = super::spawn_tree_tied_or_refuse(&mut cmd).unwrap();
        let mut out = String::new();
        tree.child().stdout.take().unwrap().read_to_string(&mut out).unwrap();
        assert_eq!(out.trim(), "tied");
        assert!(tree.child().wait().unwrap().success());
    }

    /// A tied tree whose handle is dropped unkilled, as when Quay exits, ends with it: the grandchild
    /// holding the pipe dies too, so the pipe reaches its end.
    #[cfg(windows)]
    #[test]
    fn a_tied_tree_ends_when_its_handle_is_dropped() {
        use std::io::Read;
        let mut cmd = super::hidden_command("cmd.exe");
        // About 120 s of pings: the tree's end is timed against half of that, so a loaded machine
        // that is slow to kill it still passes, and one that waited for the pings fails.
        cmd.args(["/c", "ping -n 121 127.0.0.1"]).stdout(std::process::Stdio::piped());
        let mut tree = super::spawn_tree_tied(&mut cmd).unwrap();
        let mut out = tree.child().stdout.take().unwrap();
        let started = std::time::Instant::now();
        drop(tree);
        let mut rest = Vec::new();
        let _ = out.read_to_end(&mut rest);
        assert!(started.elapsed() < std::time::Duration::from_secs(60), "the tree outlived its handle");
    }

    #[cfg(windows)]
    #[test]
    fn a_tree_is_alive_until_it_is_killed() {
        let mut cmd = super::hidden_command("cmd.exe");
        // cmd starts ping: the tree outlives its root only if the child counts
        cmd.args(["/c", "ping -n 121 127.0.0.1"]).stdout(std::process::Stdio::null());
        let mut tree = super::spawn_tree_tied(&mut cmd).unwrap();
        assert!(tree.alive());
        tree.kill();
        assert!(!tree.alive());
    }

    #[test]
    fn every_spawn_goes_through_hidden_command() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_files(&src, &mut files);
        let needle = ["Command", "::new("].concat();
        let offenders: Vec<String> = files
            .iter()
            .filter(|f| !f.ends_with("spawn.rs"))
            .flat_map(|f| {
                let text = std::fs::read_to_string(f).unwrap();
                text.lines()
                    .enumerate()
                    .filter(|(_, line)| line.contains(&needle))
                    .map(|(n, _)| format!("{}:{}", f.display(), n + 1))
                    .collect::<Vec<_>>()
            })
            .collect();
        assert!(
            offenders.is_empty(),
            "use crate::spawn::hidden_command instead of building a Command directly: {:?}",
            offenders
        );
    }
}
