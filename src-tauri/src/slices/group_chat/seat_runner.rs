//! The seat runner: one headless run for a seat. It builds the run's argument list with the seat's
//! CLI adapter, starts it as a process tree tied to Quay, writes the prompt to its standard input,
//! reads what it prints, and returns the parsed reply or why the run failed.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use super::adapters::{claude, CliCommand, ParsedReply, RunInput};
use super::room::Cli;
use crate::spawn::{hidden_command, spawn_tree_tied, ProcessTree};

/// One run a seat is asked for.
#[derive(Debug, Clone, PartialEq)]
pub struct SeatRunRequest {
    pub cli: Cli,
    /// The room's folder, which the run starts in.
    pub folder: PathBuf,
    pub prompt: String,
    /// The seat's session to resume, once it has one.
    pub resume: Option<String>,
}

/// Runs seat runs. The room manager takes one as a parameter and calls it from a thread of the
/// turn's own, so a run may block until it is over.
pub trait SeatRunner: Send + Sync {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String>;
}

/// The most a run may print before Quay stops it and fails the turn. It is well over the 1 MB of a
/// reply Quay keeps, since the reply arrives inside an escaped JSON envelope.
const MAX_OUTPUT_BYTES: usize = 8 << 20;

/// How long a run that has already answered is left to finish by itself, such as Claude's session
/// end hooks, before its tree is killed.
const AFTER_REPLY_PATIENCE: Duration = Duration::from_secs(60);

/// The seat runner that starts the real CLIs.
pub struct CliSeatRunner;

fn command_for(request: &SeatRunRequest) -> CliCommand {
    let input = RunInput { prompt: &request.prompt, resume: request.resume.as_deref() };
    match request.cli {
        Cli::Claude => claude::command(&input),
    }
}

fn parse_for(cli: Cli, stdout: &[u8]) -> Result<ParsedReply, String> {
    match cli {
        Cli::Claude => claude::parse(stdout),
    }
}

impl SeatRunner for CliSeatRunner {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let command = command_for(&request);
        let mut cmd = hidden_command(command.program);
        cmd.args(&command.args)
            .current_dir(&request.folder)
            // A Claude seat started from inside a Claude session would take itself for a nested one
            .env_remove("CLAUDECODE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut tree = spawn_tree_tied(&mut cmd)
            .map_err(|e| format!("{} couldn't be started: {e}", command.program))?;
        let result = answer(&mut tree, &command, request.cli);
        // A tree that answered is left a while to finish by itself; one that didn't is killed now
        match result {
            Ok(_) => {
                std::thread::spawn(move || finish(tree));
            }
            Err(_) => tree.kill(),
        }
        result
    }
}

/// Writes the prompt and reads the reply, which counts as soon as what was printed parses.
fn answer(tree: &mut ProcessTree, command: &CliCommand, cli: Cli) -> Result<ParsedReply, String> {
    let program = command.program;
    if let Some(mut stdin) = tree.child().stdin.take() {
        stdin
            .write_all(command.stdin.as_bytes())
            .map_err(|e| format!("The prompt couldn't be sent to {program}: {e}"))?;
    }
    let mut stdout = tree.child().stdout.take().ok_or_else(|| format!("{program}'s output couldn't be read."))?;
    let mut out = Vec::new();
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
            if let Ok(reply) = parse_for(cli, &out) {
                return Ok(reply);
            }
        }
    }
    let status = tree.child().wait().map_err(|e| format!("{program} couldn't be waited on: {e}"))?;
    match parse_for(cli, &out) {
        Ok(reply) => Ok(reply),
        Err(e) if status.success() => Err(e),
        Err(e) => Err(format!("{program} exited with {status}. {e}")),
    }
}

/// Waits for a tree that has answered to exit, and kills it if it hasn't in time.
fn finish(mut tree: ProcessTree) {
    let since = std::time::Instant::now();
    while since.elapsed() < AFTER_REPLY_PATIENCE {
        if !matches!(tree.child().try_wait(), Ok(None)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    tree.kill();
}
