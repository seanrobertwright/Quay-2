//! The System One connection's core: a pure transition from (state, event) to (new state,
//! effects). It decides everything; the driver only runs the effects it asks for (a port
//! check, an HTTP call, a timer) and feeds their results back in as events. Nothing here
//! touches a socket, a process or a clock, so every rule is tested by feeding events in.
//!
//! It adopts a `laya-serve` someone else started and watches it; Quay never stops or restarts
//! a server it adopted, so no effect here kills anything. It also holds the System One choice
//! and what Quay knows of the Jev key: while the choice is local only, no effect reads or checks
//! the key.

use std::time::Duration;

use serde::Serialize;

/// How long Quay waits between `/health` probes of a ready server.
pub const PROBE_EVERY: Duration = Duration::from_secs(30);
/// How long one `/health` probe may take before it counts as a miss.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// How many missed probes in a row mean a server is not responding.
pub const MISSES_ALLOWED: u8 = 3;
/// How long Quay waits before it looks at the port again while nothing usable is on it.
pub const RECHECK_EVERY: Duration = Duration::from_secs(30);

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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Config {
    /// "Run laya-serve when Quay starts".
    pub run_local_laya: bool,
    /// The loopback port the local Laya answers on.
    pub port: u16,
    /// Which backend answers.
    pub choice: Choice,
}

/// What the local Laya is doing, as far as Quay knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Local {
    /// Running the local Laya is turned off.
    Off,
    /// Quay is looking at the port to see who holds it.
    CheckingPort,
    /// Nothing listens on the port.
    NotRunning,
    /// A program that isn't `laya-serve` holds the port.
    PortTaken,
    /// A `laya-serve` someone else started answers on the port; Quay uses it but never
    /// restarts or stops it. `misses` counts the `/health` probes missed in a row.
    Adopted { misses: u8 },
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

/// The timers the core asks the driver to set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timer {
    /// Time to probe a ready server's `/health`.
    Probe,
    /// Time to look at the port again.
    Recheck,
}

/// Something that happened, fed into the core. Every result carries the `epoch` of the
/// effect that asked for it, so a result that arrives after the settings moved on is ignored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// Settings were loaded at start or saved.
    SettingsSaved(Config),
    /// The port check found a listener on the port, or none.
    PortChecked { epoch: u64, listening: bool },
    /// The identity check found `laya-serve` on the port, or another program.
    IdentityChecked { epoch: u64, is_laya: bool },
    /// A `/health` probe answered in time with success, or didn't.
    Probed { epoch: u64, healthy: bool },
    /// A timer the core set went off.
    TimerFired { epoch: u64, timer: Timer },
    /// A well-formed Jev key was stored.
    KeySaved,
    /// The stored Jev key was deleted.
    KeyRemoved,
    /// The operator asked for the key to be checked again ("Check now").
    CheckKeyAsked,
    /// Reading and checking the key found `found`.
    KeyChecked { epoch: u64, found: KeyCheck },
}

/// Work the core asks the driver to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// See whether anything listens on loopback `port`.
    CheckPort { epoch: u64, port: u16 },
    /// Ask the listener on `port` whether it is `laya-serve` (`GET /openapi.json`).
    CheckIdentity { epoch: u64, port: u16 },
    /// `GET /health` on `port`, giving up after `timeout`.
    Probe { epoch: u64, port: u16, timeout: Duration },
    /// Feed `TimerFired { timer }` back in after `after`.
    ScheduleTimer { epoch: u64, after: Duration, timer: Timer },
    /// Read the stored Jev key and, if there is one, check it with `GET /v1/models`.
    CheckKey { epoch: u64 },
    /// Tell the webview the snapshot changed.
    EmitSnapshot,
}

/// The connection's whole state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Core {
    config: Config,
    local: Local,
    /// Bumped whenever the settings change, so results and timers from before are ignored.
    epoch: u64,
    jev_key: JevKey,
    /// Bumped whenever the key or the choice changes, so a check of what was there before is ignored.
    key_epoch: u64,
}

/// The local Laya's state as the webview sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LocalSnapshot {
    Off,
    CheckingPort,
    NotRunning,
    PortTaken,
    Adopted,
}

/// What the webview is told: the settings in force and the local Laya's state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub run_local_laya: bool,
    pub port: u16,
    pub choice: Choice,
    pub local: LocalSnapshot,
    pub jev_key: JevKey,
}

impl Core {
    /// The state before any settings are read: off, on the default port.
    pub fn new() -> Core {
        Core {
            config: Config { run_local_laya: false, port: super::settings::DEFAULT_LAYA_PORT, choice: Choice::LocalOnly },
            local: Local::Off,
            epoch: 0,
            jev_key: JevKey::NotRead,
            key_epoch: 0,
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
            Local::NotRunning => LocalSnapshot::NotRunning,
            Local::PortTaken => LocalSnapshot::PortTaken,
            Local::Adopted { .. } => LocalSnapshot::Adopted,
        };
        Snapshot {
            run_local_laya: self.config.run_local_laya,
            port: self.config.port,
            choice: self.config.choice,
            local,
            jev_key: self.jev_key,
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
        Event::SettingsSaved(config) => {
            let before = core.config;
            let mut next = Core { config, ..core };
            let mut effects = Vec::new();
            // Only a change to the Local Laya's own fields touches the local Laya.
            if (config.run_local_laya, config.port) != (before.run_local_laya, before.port) {
                next.epoch += 1;
                if config.run_local_laya {
                    next.local = Local::CheckingPort;
                    effects.push(Effect::CheckPort { epoch: next.epoch, port: config.port });
                } else {
                    next.local = Local::Off;
                }
            }
            if config.choice.allows_hosted() != before.choice.allows_hosted() {
                if config.choice.allows_hosted() {
                    effects.push(next.start_key_check());
                } else {
                    next.forget_key(JevKey::NotRead);
                }
            }
            (next, effects)
        }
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
        _ if !core.is_current(event) => (core, Vec::new()),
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
            Local::CheckingPort | Local::NotRunning | Local::PortTaken if listening => {
                (core, vec![Effect::CheckIdentity { epoch: core.epoch, port: core.config.port }])
            }
            Local::CheckingPort | Local::NotRunning | Local::PortTaken => core.wait_and_recheck(Local::NotRunning),
            Local::Off | Local::Adopted { .. } => (core, Vec::new()),
        },
        Event::IdentityChecked { is_laya, .. } => match core.local {
            Local::CheckingPort | Local::NotRunning | Local::PortTaken if is_laya => {
                (Core { local: Local::Adopted { misses: 0 }, ..core }, vec![core.next_probe()])
            }
            Local::CheckingPort | Local::NotRunning | Local::PortTaken => core.wait_and_recheck(Local::PortTaken),
            Local::Off | Local::Adopted { .. } => (core, Vec::new()),
        },
        Event::TimerFired { timer: Timer::Recheck, .. } => match core.local {
            Local::NotRunning | Local::PortTaken => {
                (core, vec![Effect::CheckPort { epoch: core.epoch, port: core.config.port }])
            }
            Local::Off | Local::CheckingPort | Local::Adopted { .. } => (core, Vec::new()),
        },
        Event::TimerFired { timer: Timer::Probe, .. } => match core.local {
            Local::Adopted { .. } => (
                core,
                vec![Effect::Probe { epoch: core.epoch, port: core.config.port, timeout: PROBE_TIMEOUT }],
            ),
            Local::Off | Local::CheckingPort | Local::NotRunning | Local::PortTaken => (core, Vec::new()),
        },
        Event::Probed { healthy, .. } => match core.local {
            Local::Adopted { .. } if healthy => (Core { local: Local::Adopted { misses: 0 }, ..core }, vec![core.next_probe()]),
            Local::Adopted { misses } if misses + 1 < MISSES_ALLOWED => {
                (Core { local: Local::Adopted { misses: misses + 1 }, ..core }, vec![core.next_probe()])
            }
            // Not responding: Quay drops the server it adopted, never stopping it, and looks
            // at the port again.
            Local::Adopted { .. } => (
                Core { local: Local::CheckingPort, ..core },
                vec![Effect::CheckPort { epoch: core.epoch, port: core.config.port }],
            ),
            Local::Off | Local::CheckingPort | Local::NotRunning | Local::PortTaken => (core, Vec::new()),
        },
    }
}

impl Core {
    /// Whether `event` answers an effect of the current settings, not of settings since replaced.
    fn is_current(&self, event: Event) -> bool {
        match event {
            Event::SettingsSaved(_) => true,
            Event::PortChecked { epoch, .. }
            | Event::IdentityChecked { epoch, .. }
            | Event::Probed { epoch, .. }
            | Event::TimerFired { epoch, .. } => epoch == self.epoch,
            Event::KeySaved | Event::KeyRemoved | Event::CheckKeyAsked => true,
            Event::KeyChecked { epoch, .. } => epoch == self.key_epoch,
        }
    }

    /// Starts reading and checking the key, dropping any check still running.
    fn start_key_check(&mut self) -> Effect {
        self.key_epoch += 1;
        self.jev_key = JevKey::Checking;
        Effect::CheckKey { epoch: self.key_epoch }
    }

    /// Moves to `jev_key` without reading the key, dropping any check still running.
    fn forget_key(&mut self, jev_key: JevKey) {
        self.key_epoch += 1;
        self.jev_key = jev_key;
    }

    /// This state with `jev_key`, reached without reading the key.
    fn with_key(mut self, jev_key: JevKey) -> Core {
        self.forget_key(jev_key);
        self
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
mod tests {
    use super::*;

    const PORT: u16 = 8765;

    fn on(port: u16) -> Event {
        Event::SettingsSaved(Config { run_local_laya: true, port, choice: Choice::LocalOnly })
    }

    /// Feeds `events` in order from a fresh core, returning the last state and the effects of
    /// the last event.
    fn run(events: &[Event]) -> (Core, Vec<Effect>) {
        let mut core = Core::new();
        let mut effects = Vec::new();
        for event in events {
            (core, effects) = transition(core, *event);
        }
        (core, effects)
    }

    /// The epoch the core's latest effects carry, read from a port check it asked for.
    fn epoch_of(effects: &[Effect]) -> u64 {
        effects
            .iter()
            .find_map(|e| match e {
                Effect::CheckPort { epoch, .. } => Some(*epoch),
                _ => None,
            })
            .expect("a port check")
    }

    #[test]
    fn turning_it_on_checks_the_port() {
        let (core, effects) = run(&[on(PORT)]);
        assert_eq!(core.local(), Local::CheckingPort);
        assert!(effects.contains(&Effect::CheckPort { epoch: epoch_of(&effects), port: PORT }));
        assert!(effects.contains(&Effect::EmitSnapshot));
    }

    #[test]
    fn a_free_port_shows_the_server_not_running_and_looks_again_later() {
        let (_, first) = run(&[on(PORT)]);
        let epoch = epoch_of(&first);
        let (core, effects) = run(&[on(PORT), Event::PortChecked { epoch, listening: false }]);
        assert_eq!(core.local(), Local::NotRunning);
        assert_eq!(core.snapshot().local, LocalSnapshot::NotRunning);
        assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }));
        assert!(effects.contains(&Effect::EmitSnapshot));
    }

    /// The events that take a fresh core to a listener on `PORT` whose identity check says
    /// `is_laya`, and the epoch they ran under.
    fn found_listener(is_laya: bool) -> (Vec<Event>, u64) {
        let epoch = epoch_of(&run(&[on(PORT)]).1);
        (vec![on(PORT), Event::PortChecked { epoch, listening: true }, Event::IdentityChecked { epoch, is_laya }], epoch)
    }

    #[test]
    fn a_listener_on_the_port_gets_the_identity_check() {
        let epoch = epoch_of(&run(&[on(PORT)]).1);
        let (core, effects) = run(&[on(PORT), Event::PortChecked { epoch, listening: true }]);
        assert_eq!(core.local(), Local::CheckingPort);
        assert_eq!(effects, vec![Effect::CheckIdentity { epoch, port: PORT }]);
    }

    #[test]
    fn a_laya_serve_on_the_port_is_adopted_and_probed_every_30_s_with_a_5_s_timeout() {
        let (events, epoch) = found_listener(true);
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Adopted { misses: 0 });
        assert_eq!(core.snapshot().local, LocalSnapshot::Adopted);
        assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(30), timer: Timer::Probe }));
        assert!(effects.contains(&Effect::EmitSnapshot));

        let mut events = events;
        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        let (_, effects) = run(&events);
        assert_eq!(effects, vec![Effect::Probe { epoch, port: PORT, timeout: Duration::from_secs(5) }]);

        events.push(Event::Probed { epoch, healthy: true });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Adopted { misses: 0 });
        assert_eq!(effects, vec![Effect::ScheduleTimer { epoch, after: Duration::from_secs(30), timer: Timer::Probe }]);
    }

    #[test]
    fn another_program_on_the_port_shows_port_taken_and_is_looked_at_again_later() {
        let (events, epoch) = found_listener(false);
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::PortTaken);
        assert_eq!(core.snapshot().local, LocalSnapshot::PortTaken);
        assert_eq!(core.snapshot().port, PORT);
        assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }));
        assert!(effects.contains(&Effect::EmitSnapshot));
    }

    #[test]
    fn the_recheck_looks_at_the_port_again_and_adopts_a_laya_serve_that_appeared() {
        let (mut events, epoch) = found_listener(false);
        events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::PortTaken, "the status holds while Quay looks again");
        assert_eq!(effects, vec![Effect::CheckPort { epoch, port: PORT }]);

        events.push(Event::PortChecked { epoch, listening: true });
        events.push(Event::IdentityChecked { epoch, is_laya: true });
        assert_eq!(run(&events).0.local(), Local::Adopted { misses: 0 });
    }

    #[test]
    fn no_effect_ever_stops_or_restarts_a_server() {
        // The effect set has no kill or spawn: an adopted server is only ever probed. Three
        // missed probes in a row drop it, and Quay looks at the port again.
        let (mut events, epoch) = found_listener(true);
        for _ in 0..2 {
            events.push(Event::TimerFired { epoch, timer: Timer::Probe });
            events.push(Event::Probed { epoch, healthy: false });
        }
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Adopted { misses: 2 });
        assert_eq!(effects, vec![Effect::ScheduleTimer { epoch, after: PROBE_EVERY, timer: Timer::Probe }]);

        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        events.push(Event::Probed { epoch, healthy: false });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::CheckingPort);
        assert!(effects.contains(&Effect::CheckPort { epoch, port: PORT }));
    }

    #[test]
    fn a_healthy_probe_clears_the_misses() {
        let (mut events, epoch) = found_listener(true);
        events.push(Event::Probed { epoch, healthy: false });
        events.push(Event::Probed { epoch, healthy: false });
        events.push(Event::Probed { epoch, healthy: true });
        events.push(Event::Probed { epoch, healthy: false });
        assert_eq!(run(&events).0.local(), Local::Adopted { misses: 1 });
    }

    #[test]
    fn turning_it_off_stops_looking_and_ignores_what_was_still_coming() {
        let (mut events, epoch) = found_listener(true);
        events.push(Event::SettingsSaved(Config { run_local_laya: false, port: PORT, choice: Choice::LocalOnly }));
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Off);
        assert_eq!(effects, vec![Effect::EmitSnapshot]);

        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        events.push(Event::Probed { epoch, healthy: true });
        events.push(Event::PortChecked { epoch, listening: true });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Off);
        assert!(effects.is_empty());
    }

    #[test]
    fn a_new_port_looks_at_that_port_and_ignores_results_for_the_old_one() {
        let (mut events, old) = found_listener(true);
        events.push(on(9001));
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::CheckingPort);
        let new = epoch_of(&effects);
        assert_ne!(new, old);
        assert!(effects.contains(&Effect::CheckPort { epoch: new, port: 9001 }));

        events.push(Event::IdentityChecked { epoch: old, is_laya: true });
        assert_eq!(run(&events).0.local(), Local::CheckingPort);
    }

    #[test]
    fn a_save_that_changes_nothing_leaves_it_alone() {
        let (mut events, _) = found_listener(true);
        events.push(on(PORT));
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Adopted { misses: 0 });
        assert!(effects.is_empty());
    }

    #[test]
    fn settings_read_as_off_at_start_do_nothing() {
        let (core, effects) = run(&[Event::SettingsSaved(Config { run_local_laya: false, port: 8000, choice: Choice::LocalOnly })]);
        assert_eq!(core.local(), Local::Off);
        assert!(effects.is_empty());
    }

    // The System One choice and the Jev key.

    fn settings(choice: Choice) -> Event {
        Event::SettingsSaved(Config { run_local_laya: false, port: PORT, choice })
    }

    /// The epoch of the key check the core asked for.
    fn key_check_of(effects: &[Effect]) -> Option<u64> {
        effects.iter().find_map(|e| match e {
            Effect::CheckKey { epoch } => Some(*epoch),
            _ => None,
        })
    }

    /// Every effect asked for while `events` are fed in from a fresh core.
    fn all_effects(events: &[Event]) -> Vec<Effect> {
        let mut core = Core::new();
        let mut all = Vec::new();
        for event in events {
            let effects;
            (core, effects) = transition(core, *event);
            all.extend(effects);
        }
        all
    }

    #[test]
    fn a_choice_that_allows_hosted_reads_and_checks_the_key_once() {
        for choice in [Choice::LocalFirst, Choice::HostedFirst] {
            let (core, effects) = run(&[settings(choice)]);
            assert_eq!(core.jev_key(), JevKey::Checking, "{choice:?}");
            assert!(key_check_of(&effects).is_some(), "{choice:?}");
            assert_eq!(core.snapshot().choice, choice);
            assert!(effects.contains(&Effect::EmitSnapshot));
            assert_eq!(effects.iter().filter(|e| matches!(e, Effect::CheckKey { .. })).count(), 1);
        }
    }

    #[test]
    fn each_check_result_becomes_its_key_state() {
        let cases = [
            (KeyCheck::Valid { checked_at: 1_766_000_000_000 }, JevKey::Valid { checked_at: 1_766_000_000_000 }),
            (KeyCheck::Rejected, JevKey::Rejected),
            (KeyCheck::NotChecked, JevKey::NotChecked),
            (KeyCheck::NotSet, JevKey::NotSet),
        ];
        for (found, want) in cases {
            let epoch = key_check_of(&run(&[settings(Choice::HostedFirst)]).1).unwrap();
            let (core, effects) = run(&[settings(Choice::HostedFirst), Event::KeyChecked { epoch, found }]);
            assert_eq!(core.jev_key(), want, "{found:?}");
            assert_eq!(core.snapshot().jev_key, want);
            assert_eq!(effects, vec![Effect::EmitSnapshot], "{found:?}");
        }
    }

    #[test]
    fn local_only_never_reads_or_checks_the_key() {
        let events = [
            settings(Choice::LocalOnly),
            on(PORT),
            Event::KeySaved,
            Event::CheckKeyAsked,
            Event::KeyRemoved,
            Event::KeySaved,
            Event::CheckKeyAsked,
        ];
        let effects = all_effects(&events);
        assert!(key_check_of(&effects).is_none(), "{effects:?}");
        assert_eq!(run(&events).0.jev_key(), JevKey::Saved);
        assert_eq!(run(&events[..5]).0.jev_key(), JevKey::NotSet);
        assert_eq!(run(&events[..1]).0.jev_key(), JevKey::NotRead);
    }

    #[test]
    fn a_saved_key_is_checked_once_while_the_choice_allows_hosted() {
        let start = settings(Choice::LocalFirst);
        let first = key_check_of(&run(&[start]).1).unwrap();
        let checked = [start, Event::KeyChecked { epoch: first, found: KeyCheck::NotSet }];
        let mut events = checked.to_vec();
        events.push(Event::KeySaved);
        let (core, effects) = run(&events);
        assert_eq!(core.jev_key(), JevKey::Checking);
        let second = key_check_of(&effects).expect("a check of the saved key");
        assert_eq!(effects.iter().filter(|e| matches!(e, Effect::CheckKey { .. })).count(), 1);

        events.push(Event::KeyChecked { epoch: second, found: KeyCheck::Rejected });
        assert_eq!(run(&events).0.jev_key(), JevKey::Rejected, "a rejected key is kept and shown rejected");
    }

    #[test]
    fn not_checked_is_retried_at_the_next_check() {
        let start = settings(Choice::HostedFirst);
        let epoch = key_check_of(&run(&[start]).1).unwrap();
        let mut events = vec![start, Event::KeyChecked { epoch, found: KeyCheck::NotChecked }];
        events.push(Event::CheckKeyAsked);
        let (core, effects) = run(&events);
        assert_eq!(core.jev_key(), JevKey::Checking);
        let again = key_check_of(&effects).expect("Check now checks again");
        events.push(Event::KeyChecked { epoch: again, found: KeyCheck::Valid { checked_at: 5 } });
        assert_eq!(run(&events).0.jev_key(), JevKey::Valid { checked_at: 5 });
    }

    #[test]
    fn check_now_while_a_check_runs_asks_for_no_second_one() {
        let (_, effects) = run(&[settings(Choice::HostedFirst), Event::CheckKeyAsked]);
        assert!(key_check_of(&effects).is_none());
    }

    #[test]
    fn removing_the_key_shows_no_key_without_reading_it() {
        let start = settings(Choice::HostedFirst);
        let epoch = key_check_of(&run(&[start]).1).unwrap();
        let events = [start, Event::KeyChecked { epoch, found: KeyCheck::Valid { checked_at: 5 } }, Event::KeyRemoved];
        let (core, effects) = run(&events);
        assert_eq!(core.jev_key(), JevKey::NotSet);
        assert_eq!(effects, vec![Effect::EmitSnapshot]);
    }

    #[test]
    fn a_check_that_lands_after_the_key_or_the_choice_changed_is_ignored() {
        let start = settings(Choice::HostedFirst);
        let old = key_check_of(&run(&[start]).1).unwrap();
        let (core, _) = run(&[start, Event::KeySaved, Event::KeyChecked { epoch: old, found: KeyCheck::Rejected }]);
        assert_eq!(core.jev_key(), JevKey::Checking, "the result for the old key is dropped");

        let (core, effects) =
            run(&[start, settings(Choice::LocalOnly), Event::KeyChecked { epoch: old, found: KeyCheck::Valid { checked_at: 5 } }]);
        assert_eq!(core.jev_key(), JevKey::NotRead);
        assert!(effects.is_empty());
    }

    #[test]
    fn switching_to_local_only_stops_knowing_the_key() {
        let start = settings(Choice::HostedFirst);
        let epoch = key_check_of(&run(&[start]).1).unwrap();
        let (core, effects) =
            run(&[start, Event::KeyChecked { epoch, found: KeyCheck::Valid { checked_at: 5 } }, settings(Choice::LocalOnly)]);
        assert_eq!(core.jev_key(), JevKey::NotRead);
        assert_eq!(core.snapshot().choice, Choice::LocalOnly);
        assert_eq!(effects, vec![Effect::EmitSnapshot]);
    }

    #[test]
    fn moving_between_the_two_hosted_positions_keeps_the_key_state() {
        let start = settings(Choice::HostedFirst);
        let epoch = key_check_of(&run(&[start]).1).unwrap();
        let (core, effects) =
            run(&[start, Event::KeyChecked { epoch, found: KeyCheck::Rejected }, settings(Choice::LocalFirst)]);
        assert_eq!(core.jev_key(), JevKey::Rejected);
        assert_eq!(effects, vec![Effect::EmitSnapshot]);
    }

    #[test]
    fn a_choice_change_leaves_the_local_laya_alone() {
        let (mut events, _) = found_listener(true);
        events.push(Event::SettingsSaved(Config { run_local_laya: true, port: PORT, choice: Choice::HostedFirst }));
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::Adopted { misses: 0 });
        assert!(!effects.iter().any(|e| matches!(e, Effect::CheckPort { .. } | Effect::CheckIdentity { .. })), "{effects:?}");
        assert!(key_check_of(&effects).is_some());
    }
}
