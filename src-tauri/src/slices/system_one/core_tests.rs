//! The connection core's rules, fed event by event: adopting, port taken, the server Quay
//! starts, watches and stops, and the System One choice and the Jev key.

use super::*;

const PORT: u16 = 8765;

fn config(run_local_laya: bool, port: u16) -> Config {
    Config { run_local_laya, port, ..Config::default() }
}

fn on(port: u16) -> Event {
    Event::SettingsSaved(config(true, port))
}

/// Feeds `events` in order from a fresh core, returning the last state and the effects of
/// the last event.
fn run(events: &[Event]) -> (Core, Vec<Effect>) {
    let mut core = Core::new();
    let mut effects = Vec::new();
    for event in events {
        (core, effects) = transition(core, event.clone());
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
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert_eq!(core.snapshot().local, LocalSnapshot::Adopted);
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(30), timer: Timer::Probe }));
    assert!(effects.contains(&Effect::EmitSnapshot));

    let mut events = events;
    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    let (_, effects) = run(&events);
    assert_eq!(effects, vec![Effect::Probe { epoch, port: PORT, timeout: Duration::from_secs(5) }]);

    events.push(Event::Probed { epoch, health: Health::Healthy });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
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
    assert_eq!(run(&events).0.local(), Local::Adopted { misses: 0, needs_key: false });
}

#[test]
fn an_adopted_server_is_never_killed_and_three_missed_probes_drop_it() {
    let (mut events, epoch) = found_listener(true);
    for _ in 0..2 {
        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 2, needs_key: false });
    assert_eq!(effects, vec![Effect::ScheduleTimer { epoch, after: PROBE_EVERY, timer: Timer::Probe }]);

    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    events.push(Event::Probed { epoch, health: Health::Missed });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(effects.contains(&Effect::CheckPort { epoch, port: PORT }));
    assert!(!effects.iter().any(|e| matches!(e, Effect::Kill { .. })));

    // Turning it off leaves an adopted server alone.
    let (mut events, _) = found_listener(true);
    events.push(Event::SettingsSaved(config(false, PORT)));
    assert!(!run(&events).1.iter().any(|e| matches!(e, Effect::Kill { .. })));
}

#[test]
fn a_healthy_probe_clears_the_misses() {
    let (mut events, epoch) = found_listener(true);
    events.push(Event::Probed { epoch, health: Health::Missed });
    events.push(Event::Probed { epoch, health: Health::Missed });
    events.push(Event::Probed { epoch, health: Health::Healthy });
    events.push(Event::Probed { epoch, health: Health::Missed });
    assert_eq!(run(&events).0.local(), Local::Adopted { misses: 1, needs_key: false });
}

#[test]
fn turning_it_off_stops_looking_and_ignores_what_was_still_coming() {
    let (mut events, epoch) = found_listener(true);
    events.push(Event::SettingsSaved(config(false, PORT)));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Off);
    assert_eq!(effects, vec![Effect::EmitSnapshot]);

    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    events.push(Event::Probed { epoch, health: Health::Healthy });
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
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert!(effects.is_empty());
}

#[test]
fn settings_read_as_off_at_start_do_nothing() {
    let (core, effects) = run(&[Event::SettingsSaved(config(false, 8000))]);
    assert_eq!(core.local(), Local::Off);
    assert!(effects.is_empty());
}

// The server Quay starts.

/// The spawn effect among `effects`.
fn spawn_of(effects: &[Effect]) -> (u64, Launch) {
    effects
        .iter()
        .find_map(|e| match e {
            Effect::Spawn { run, launch } => Some((*run, launch.clone())),
            _ => None,
        })
        .expect("a spawn")
}

/// The events that take a fresh core, set to `settings`, to a free port, and the epoch.
fn free_port(settings: Config) -> (Vec<Event>, u64) {
    let saved = Event::SettingsSaved(settings);
    let epoch = epoch_of(&run(std::slice::from_ref(&saved)).1);
    (vec![saved, Event::PortChecked { epoch, listening: false }], epoch)
}

/// The events that take a fresh core to a server it started that passed the identity check,
/// with its epoch and run.
fn ready() -> (Vec<Event>, u64, u64) {
    let (mut events, epoch) = free_port(config(true, PORT));
    let run_id = spawn_of(&run(&events).1).0;
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    events.push(Event::IdentityChecked { epoch, is_laya: true });
    (events, epoch, run_id)
}

fn env_value<'a>(launch: &'a Launch, name: &str) -> Option<&'a str> {
    launch.set_env.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

#[test]
fn a_free_port_spawns_laya_serve_from_path_on_loopback_with_the_port_and_no_api_key() {
    let (events, epoch) = free_port(config(true, PORT));
    let (core, effects) = run(&events);
    assert!(matches!(core.local(), Local::Starting { elapsed_secs: 0, .. }));
    assert_eq!(core.snapshot().local, LocalSnapshot::Starting { elapsed_secs: 0, still_starting: false });
    let (_, launch) = spawn_of(&effects);
    assert_eq!(launch.program, "laya-serve");
    assert!(launch.args.is_empty());
    assert_eq!(env_value(&launch, "LAYA_HOST"), Some("127.0.0.1"));
    assert_eq!(env_value(&launch, "LAYA_PORT"), Some("8765"));
    assert_eq!(env_value(&launch, "LAYA_MODELS"), None, "empty Models leaves laya-serve's default set");
    assert_eq!(launch.remove_env, vec!["LAYA_API_KEY".to_string()]);
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(1), timer: Timer::StartTick }));
    assert!(effects.contains(&Effect::EmitSnapshot));
}

#[test]
fn the_spawn_runs_the_command_and_sets_the_models_when_given() {
    let settings = Config {
        run_local_laya: true,
        port: 9100,
        command: r#""C:\Program Files\laya\laya-serve.exe" --verbose"#.into(),
        models: "english,code".into(),
        choice: Choice::LocalOnly,
    };
    let (events, _) = free_port(settings);
    let (_, launch) = spawn_of(&run(&events).1);
    assert_eq!(launch.program, r"C:\Program Files\laya\laya-serve.exe");
    assert_eq!(launch.args, vec!["--verbose".to_string()]);
    assert_eq!(env_value(&launch, "LAYA_MODELS"), Some("english,code"));
    assert_eq!(env_value(&launch, "LAYA_PORT"), Some("9100"));
    assert_eq!(launch.port, 9100);
    assert_eq!(launch.remove_env, vec!["LAYA_API_KEY".to_string()]);
    assert!(!launch.set_env.iter().any(|(k, _)| k == "LAYA_API_KEY"));
}

#[test]
fn starting_checks_identity_once_a_second_and_is_ready_only_once_it_passes() {
    let (mut events, epoch) = free_port(config(true, PORT));
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    let (core, effects) = run(&events);
    assert!(effects.contains(&Effect::CheckIdentity { epoch, port: PORT }));
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(1), timer: Timer::StartTick }));
    assert_eq!(core.snapshot().local, LocalSnapshot::Starting { elapsed_secs: 1, still_starting: false });

    // Something answered, but not laya-serve: still starting.
    events.push(Event::IdentityChecked { epoch, is_laya: false });
    assert!(matches!(run(&events).0.local(), Local::Starting { .. }));

    // A second tick while no check is in flight checks again.
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    assert!(run(&events).1.contains(&Effect::CheckIdentity { epoch, port: PORT }));

    events.push(Event::IdentityChecked { epoch, is_laya: true });
    let (core, effects) = run(&events);
    assert!(matches!(core.local(), Local::Supervised { misses: 0, .. }));
    assert_eq!(core.snapshot().local, LocalSnapshot::Supervised);
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: PROBE_EVERY, timer: Timer::Probe }));

    // Then the 30 s /health probe takes over; start ticks still due are ignored.
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    let (_, effects) = run(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::CheckIdentity { .. })));
    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    assert_eq!(run(&events).1, vec![Effect::Probe { epoch, port: PORT, timeout: PROBE_TIMEOUT }]);
}

#[test]
fn a_tick_while_a_readiness_check_is_in_flight_waits_for_it() {
    let (mut events, epoch) = free_port(config(true, PORT));
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    let (core, effects) = run(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::CheckIdentity { .. })));
    assert_eq!(core.snapshot().local, LocalSnapshot::Starting { elapsed_secs: 2, still_starting: false });
}

#[test]
fn a_slow_start_is_never_killed_and_shows_the_hint_from_60_s() {
    let (events, epoch) = free_port(config(true, PORT));
    let mut all_effects = Vec::new();
    let mut core = Core::new();
    for event in &events {
        let effects;
        (core, effects) = transition(core, event.clone());
        all_effects.extend(effects);
    }
    for second in 1..=600u32 {
        let effects;
        (core, effects) = transition(core, Event::TimerFired { epoch, timer: Timer::StartTick });
        all_effects.extend(effects);
        let effects;
        (core, effects) = transition(core, Event::IdentityChecked { epoch, is_laya: false });
        all_effects.extend(effects);
        let still_starting = second >= 60;
        assert_eq!(core.snapshot().local, LocalSnapshot::Starting { elapsed_secs: second, still_starting }, "at {second} s");
    }
    assert!(!all_effects.iter().any(|e| matches!(e, Effect::Kill { .. })), "a live process is never killed for slowness");
}

#[test]
fn a_command_that_cannot_be_spawned_is_not_found_and_never_retried() {
    let (mut events, epoch) = free_port(config(true, PORT));
    let run_id = spawn_of(&run(&events).1).0;
    events.push(Event::SpawnFailed { run: run_id });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::NotFound);
    assert_eq!(core.snapshot().local, LocalSnapshot::NotFound);
    assert_eq!(effects, vec![Effect::EmitSnapshot]);

    // Nothing that comes later starts it again, nor does a save that changes nothing.
    for later in [
        Event::TimerFired { epoch, timer: Timer::StartTick },
        Event::TimerFired { epoch, timer: Timer::Recheck },
        Event::TimerFired { epoch, timer: Timer::Probe },
        Event::IdentityChecked { epoch, is_laya: true },
        Event::PortChecked { epoch, listening: false },
        on(PORT),
    ] {
        events.push(later);
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::NotFound);
        assert!(effects.is_empty(), "{effects:?}");
    }
}

// Failures of a server Quay started: restarts, giving up and the waiting states.

/// Feeds `events` from a fresh core and returns the state after the last one, with every
/// effect asked for along the way.
fn run_all(events: &[Event]) -> (Core, Vec<Effect>) {
    let mut core = Core::new();
    let mut all = Vec::new();
    for event in events {
        let effects;
        (core, effects) = transition(core, event.clone());
        all.extend(effects);
    }
    (core, all)
}

#[test]
fn a_ready_server_that_exits_is_killed_then_restarted_after_2_s_with_a_port_check_first() {
    let (mut events, epoch, run_id) = ready();
    events.push(Event::Exited { run: run_id });
    let (core, effects) = run(&events);
    assert!(effects.contains(&Effect::Kill { run: run_id, wait: KILL_WAIT }), "what it left running is killed first");
    assert!(matches!(core.local(), Local::Stopping { .. }));

    events.push(Event::Killed { run: run_id, last_errors: vec![] });
    let (core, effects) = run(&events);
    assert_eq!(core.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(2), timer: Timer::Restart }));
    assert!(!effects.iter().any(|e| matches!(e, Effect::Spawn { .. } | Effect::CheckPort { .. })), "{effects:?}");

    events.push(Event::TimerFired { epoch, timer: Timer::Restart });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort, "the port check runs before the restart");
    assert_eq!(effects.iter().filter(|e| matches!(e, Effect::CheckPort { port: PORT, .. })).count(), 1);

    events.push(Event::PortChecked { epoch, listening: false });
    let (new_run, _) = spawn_of(&run(&events).1);
    assert_ne!(new_run, run_id);
}

/// Fails server `run_id` by its exit, and lets the kill of what it left finish.
fn crash(events: &mut Vec<Event>, run_id: u64) {
    events.push(Event::Exited { run: run_id });
    events.push(Event::Killed { run: run_id, last_errors: vec![] });
}

/// Lets the restart wait end on a free port, and returns the run of the server spawned.
fn restart_on_free_port(events: &mut Vec<Event>, epoch: u64) -> u64 {
    events.push(Event::TimerFired { epoch, timer: Timer::Restart });
    events.push(Event::PortChecked { epoch, listening: false });
    spawn_of(&run(events).1).0
}

#[test]
fn restarts_wait_2_s_then_10_s_then_30_s_and_the_third_failed_restart_gives_up() {
    let (mut events, epoch, mut run_id) = ready();
    for (attempt, wait) in [(1u8, 2u64), (2, 10), (3, 30)] {
        crash(&mut events, run_id);
        let (core, effects) = run(&events);
        assert_eq!(core.snapshot().local, LocalSnapshot::Restarting { attempt, wait_secs: wait as u32 });
        assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(wait), timer: Timer::Restart }));
        // Each restarted server exits before it is ready, which fails it too.
        run_id = restart_on_free_port(&mut events, epoch);
    }
    crash(&mut events, run_id);
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::GaveUp);
    assert_eq!(core.snapshot().local, LocalSnapshot::GaveUp);
    assert!(!effects.iter().any(|e| matches!(e, Effect::ScheduleTimer { timer: Timer::Restart, .. })), "{effects:?}");
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }));
}

#[test]
fn three_missed_probes_mean_not_responding_so_the_server_is_killed_then_restarted() {
    let (mut events, epoch, run_id) = ready();
    for _ in 0..MISSES_ALLOWED - 1 {
        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    let (_, effects) = run_all(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::Kill { .. })), "two misses are not a failure");

    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    events.push(Event::Probed { epoch, health: Health::Missed });
    let (core, effects) = run(&events);
    assert_eq!(MISSES_ALLOWED, 3);
    assert!(effects.contains(&Effect::Kill { run: run_id, wait: KILL_WAIT }), "Quay kills the server first");
    assert!(matches!(core.local(), Local::Stopping { .. }));
    events.push(Event::Killed { run: run_id, last_errors: vec![] });
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
}

/// The events that take a fresh core to giving up, with the epoch.
fn gave_up() -> (Vec<Event>, u64) {
    let (mut events, epoch, mut run_id) = ready();
    for _ in 0..RESTART_WAITS.len() {
        crash(&mut events, run_id);
        run_id = restart_on_free_port(&mut events, epoch);
    }
    crash(&mut events, run_id);
    assert_eq!(run(&events).0.local(), Local::GaveUp);
    (events, epoch)
}

#[test]
fn gave_up_looks_at_the_port_every_30_s_but_never_spawns() {
    let (mut events, epoch) = gave_up();
    for _ in 0..3 {
        events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::GaveUp, "the status holds while Quay looks");
        assert_eq!(effects, vec![Effect::CheckPort { epoch, port: PORT }]);

        events.push(Event::PortChecked { epoch, listening: false });
        let (core, effects) = run(&events);
        assert_eq!(core.local(), Local::GaveUp);
        assert_eq!(effects, vec![Effect::ScheduleTimer { epoch, after: Duration::from_secs(30), timer: Timer::Recheck }]);
    }
    // Another program on the port is not adopted either.
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    events.push(Event::PortChecked { epoch, listening: true });
    events.push(Event::IdentityChecked { epoch, is_laya: false });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::GaveUp);
    assert_eq!(effects, vec![Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }]);
}

#[test]
fn gave_up_adopts_a_laya_serve_started_by_hand() {
    let (mut events, epoch) = gave_up();
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    events.push(Event::PortChecked { epoch, listening: true });
    let (_, effects) = run(&events);
    assert_eq!(effects, vec![Effect::CheckIdentity { epoch, port: PORT }]);
    events.push(Event::IdentityChecked { epoch, is_laya: true });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: PROBE_EVERY, timer: Timer::Probe }));
}

/// Lets a server that is starting pass the identity check.
fn becomes_ready(events: &mut Vec<Event>, epoch: u64) {
    events.push(Event::TimerFired { epoch, timer: Timer::StartTick });
    events.push(Event::IdentityChecked { epoch, is_laya: true });
}

#[test]
fn five_minutes_of_healthy_running_resets_the_restart_count() {
    let (mut events, epoch, run_id) = ready();
    crash(&mut events, run_id);
    let second = restart_on_free_port(&mut events, epoch);
    becomes_ready(&mut events, epoch);
    let (_, effects) = run(&events);
    let healthy = Timer::StayedHealthy { run: second };
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: Duration::from_secs(300), timer: healthy }), "{effects:?}");

    // Without the five minutes, the next failure is the second restart.
    let mut no_reset = events.clone();
    crash(&mut no_reset, second);
    assert_eq!(run(&no_reset).0.snapshot().local, LocalSnapshot::Restarting { attempt: 2, wait_secs: 10 });

    // After them, it is the first again.
    events.push(Event::TimerFired { epoch, timer: healthy });
    crash(&mut events, second);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
}

#[test]
fn the_five_minutes_of_an_earlier_server_do_not_reset_the_count() {
    let (mut events, epoch, first) = ready();
    crash(&mut events, first);
    let second = restart_on_free_port(&mut events, epoch);
    becomes_ready(&mut events, epoch);
    events.push(Event::TimerFired { epoch, timer: Timer::StayedHealthy { run: first } });
    crash(&mut events, second);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 2, wait_secs: 10 });
}

#[test]
fn restart_after_giving_up_starts_fresh_with_the_count_reset() {
    let (mut events, old) = gave_up();
    events.push(Event::RestartAsked);
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort, "the port check runs first");
    let epoch = epoch_of(&effects);
    assert_ne!(epoch, old, "the gave-up re-check still due is dropped");

    events.push(Event::PortChecked { epoch, listening: false });
    let (fresh, _) = spawn_of(&run(&events).1);
    crash(&mut events, fresh);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });

    let (mut events, old) = gave_up();
    events.push(Event::RestartAsked);
    events.push(Event::TimerFired { epoch: old, timer: Timer::Recheck });
    assert!(run(&events).1.is_empty());
}

#[test]
fn restart_kills_a_running_server_quay_started_and_starts_fresh() {
    let (mut events, epoch, first) = ready();
    crash(&mut events, first);
    let second = restart_on_free_port(&mut events, epoch);
    becomes_ready(&mut events, epoch);
    events.push(Event::RestartAsked);
    let (core, effects) = run(&events);
    assert!(effects.contains(&Effect::Kill { run: second, wait: KILL_WAIT }));
    assert!(matches!(core.local(), Local::Stopping { .. }));

    events.push(Event::Killed { run: second, last_errors: vec![] });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    let epoch = epoch_of(&effects);
    events.push(Event::PortChecked { epoch, listening: false });
    let (third, _) = spawn_of(&run(&events).1);
    crash(&mut events, third);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 }, "the count was reset");
}

#[test]
fn restart_never_kills_an_adopted_server_and_does_nothing_while_off() {
    let (mut events, _) = found_listener(true);
    events.push(Event::RestartAsked);
    let (_, effects) = run(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::Kill { .. })), "{effects:?}");

    let (core, effects) = run(&[Event::SettingsSaved(config(false, PORT)), Event::RestartAsked]);
    assert_eq!(core.local(), Local::Off);
    assert!(effects.is_empty());
}

#[test]
fn turning_it_off_and_on_resets_the_count() {
    let (mut events, _) = gave_up();
    events.push(Event::SettingsSaved(config(false, PORT)));
    events.push(on(PORT));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    let epoch = epoch_of(&effects);
    events.push(Event::PortChecked { epoch, listening: false });
    let (fresh, _) = spawn_of(&run(&events).1);
    crash(&mut events, fresh);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
}

#[test]
fn a_save_that_changes_a_server_field_resets_the_count() {
    let (mut events, _) = gave_up();
    events.push(Event::SettingsSaved(Config { models: "english".into(), ..config(true, PORT) }));
    let epoch = epoch_of(&run(&events).1);
    events.push(Event::PortChecked { epoch, listening: false });
    let (fresh, _) = spawn_of(&run(&events).1);
    crash(&mut events, fresh);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
}

#[test]
fn a_relaunch_starts_with_the_count_at_zero() {
    // A relaunch builds a new core from the stored settings: its first failure is the first
    // restart, whatever the last session went through.
    let (mut events, _, run_id) = ready();
    crash(&mut events, run_id);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
}

#[test]
fn a_port_taken_after_a_crash_is_port_taken_and_not_a_counted_failure() {
    let (mut events, epoch, run_id) = ready();
    crash(&mut events, run_id);
    events.push(Event::TimerFired { epoch, timer: Timer::Restart });
    events.push(Event::PortChecked { epoch, listening: true });
    events.push(Event::IdentityChecked { epoch, is_laya: false });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::PortTaken);
    assert!(!effects.iter().any(|e| matches!(e, Effect::Spawn { .. })));
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: RECHECK_EVERY, timer: Timer::Recheck }));

    // However long the port stays taken, it never adds up to giving up.
    for _ in 0..5 {
        events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
        events.push(Event::PortChecked { epoch, listening: true });
        events.push(Event::IdentityChecked { epoch, is_laya: false });
        assert_eq!(run(&events).0.local(), Local::PortTaken);
    }

    // When the port frees, Quay spawns its own, and a failure of that is still only the second.
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    events.push(Event::PortChecked { epoch, listening: false });
    let (again, _) = spawn_of(&run(&events).1);
    crash(&mut events, again);
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::Restarting { attempt: 2, wait_secs: 10 });
}

#[test]
fn port_taken_looks_again_every_30_s_and_spawns_when_the_port_frees() {
    let (mut events, epoch) = found_listener(false);
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    let (_, effects) = run(&events);
    assert_eq!(effects, vec![Effect::CheckPort { epoch, port: PORT }]);
    events.push(Event::PortChecked { epoch, listening: false });
    let (core, effects) = run(&events);
    assert!(matches!(core.local(), Local::Starting { .. }));
    spawn_of(&effects);
}

#[test]
fn an_adopted_server_that_is_lost_is_replaced_by_one_quay_starts() {
    let (mut events, epoch) = found_listener(true);
    for _ in 0..MISSES_ALLOWED {
        events.push(Event::TimerFired { epoch, timer: Timer::Probe });
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(effects.contains(&Effect::CheckPort { epoch, port: PORT }));
    events.push(Event::PortChecked { epoch, listening: false });
    let (core, effects) = run(&events);
    assert!(matches!(core.local(), Local::Starting { .. }));
    spawn_of(&effects);
}

#[test]
fn an_adopted_server_that_answers_401_is_unavailable_because_it_needs_a_key() {
    let (mut events, epoch) = found_listener(true);
    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    events.push(Event::Probed { epoch, health: Health::NeedsKey });
    let (core, effects) = run(&events);
    assert_eq!(core.snapshot().local, LocalSnapshot::AdoptedNeedsKey);
    assert!(effects.contains(&Effect::ScheduleTimer { epoch, after: PROBE_EVERY, timer: Timer::Probe }), "it is still probed");
    assert!(!effects.iter().any(|e| matches!(e, Effect::Kill { .. } | Effect::CheckPort { .. })), "{effects:?}");

    // Probed on, it stays unavailable while it wants a key, and is usable again once it doesn't.
    events.push(Event::TimerFired { epoch, timer: Timer::Probe });
    let (_, effects) = run(&events);
    assert_eq!(effects, vec![Effect::Probe { epoch, port: PORT, timeout: PROBE_TIMEOUT }]);
    events.push(Event::Probed { epoch, health: Health::NeedsKey });
    assert_eq!(run(&events).0.snapshot().local, LocalSnapshot::AdoptedNeedsKey);
    let mut healthy = events.clone();
    healthy.push(Event::Probed { epoch, health: Health::Healthy });
    assert_eq!(run(&healthy).0.local(), Local::Adopted { misses: 0, needs_key: false });

    // Lost like any adopted server: three misses drop it, and Quay looks at the port again.
    for _ in 0..MISSES_ALLOWED {
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(effects.contains(&Effect::CheckPort { epoch, port: PORT }));
}

/// The last lines a failed server wrote to stderr, as the driver hands them over.
fn error_lines() -> Vec<String> {
    vec!["Traceback (most recent call last):".to_string(), "OSError: [Errno 10048] address in use".to_string()]
}

/// Fails server `run_id` by its exit, with `lines` the last it wrote to stderr.
fn crash_with(events: &mut Vec<Event>, run_id: u64, lines: &[String]) {
    events.push(Event::Exited { run: run_id });
    events.push(Event::Killed { run: run_id, last_errors: lines.to_vec() });
}

#[test]
fn a_failure_shows_the_last_error_lines_while_quay_waits_to_restart() {
    let lines = error_lines();
    let (mut events, epoch) = free_port(config(true, PORT));
    let run_id = spawn_of(&run(&events).1).0;
    assert!(run(&events).0.snapshot().last_errors.is_empty());
    crash_with(&mut events, run_id, &lines);
    let (core, effects) = run(&events);
    assert_eq!(core.snapshot().local, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
    assert_eq!(core.snapshot().last_errors, lines);
    assert!(effects.contains(&Effect::EmitSnapshot));

    // The wait over, Quay starts the server anew, and the failure's lines go.
    events.push(Event::TimerFired { epoch, timer: Timer::Restart });
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(core.snapshot().last_errors.is_empty(), "{:?}", core.snapshot().last_errors);
}

#[test]
fn a_save_that_starts_the_server_again_clears_the_error_lines() {
    let (mut events, _, run_id) = ready();
    crash_with(&mut events, run_id, &error_lines());
    events.push(Event::SettingsSaved(Config { models: "english".into(), ..config(true, PORT) }));
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(core.snapshot().last_errors.is_empty(), "{:?}", core.snapshot().last_errors);
}

#[test]
fn giving_up_keeps_the_last_failures_error_lines_until_restart_or_an_adopted_server() {
    let lines = error_lines();
    let (mut events, epoch, mut run_id) = ready();
    for _ in 0..RESTART_WAITS.len() {
        crash_with(&mut events, run_id, &["an earlier failure".to_string()]);
        run_id = restart_on_free_port(&mut events, epoch);
    }
    crash_with(&mut events, run_id, &lines);
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::GaveUp);
    assert_eq!(core.snapshot().last_errors, lines, "the last failure's lines, not an earlier one's");

    // Looking at the port, and finding it free, leaves them.
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    events.push(Event::PortChecked { epoch, listening: false });
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::GaveUp);
    assert_eq!(core.snapshot().last_errors, lines);

    // Restart starts fresh, without them.
    let mut restarted = events.clone();
    restarted.push(Event::RestartAsked);
    assert!(run(&restarted).0.snapshot().last_errors.is_empty());

    // So does a laya-serve started by hand, once Quay adopts it.
    events.push(Event::TimerFired { epoch, timer: Timer::Recheck });
    events.push(Event::PortChecked { epoch, listening: true });
    events.push(Event::IdentityChecked { epoch, is_laya: true });
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert!(core.snapshot().last_errors.is_empty(), "{:?}", core.snapshot().last_errors);
}

#[test]
fn a_stop_quay_asked_for_shows_no_error_lines() {
    let (mut events, _, run_id) = ready();
    events.push(Event::SettingsSaved(config(false, PORT)));
    events.push(Event::Killed { run: run_id, last_errors: vec!["INFO:     Shutting down".to_string()] });
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::Off);
    assert!(core.snapshot().last_errors.is_empty());
}

#[test]
fn turning_the_checkbox_off_kills_the_server_and_waits_for_it_before_any_start() {
    let (mut events, _, run_id) = ready();
    events.push(Event::SettingsSaved(config(false, PORT)));
    let (core, effects) = run(&events);
    assert!(effects.contains(&Effect::Kill { run: run_id, wait: Duration::from_secs(5) }));
    assert!(matches!(core.local(), Local::Stopping { .. }));
    assert_eq!(core.snapshot().local, LocalSnapshot::Stopping);

    // Turned back on before the server is gone: nothing starts yet.
    events.push(on(PORT));
    let (_, effects) = run(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::Spawn { .. } | Effect::CheckPort { .. })), "{effects:?}");
    // The old server exiting while it is killed changes nothing either.
    events.push(Event::Exited { run: run_id });
    let (_, effects) = run(&events);
    assert!(!effects.iter().any(|e| matches!(e, Effect::Spawn { .. } | Effect::CheckPort { .. })), "{effects:?}");

    // Once it is gone, Quay looks at the port again before it spawns.
    events.push(Event::Killed { run: run_id, last_errors: vec![] });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(effects.iter().any(|e| matches!(e, Effect::CheckPort { port: PORT, .. })));
}

#[test]
fn turning_it_off_while_starting_kills_and_ends_off() {
    let (mut events, _) = free_port(config(true, PORT));
    let run_id = spawn_of(&run(&events).1).0;
    events.push(Event::SettingsSaved(config(false, PORT)));
    assert!(run(&events).1.contains(&Effect::Kill { run: run_id, wait: KILL_WAIT }));
    events.push(Event::Killed { run: run_id, last_errors: vec![] });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Off);
    assert!(effects.contains(&Effect::EmitSnapshot));
}

/// Saves `changed` over a ready server Quay started, and returns the launch of the server it
/// starts in its place, checking on the way that the old one is killed first and that Quay looks
/// at the port given in `changed` before it spawns.
fn restart_with(changed: Config) -> Launch {
    let (mut events, _, run_id) = ready();
    events.push(Event::SettingsSaved(changed.clone()));
    let (_, effects) = run(&events);
    assert!(effects.contains(&Effect::Kill { run: run_id, wait: KILL_WAIT }), "{effects:?}");
    assert!(!effects.iter().any(|e| matches!(e, Effect::Spawn { .. } | Effect::CheckPort { .. })), "{effects:?}");
    events.push(Event::Killed { run: run_id, last_errors: vec![] });
    let (_, effects) = run(&events);
    let epoch = epoch_of(&effects);
    assert!(effects.contains(&Effect::CheckPort { epoch, port: changed.port }), "{effects:?}");
    events.push(Event::PortChecked { epoch, listening: false });
    let (new_run, launch) = spawn_of(&run(&events).1);
    assert_ne!(new_run, run_id);
    launch
}

#[test]
fn a_models_change_kills_the_server_and_starts_one_with_the_new_models() {
    let launch = restart_with(Config { models: "english".into(), ..config(true, PORT) });
    assert_eq!(env_value(&launch, "LAYA_MODELS"), Some("english"));
}

#[test]
fn a_command_change_kills_the_server_and_starts_the_new_command() {
    let launch = restart_with(Config { command: "uvx laya-serve".into(), ..config(true, PORT) });
    assert_eq!(launch.program, "uvx");
    assert_eq!(launch.args, vec!["laya-serve".to_string()]);
}

#[test]
fn a_port_change_kills_the_server_and_starts_one_on_the_new_port() {
    let launch = restart_with(config(true, 9001));
    assert_eq!(env_value(&launch, "LAYA_PORT"), Some("9001"));
}

#[test]
fn a_save_that_changes_none_of_the_server_fields_leaves_a_ready_server_alone() {
    let (mut events, _, _) = ready();
    events.push(on(PORT));
    assert!(run(&events).1.is_empty());
}

#[test]
fn an_adopted_server_under_a_port_change_is_not_killed_and_only_the_new_port_is_checked() {
    let (mut events, _) = found_listener(true);
    events.push(on(9001));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    let epoch = epoch_of(&effects);
    assert_eq!(effects, vec![Effect::CheckPort { epoch, port: 9001 }, Effect::EmitSnapshot]);
}

#[test]
fn an_adopted_server_under_a_command_or_models_change_is_left_alone() {
    let (mut events, epoch) = found_listener(true);
    events.push(Event::SettingsSaved(Config { command: "uvx laya-serve".into(), models: "english".into(), ..config(true, PORT) }));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert_eq!(effects, vec![Effect::EmitSnapshot]);

    // Its probes still count, and if it goes away the server Quay starts has the new values.
    for _ in 0..3 {
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    events.push(Event::PortChecked { epoch, listening: false });
    let launch = spawn_of(&run(&events).1).1;
    assert_eq!(launch.program, "uvx");
    assert_eq!(env_value(&launch, "LAYA_MODELS"), Some("english"));
}

#[test]
fn a_new_save_after_not_found_tries_the_new_command() {
    let (mut events, _) = free_port(config(true, PORT));
    let run_id = spawn_of(&run(&events).1).0;
    events.push(Event::SpawnFailed { run: run_id });
    events.push(Event::SettingsSaved(Config { command: "uvx laya-serve".into(), ..config(true, PORT) }));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(effects.iter().any(|e| matches!(e, Effect::CheckPort { .. })));
}

#[test]
fn what_an_old_server_reports_is_ignored() {
    let (mut events, _, run_id) = ready();
    events.push(Event::SpawnFailed { run: run_id + 7 });
    events.push(Event::Exited { run: run_id + 7 });
    events.push(Event::Killed { run: run_id + 7, last_errors: vec![] });
    assert!(matches!(run(&events).0.local(), Local::Supervised { .. }));
}

#[test]
fn a_choice_change_leaves_a_server_quay_started_running() {
    let (mut events, _, run_id) = ready();
    events.push(Event::SettingsSaved(Config { choice: Choice::LocalFirst, ..config(true, PORT) }));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Supervised { run: run_id, misses: 0 });
    assert!(!effects.iter().any(|e| matches!(e, Effect::Kill { .. } | Effect::CheckPort { .. })), "{effects:?}");
    assert!(key_check_of(&effects).is_some());
}

// The System One choice and the Jev key.

fn settings(choice: Choice) -> Event {
    Event::SettingsSaved(Config { choice, ..config(false, PORT) })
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
        (core, effects) = transition(core, event.clone());
        all.extend(effects);
    }
    all
}

/// The epoch of the key check a fresh core asks for when `choice` is saved.
fn first_check(choice: Choice) -> u64 {
    key_check_of(&run(&[settings(choice)]).1).unwrap()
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
        let epoch = first_check(Choice::HostedFirst);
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
    let first = first_check(Choice::LocalFirst);
    let mut events = vec![settings(Choice::LocalFirst), Event::KeyChecked { epoch: first, found: KeyCheck::NotSet }, Event::KeySaved];
    let (core, effects) = run(&events);
    assert_eq!(core.jev_key(), JevKey::Checking);
    let second = key_check_of(&effects).expect("a check of the saved key");
    assert_eq!(effects.iter().filter(|e| matches!(e, Effect::CheckKey { .. })).count(), 1);

    events.push(Event::KeyChecked { epoch: second, found: KeyCheck::Rejected });
    assert_eq!(run(&events).0.jev_key(), JevKey::Rejected, "a rejected key is kept and shown rejected");
}

#[test]
fn not_checked_is_retried_at_the_next_check() {
    let epoch = first_check(Choice::HostedFirst);
    let mut events = vec![settings(Choice::HostedFirst), Event::KeyChecked { epoch, found: KeyCheck::NotChecked }, Event::CheckKeyAsked];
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
    let epoch = first_check(Choice::HostedFirst);
    let events = [
        settings(Choice::HostedFirst),
        Event::KeyChecked { epoch, found: KeyCheck::Valid { checked_at: 5 } },
        Event::KeyRemoved,
    ];
    let (core, effects) = run(&events);
    assert_eq!(core.jev_key(), JevKey::NotSet);
    assert_eq!(effects, vec![Effect::EmitSnapshot]);
}

#[test]
fn a_check_that_lands_after_the_key_or_the_choice_changed_is_ignored() {
    let old = first_check(Choice::HostedFirst);
    let (core, _) = run(&[settings(Choice::HostedFirst), Event::KeySaved, Event::KeyChecked { epoch: old, found: KeyCheck::Rejected }]);
    assert_eq!(core.jev_key(), JevKey::Checking, "the result for the old key is dropped");

    let (core, effects) = run(&[
        settings(Choice::HostedFirst),
        settings(Choice::LocalOnly),
        Event::KeyChecked { epoch: old, found: KeyCheck::Valid { checked_at: 5 } },
    ]);
    assert_eq!(core.jev_key(), JevKey::NotRead);
    assert!(effects.is_empty());
}

#[test]
fn switching_to_local_only_stops_knowing_the_key() {
    let epoch = first_check(Choice::HostedFirst);
    let (core, effects) = run(&[
        settings(Choice::HostedFirst),
        Event::KeyChecked { epoch, found: KeyCheck::Valid { checked_at: 5 } },
        settings(Choice::LocalOnly),
    ]);
    assert_eq!(core.jev_key(), JevKey::NotRead);
    assert_eq!(core.snapshot().choice, Choice::LocalOnly);
    assert_eq!(effects, vec![Effect::EmitSnapshot]);
}

#[test]
fn moving_between_the_two_hosted_positions_keeps_the_key_state() {
    let epoch = first_check(Choice::HostedFirst);
    let (core, effects) =
        run(&[settings(Choice::HostedFirst), Event::KeyChecked { epoch, found: KeyCheck::Rejected }, settings(Choice::LocalFirst)]);
    assert_eq!(core.jev_key(), JevKey::Rejected);
    assert_eq!(effects, vec![Effect::EmitSnapshot]);
}

#[test]
fn a_choice_change_leaves_an_adopted_laya_alone() {
    let (mut events, _) = found_listener(true);
    events.push(Event::SettingsSaved(Config { choice: Choice::HostedFirst, ..config(true, PORT) }));
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 0, needs_key: false });
    assert!(!effects.iter().any(|e| matches!(e, Effect::CheckPort { .. } | Effect::CheckIdentity { .. })), "{effects:?}");
    assert!(key_check_of(&effects).is_some());
}

// The ask call's routing: which backend each question goes to, and what the caller gets back.

const VALID: Option<KeyCheck> = Some(KeyCheck::Valid { checked_at: 5 });

/// A core on `choice` whose local Laya is adopted on `PORT` when `laya_up` and off otherwise,
/// and whose Jev key check found `key` (when the choice allows hosted).
fn routed(choice: Choice, laya_up: bool, key: Option<KeyCheck>) -> Core {
    let mut events = vec![Event::SettingsSaved(Config { choice, ..config(laya_up, PORT) })];
    let (_, effects) = run(&events);
    if laya_up {
        let epoch = epoch_of(&effects);
        events.push(Event::PortChecked { epoch, listening: true });
        events.push(Event::IdentityChecked { epoch, is_laya: true });
    }
    if let (Some(found), Some(epoch)) = (key, key_check_of(&effects)) {
        events.push(Event::KeyChecked { epoch, found });
    }
    run(&events).0
}

const LAYA: Step = Step::Call(Call::Laya { port: PORT });
const JEV: Step = Step::Call(Call::Jev);

#[test]
fn local_only_asks_the_local_laya_and_returns_its_answers() {
    let routing = routed(Choice::LocalOnly, true, None).snapshot().routing(false);
    assert_eq!(routing.next_step(&[]), LAYA);
    assert_eq!(routing.next_step(&[(Backend::Laya, Reply::Answered)]), Step::Answered(Backend::Laya));
}

#[test]
fn local_only_never_asks_jev_and_a_laya_that_cant_answer_is_refused_by_the_choice() {
    let routing = routed(Choice::LocalOnly, true, None).snapshot().routing(false);
    for (reply, down) in [(Reply::Unreachable, Down::Unreachable), (Reply::Busy, Down::Busy)] {
        assert_eq!(routing.next_step(&[(Backend::Laya, reply)]), Step::Refused { by: RefusedBy::Choice, laya: down });
    }
    let off = routed(Choice::LocalOnly, false, None).snapshot().routing(false);
    assert_eq!(off.next_step(&[]), Step::Refused { by: RefusedBy::Choice, laya: Down::Unreachable });
}

#[test]
fn local_first_asks_laya_and_jev_only_while_laya_is_unavailable() {
    let routing = routed(Choice::LocalFirst, true, VALID).snapshot().routing(false);
    assert_eq!(routing.next_step(&[]), LAYA);
    assert_eq!(routing.next_step(&[(Backend::Laya, Reply::Answered)]), Step::Answered(Backend::Laya));
    for laya in [Reply::Unreachable, Reply::Busy] {
        assert_eq!(routing.next_step(&[(Backend::Laya, laya)]), JEV, "{laya:?}");
        assert_eq!(routing.next_step(&[(Backend::Laya, laya), (Backend::Jev, Reply::Answered)]), Step::Answered(Backend::Jev));
    }
    let both = |laya, jev| routing.next_step(&[(Backend::Laya, laya), (Backend::Jev, jev)]);
    assert_eq!(both(Reply::Unreachable, Reply::Unreachable), Step::Unavailable);
    assert_eq!(both(Reply::Unreachable, Reply::Busy), Step::Busy);
    assert_eq!(both(Reply::Busy, Reply::Unreachable), Step::Busy);
    assert_eq!(both(Reply::Busy, Reply::Busy), Step::Busy);

    let laya_off = routed(Choice::LocalFirst, false, VALID).snapshot().routing(false);
    assert_eq!(laya_off.next_step(&[]), JEV, "a Laya known to be down isn't asked");
    assert_eq!(laya_off.next_step(&[(Backend::Jev, Reply::Unreachable)]), Step::Unavailable);
    assert_eq!(laya_off.next_step(&[(Backend::Jev, Reply::Busy)]), Step::Busy);
}

#[test]
fn hosted_first_asks_jev_and_laya_only_while_jev_is_unavailable() {
    let routing = routed(Choice::HostedFirst, true, VALID).snapshot().routing(false);
    assert_eq!(routing.next_step(&[]), JEV);
    assert_eq!(routing.next_step(&[(Backend::Jev, Reply::Answered)]), Step::Answered(Backend::Jev));
    for jev in [Reply::Unreachable, Reply::Busy] {
        assert_eq!(routing.next_step(&[(Backend::Jev, jev)]), LAYA, "{jev:?}");
        assert_eq!(routing.next_step(&[(Backend::Jev, jev), (Backend::Laya, Reply::Answered)]), Step::Answered(Backend::Laya));
    }
    let both = |jev, laya| routing.next_step(&[(Backend::Jev, jev), (Backend::Laya, laya)]);
    assert_eq!(both(Reply::Unreachable, Reply::Unreachable), Step::Unavailable);
    assert_eq!(both(Reply::Unreachable, Reply::Busy), Step::Busy);
    assert_eq!(both(Reply::Busy, Reply::Unreachable), Step::Busy);

    let laya_off = routed(Choice::HostedFirst, false, VALID).snapshot().routing(false);
    assert_eq!(laya_off.next_step(&[(Backend::Jev, Reply::Unreachable)]), Step::Unavailable);
    assert_eq!(laya_off.next_step(&[(Backend::Jev, Reply::Busy)]), Step::Busy);
}

#[test]
fn a_failed_answer_goes_back_to_the_caller_and_never_to_the_other_backend() {
    let local_first = routed(Choice::LocalFirst, true, VALID).snapshot().routing(false);
    assert_eq!(local_first.next_step(&[(Backend::Laya, Reply::Failed)]), Step::Failed(Backend::Laya));
    let hosted_first = routed(Choice::HostedFirst, true, VALID).snapshot().routing(false);
    assert_eq!(hosted_first.next_step(&[(Backend::Jev, Reply::Failed)]), Step::Failed(Backend::Jev));
}

#[test]
fn jev_is_asked_only_with_a_key_that_may_work() {
    for key in [KeyCheck::NotSet, KeyCheck::Rejected] {
        let local_first = routed(Choice::LocalFirst, true, Some(key)).snapshot().routing(false);
        assert_eq!(local_first.next_step(&[(Backend::Laya, Reply::Busy)]), Step::Busy, "{key:?}");
        let hosted_first = routed(Choice::HostedFirst, true, Some(key)).snapshot().routing(false);
        assert_eq!(hosted_first.next_step(&[]), LAYA, "{key:?}");
    }
    // A key Quay couldn't check because Jev was out of reach may work now.
    let not_checked = routed(Choice::HostedFirst, true, Some(KeyCheck::NotChecked)).snapshot().routing(false);
    assert_eq!(not_checked.next_step(&[]), JEV);
}

#[test]
fn a_local_only_project_never_routes_to_jev() {
    for choice in [Choice::LocalFirst, Choice::HostedFirst] {
        let routing = routed(choice, true, VALID).snapshot().routing(true);
        assert_eq!(routing.next_step(&[]), LAYA, "{choice:?}");
        assert_eq!(routing.next_step(&[(Backend::Laya, Reply::Busy)]), Step::Refused { by: RefusedBy::Project, laya: Down::Busy });
        let off = routed(choice, false, VALID).snapshot().routing(true);
        assert_eq!(off.next_step(&[]), Step::Refused { by: RefusedBy::Project, laya: Down::Unreachable });
    }
    let local_only = routed(Choice::LocalOnly, false, None).snapshot().routing(true);
    assert_eq!(local_only.next_step(&[]), Step::Refused { by: RefusedBy::Choice, laya: Down::Unreachable });
}

#[test]
fn every_call_to_laya_is_the_keyless_loopback_call() {
    for choice in [Choice::LocalOnly, Choice::LocalFirst, Choice::HostedFirst] {
        for marked in [false, true] {
            let routing = routed(choice, true, VALID).snapshot().routing(marked);
            let mut tried = Vec::new();
            for _ in 0..2 {
                match routing.next_step(&tried) {
                    Step::Call(Call::Laya { port }) => {
                        assert_eq!(port, PORT);
                        tried.push((Backend::Laya, Reply::Unreachable));
                    }
                    Step::Call(Call::Jev) => tried.push((Backend::Jev, Reply::Unreachable)),
                    _ => break,
                }
            }
        }
    }
}

// What the core learns from each ask.

/// The events that adopt a laya-serve on `PORT`, and the epoch they ran under.
fn adopted() -> (Vec<Event>, u64) {
    found_listener(true)
}

fn asked(backend: Backend, reply: Reply) -> Event {
    Event::Asked { backend, reply }
}

#[test]
fn a_failed_call_to_laya_schedules_one_immediate_probe() {
    for reply in [Reply::Unreachable, Reply::Busy, Reply::Failed] {
        let (mut events, epoch) = adopted();
        events.push(asked(Backend::Laya, reply));
        let (_, effects) = run(&events);
        let now = Effect::ProbeNow { epoch, port: PORT, timeout: Duration::from_secs(5) };
        assert!(effects.contains(&now), "{reply:?}: {effects:?}");

        // One probe at a time: a second failure while it is out asks for none.
        events.push(asked(Backend::Laya, reply));
        assert!(!run(&events).1.iter().any(|e| matches!(e, Effect::ProbeNow { .. })), "{reply:?}");

        // Once it is back, the next failure probes again.
        events.push(Event::ProbedNow { epoch, health: Health::Healthy });
        events.push(asked(Backend::Laya, reply));
        assert!(run(&events).1.contains(&now), "{reply:?}");
    }
}

#[test]
fn an_answered_call_or_a_call_to_jev_probes_nothing() {
    let (mut events, _) = adopted();
    events.push(asked(Backend::Laya, Reply::Answered));
    assert!(!run(&events).1.iter().any(|e| matches!(e, Effect::ProbeNow { .. } | Effect::Probe { .. })));
    let (mut events, _) = adopted();
    events.push(asked(Backend::Jev, Reply::Unreachable));
    assert!(!run(&events).1.iter().any(|e| matches!(e, Effect::ProbeNow { .. } | Effect::Probe { .. })));
}

#[test]
fn the_immediate_probe_counts_as_a_probe_but_starts_no_second_probe_timer() {
    let (mut events, epoch) = adopted();
    events.push(asked(Backend::Laya, Reply::Unreachable));
    events.push(Event::ProbedNow { epoch, health: Health::Missed });
    let (core, effects) = run(&events);
    assert_eq!(core.local(), Local::Adopted { misses: 1, needs_key: false });
    assert!(!effects.iter().any(|e| matches!(e, Effect::ScheduleTimer { timer: Timer::Probe, .. })), "{effects:?}");

    // Two more misses from the regular probe make three in a row: not responding.
    events.push(Event::Probed { epoch, health: Health::Missed });
    events.push(Event::Probed { epoch, health: Health::Missed });
    assert_eq!(run(&events).0.local(), Local::CheckingPort);
}

#[test]
fn the_snapshot_says_whether_laya_is_busy_and_whether_jev_answers() {
    let (mut events, _) = adopted();
    assert!(!run(&events).0.snapshot().laya_busy);
    events.push(asked(Backend::Laya, Reply::Busy));
    let (core, effects) = run(&events);
    assert!(core.snapshot().laya_busy);
    assert!(effects.contains(&Effect::EmitSnapshot));
    events.push(asked(Backend::Laya, Reply::Answered));
    assert!(!run(&events).0.snapshot().laya_busy);

    let mut events = vec![settings(Choice::HostedFirst)];
    assert_eq!(run(&events).0.snapshot().jev_reach, JevReach::Unknown);
    for (reply, reach) in [
        (Reply::Busy, JevReach::Busy),
        (Reply::Unreachable, JevReach::Unreachable),
        (Reply::Answered, JevReach::Answers),
        (Reply::Failed, JevReach::Answers),
    ] {
        events.push(asked(Backend::Jev, reply));
        assert_eq!(run(&events).0.snapshot().jev_reach, reach, "{reply:?}");
    }
}

#[test]
fn laya_busy_ends_with_the_server_that_was_busy() {
    let (mut events, epoch) = adopted();
    events.push(asked(Backend::Laya, Reply::Busy));
    for _ in 0..3 {
        events.push(Event::Probed { epoch, health: Health::Missed });
    }
    let (core, _) = run(&events);
    assert_eq!(core.local(), Local::CheckingPort);
    assert!(!core.snapshot().laya_busy);
}

#[test]
fn leaving_the_hosted_positions_forgets_what_jev_did() {
    let events = vec![settings(Choice::HostedFirst), asked(Backend::Jev, Reply::Busy), settings(Choice::LocalOnly)];
    assert_eq!(run(&events).0.snapshot().jev_reach, JevReach::Unknown);
}
