//! What the room manager's tests share: a manager over a temporary folder with a working tree
//! that is always clean and a factory config that is approved, the room changes it reports, a wait
//! for one of them, and a scripted seat runner that answers each run by what Quay's prompt asked.

use std::path::Path;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{Clock, RoomManager};
use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{RoomView, SeatInput, SetupInput};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use super::test_fakes::{CleanTree, FakeFactory};
use crate::slices::group_chat::factory_check::FactoryCheck;
use crate::slices::group_chat::tree_check::WorkingTreeCheck;

/// A manager over `storage` that runs seats with `runner` and reads `clock`, and the room changes
/// it reports.
pub(super) fn watched_manager(
    storage: &Path,
    runner: Arc<dyn SeatRunner>,
    clock: Clock,
) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, clock, Arc::new(CleanTree))
}

/// A manager as `watched_manager` makes, whose working-tree check is `tree`.
pub(super) fn watched_manager_over(
    storage: &Path,
    runner: Arc<dyn SeatRunner>,
    clock: Clock,
    tree: Arc<dyn WorkingTreeCheck>,
) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_checking(storage, runner, clock, tree, Arc::new(FakeFactory::default()))
}

/// A manager as `watched_manager_over` makes, whose factory check is `factory`.
pub(super) fn watched_manager_checking(
    storage: &Path,
    runner: Arc<dyn SeatRunner>,
    clock: Clock,
    tree: Arc<dyn WorkingTreeCheck>,
    factory: Arc<dyn FactoryCheck>,
) -> (RoomManager, Receiver<RoomView>) {
    let manager = RoomManager::new(storage.to_path_buf(), runner, clock, tree).with_factory_check(factory);
    let (tx, rx) = channel();
    manager.on_change(move |view: &RoomView| {
        let _ = tx.send(view.clone());
    });
    (manager, rx)
}

/// The first room change that `done` holds for.
pub(super) fn wait_for(changes: &Receiver<RoomView>, done: impl Fn(&RoomView) -> bool) -> RoomView {
    loop {
        let view = changes.recv_timeout(Duration::from_secs(10)).expect("the room never got there");
        if done(&view) {
            return view;
        }
    }
}

pub(super) const PROBLEM: &str = "Why is the build slow?";

/// A room of `count` Claude participants on `PROBLEM`, with the default round cap.
pub(super) fn claude_seats(count: usize) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

/// What a run was asked for, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Asked {
    Proposal,
    Debate,
    Synthesis(u32),
    Review(u32),
    Deadlock,
}

fn asked(prompt: &str) -> Asked {
    // A prompt that carries interjections has them first, then a rule, then Quay's own prompt
    let prompt = match prompt.starts_with("A message from the operator") {
        true => prompt.split_once("\n\n---\n\n").map_or(prompt, |(_, own)| own),
        false => prompt,
    };
    let round = || {
        let at = prompt.find("This is round ").expect("a round prompt names its round") + "This is round ".len();
        prompt[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap()
    };
    if prompt.contains("this is your deadlock summary") {
        Asked::Deadlock
    } else if prompt.starts_with("You are the Synthesizer") {
        Asked::Synthesis(round())
    } else if prompt.contains("'s Review: answer") {
        Asked::Review(round())
    } else if prompt.contains("This is the Debate:") {
        Asked::Debate
    } else {
        Asked::Proposal
    }
}

type Script = dyn Fn(Asked, usize, &str) -> String + Send + Sync;

/// A seat runner that answers each run with `script`, given what the run was asked and its place
/// among the runs of its room asked the same. An empty answer is a failed run. A first run gets a
/// session of its own; a resumed run keeps its session. Each run reports its dollars as its
/// session's running total so far, $0.01 a run, so a CLI that counts dollars that way prices
/// every run.
pub(super) struct Scripted {
    script: Box<Script>,
    runs: Mutex<Vec<(Asked, SeatRunRequest, String)>>,
}

impl Scripted {
    pub(super) fn new(script: impl Fn(Asked, usize) -> String + Send + Sync + 'static) -> Arc<Self> {
        Self::reading(move |what, n, _| script(what, n))
    }

    /// A runner as `new` makes, whose `script` reads the run's prompt too.
    pub(super) fn reading(script: impl Fn(Asked, usize, &str) -> String + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Scripted { script: Box::new(script), runs: Mutex::new(Vec::new()) })
    }

    /// Every run so far: what it was asked, its request and the session it answered in.
    pub(super) fn runs(&self) -> Vec<(Asked, SeatRunRequest, String)> {
        self.runs.lock().unwrap().clone()
    }

    /// What each run of the room in `folder` was asked, in the order the runs started.
    pub(super) fn asked_in(&self, folder: &Path) -> Vec<Asked> {
        self.runs.lock().unwrap().iter().filter(|(_, r, _)| r.folder == folder).map(|(a, _, _)| *a).collect()
    }
}

impl SeatRunner for Scripted {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let (n, session, session_runs) = {
            let mut runs = self.runs.lock().unwrap();
            let n = runs.iter().filter(|(a, r, _)| *a == what && r.folder == request.folder).count();
            let session =
                request.resume.clone().unwrap_or_else(|| format!("{:08x}-0000-4000-8000-000000000000", runs.len() + 1));
            runs.push((what, request.clone(), session.clone()));
            let session_runs = runs.iter().filter(|(_, _, s)| *s == session).count();
            (n, session, session_runs)
        };
        let text = (self.script)(what, n, &request.prompt);
        if text.is_empty() {
            return Err("The run failed.".to_string());
        }
        let cost_usd = Some(0.01 * session_runs as f64);
        Ok(ParsedReply { text, session_id: session, usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd } })
    }
}
