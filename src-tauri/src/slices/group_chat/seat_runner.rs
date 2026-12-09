//! The seat runner: one headless run for a seat. It builds the run's argument list with the seat's
//! CLI adapter, writes the run's launch files into the room's own folder, starts it as a process
//! tree tied to Quay, hands the tree to the run's tie so Stop can kill it, writes the prompt to its
//! standard input when its CLI reads it there, reads what it prints, and returns the parsed reply
//! or why the run failed, with what it printed on its error stream when it exited with an error and,
//! for an OpenCode seat whose run OpenCode reported as an error, the model the seat asked for.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, ExitStatus, Stdio};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use super::adapters::{opencode, pig, Cli, CliCommand, LaunchFile, ParsedReply, RunInput, Usage};
use super::codex_sandbox::WindowsSandbox;
use super::run_failure::{exit_failure, MAX_ERROR_STREAM_BYTES};
use super::run_tie::{RunProcess, RunTie};
use super::seat_setup::seat_command;
use crate::atomic_file::write_atomic;
use crate::spawn::{hidden_command, spawn_tree_tied_or_refuse, ProcessTree};

/// One run a seat is asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct SeatRunRequest {
    pub cli: Cli,
    /// The room's folder, which the run starts in.
    pub folder: PathBuf,
    pub prompt: String,
    /// The seat's session to resume, once it has one.
    pub resume: Option<String>,
    /// The seat's own flags, parsed, which follow its adapter's arguments.
    pub flags: Vec<String>,
    /// The Windows sandbox mode the room runs its Codex seats under.
    pub windows_sandbox: Option<WindowsSandbox>,
}

/// Runs seat runs. The room manager takes one as a parameter and calls it from a thread of the
/// turn's own, so a run may block until it is over.
pub trait SeatRunner: Send + Sync {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String>;

    /// Runs `request` as `run` does, handing `tie` the run's process tree so Stop can kill it.
    /// The room manager calls this one. A runner that starts no process needn't hand anything over.
    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        let _ = tie;
        self.run(request)
    }

    /// Runs `request` as `run_tied` does, and with a run that failed, also returns what it spent
    /// when its CLI still reported it. The room manager calls this one. A runner whose failed runs
    /// report nothing needn't override it.
    fn run_tied_with_spend(&self, request: SeatRunRequest, tie: &RunTie) -> (Result<ParsedReply, String>, Option<Usage>) {
        (self.run_tied(request, tie), None)
    }
}

/// The most a run may print before Quay stops it and fails the turn. It is well over the 1 MB of a
/// reply Quay keeps, since the reply arrives inside an escaped JSON envelope.
const MAX_OUTPUT_BYTES: usize = 8 << 20;

/// How long a run that has already answered is left to finish by itself, such as Claude's session
/// end hooks, before its tree is killed.
const AFTER_REPLY_PATIENCE: Duration = Duration::from_secs(60);

/// How long a run that exited is given for the rest of its error stream to arrive, which a process
/// it started may hold open.
const ERROR_STREAM_PATIENCE: Duration = Duration::from_millis(500);

/// The seat runner that starts the real CLIs.
pub struct CliSeatRunner;

impl SeatRunner for CliSeatRunner {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.run_tied(request, &RunTie::new())
    }

    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        self.run_tied_with_spend(request, tie).0
    }

    fn run_tied_with_spend(&self, request: SeatRunRequest, tie: &RunTie) -> (Result<ParsedReply, String>, Option<Usage>) {
        let cli = request.cli;
        let flags = request.flags.clone();
        let mut out = Vec::new();
        let result = start_and_answer(request, tie, &mut out);
        // A failed run whose output still reports what it spent is counted
        let spent = match (&result, cli) {
            (Err(_), Cli::Pig) => pig::spent_on_failure(&out),
            _ => None,
        };
        // An OpenCode error names the model the seat asked for, which OpenCode's own words may not
        let result = match (result, cli) {
            (Err(reason), Cli::OpenCode) => Err(opencode::failure_for_seat(&reason, &flags)),
            (result, _) => result,
        };
        (result, spent)
    }
}

/// Starts the run `request` asks for, tied through `tie`, and reads its reply, keeping what it
/// printed in `out`.
fn start_and_answer(request: SeatRunRequest, tie: &RunTie, out: &mut Vec<u8>) -> Result<ParsedReply, String> {
    let adapter = request.cli.adapter();
    let launch_dir = tie
        .room_dir()
        .ok_or_else(|| format!("{} has no room folder to start from.", adapter.display_name))?;
    // Built fresh for each run, so an edit to the project's instructions between rounds is read
    let files = (adapter.launch_files)(launch_dir, &request.folder);
    write_launch_files(&files)?;
    let input = RunInput {
        prompt: &request.prompt,
        resume: request.resume.as_deref(),
        windows_sandbox: request.windows_sandbox,
        launch_dir,
        launch_files: &files,
    };
    let command = seat_command(request.cli, &input, &request.flags);
    let launch = request.cli.launch();
    let resolved = super::installed::resolve_program(request.cli);
    let mut cmd = match &resolved {
        Some(path) => hidden_command(path),
        None => hidden_command(command.program),
    };
    for name in launch.env_remove {
        cmd.env_remove(name);
    }
    cmd.args(&command.args)
        .current_dir(&request.folder)
        // A Claude seat started from inside a Claude session would take itself for a nested one
        .env_remove("CLAUDECODE")
        .envs(launch.env.iter().copied())
        .envs((launch.project_env)(&request.folder))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // A run that can't be tied to Quay never runs: it is a failed turn
    let mut tree = spawn_tree_tied_or_refuse(&mut cmd)
        .map_err(|e| format!("{} couldn't be started: {e}", command.program))?;
    let pipes = RunPipes::take(tree.child());
    let tree = Arc::new(TiedTree { pid: tree.child().id(), tree: Mutex::new(tree) });
    if !tie.hold(tree.clone()) {
        return Err(format!("The room was stopped before {} could answer.", command.program));
    }
    let result = answer(pipes, &tree, &command, adapter.parse, launch.read_to_the_end, out);
    // A tree that answered is left a while to finish by itself, unless its CLI never exits by
    // itself; one that didn't answer, or that Stop killed, is killed now
    match result {
        Ok(_) if !tie.is_killed() && launch.read_to_the_end.is_none() => {
            std::thread::spawn(move || finish(&tree));
        }
        _ => tree.kill(),
    }
    result
}

/// Writes each launch file a run needs, such as Antigravity's deny settings or a Claude seat's
/// project instructions, into the room's own folder before the run starts. A file that already
/// holds the same text is left alone, so seats starting together don't replace a file another
/// seat's run is reading. A file that can't be written fails the run: it never starts without it.
fn write_launch_files(files: &[LaunchFile]) -> Result<(), String> {
    for file in files {
        if std::fs::read(&file.path).is_ok_and(|held| held == file.body.as_bytes()) {
            continue;
        }
        write_atomic(&file.path, file.body.as_bytes())
            .map_err(|e| format!("A file the run needs couldn't be written to {}: {e}", file.path.display()))?;
    }
    Ok(())
}

/// A run's process tree, shared by the run, which reads its pipes and waits on it, and its tie,
/// through which Stop kills it.
struct TiedTree {
    pid: u32,
    tree: Mutex<ProcessTree>,
}

impl TiedTree {
    /// The root's exit status once it has exited. The tree is held only for the look.
    fn exited(&self) -> std::io::Result<Option<ExitStatus>> {
        self.tree.lock().child().try_wait()
    }

    /// Waits for the root to exit, holding the tree only between looks so Stop can kill it.
    fn wait(&self) -> std::io::Result<ExitStatus> {
        loop {
            if let Some(status) = self.exited()? {
                return Ok(status);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl RunProcess for TiedTree {
    fn pid(&self) -> u32 {
        self.pid
    }

    fn kill(&self) {
        self.tree.lock().kill();
    }

    fn alive(&self) -> bool {
        // A tree held by a kill under way is still alive
        self.tree.try_lock().is_none_or(|mut tree| tree.alive())
    }
}

/// What a run prints on its error stream, read on a thread of its own so that a full pipe never
/// stalls the run. It keeps the first `MAX_ERROR_STREAM_BYTES` and drops the rest.
struct ErrorStream {
    kept: Arc<Mutex<Vec<u8>>>,
    closed: std::sync::mpsc::Receiver<()>,
}

impl ErrorStream {
    fn read(stderr: Option<ChildStderr>) -> Self {
        let kept = Arc::new(Mutex::new(Vec::new()));
        let (tx, closed) = std::sync::mpsc::channel();
        if let Some(mut stderr) = stderr {
            let kept = kept.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n @ 1..) = stderr.read(&mut buf) {
                    let mut kept = kept.lock();
                    let room = MAX_ERROR_STREAM_BYTES.saturating_sub(kept.len());
                    kept.extend_from_slice(&buf[..n.min(room)]);
                }
                let _ = tx.send(());
            });
        }
        ErrorStream { kept, closed }
    }

    /// What the run printed there, once the stream has closed or `ERROR_STREAM_PATIENCE` has
    /// passed.
    fn printed(&self) -> Vec<u8> {
        let _ = self.closed.recv_timeout(ERROR_STREAM_PATIENCE);
        self.kept.lock().clone()
    }
}

/// A run's three pipes, taken from its root process once it has started.
struct RunPipes {
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    error_stream: ErrorStream,
}

impl RunPipes {
    /// Takes `child`'s pipes, and starts reading its error stream on a thread of its own.
    fn take(child: &mut Child) -> Self {
        RunPipes {
            stdin: child.stdin.take(),
            stdout: child.stdout.take(),
            error_stream: ErrorStream::read(child.stderr.take()),
        }
    }
}

/// Writes the prompt and reads the reply into `out`, which counts as soon as what was printed
/// parses. Once `read_to_the_end` says what was printed is all Quay reads, a failed parse is final
/// too. A run that exited with an error and gave no reply fails with what it printed on
/// its error stream.
fn answer(
    pipes: RunPipes,
    tree: &TiedTree,
    command: &CliCommand,
    parse: fn(&[u8]) -> Result<ParsedReply, String>,
    read_to_the_end: Option<fn(&[u8]) -> bool>,
    out: &mut Vec<u8>,
) -> Result<ParsedReply, String> {
    let program = command.program;
    let RunPipes { stdin, stdout, error_stream } = pipes;
    if let Some(mut stdin) = stdin {
        stdin
            .write_all(command.stdin.as_bytes())
            .map_err(|e| format!("The prompt couldn't be sent to {program}: {e}"))?;
    }
    let mut stdout = stdout.ok_or_else(|| format!("{program}'s output couldn't be read."))?;
    let mut buf = [0u8; 8192];
    loop {
        let n = stdout.read(&mut buf).map_err(|e| format!("{program}'s output couldn't be read: {e}"))?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
        if out.len() > MAX_OUTPUT_BYTES {
            return Err(format!("{program} printed more than {} MB.", MAX_OUTPUT_BYTES >> 20));
        }
        // The JSON reply is printed whole and ends its line; the process may live on a while
        if buf[..n].contains(&b'\n') {
            match parse(out) {
                Ok(reply) => return Ok(reply),
                Err(e) if read_to_the_end.is_some_and(|done| done(out)) => return Err(e),
                Err(_) => {}
            }
        }
    }
    let status = tree.wait().map_err(|e| format!("{program} couldn't be waited on: {e}"))?;
    match parse(out) {
        Ok(reply) => Ok(reply),
        Err(e) if status.success() => Err(e),
        Err(e) => Err(exit_failure(program, &status.to_string(), &e, &error_stream.printed())),
    }
}

/// Waits for a tree that has answered to exit, and kills it if it hasn't in time.
fn finish(tree: &TiedTree) {
    let since = std::time::Instant::now();
    while since.elapsed() < AFTER_REPLY_PATIENCE {
        if !matches!(tree.exited(), Ok(None)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    tree.kill();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::group_chat::adapters::antigravity::SETTINGS_FILE;
    use crate::slices::group_chat::adapters::claude::INSTRUCTIONS_FILE;
    use crate::test_support::TempDir;

    #[test]
    fn an_antigravity_run_s_deny_settings_are_written_into_the_room_s_folder() {
        let room = TempDir::new("gc-room");
        let project = TempDir::new("gc-project");
        write_launch_files(&(Cli::Antigravity.adapter().launch_files)(&room, &project)).unwrap();
        let written = std::fs::read_to_string(room.join(SETTINGS_FILE)).unwrap();
        assert!(written.contains("write_file(*)"), "{written}");
        assert!(written.contains("command(*)"), "{written}");
        assert!((Cli::Claude.adapter().launch_files)(&room, &project).is_empty());
    }

    #[test]
    fn a_claude_run_s_instructions_are_rewritten_when_the_project_s_claude_md_changes() {
        let room = TempDir::new("gc-room");
        let project = TempDir::new("gc-project");
        let file = room.join(INSTRUCTIONS_FILE);
        std::fs::write(project.join("CLAUDE.md"), "First fact.").unwrap();
        write_launch_files(&(Cli::Claude.adapter().launch_files)(&room, &project)).unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains("First fact."));
        std::fs::write(project.join("CLAUDE.md"), "Second fact.").unwrap();
        write_launch_files(&(Cli::Claude.adapter().launch_files)(&room, &project)).unwrap();
        let written = std::fs::read_to_string(&file).unwrap();
        assert!(written.contains("Second fact.") && !written.contains("First fact."), "{written}");
        assert!(!project.join(INSTRUCTIONS_FILE).exists(), "nothing is written into the project");
    }

    #[test]
    fn settings_that_cannot_be_written_fail_the_run() {
        let room = TempDir::new("gc-room");
        let blocked = room.join("not-a-folder");
        std::fs::write(&blocked, b"a file").unwrap();
        let err = write_launch_files(&(Cli::Antigravity.adapter().launch_files)(&blocked, &room)).unwrap_err();
        assert!(err.contains("couldn't be written"), "{err}");
    }
}
