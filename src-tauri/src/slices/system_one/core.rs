//! The System One connection's core: a pure transition from (state, event) to (new state,
//! effects). It decides everything; the driver only runs the effects it asks for (a port
//! check, an HTTP call, a timer) and feeds their results back in as events. Nothing here
//! touches a socket, a process or a clock, so every rule is tested by feeding events in.
//!
//! This first slice adopts a `laya-serve` someone else started and watches it. Quay never
//! stops or restarts a server it adopted, so no effect here kills anything.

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

/// The System One settings the connection acts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Config {
    /// "Run laya-serve when Quay starts".
    pub run_local_laya: bool,
    /// The loopback port the local Laya answers on.
    pub port: u16,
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
    pub local: LocalSnapshot,
}

impl Core {
    /// The state before any settings are read: off, on the default port.
    pub fn new() -> Core {
        Core { config: Config { run_local_laya: false, port: crate::slices::workspace::settings::DEFAULT_LAYA_PORT }, local: Local::Off, epoch: 0 }
    }

    pub fn local(&self) -> Local {
        self.local
    }

    pub fn snapshot(&self) -> Snapshot {
        let local = match self.local {
            Local::Off => LocalSnapshot::Off,
            Local::CheckingPort => LocalSnapshot::CheckingPort,
            Local::NotRunning => LocalSnapshot::NotRunning,
            Local::PortTaken => LocalSnapshot::PortTaken,
            Local::Adopted { .. } => LocalSnapshot::Adopted,
        };
        Snapshot { run_local_laya: self.config.run_local_laya, port: self.config.port, local }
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
            if config == core.config {
                return (core, Vec::new());
            }
            let epoch = core.epoch + 1;
            if !config.run_local_laya {
                return (Core { config, local: Local::Off, epoch }, Vec::new());
            }
            let next = Core { config, local: Local::CheckingPort, epoch };
            (next, vec![Effect::CheckPort { epoch, port: config.port }])
        }
        _ if !core.is_current(event) => (core, Vec::new()),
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
        }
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
        Event::SettingsSaved(Config { run_local_laya: true, port })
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
        events.push(Event::SettingsSaved(Config { run_local_laya: false, port: PORT }));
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
        let (core, effects) = run(&[Event::SettingsSaved(Config { run_local_laya: false, port: 8000 })]);
        assert_eq!(core.local(), Local::Off);
        assert!(effects.is_empty());
    }
}
