//! The one place Quay builds a child process. Quay's release build is a GUI app with no
//! console, so on Windows any console program it starts without `CREATE_NO_WINDOW` gets a
//! console window of its own that flashes up and closes. Every spawn goes through
//! [`hidden_command`]; a test below fails if a `Command::new` appears anywhere else.
//! [`spawn_tree_tied`] starts a child that [`ProcessTree::kill`] can stop along with everything it
//! started, and that ends when Quay does. [`output_tied`] runs a helper to
//! completion as `Command::output` does, [`output_within`] does so with a timeout and input, and
//! [`spawn_tied`] starts one as `Command::spawn` does. Each ties the helper to Quay while Quay
//! waits on it, so a helper in flight when Quay is killed doesn't outlive it.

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

/// Spawns `cmd`, which should come from [`hidden_command`], as the root of a [`ProcessTree`] that
/// must not outlive Quay. On Windows its job kills it when the last handle to the job closes,
/// which Quay exiting or crashing does, as dropping the [`ProcessTree`] unkilled also does; if no
/// job can be made, it runs untied. Elsewhere nothing ends it with Quay.
pub fn spawn_tree_tied(cmd: &mut Command) -> std::io::Result<ProcessTree> {
    spawn_tree_with(cmd, false)
}

/// [`spawn_tree_tied`], for a tree that must never run untied. On Windows, when the child can't
/// join a job that ends it with Quay, the child is killed while still suspended, before it runs
/// any of its code, and this fails. Elsewhere it is [`spawn_tree_tied`].
pub fn spawn_tree_tied_or_refuse(cmd: &mut Command) -> std::io::Result<ProcessTree> {
    spawn_tree_with(cmd, true)
}

fn spawn_tree_with(cmd: &mut Command, refuse_untied: bool) -> std::io::Result<ProcessTree> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_SUSPENDED: u32 = 0x00000004;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let mut child = cmd.spawn()?;
        // Without a job, Cancel falls back to `taskkill /T`, which still reaches most trees.
        let job = windows::Job::new()
            .filter(|job| job.kill_on_close())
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
        let _ = refuse_untied;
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

/// A helper Quay waits on, which [`spawn_tied`] started. It derefs to its [`Child`] for pipes,
/// `wait` and `try_wait`; its own [`TiedChild::kill`] stops everything it started too.
///
/// On Windows it runs in a job that kills it, and everything it started, if Quay exits, crashes
/// or is killed while it runs, or if this is dropped while it runs. Once it has exited on its own,
/// dropping this lets go of what it left running, as `Command::output` does, so a daemon it
/// started to outlive it (git's fsmonitor daemon, gpg's agent) does. Elsewhere it leads its own
/// process group and nothing ends it with Quay, as with [`spawn_tree_tied`].
pub struct TiedChild(ProcessTree);

/// Spawns `cmd`, which should come from [`hidden_command`], as a [`TiedChild`]: `Command::spawn`
/// for a helper that must not outlive Quay.
pub fn spawn_tied(cmd: &mut Command) -> std::io::Result<TiedChild> {
    spawn_tree_tied(cmd).map(TiedChild)
}

impl TiedChild {
    /// The helper's process, for its pipes, `wait` and `try_wait`.
    pub fn child(&mut self) -> &mut Child {
        &mut self.0.child
    }

    /// Kills the helper and everything it started, as [`ProcessTree::kill`] does.
    pub fn kill(&mut self) {
        self.0.kill();
    }
}

impl std::ops::Deref for TiedChild {
    type Target = Child;
    fn deref(&self) -> &Child {
        &self.0.child
    }
}

impl std::ops::DerefMut for TiedChild {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.0.child
    }
}

impl Drop for TiedChild {
    fn drop(&mut self) {
        if matches!(self.0.child.try_wait(), Ok(Some(_))) {
            #[cfg(windows)]
            if let Some(job) = &self.0.job {
                job.keep_on_close();
            }
        }
    }
}

/// `Command::output` for a helper that must not outlive Quay: runs `cmd`, which should come from
/// [`hidden_command`], to completion as a [`TiedChild`] and returns its exit status and everything
/// it printed. Its stdin is null and both of its outputs are captured, whatever `cmd` set.
///
/// On Windows, if Quay exits, crashes or is killed while it runs, it ends along with everything
/// it started. What it leaves running when it exits on its own is let go. Elsewhere nothing ends
/// it with Quay.
pub fn output_tied(cmd: &mut Command) -> std::io::Result<std::process::Output> {
    match run_tied(cmd, None, None) {
        Ok(Finished { status, stdout, stderr }) => Ok(std::process::Output { status, stdout, stderr }),
        Err(RunError::Start(e) | RunError::Wait(e)) => Err(e),
        Err(RunError::TimedOut) => unreachable!("a run with no timeout can't time out"),
    }
}

/// `Command`'s `output`, `status` and `spawn`, tied to Quay as a [`TiedChild`] is, for a call
/// chain on a [`hidden_command`]. A test below fails on an untied one outside this file.
pub trait Tied {
    /// [`output_tied`].
    fn output_tied(&mut self) -> std::io::Result<std::process::Output>;
    /// `Command::status`: runs the helper to completion with the stdio it was given (inherited
    /// unless set) and returns how it exited.
    fn status_tied(&mut self) -> std::io::Result<std::process::ExitStatus>;
    /// [`spawn_tied`].
    fn spawn_tied(&mut self) -> std::io::Result<TiedChild>;
}

impl Tied for Command {
    fn output_tied(&mut self) -> std::io::Result<std::process::Output> {
        output_tied(self)
    }

    fn status_tied(&mut self) -> std::io::Result<std::process::ExitStatus> {
        spawn_tied(self)?.wait()
    }

    fn spawn_tied(&mut self) -> std::io::Result<TiedChild> {
        spawn_tied(self)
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

/// Spawns `cmd` as a [`TiedChild`] with `input`, if any, on its standard input, and returns what
/// it printed once it exits, or kills it and everything it started once `timeout` passes. Both pipes are read while it runs, so a child that prints
/// a lot never blocks on a full pipe.
///
/// Once the root exits, its pipes are read to the end, so a grandchild that still holds one open
/// delays the return until it closes it. After a kill they are not read, because a surviving
/// grandchild could hold them open for good.
pub fn output_within(cmd: &mut Command, timeout: std::time::Duration, input: Option<Vec<u8>>) -> Result<Finished, RunError> {
    run_tied(cmd, input, Some(timeout))
}

/// [`output_within`], with no timeout when `timeout` is `None`.
fn run_tied(cmd: &mut Command, input: Option<Vec<u8>>, timeout: Option<std::time::Duration>) -> Result<Finished, RunError> {
    use std::io::{Read, Write};
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_tied(cmd).map_err(RunError::Start)?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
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
    let stdout = pump(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = pump(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if timeout.is_none_or(|timeout| started.elapsed() < timeout) => std::thread::sleep(std::time::Duration::from_millis(10)),
            Ok(None) => {
                child.kill();
                return Err(RunError::TimedOut);
            }
            Err(e) => {
                child.kill();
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

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn TerminateJobObject(job: Handle, exit_code: u32) -> i32;
        fn QueryInformationJobObject(job: Handle, class: i32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
        fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, length: u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        /// Resumes every thread of a process. Undocumented, but stable since Windows XP; it does
        /// in one call what walking a system-wide thread snapshot does in one per thread.
        fn NtResumeProcess(process: Handle) -> i32;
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

        /// Has the job leave its processes running when its last handle closes, undoing
        /// [`Job::kill_on_close`].
        pub fn keep_on_close(&self) {
            let limits = JobLimits::default();
            // SAFETY: the job handle is open until drop, and `limits` is the struct this class reads.
            unsafe {
                SetInformationJobObject(
                    self.0,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&limits as *const JobLimits).cast(),
                    std::mem::size_of::<JobLimits>() as u32,
                );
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
        // SAFETY: `child` owns its process handle, which is open.
        let status = unsafe { NtResumeProcess(child.as_raw_handle() as Handle) };
        match status {
            0 => Ok(()),
            _ => Err(std::io::Error::other(format!("could not resume process {} (NTSTATUS {status:#x})", child.id()))),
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

    /// Names the helper, `output_tied`, `output_within` or `spawn_tied`, that the child test process
    /// [`run_a_minute_long_helper`] runs a helper through before its parent test kills it.
    #[cfg(windows)]
    const CHILD_QUAY_VAR: &str = "QUAY_TEST_OUTPUT_TIED_CHILD";

    /// Stands in for Quay with a helper in flight: runs `cmd`, which starts a minute of pings,
    /// through the helper [`CHILD_QUAY_VAR`] names, and is killed by its parent test before the
    /// pings end.
    #[cfg(windows)]
    #[test]
    #[ignore = "run as a child process by the tests that a helper ends when Quay is killed"]
    fn run_a_minute_long_helper() {
        let Some(helper) = std::env::var_os(CHILD_QUAY_VAR) else { return };
        let mut cmd = super::hidden_command("cmd.exe");
        cmd.args(["/c", "ping -n 61 127.0.0.1"]);
        match helper.to_str() {
            Some("output_tied") => drop(super::output_tied(&mut cmd)),
            Some("output_within") => drop(super::output_within(&mut cmd, std::time::Duration::from_secs(600), None)),
            Some("spawn_tied") => drop(super::spawn_tied(&mut cmd).unwrap().wait()),
            other => panic!("no helper named {other:?}"),
        }
    }

    /// Every running process's id and its parent's id.
    #[cfg(windows)]
    fn process_table() -> Vec<(u32, u32)> {
        let out = super::hidden_command("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"])
            .output()
            .unwrap();
        assert!(out.status.success(), "could not list processes: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|line| {
                let mut ids = line.split_whitespace().map(|id| id.parse::<u32>());
                match (ids.next(), ids.next()) {
                    (Some(Ok(pid)), Some(Ok(ppid))) => Some((pid, ppid)),
                    _ => None,
                }
            })
            .collect()
    }

    #[cfg(windows)]
    fn process_alive(pid: u32) -> bool {
        process_table().iter().any(|(p, _)| *p == pid)
    }

    /// Quay stopped by its process id while a helper it runs through `output_tied` is in flight
    /// leaves neither the helper nor what the helper started running.
    #[cfg(windows)]
    #[test]
    fn a_helper_run_through_output_tied_ends_when_quay_is_killed() {
        assert_a_helper_in_flight_ends_with_a_killed_quay("output_tied");
    }

    /// As [`a_helper_run_through_output_tied_ends_when_quay_is_killed`], for `output_within`,
    /// which Quay's `gh` calls run through.
    #[cfg(windows)]
    #[test]
    fn a_helper_run_through_output_within_ends_when_quay_is_killed() {
        assert_a_helper_in_flight_ends_with_a_killed_quay("output_within");
    }

    /// As [`a_helper_run_through_output_tied_ends_when_quay_is_killed`], for `spawn_tied`.
    #[cfg(windows)]
    #[test]
    fn a_helper_started_by_spawn_tied_ends_when_quay_is_killed() {
        assert_a_helper_in_flight_ends_with_a_killed_quay("spawn_tied");
    }

    /// Starts a stand-in Quay running [`run_a_minute_long_helper`] through `helper`, kills it by
    /// its process id once the helper's grandchild runs, and asserts the helper and grandchild end.
    #[cfg(windows)]
    fn assert_a_helper_in_flight_ends_with_a_killed_quay(helper: &str) {
        let mut quay = super::hidden_command(std::env::current_exe().unwrap());
        quay.args(["--exact", "spawn::tests::run_a_minute_long_helper", "--ignored", "--test-threads=1"])
            .env(CHILD_QUAY_VAR, helper)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let mut quay = quay.spawn().unwrap();
        let quay_pid = quay.id();

        // Wait for the helper (cmd, a child of the stand-in Quay) and its grandchild (ping).
        let since = std::time::Instant::now();
        let (helper, grandchild) = loop {
            let table = process_table();
            let found = table.iter().filter(|(_, ppid)| *ppid == quay_pid).find_map(|(helper, _)| {
                table.iter().find(|(_, ppid)| ppid == helper).map(|(grandchild, _)| (*helper, *grandchild))
            });
            if let Some(found) = found {
                break found;
            }
            assert!(since.elapsed() < std::time::Duration::from_secs(30), "the helper never started its grandchild");
            std::thread::sleep(std::time::Duration::from_millis(200));
        };

        quay.kill().unwrap();
        quay.wait().unwrap();

        // The job's processes end a little after its last handle closes.
        let since = std::time::Instant::now();
        while (process_alive(helper) || process_alive(grandchild)) && since.elapsed() < std::time::Duration::from_secs(20) {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let survivors: Vec<u32> = [helper, grandchild].into_iter().filter(|pid| process_alive(*pid)).collect();
        for pid in &survivors {
            let _ = super::hidden_command("taskkill").args(["/F", "/PID", &pid.to_string()]).output();
        }
        assert!(survivors.is_empty(), "outlived the killed Quay: {survivors:?}");
    }

    /// The ids of running processes whose command line contains `marker`.
    #[cfg(windows)]
    fn processes_named_by(marker: &str) -> Vec<u32> {
        let script = format!(
            "Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{marker}*' -and $_.Name -ne 'powershell.exe' }} | ForEach-Object {{ $_.ProcessId }}"
        );
        let out = super::hidden_command("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &script]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().parse().ok()).collect()
    }

    /// What a helper leaves running when it exits on its own is let go, as `Command::output`
    /// leaves it: git starts its fsmonitor daemon, and gpg its agent, to outlive the call.
    #[cfg(windows)]
    #[test]
    fn what_a_helper_leaves_running_outlives_output_tied() {
        // A loopback address no other test pings, so the leftover ping can be found by it.
        let marker = "127.96.7.41";
        // Start-Process hands ping none of the helper's handles, as a daemon closes them, so the
        // helper's output pipes end when the helper does.
        let mut cmd = super::hidden_command("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &format!("Start-Process ping -ArgumentList '-n 61 {marker}' -WindowStyle Hidden")]);
        let out = super::output_tied(&mut cmd).unwrap();
        assert!(out.status.success());
        std::thread::sleep(std::time::Duration::from_secs(2));
        let left = processes_named_by(marker);
        for pid in &left {
            let _ = super::hidden_command("taskkill").args(["/F", "/PID", &pid.to_string()]).output();
        }
        assert!(!left.is_empty(), "the helper's leftover ping ended when output_tied returned");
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

    /// Lines of Quay's own (not test) code that start or wait on a child untied: `Command`'s own
    /// `.output()` or `.spawn()`, or a `.status()` that continues a call chain (so not
    /// `self.status()`), outside this file. A line marked `// untied:` with a
    /// reason, or below such a comment, is let through. Test files, and everything from a file's
    /// `#[cfg(test)] mod`, are skipped.
    fn untied_waits() -> Vec<String> {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_files(&src, &mut files);
        let calls = [[".output", "()"].concat(), [".spawn", "()"].concat()];
        let status = [".status", "()"].concat();
        let chained_status = |line: &str| {
            line.trim_start().starts_with(&status) || line.match_indices(&status).any(|(at, _)| line[..at].ends_with(')'))
        };
        let marker = ["// untied", ":"].concat();
        let mut offenders = Vec::new();
        for file in files.iter().filter(|f| {
            let name = f.file_name().unwrap().to_string_lossy();
            !(name == "spawn.rs" || name == "tests.rs" || name.ends_with("_tests.rs") || f.components().any(|c| c.as_os_str() == "test_support"))
        }) {
            let text = std::fs::read_to_string(file).unwrap();
            let lines: Vec<&str> = text.lines().collect();
            for (n, line) in lines.iter().enumerate() {
                if line.trim() == "#[cfg(test)]" && lines.get(n + 1).is_some_and(|next| next.trim_start().starts_with("mod ")) {
                    break;
                }
                let marked = line.contains(&marker) || (n > 0 && lines[n - 1].trim_start().starts_with(&marker));
                if !marked && (calls.iter().any(|call| line.contains(call.as_str())) || chained_status(line)) {
                    offenders.push(format!("{}:{}: {}", file.display(), n + 1, line.trim()));
                }
            }
        }
        offenders
    }

    /// Every helper Quay starts and waits on goes through `output_tied`, `status_tied`,
    /// `spawn_tied` or another tied path, so none outlives a killed Quay (#967).
    #[test]
    fn every_helper_quay_waits_on_is_tied() {
        let offenders = untied_waits();
        assert!(
            offenders.is_empty(),
            "run the child through crate::spawn::Tied (output_tied, status_tied, spawn_tied), or mark the line `// untied: <why>`:\n{}",
            offenders.join("\n")
        );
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

