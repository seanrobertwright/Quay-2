//! The System One connection's core: a pure transition from (state, event) to (new state,
//! effects). It decides everything; the driver only runs the effects it asks for (a port
//! check, an HTTP call, a timer, a spawn or a kill) and feeds their results back in as events.
//! Nothing here touches a socket, a process or a clock, so every rule is tested by feeding
//! events in.
//!
//! Quay adopts a `laya-serve` someone else started and watches it, never stopping it. When the
//! port is free it starts its own, **supervised** one: it waits as long as the server takes to
//! pass the identity check, watches it, and stops it with a hard kill of its whole tree when the
//! run checkbox goes off or a server setting changes. Restarting a supervised server that failed
//! is not done here: a failure shows as stopped.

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
}

impl Default for Config {
    /// Off, on laya-serve's default port, with `laya-serve` from PATH and its default models.
    fn default() -> Self {
        Config { run_local_laya: false, port: super::settings::DEFAULT_LAYA_PORT, command: String::new(), models: String::new() }
    }
}

/// What a supervised server's stop leads to once the server is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterStop {
    /// Do what the settings now say: look at the port again when running is on, else off.
    FollowSettings,
    /// The server failed; show it stopped.
    Stopped,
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
    /// restarts or stops it. `misses` counts the `/health` probes missed in a row.
    Adopted { misses: u8 },
    /// Quay spawned a server that hasn't passed the identity check yet. `elapsed_secs` counts
    /// the once-a-second readiness checks; `checking` says one is in flight.
    Starting { run: u64, elapsed_secs: u32, checking: bool },
    /// A server Quay started passed the identity check and is probed like an adopted one.
    Supervised { run: u64, misses: u8 },
    /// Quay killed a server it started and waits, up to `KILL_WAIT`, for it to be gone.
    Stopping { run: u64, then: AfterStop },
    /// A server Quay started exited or stopped responding.
    Stopped,
    /// The command couldn't be spawned. Quay never retries it until the settings change.
    NotFound,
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
    /// A `/health` probe answered in time with success, or didn't.
    Probed { epoch: u64, healthy: bool },
    /// A timer the core set went off.
    TimerFired { epoch: u64, timer: Timer },
    /// The command for `run` couldn't be spawned.
    SpawnFailed { run: u64 },
    /// The server of `run` exited on its own.
    Exited { run: u64 },
    /// The kill of `run` finished: its tree is gone, or `KILL_WAIT` passed.
    Killed { run: u64 },
}

/// How the driver starts a server: the program, its arguments, and the changes to the
/// environment Quay passes on. Every variable not named here passes through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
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
    /// Feed `TimerFired { timer }` back in after `after`.
    ScheduleTimer { epoch: u64, after: Duration, timer: Timer },
    /// Start `launch` with no console window, tied to Quay, as server `run`. A failure to start
    /// comes back as `SpawnFailed`, and the server exiting later as `Exited`.
    Spawn { run: u64, launch: Launch },
    /// Kill server `run` and its whole tree, then feed `Killed` back in once it is gone or after
    /// `wait`, whichever is first.
    Kill { run: u64, wait: Duration },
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
}

/// The local Laya's state as the webview sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum LocalSnapshot {
    Off,
    CheckingPort,
    PortTaken,
    Adopted,
    /// Starting for `elapsed_secs`; `still_starting` from 60 s on, for the hint.
    Starting { elapsed_secs: u32, still_starting: bool },
    /// Ready, started by Quay.
    Supervised,
    Stopping,
    Stopped,
    NotFound,
}

/// What the webview is told: the settings in force and the local Laya's state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub run_local_laya: bool,
    pub port: u16,
    pub command: String,
    pub models: String,
    pub local: LocalSnapshot,
}

impl Core {
    /// The state before any settings are read: off, on the default port.
    pub fn new() -> Core {
        Core { config: Config::default(), local: Local::Off, epoch: 0, next_run: 1 }
    }

    pub fn local(&self) -> Local {
        self.local
    }

    pub fn snapshot(&self) -> Snapshot {
        let local = match self.local {
            Local::Off => LocalSnapshot::Off,
            Local::CheckingPort => LocalSnapshot::CheckingPort,
            Local::PortTaken => LocalSnapshot::PortTaken,
            Local::Adopted { .. } => LocalSnapshot::Adopted,
            Local::Starting { elapsed_secs, .. } => {
                LocalSnapshot::Starting { elapsed_secs, still_starting: elapsed_secs >= STILL_STARTING_AFTER_SECS }
            }
            Local::Supervised { .. } => LocalSnapshot::Supervised,
            Local::Stopping { .. } => LocalSnapshot::Stopping,
            Local::Stopped => LocalSnapshot::Stopped,
            Local::NotFound => LocalSnapshot::NotFound,
        };
        Snapshot {
            run_local_laya: self.config.run_local_laya,
            port: self.config.port,
            command: self.config.command.clone(),
            models: self.config.models.clone(),
            local,
        }
    }
}

impl Default for Core {
    fn default() -> Self {
        Core::new()
    }
}

/// The core's one rule book: the state after `event`, and the effects it asks for.
pub fn transition(core: Core, event: Event) -> (Core, Vec<Effect>) {
    let before = core.snapshot();
    let (next, mut effects) = step(core, event);
    if next.snapshot() != before {
        effects.push(Effect::EmitSnapshot);
    }
    (next, effects)
}

/// `transition` without the snapshot rule: each event's own state change and effects.
fn step(core: Core, event: Event) -> (Core, Vec<Effect>) {
    match event {
        Event::SettingsSaved(config) => core.settings_saved(config),
        Event::SpawnFailed { run } => match core.local {
            Local::Starting { run: starting, .. } if starting == run => (Core { local: Local::NotFound, ..core }, Vec::new()),
            _ => (core, Vec::new()),
        },
        // A server Quay started exited on its own: what it left running is killed too, and it
        // shows as stopped. Restarting it is not done here.
        Event::Exited { run } => match core.local {
            Local::Starting { run: live, .. } | Local::Supervised { run: live, .. } if live == run => core.stop(run, AfterStop::Stopped),
            _ => (core, Vec::new()),
        },
        Event::Killed { run } => match core.local {
            Local::Stopping { run: stopping, then: AfterStop::Stopped } if stopping == run => {
                (Core { local: Local::Stopped, ..core }, Vec::new())
            }
            Local::Stopping { run: stopping, then: AfterStop::FollowSettings } if stopping == run => core.follow_settings(),
            _ => (core, Vec::new()),
        },
        ref e if !core.is_current(e) => (core, Vec::new()),
        Event::PortChecked { listening, .. } => match core.local {
            Local::CheckingPort | Local::PortTaken if listening => {
                let effects = vec![Effect::CheckIdentity { epoch: core.epoch, port: core.config.port }];
                (core, effects)
            }
            Local::CheckingPort | Local::PortTaken => core.start_server(),
            _ => (core, Vec::new()),
        },
        Event::IdentityChecked { is_laya, .. } => match core.local {
            Local::CheckingPort | Local::PortTaken if is_laya => {
                let effects = vec![core.next_probe()];
                (Core { local: Local::Adopted { misses: 0 }, ..core }, effects)
            }
            Local::CheckingPort | Local::PortTaken => core.wait_and_recheck(Local::PortTaken),
            // Ready means the identity check passed once; then the `/health` probe takes over.
            Local::Starting { run, .. } if is_laya => {
                let effects = vec![core.next_probe()];
                (Core { local: Local::Supervised { run, misses: 0 }, ..core }, effects)
            }
            Local::Starting { run, elapsed_secs, .. } => {
                (Core { local: Local::Starting { run, elapsed_secs, checking: false }, ..core }, Vec::new())
            }
            _ => (core, Vec::new()),
        },
        Event::TimerFired { timer: Timer::Recheck, .. } => match core.local {
            Local::PortTaken => {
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
        Event::Probed { healthy, .. } => match core.local {
            Local::Adopted { misses } => match misses_after(misses, healthy) {
                Some(misses) => {
                    let effects = vec![core.next_probe()];
                    (Core { local: Local::Adopted { misses }, ..core }, effects)
                }
                // Not responding: Quay drops the server it adopted, never stopping it, and looks
                // at the port again.
                None => {
                    let effects = vec![Effect::CheckPort { epoch: core.epoch, port: core.config.port }];
                    (Core { local: Local::CheckingPort, ..core }, effects)
                }
            },
            Local::Supervised { run, misses } => match misses_after(misses, healthy) {
                Some(misses) => {
                    let effects = vec![core.next_probe()];
                    (Core { local: Local::Supervised { run, misses }, ..core }, effects)
                }
                // Not responding: a server Quay started is killed, and shows as stopped.
                None => core.stop(run, AfterStop::Stopped),
            },
            _ => (core, Vec::new()),
        },
    }
}

/// The misses in a row after one more `/health` probe of a ready server: none after a healthy
/// answer, one more after a miss, or `None` once the miss makes `MISSES_ALLOWED` and the server
/// counts as not responding.
fn misses_after(misses: u8, healthy: bool) -> Option<u8> {
    if healthy {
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
            | Event::TimerFired { epoch, .. } => epoch == self.epoch,
            Event::SettingsSaved(_) | Event::SpawnFailed { .. } | Event::Exited { .. } | Event::Killed { .. } => true,
        }
    }

    /// New settings. A save that changes nothing does nothing. Otherwise a server Quay started
    /// is killed first, and the new settings are followed only once it is gone.
    fn settings_saved(self, config: Config) -> (Core, Vec<Effect>) {
        if config == self.config {
            return (self, Vec::new());
        }
        let next = Core { config, epoch: self.epoch + 1, ..self };
        match next.local {
            Local::Starting { run, .. } | Local::Supervised { run, .. } => next.stop(run, AfterStop::FollowSettings),
            Local::Stopping { run, .. } => (Core { local: Local::Stopping { run, then: AfterStop::FollowSettings }, ..next }, Vec::new()),
            _ => next.follow_settings(),
        }
    }

    /// Off when running is off; otherwise look at the port.
    fn follow_settings(self) -> (Core, Vec<Effect>) {
        if !self.config.run_local_laya {
            return (Core { local: Local::Off, ..self }, Vec::new());
        }
        let effects = vec![Effect::CheckPort { epoch: self.epoch, port: self.config.port }];
        (Core { local: Local::CheckingPort, ..self }, effects)
    }

    /// Hard-kills server `run` and its tree, then does `then` once it is gone.
    fn stop(self, run: u64, then: AfterStop) -> (Core, Vec<Effect>) {
        (Core { local: Local::Stopping { run, then }, ..self }, vec![Effect::Kill { run, wait: KILL_WAIT }])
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
        Launch { program, args: argv.collect(), set_env, remove_env: vec!["LAYA_API_KEY".to_string()] }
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
