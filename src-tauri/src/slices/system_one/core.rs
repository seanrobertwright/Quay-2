//! The System One connection's core: a pure transition from (state, event) to (new state,
//! effects). It decides everything; the driver only runs the effects it asks for (a port
//! check, an HTTP call, a timer, a spawn or a kill) and feeds their results back in as events.
//! Nothing here touches a socket, a process or a clock, so every rule is tested by feeding
//! events in.
//!
//! Quay adopts a `laya-serve` someone else started and watches it, never stopping it. When the
//! port is free it starts its own, **supervised** one: it waits as long as the server takes to
//! pass the identity check, watches it, and stops it with a hard kill of its whole tree when the
//! run checkbox goes off or a server setting changes. One that fails (it exits, or misses three
//! probes in a row) is killed and restarted after each of `RESTART_WAITS`, with the port check
//! before each restart; when the last restart fails too, Quay gives up and only adopts until
//! Restart. The count resets after `HEALTHY_RESETS_AFTER` ready, on Restart, on a save that
//! changes a Local Laya field, and on a relaunch, which starts a new core.
//!
//! It also holds the System One choice and what Quay knows of the Jev key: while the choice is
//! local only, no effect reads or checks the key.

use std::time::Duration;

use serde::Serialize;

/// How long Quay waits between `/health` probes of a ready server.
pub const PROBE_EVERY: Duration = Duration::from_secs(30);
/// How long one `/health` probe may take before it counts as a miss.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// How many missed probes in a row mean a server is not responding.
pub const MISSES_ALLOWED: u8 = 3;
/// How long Quay waits before it looks at the port again while another program holds it.
pub const RECHECK_EVERY: Duration = Duration::from_secs(30);
/// How often Quay checks a server it started for readiness while it starts.
pub const START_PROBE_EVERY: Duration = Duration::from_secs(1);
/// How many seconds into a start the status adds "Still starting. A first run downloads models."
pub const STILL_STARTING_AFTER_SECS: u32 = 60;
/// How long Quay waits, after a kill, for the server to be gone before it starts another.
pub const KILL_WAIT: Duration = Duration::from_secs(5);
/// How long a server Quay started must stay ready before its restart count resets.
pub const HEALTHY_RESETS_AFTER: Duration = Duration::from_secs(5 * 60);
/// The waits before the first, second and third restart of a server Quay started that failed.
/// Their number is how many restarts Quay tries before it gives up.
pub const RESTART_WAITS: [Duration; 3] = [Duration::from_secs(2), Duration::from_secs(10), Duration::from_secs(30)];

/// The System One choice: which backend answers. Local only, the default, never lets text or
/// the Jev key leave the machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Choice {
    /// Only the local Laya answers. Quay never reads or checks the Jev key.
    #[default]
    LocalOnly,
    /// The local Laya answers, and Jev only while the local Laya is unavailable.
    LocalFirst,
    /// Jev answers, and the local Laya only while Jev is unavailable.
    HostedFirst,
}

impl Choice {
    /// The position named `name` (`local-only`, `local-first` or `hosted-first`), or `None` for
    /// any other text.
    pub fn from_name(name: &str) -> Option<Choice> {
        match name {
            "local-only" => Some(Choice::LocalOnly),
            "local-first" => Some(Choice::LocalFirst),
            "hosted-first" => Some(Choice::HostedFirst),
            _ => None,
        }
    }

    /// Whether this position lets the hosted Jev answer, so the Jev key is read and checked.
    pub fn allows_hosted(self) -> bool {
        self != Choice::LocalOnly
    }
}

/// The System One settings the connection acts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// "Run laya-serve when Quay starts".
    pub run_local_laya: bool,
    /// The loopback port the local Laya answers on.
    pub port: u16,
    /// The Command field, as `settings::parse_laya_command` accepted it: empty means
    /// `laya-serve` from PATH.
    pub command: String,
    /// The Models field, as `settings::parse_laya_models` accepted it: names joined by commas,
    /// or empty for laya-serve's default set.
    pub models: String,
    /// Which backend answers.
    pub choice: Choice,
}

impl Config {
    /// Whether `other` differs from these settings in a field the local Laya acts on, as
    /// opposed to the System One choice alone.
    fn local_laya_differs(&self, other: &Config) -> bool {
        (self.run_local_laya, self.port, &self.command, &self.models) != (other.run_local_laya, other.port, &other.command, &other.models)
    }

    /// Whether `other` differs from these settings in a field that says where Quay looks for a
    /// server: the run checkbox or the port. Command and Models only shape a server Quay starts.
    fn where_to_look_differs(&self, other: &Config) -> bool {
        (self.run_local_laya, self.port) != (other.run_local_laya, other.port)
    }
}

impl Default for Config {
    /// Off, on laya-serve's default port, with `laya-serve` from PATH and its default models,
    /// and local only.
    fn default() -> Self {
        Config {
            run_local_laya: false,
            port: super::settings::DEFAULT_LAYA_PORT,
            command: String::new(),
            models: String::new(),
            choice: Choice::LocalOnly,
        }
    }
}

/// What a supervised server's stop leads to once the server is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterStop {
    /// Do what the settings now say: look at the port again when running is on, else off.
    FollowSettings,
    /// The server failed: restart it after the next wait, or give up.
    Failed,
}

/// What the local Laya is doing, as far as Quay knows. `run` names one server Quay spawned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Local {
    /// Running the local Laya is turned off.
    Off,
    /// Quay is looking at the port to see who holds it.
    CheckingPort,
    /// A program that isn't `laya-serve` holds the port.
    PortTaken,
    /// A `laya-serve` someone else started answers on the port; Quay uses it but never
    /// restarts or stops it. `misses` counts the `/health` probes missed in a row. `needs_key`
    /// says it last answered `401`: it wants a key Quay doesn't send, so it is unavailable.
    /// Quay keeps probing it either way, and drops it after `MISSES_ALLOWED` misses.
    Adopted { misses: u8, needs_key: bool },
    /// Quay spawned a server that hasn't passed the identity check yet. `elapsed_secs` counts
    /// the once-a-second readiness checks; `checking` says one is in flight.
    Starting { run: u64, elapsed_secs: u32, checking: bool },
    /// A server Quay started passed the identity check and is probed like an adopted one.
    Supervised { run: u64, misses: u8 },
    /// Quay killed a server it started and waits, up to `KILL_WAIT`, for it to be gone.
    Stopping { run: u64, then: AfterStop },
    /// A server Quay started failed; Quay restarts it, for restart `attempt`, once the wait for
    /// that attempt is over.
    Restarting { attempt: u8 },
    /// A server Quay started failed again after its last restart. Quay never spawns another
    /// until Restart, a save that changes a Local Laya field, or a relaunch; it only looks at the
    /// port every `RECHECK_EVERY` and adopts a `laya-serve` someone else started there.
    GaveUp,
    /// The command couldn't be spawned. Quay never retries it until the settings change.
    NotFound,
}

/// What Quay knows of the Jev key. The key itself never leaves Rust; only this does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum JevKey {
    /// Not read, because the choice is local only.
    NotRead,
    /// A key was stored while the choice is local only, so it isn't checked.
    Saved,
    /// Being read and checked.
    Checking,
    /// No key is stored.
    NotSet,
    /// Jev accepted the key at `checked_at` (epoch milliseconds).
    Valid {
        #[serde(rename = "checkedAt")]
        checked_at: i64,
    },
    /// Jev refused the key (`401`). The key is kept.
    Rejected,
    /// The check didn't settle it (a network error); the next check tries again.
    NotChecked,
}

/// What reading and checking the key found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyCheck {
    /// No key is stored, so nothing was sent.
    NotSet,
    /// `200` at `checked_at` (epoch milliseconds).
    Valid { checked_at: i64 },
    /// `401`.
    Rejected,
    /// A network error, or anything else that didn't settle it.
    NotChecked,
}

/// What one `/health` probe found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Health {
    /// A success in time.
    Healthy,
    /// No answer in time, or an answer that was neither a success nor `401`.
    Missed,
    /// `401`: the server wants a key Quay doesn't send.
    NeedsKey,
}

/// The timers the core asks the driver to set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timer {
    /// Time to probe a ready server's `/health`.
    Probe,
    /// Time to look at the port again.
    Recheck,
    /// A second has passed in a server's start.
    StartTick,
    /// The wait before restarting a server Quay started is over.
    Restart,
    /// Server `run` has been ready for `HEALTHY_RESETS_AFTER`.
    StayedHealthy { run: u64 },
}

/// Something that happened, fed into the core. Every result of a check or timer carries the
/// `epoch` of the effect that asked for it, so a result that arrives after the settings moved on
/// is ignored. What happens to a spawned server carries its `run` instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// Settings were loaded at start or saved.
    SettingsSaved(Config),
    /// The port check found a listener on the port, or none.
    PortChecked { epoch: u64, listening: bool },
    /// The identity check found `laya-serve` on the port, or another program, or nothing.
    IdentityChecked { epoch: u64, is_laya: bool },
    /// What a `/health` probe found.
    Probed { epoch: u64, health: Health },
    /// A timer the core set went off.
    TimerFired { epoch: u64, timer: Timer },
    /// The command for `run` couldn't be spawned.
    SpawnFailed { run: u64 },
    /// The server of `run` exited on its own.
    Exited { run: u64 },
    /// The kill of `run` finished: its tree is gone, or `KILL_WAIT` passed. `last_errors` are the
    /// last lines it wrote to stderr, oldest first, at most `server_log::LAST_ERRORS_KEPT`.
    Killed { run: u64, last_errors: Vec<String> },
    /// The operator pressed Restart.
    RestartAsked,
    /// A well-formed Jev key was stored.
    KeySaved,
    /// The stored Jev key was deleted.
    KeyRemoved,
    /// The operator asked for the key to be checked again ("Check now").
    CheckKeyAsked,
    /// Reading and checking the key found `found`.
    KeyChecked { epoch: u64, found: KeyCheck },
    /// An ask of `backend` got `reply`.
    Asked { backend: Backend, reply: Reply },
    /// What the immediate `/health` probe after a failed call found.
    ProbedNow { epoch: u64, health: Health },
}

/// How the driver starts a server: the program, its arguments, and the changes to the
/// environment Quay passes on. Every variable not named here passes through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    /// The loopback port the server is told to answer on (also passed as `LAYA_PORT`).
    pub port: u16,
    /// Variables set, overriding any inherited value.
    pub set_env: Vec<(String, String)>,
    /// Variables removed from the inherited environment.
    pub remove_env: Vec<String>,
}

/// Work the core asks the driver to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    /// See whether anything listens on loopback `port`.
    CheckPort { epoch: u64, port: u16 },
    /// Ask the listener on `port` whether it is `laya-serve` (`GET /openapi.json`).
    CheckIdentity { epoch: u64, port: u16 },
    /// `GET /health` on `port`, giving up after `timeout`.
    Probe { epoch: u64, port: u16, timeout: Duration },
    /// The one immediate `GET /health` after a failed call, fed back as `ProbedNow`.
    ProbeNow { epoch: u64, port: u16, timeout: Duration },
    /// Feed `TimerFired { timer }` back in after `after`.
    ScheduleTimer { epoch: u64, after: Duration, timer: Timer },
    /// Start `launch` with no console window, tied to Quay, as server `run`. A failure to start
    /// comes back as `SpawnFailed`, and the server exiting later as `Exited`.
    Spawn { run: u64, launch: Launch },
    /// Kill server `run` and its whole tree, then feed `Killed` back in once it is gone or after
    /// `wait`, whichever is first.
    Kill { run: u64, wait: Duration },
    /// Read the stored Jev key and, if there is one, check it with `GET /v1/models`.
    CheckKey { epoch: u64 },
    /// Tell the webview the snapshot changed.
    EmitSnapshot,
}

/// The connection's whole state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Core {
    config: Config,
    local: Local,
    /// Bumped whenever the settings change, so results and timers from before are ignored.
    epoch: u64,
    /// The `run` the next spawned server gets.
    next_run: u64,
    jev_key: JevKey,
    /// Bumped whenever the key or the choice changes, so a check of what was there before is ignored.
    key_epoch: u64,
    /// How many restarts of a server Quay started have been tried since the count last reset.
    restarts: u8,
    /// The last error lines of a server Quay started that failed, kept while Quay waits to
    /// restart it or has given up; empty otherwise.
    last_errors: Vec<String>,
    /// The local Laya last answered an ask `503`, and hasn't answered one since.
    laya_busy: bool,
    /// What the last ask of Jev got.
    jev_reach: JevReach,
    /// An immediate probe after a failed call is out.
    probing_now: bool,
}

/// What the last ask of Jev got, for the status item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum JevReach {
    /// Not asked since the choice last allowed hosted or the key last changed.
    #[default]
    Unknown,
    /// It answered, with answers or an error that isn't unavailability.
    Answers,
    /// No connection, or no answer in time.
    Unreachable,
    /// `429` or `529`.
    Busy,
}

/// The local Laya's state as the webview sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum LocalSnapshot {
    Off,
    CheckingPort,
    PortTaken,
    Adopted,
    /// An adopted server that answers `401`: unavailable, "this laya-serve needs a key".
    AdoptedNeedsKey,
    /// Starting for `elapsed_secs`; `still_starting` from 60 s on, for the hint.
    Starting { elapsed_secs: u32, still_starting: bool },
    /// Ready, started by Quay.
    Supervised,
    Stopping,
    /// Waiting `wait_secs` before restart `attempt` of a server Quay started.
    Restarting { attempt: u8, wait_secs: u32 },
    /// Quay gave up restarting the server it started, and waits for Restart.
    GaveUp,
    NotFound,
}

/// What the webview is told: the settings in force, the local Laya's state and what Quay knows
/// of the Jev key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub run_local_laya: bool,
    pub port: u16,
    pub command: String,
    pub models: String,
    pub choice: Choice,
    pub local: LocalSnapshot,
    pub jev_key: JevKey,
    /// After a server Quay started failed, the last lines it wrote to stderr, oldest first, while
    /// Quay waits to restart it or has given up. Empty otherwise.
    pub last_errors: Vec<String>,
    /// The local Laya, adopted or supervised, last answered an ask `503`.
    pub laya_busy: bool,
    /// What the last ask of Jev got.
    pub jev_reach: JevReach,
}

impl Core {
    /// The state before any settings are read: off, on the default port.
    pub fn new() -> Core {
        Core {
            config: Config::default(),
            local: Local::Off,
            epoch: 0,
            next_run: 1,
            jev_key: JevKey::NotRead,
            key_epoch: 0,
            restarts: 0,
            last_errors: Vec::new(),
            laya_busy: false,
            jev_reach: JevReach::Unknown,
            probing_now: false,
        }
    }

    pub fn local(&self) -> Local {
        self.local
    }

    pub fn jev_key(&self) -> JevKey {
        self.jev_key
    }

    pub fn snapshot(&self) -> Snapshot {
        let local = match self.local {
            Local::Off => LocalSnapshot::Off,
            Local::CheckingPort => LocalSnapshot::CheckingPort,
            Local::PortTaken => LocalSnapshot::PortTaken,
            Local::Adopted { needs_key: false, .. } => LocalSnapshot::Adopted,
            Local::Adopted { needs_key: true, .. } => LocalSnapshot::AdoptedNeedsKey,
            Local::Starting { elapsed_secs, .. } => {
                LocalSnapshot::Starting { elapsed_secs, still_starting: elapsed_secs >= STILL_STARTING_AFTER_SECS }
            }
            Local::Supervised { .. } => LocalSnapshot::Supervised,
            Local::Stopping { .. } => LocalSnapshot::Stopping,
            Local::Restarting { attempt } => {
                LocalSnapshot::Restarting { attempt, wait_secs: restart_wait(attempt).as_secs() as u32 }
            }
            Local::GaveUp => LocalSnapshot::GaveUp,
            Local::NotFound => LocalSnapshot::NotFound,
        };
        Snapshot {
            run_local_laya: self.config.run_local_laya,
            port: self.config.port,
            command: self.config.command.clone(),
            models: self.config.models.clone(),
            choice: self.config.choice,
            local,
            jev_key: self.jev_key,
            last_errors: self.last_errors.clone(),
            laya_busy: self.laya_busy,
            jev_reach: self.jev_reach,
        }
    }
}

impl Default for Core {
    fn default() -> Self {
        Core::new()
    }
}

/// A System One backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Backend {
    /// The local model: `laya-serve` on a loopback port.
    Laya,
    /// The hosted model at `https://api.typesafe.ai`.
    Jev,
}

/// What one ask of one backend got.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    /// `200` with answers. An answer that failed or is unsure is still an answer: it goes back to
    /// the caller and is never asked of the other backend.
    Answered,
    /// An answer that isn't answers and doesn't mean unavailable (a `4xx` or `500`, or a body
    /// that can't be read). It goes back to the caller and is never asked of the other backend.
    Failed,
    /// No connection, or no answer in time.
    Unreachable,
    /// Laya `503`, Jev `429` or `529`.
    Busy,
}

/// Why a backend can't answer: the two ways of being unavailable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Down {
    Unreachable,
    Busy,
}

/// What forbids the hosted backend for an ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RefusedBy {
    /// The System One choice is local only.
    Choice,
    /// The calling project is a Local-only project.
    Project,
}

/// Where one ask goes. Only `Jev` carries the key, so the key can never go to the Laya address,
/// and the Laya address is always loopback: the driver joins `port` to `127.0.0.1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Call {
    /// `POST /v1/systemone` on loopback `port`, with no key.
    Laya { port: u16 },
    /// `POST /v1/systemone` at `https://api.typesafe.ai`, with the Jev key.
    Jev,
}

/// The next step of an ask: call a backend, or end with what the caller gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Call(Call),
    /// The backend answered; its answers go to the caller.
    Answered(Backend),
    /// The backend answered with an error that isn't unavailability; it goes to the caller.
    Failed(Backend),
    /// Every backend allowed is unreachable.
    Unavailable,
    /// Every backend allowed is unavailable, and one of them is busy.
    Busy,
    /// The local Laya is `laya` and the choice or the project (`by`) forbids the hosted Jev.
    Refused { by: RefusedBy, laya: Down },
}

/// What an ask may use, read from one snapshot: the backends in the order they are asked, each
/// with the call that reaches it, or `None` when it can't answer now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Routing {
    order: Vec<(Backend, Option<Call>)>,
    /// Set when the hosted Jev is forbidden.
    refused_by: Option<RefusedBy>,
}

impl Snapshot {
    /// What an ask from a project may use, `project_local_only` saying it is a Local-only project.
    ///
    /// Under local only, or for a Local-only project, only the local Laya may answer. Under local
    /// first the local Laya is asked first and Jev only while it is unavailable; under hosted first
    /// it is the other way round. The local Laya can answer only once it is adopted (and doesn't
    /// want a key) or supervised and ready; Jev only with a key that is valid, or that Quay
    /// couldn't check because Jev was out of reach.
    pub fn routing(&self, project_local_only: bool) -> Routing {
        let laya_call = match self.local {
            LocalSnapshot::Adopted | LocalSnapshot::Supervised => Some(Call::Laya { port: self.port }),
            _ => None,
        };
        let jev_call = match self.jev_key {
            JevKey::Valid { .. } | JevKey::NotChecked => Some(Call::Jev),
            _ => None,
        };
        let laya = (Backend::Laya, laya_call);
        let jev = (Backend::Jev, jev_call);
        let refused_by = match self.choice {
            Choice::LocalOnly => Some(RefusedBy::Choice),
            _ if project_local_only => Some(RefusedBy::Project),
            _ => None,
        };
        let order = match (refused_by, self.choice) {
            (Some(_), _) => vec![laya],
            (None, Choice::HostedFirst) => vec![jev, laya],
            (None, _) => vec![laya, jev],
        };
        Routing { order, refused_by }
    }
}

impl Routing {
    /// The step after the backends in `tried` replied, in the order they were asked. A backend
    /// that answered, or failed in a way that isn't unavailability, ends the ask: a failed or
    /// unsure answer is never asked of the other backend. One that is unavailable (unreachable or
    /// busy), or can't answer now, passes the ask to the next.
    pub fn next_step(&self, tried: &[(Backend, Reply)]) -> Step {
        match tried.last() {
            Some((backend, Reply::Answered)) => return Step::Answered(*backend),
            Some((backend, Reply::Failed)) => return Step::Failed(*backend),
            _ => {}
        }
        let asked = |backend: Backend| tried.iter().any(|(b, _)| *b == backend);
        if let Some(call) = self.order.iter().find_map(|(backend, call)| call.filter(|_| !asked(*backend))) {
            return Step::Call(call);
        }
        let busy = |backend: Backend| tried.iter().any(|(b, reply)| *b == backend && *reply == Reply::Busy);
        if let Some(by) = self.refused_by {
            let laya = if busy(Backend::Laya) { Down::Busy } else { Down::Unreachable };
            return Step::Refused { by, laya };
        }
        if tried.iter().any(|(_, reply)| *reply == Reply::Busy) {
            Step::Busy
        } else {
            Step::Unavailable
        }
    }
}

/// The core's one rule book: the state after `event`, and the effects it asks for.
pub fn transition(core: Core, event: Event) -> (Core, Vec<Effect>) {
    let before = core.snapshot();
    let (mut next, mut effects) = step(core, event);
    // What Quay learned from asks of a local Laya ends with it.
    if !next.laya_up() {
        next.laya_busy = false;
        next.probing_now = false;
    }
    if next.snapshot() != before {
        effects.push(Effect::EmitSnapshot);
    }
    (next, effects)
}

/// `transition` without the snapshot rule: each event's own state change and effects.
fn step(core: Core, event: Event) -> (Core, Vec<Effect>) {
    match event {
        Event::SettingsSaved(config) => core.settings_saved(config),
        Event::RestartAsked => core.restart_asked(),
        Event::KeySaved if core.config.choice.allows_hosted() => {
            let mut next = core;
            let check = next.start_key_check();
            (next, vec![check])
        }
        Event::KeySaved => (core.with_key(JevKey::Saved), Vec::new()),
        Event::KeyRemoved => (core.with_key(JevKey::NotSet), Vec::new()),
        Event::CheckKeyAsked if core.config.choice.allows_hosted() && core.jev_key != JevKey::Checking => {
            let mut next = core;
            let check = next.start_key_check();
            (next, vec![check])
        }
        Event::CheckKeyAsked => (core, Vec::new()),
        Event::Asked { backend, reply } => core.asked(backend, reply),
        // The flag drops even for a probe of settings since replaced, so the next failure probes.
        Event::ProbedNow { epoch, health } => {
            let core = Core { probing_now: false, ..core };
            if epoch == core.epoch {
                core.probed(health, false)
            } else {
                (core, Vec::new())
            }
        }
        Event::SpawnFailed { run } => match core.local {
            Local::Starting { run: starting, .. } if starting == run => (Core { local: Local::NotFound, ..core }, Vec::new()),
            _ => (core, Vec::new()),
        },
        // A server Quay started exited on its own: it failed. What it left running is killed
        // too, and then it is restarted or Quay gives up (`after_failure`).
        Event::Exited { run } => match core.local {
            Local::Starting { run: live, .. } | Local::Supervised { run: live, .. } if live == run => core.stop(run, AfterStop::Failed),
            _ => (core, Vec::new()),
        },
        // A failure shows the server's last error lines; a stop Quay asked for doesn't.
        Event::Killed { run, last_errors } => match core.local {
            Local::Stopping { run: stopping, then: AfterStop::Failed } if stopping == run => {
                Core { last_errors, ..core }.after_failure()
            }
            Local::Stopping { run: stopping, then: AfterStop::FollowSettings } if stopping == run => core.follow_settings(),
            _ => (core, Vec::new()),
        },
        ref e if !core.is_current(e) => (core, Vec::new()),
        Event::KeyChecked { found, .. } if core.jev_key == JevKey::Checking => {
            let jev_key = match found {
                KeyCheck::NotSet => JevKey::NotSet,
                KeyCheck::Valid { checked_at } => JevKey::Valid { checked_at },
                KeyCheck::Rejected => JevKey::Rejected,
                KeyCheck::NotChecked => JevKey::NotChecked,
            };
            (Core { jev_key, ..core }, Vec::new())
        }
        Event::KeyChecked { .. } => (core, Vec::new()),
        Event::PortChecked { listening, .. } => match core.local {
            Local::CheckingPort | Local::PortTaken | Local::GaveUp if listening => {
                let effects = vec![Effect::CheckIdentity { epoch: core.epoch, port: core.config.port }];
                (core, effects)
            }
            Local::CheckingPort | Local::PortTaken => core.start_server(),
            // Having given up, Quay never spawns again by itself.
            Local::GaveUp => core.wait_and_recheck(Local::GaveUp),
            _ => (core, Vec::new()),
        },
        Event::IdentityChecked { is_laya, .. } => match core.local {
            // An adopted server is not the one that failed, so the error lines kept since Quay gave
            // up go.
            Local::CheckingPort | Local::PortTaken | Local::GaveUp if is_laya => {
                let effects = vec![core.next_probe()];
                (Core { local: Local::Adopted { misses: 0, needs_key: false }, last_errors: Vec::new(), ..core }, effects)
            }
            Local::CheckingPort | Local::PortTaken => core.wait_and_recheck(Local::PortTaken),
            Local::GaveUp => core.wait_and_recheck(Local::GaveUp),
            // Ready means the identity check passed once; then the `/health` probe takes over.
            Local::Starting { run, .. } if is_laya => {
                let stayed_healthy = Timer::StayedHealthy { run };
                let effects = vec![
                    core.next_probe(),
                    Effect::ScheduleTimer { epoch: core.epoch, after: HEALTHY_RESETS_AFTER, timer: stayed_healthy },
                ];
                (Core { local: Local::Supervised { run, misses: 0 }, ..core }, effects)
            }
            Local::Starting { run, elapsed_secs, .. } => {
                (Core { local: Local::Starting { run, elapsed_secs, checking: false }, ..core }, Vec::new())
            }
            _ => (core, Vec::new()),
        },
        Event::TimerFired { timer: Timer::Recheck, .. } => match core.local {
            Local::PortTaken | Local::GaveUp => {
                let effects = vec![Effect::CheckPort { epoch: core.epoch, port: core.config.port }];
                (core, effects)
            }
            _ => (core, Vec::new()),
        },
        Event::TimerFired { timer: Timer::Probe, .. } => match core.local {
            Local::Adopted { .. } | Local::Supervised { .. } => {
                let effects = vec![Effect::Probe { epoch: core.epoch, port: core.config.port, timeout: PROBE_TIMEOUT }];
                (core, effects)
            }
            _ => (core, Vec::new()),
        },
        // Once a second while starting: count the second, and check readiness unless a check is
        // still out. There is no deadline; a live process is never killed for slowness.
        Event::TimerFired { timer: Timer::StartTick, .. } => match core.local {
            Local::Starting { run, elapsed_secs, checking } => {
                let mut effects = vec![core.start_tick()];
                if !checking {
                    effects.push(Effect::CheckIdentity { epoch: core.epoch, port: core.config.port });
                }
                let local = Local::Starting { run, elapsed_secs: elapsed_secs.saturating_add(1), checking: true };
                (Core { local, ..core }, effects)
            }
            _ => (core, Vec::new()),
        },
        // The wait is over: the port check runs before every restart. The failure's error lines
        // go with the wait, since Quay is starting the server anew.
        Event::TimerFired { timer: Timer::Restart, .. } => match core.local {
            Local::Restarting { .. } => {
                let effects = vec![Effect::CheckPort { epoch: core.epoch, port: core.config.port }];
                (Core { local: Local::CheckingPort, last_errors: Vec::new(), ..core }, effects)
            }
            _ => (core, Vec::new()),
        },
        // Rare failures far apart never add up to giving up: a server still ready after
        // `HEALTHY_RESETS_AFTER` resets the count.
        Event::TimerFired { timer: Timer::StayedHealthy { run }, .. } => match core.local {
            Local::Supervised { run: live, .. } if live == run => (Core { restarts: 0, ..core }, Vec::new()),
            _ => (core, Vec::new()),
        },
        Event::Probed { health, .. } => core.probed(health, true),
    }
}

/// The wait before restart `attempt` (from 1).
fn restart_wait(attempt: u8) -> Duration {
    RESTART_WAITS[usize::from(attempt.clamp(1, RESTART_WAITS.len() as u8)) - 1]
}

/// The misses in a row after one more `/health` probe of a ready server: none after a healthy
/// answer, one more after a miss, or `None` once the miss makes `MISSES_ALLOWED` and the server
/// counts as not responding.
fn misses_after(misses: u8, health: Health) -> Option<u8> {
    if health == Health::Healthy {
        Some(0)
    } else if misses + 1 < MISSES_ALLOWED {
        Some(misses + 1)
    } else {
        None
    }
}

impl Core {
    /// Whether `event` answers an effect of the current settings, not of settings since replaced.
    fn is_current(&self, event: &Event) -> bool {
        match *event {
            Event::PortChecked { epoch, .. }
            | Event::IdentityChecked { epoch, .. }
            | Event::Probed { epoch, .. }
            | Event::ProbedNow { epoch, .. }
            | Event::TimerFired { epoch, .. } => epoch == self.epoch,
            Event::KeyChecked { epoch, .. } => epoch == self.key_epoch,
            Event::SettingsSaved(_)
            | Event::SpawnFailed { .. }
            | Event::Exited { .. }
            | Event::Killed { .. }
            | Event::RestartAsked
            | Event::KeySaved
            | Event::KeyRemoved
            | Event::CheckKeyAsked
            | Event::Asked { .. } => true,
        }
    }

    /// New settings. A save that changes nothing does nothing. A change to the System One
    /// choice alone leaves the local Laya alone, and starts or stops knowing the key when it
    /// crosses local only. An adopted server is never touched: a Command or Models change leaves
    /// it and the restart count alone and only shapes the server Quay starts if it goes away, and
    /// a port change only makes Quay look at the new port. Any other change to a Local Laya field
    /// resets the restart count and kills a server Quay started first, and the new settings are
    /// followed only once it is gone.
    fn settings_saved(self, config: Config) -> (Core, Vec<Effect>) {
        let before = self.config.clone();
        let mut next = Core { config, ..self };
        let mut key_effects = Vec::new();
        if next.config.choice.allows_hosted() != before.choice.allows_hosted() {
            if next.config.choice.allows_hosted() {
                key_effects.push(next.start_key_check());
            } else {
                next.forget_key(JevKey::NotRead);
            }
        }
        if !next.config.local_laya_differs(&before) {
            return (next, key_effects);
        }
        if matches!(next.local, Local::Adopted { .. }) && !next.config.where_to_look_differs(&before) {
            return (next, key_effects);
        }
        next.epoch += 1;
        next.restarts = 0;
        let (next, mut effects) = next.stop_then_follow_settings();
        effects.extend(key_effects);
        (next, effects)
    }

    /// Restart: a fresh start with the restart count reset. A server Quay started is killed
    /// first, an adopted one is only looked at again, and nothing happens while running is off.
    fn restart_asked(self) -> (Core, Vec<Effect>) {
        if !self.config.run_local_laya {
            return (self, Vec::new());
        }
        let next = Core { restarts: 0, epoch: self.epoch + 1, ..self };
        next.stop_then_follow_settings()
    }

    /// Follows the settings, killing a server Quay started first: they are followed only once
    /// it is gone.
    fn stop_then_follow_settings(self) -> (Core, Vec<Effect>) {
        match self.local {
            Local::Starting { run, .. } | Local::Supervised { run, .. } => self.stop(run, AfterStop::FollowSettings),
            Local::Stopping { run, .. } => (Core { local: Local::Stopping { run, then: AfterStop::FollowSettings }, ..self }, Vec::new()),
            _ => self.follow_settings(),
        }
    }

    /// Starts reading and checking the key, dropping any check still running.
    fn start_key_check(&mut self) -> Effect {
        self.key_epoch += 1;
        self.jev_key = JevKey::Checking;
        Effect::CheckKey { epoch: self.key_epoch }
    }

    /// Moves to `jev_key` without reading the key, dropping any check still running, and forgets
    /// what the last ask of Jev got.
    fn forget_key(&mut self, jev_key: JevKey) {
        self.key_epoch += 1;
        self.jev_key = jev_key;
        self.jev_reach = JevReach::Unknown;
    }

    /// Whether a local Laya, adopted or supervised, is ready to be asked.
    fn laya_up(&self) -> bool {
        matches!(self.local, Local::Adopted { .. } | Local::Supervised { .. })
    }

    /// An ask of `backend` got `reply`. Quay notes whether the local Laya is busy and what Jev
    /// did, for the status item, and a call to a ready local Laya that got no answers triggers
    /// one immediate `/health` probe, unless one is already out.
    fn asked(self, backend: Backend, reply: Reply) -> (Core, Vec<Effect>) {
        let mut next = self;
        let mut effects = Vec::new();
        match backend {
            Backend::Laya => {
                next.laya_busy = reply == Reply::Busy;
                if reply != Reply::Answered && next.laya_up() && !next.probing_now {
                    next.probing_now = true;
                    effects.push(Effect::ProbeNow { epoch: next.epoch, port: next.config.port, timeout: PROBE_TIMEOUT });
                }
            }
            Backend::Jev => {
                next.jev_reach = match reply {
                    Reply::Answered | Reply::Failed => JevReach::Answers,
                    Reply::Unreachable => JevReach::Unreachable,
                    Reply::Busy => JevReach::Busy,
                };
            }
        }
        (next, effects)
    }

    /// What a `/health` probe of the local Laya found. `reschedule` sets the next regular probe;
    /// the immediate probe after a failed call doesn't, so there is only ever one probe timer.
    fn probed(self, health: Health, reschedule: bool) -> (Core, Vec<Effect>) {
        let next_probe = |core: &Core| if reschedule { vec![core.next_probe()] } else { Vec::new() };
        match self.local {
            // An adopted server that answers `401` answered, so it is no miss, but it is
            // unavailable until it stops wanting a key.
            Local::Adopted { .. } if health == Health::NeedsKey => {
                let effects = next_probe(&self);
                (Core { local: Local::Adopted { misses: 0, needs_key: true }, ..self }, effects)
            }
            // A miss leaves `needs_key` as it was; a healthy answer clears it.
            Local::Adopted { misses, needs_key } => match misses_after(misses, health) {
                Some(misses) => {
                    let local = Local::Adopted { misses, needs_key: needs_key && health == Health::Missed };
                    let effects = next_probe(&self);
                    (Core { local, ..self }, effects)
                }
                // Not responding: Quay drops the server it adopted, never stopping it, and looks
                // at the port again.
                None => {
                    let effects = vec![Effect::CheckPort { epoch: self.epoch, port: self.config.port }];
                    (Core { local: Local::CheckingPort, ..self }, effects)
                }
            },
            Local::Supervised { run, misses } => match misses_after(misses, health) {
                Some(misses) => {
                    let effects = next_probe(&self);
                    (Core { local: Local::Supervised { run, misses }, ..self }, effects)
                }
                // Not responding: a server Quay started is killed, then restarted or given up on.
                // Quay starts it without `LAYA_API_KEY`, so a `401` from it counts as a miss.
                None => self.stop(run, AfterStop::Failed),
            },
            _ => (self, Vec::new()),
        }
    }

    /// This state with `jev_key`, reached without reading the key.
    fn with_key(mut self, jev_key: JevKey) -> Core {
        self.forget_key(jev_key);
        self
    }

    /// Off when running is off; otherwise look at the port. Error lines of an earlier failure go.
    fn follow_settings(self) -> (Core, Vec<Effect>) {
        if !self.config.run_local_laya {
            return (Core { local: Local::Off, last_errors: Vec::new(), ..self }, Vec::new());
        }
        let effects = vec![Effect::CheckPort { epoch: self.epoch, port: self.config.port }];
        (Core { local: Local::CheckingPort, last_errors: Vec::new(), ..self }, effects)
    }

    /// Hard-kills server `run` and its tree, then does `then` once it is gone.
    fn stop(self, run: u64, then: AfterStop) -> (Core, Vec<Effect>) {
        (Core { local: Local::Stopping { run, then }, ..self }, vec![Effect::Kill { run, wait: KILL_WAIT }])
    }

    /// A server Quay started failed and is gone: wait, then restart it, or give up once the
    /// restarts are spent.
    fn after_failure(self) -> (Core, Vec<Effect>) {
        if usize::from(self.restarts) >= RESTART_WAITS.len() {
            return self.wait_and_recheck(Local::GaveUp);
        }
        let attempt = self.restarts + 1;
        let effects = vec![Effect::ScheduleTimer { epoch: self.epoch, after: restart_wait(attempt), timer: Timer::Restart }];
        (Core { local: Local::Restarting { attempt }, restarts: attempt, ..self }, effects)
    }

    /// Starts a server of Quay's own on the free port.
    fn start_server(self) -> (Core, Vec<Effect>) {
        let run = self.next_run;
        let launch = self.launch();
        let effects = vec![Effect::Spawn { run, launch }, self.start_tick()];
        (Core { local: Local::Starting { run, elapsed_secs: 0, checking: false }, next_run: run + 1, ..self }, effects)
    }

    /// How the server is started: the command (`laya-serve` from PATH when empty), bound to
    /// loopback on the port, with the Models when given, and without `LAYA_API_KEY`, so a
    /// machine-wide key can't make Quay's own server refuse Quay.
    fn launch(&self) -> Launch {
        let mut argv = super::settings::command_argv(&self.config.command).into_iter();
        let program = argv.next().unwrap_or_else(|| super::settings::DEFAULT_LAYA_PROGRAM.to_string());
        let mut set_env = vec![("LAYA_HOST".to_string(), "127.0.0.1".to_string()), ("LAYA_PORT".to_string(), self.config.port.to_string())];
        if !self.config.models.is_empty() {
            set_env.push(("LAYA_MODELS".to_string(), self.config.models.clone()));
        }
        Launch { program, args: argv.collect(), port: self.config.port, set_env, remove_env: vec!["LAYA_API_KEY".to_string()] }
    }

    /// The timer for the next second of a start.
    fn start_tick(&self) -> Effect {
        Effect::ScheduleTimer { epoch: self.epoch, after: START_PROBE_EVERY, timer: Timer::StartTick }
    }

    /// The timer for the next `/health` probe of a ready server.
    fn next_probe(&self) -> Effect {
        Effect::ScheduleTimer { epoch: self.epoch, after: PROBE_EVERY, timer: Timer::Probe }
    }

    /// Moves to `local`, a state with nothing usable on the port, and looks again later.
    fn wait_and_recheck(self, local: Local) -> (Core, Vec<Effect>) {
        let epoch = self.epoch;
        (Core { local, ..self }, vec![Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }])
    }
}

#[cfg(test)]
#[path = "core_tests.rs"]
mod tests;
