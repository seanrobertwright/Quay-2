//! The System One connection's driver: it holds the core, feeds it events one at a time, and
//! runs the effects the core asks for against the real world (a loopback port check, `GET`s to
//! the local Laya, timers, and the `laya-serve` process Quay starts and kills), feeding each
//! result back in. It decides nothing itself.

use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Empty, Limited};
use hyper::body::Bytes;
use hyper::Request;
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use super::core::{transition, Config, Core, Effect, Event, Launch, Snapshot};
use crate::spawn::ProcessTree;
use super::identity::is_laya_serve;

/// How long connecting to the local Laya's port may take once it is known to listen.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the port check waits for a connection. Windows takes about 2 s to refuse one on a
/// free loopback port, so this is longer than that.
const PORT_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the identity check's whole `GET /openapi.json` may take.
const IDENTITY_TIMEOUT: Duration = Duration::from_secs(5);
/// The largest `/openapi.json` Quay reads; `laya-serve`'s is a few kilobytes.
const MAX_OPENAPI_BYTES: usize = 1024 * 1024;

/// How often Quay looks at whether a server it started has exited.
const EXIT_POLL_EVERY: Duration = Duration::from_millis(250);

/// The `laya-serve` Quay started, and the `run` the core knows it by.
struct Server {
    run: u64,
    tree: ProcessTree,
}

/// Where the server Quay started is kept, if one runs.
type ServerSlot = Arc<Mutex<Option<Server>>>;

/// The running System One connection, shared by the commands and Quay's setup.
#[derive(Clone)]
pub struct SystemOne {
    snapshot: Arc<Mutex<Snapshot>>,
    events: UnboundedSender<Event>,
    /// Held while settings are written, so two saves never interleave their read and write.
    saving: Arc<Mutex<()>>,
    server: ServerSlot,
}

impl SystemOne {
    /// Starts the connection on `config` on Quay's async runtime, calling `on_change` with each
    /// new snapshot.
    pub fn start(config: Config, on_change: impl Fn(Snapshot) + Send + Sync + 'static) -> SystemOne {
        let (events, mut inbox) = unbounded_channel();
        let snapshot = Arc::new(Mutex::new(Core::new().snapshot()));
        let server = ServerSlot::default();
        let connection = SystemOne { snapshot: snapshot.clone(), events: events.clone(), saving: Arc::default(), server: server.clone() };
        tauri::async_runtime::spawn(async move {
            let mut core = Core::new();
            while let Some(event) = inbox.recv().await {
                let effects;
                (core, effects) = transition(core, event);
                for effect in effects {
                    match effect {
                        Effect::EmitSnapshot => {
                            let now = core.snapshot();
                            *snapshot.lock() = now.clone();
                            on_change(now);
                        }
                        // The server slot changes here, in event order, so a kill always finds
                        // the server a spawn before it stored.
                        Effect::Spawn { run, launch } => spawn(run, &launch, &server, &events),
                        Effect::Kill { run, wait } => kill(run, wait, &server, &events),
                        effect => self::run(effect, events.clone()),
                    }
                }
            }
        });
        connection.settings_saved(config);
        connection
    }

    /// The latest snapshot.
    pub fn snapshot(&self) -> Snapshot {
        self.snapshot.lock().clone()
    }

    /// Writes `config` to Quay's settings file, then hands it to the core.
    pub fn save(&self, config: Config) -> Result<(), String> {
        let _saving = self.saving.lock();
        super::settings::save(&config)
            .map_err(|e| format!("Could not save the System One settings: {}", e))?;
        self.settings_saved(config);
        Ok(())
    }

    /// Hard-kills the server Quay started, and everything it started, and waits for it to be
    /// gone. For Quay's exit; the job object it runs in ends it too if Quay crashes.
    pub fn stop_server(&self) {
        let taken = self.server.lock().take();
        if let Some(mut server) = taken {
            server.tree.kill();
        }
    }

    /// Hands the core settings just loaded or saved.
    pub fn settings_saved(&self, config: Config) {
        let _ = self.events.send(Event::SettingsSaved(config));
    }
}

/// Runs `effect` on a task of its own, sending its result back through `events`.
fn run(effect: Effect, events: UnboundedSender<Event>) {
    tauri::async_runtime::spawn(async move {
        let event = match effect {
            Effect::CheckPort { epoch, port } => Event::PortChecked { epoch, listening: is_listening(port).await },
            Effect::CheckIdentity { epoch, port } => {
                let is_laya = match tokio::time::timeout(IDENTITY_TIMEOUT, get(port, "/openapi.json")).await {
                    Ok(Ok((200, body))) => is_laya_serve(&body),
                    _ => false,
                };
                Event::IdentityChecked { epoch, is_laya }
            }
            Effect::Probe { epoch, port, timeout } => {
                let healthy = matches!(
                    tokio::time::timeout(timeout, get(port, "/health")).await,
                    Ok(Ok((status, _))) if (200..300).contains(&status)
                );
                Event::Probed { epoch, healthy }
            }
            Effect::ScheduleTimer { epoch, after, timer } => {
                tokio::time::sleep(after).await;
                Event::TimerFired { epoch, timer }
            }
            Effect::Spawn { .. } | Effect::Kill { .. } | Effect::EmitSnapshot => return,
        };
        let _ = events.send(event);
    });
}

/// Starts `launch` as server `run`, tied to Quay and with no console window, and watches it for
/// an exit. A program that can't be started is reported as `SpawnFailed`.
fn spawn(run: u64, launch: &Launch, server: &ServerSlot, events: &UnboundedSender<Event>) {
    let mut cmd = crate::spawn::hidden_command(&launch.program);
    cmd.args(&launch.args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    for (name, value) in &launch.set_env {
        cmd.env(name, value);
    }
    for name in &launch.remove_env {
        cmd.env_remove(name);
    }
    match crate::spawn::spawn_tree_tied(&mut cmd) {
        Ok(tree) => {
            *server.lock() = Some(Server { run, tree });
            watch_for_exit(run, server.clone(), events.clone());
        }
        Err(e) => {
            tracing::warn!("Could not start laya-serve as {:?}: {}", launch.program, e);
            let _ = events.send(Event::SpawnFailed { run });
        }
    }
}

/// Reports `Exited` once server `run` exits on its own. It stops looking once the server has
/// been taken away to be killed.
fn watch_for_exit(run: u64, server: ServerSlot, events: UnboundedSender<Event>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(EXIT_POLL_EVERY).await;
            let exited = match server.lock().as_mut() {
                Some(live) if live.run == run => !matches!(live.tree.child().try_wait(), Ok(None)),
                _ => return,
            };
            if exited {
                let _ = events.send(Event::Exited { run });
                return;
            }
        }
    });
}

/// Hard-kills server `run` and its whole tree, and reports `Killed` once it is gone or after
/// `wait`, whichever is first.
fn kill(run: u64, wait: Duration, server: &ServerSlot, events: &UnboundedSender<Event>) {
    let taken = server.lock().take_if(|live| live.run == run);
    let events = events.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(mut server) = taken {
            let killing = tokio::task::spawn_blocking(move || server.tree.kill());
            let _ = tokio::time::timeout(wait, killing).await;
        }
        let _ = events.send(Event::Killed { run });
    });
}

/// Whether anything accepts a connection on loopback `port`. A connect that hangs counts as a
/// listener, so the identity check decides what it is.
async fn is_listening(port: u16) -> bool {
    match tokio::time::timeout(PORT_CHECK_TIMEOUT, tokio::net::TcpStream::connect(("127.0.0.1", port))).await {
        Ok(Ok(_)) => true,
        Ok(Err(_)) => false,
        Err(_) => true,
    }
}

/// `GET path` on loopback `port`: the status and at most `MAX_OPENAPI_BYTES` of body. Nothing is
/// sent but the path, and a redirect is not followed. The caller bounds the whole call in time.
async fn get(port: u16, path: &str) -> Result<(u16, Bytes), String> {
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::TcpStream::connect(("127.0.0.1", port)))
        .await
        .map_err(|_| "connecting timed out".to_string())?
        .map_err(|e| e.to_string())?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(|e| e.to_string())?;
    tokio::spawn(connection);
    let request = Request::get(path)
        .header("host", format!("127.0.0.1:{}", port))
        .body(Empty::<Bytes>::new())
        .map_err(|e| e.to_string())?;
    let response = sender.send_request(request).await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    let body = Limited::new(response.into_body(), MAX_OPENAPI_BYTES).collect().await.map_err(|e| e.to_string())?;
    Ok((status, body.to_bytes()))
}

#[cfg(test)]
mod tests {
    use super::super::core::LocalSnapshot;
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    /// How long a test waits for the driver to reach a state, on a loaded machine.
    const WAIT: Duration = Duration::from_secs(20);

    /// A connection started on `port` with running the local Laya on, and the snapshots it emits.
    fn start_on(port: u16) -> (SystemOne, mpsc::Receiver<Snapshot>) {
        let (sender, snapshots) = mpsc::channel();
        let connection = SystemOne::start(Config { run_local_laya: true, port, ..Config::default() }, move |snapshot| {
            let _ = sender.send(snapshot);
        });
        (connection, snapshots)
    }

    /// Waits for a snapshot whose local state is `want`.
    fn wait_for(snapshots: &mpsc::Receiver<Snapshot>, want: LocalSnapshot) -> Snapshot {
        let deadline = std::time::Instant::now() + WAIT;
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match snapshots.recv_timeout(left) {
                Ok(snapshot) if snapshot.local == want => return snapshot,
                Ok(_) => continue,
                Err(_) => panic!("never reached {want:?}"),
            }
        }
    }

    /// Serves `openapi` at `/openapi.json` and `200` at `/health` on a loopback port of its own,
    /// on a thread that lives as long as the test process.
    fn serve(openapi: &'static str) -> u16 {
        use axum::routing::get;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(async move {
                let app = axum::Router::new()
                    .route("/openapi.json", get(move || async move { ([("content-type", "application/json")], openapi) }))
                    .route("/health", get(|| async { "{\"status\":\"ok\"}" }));
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, app).await.unwrap();
            });
        });
        port
    }

    const LAYA_OPENAPI: &str =
        r#"{"openapi":"3.1.0","info":{"title":"laya-serve","version":"0.6.0"},"paths":{"/health":{},"/v1/systemone":{}}}"#;

    #[test]
    fn a_running_laya_serve_is_adopted() {
        let port = serve(LAYA_OPENAPI);
        let (connection, snapshots) = start_on(port);
        let snapshot = wait_for(&snapshots, LocalSnapshot::Adopted);
        assert_eq!(snapshot.port, port);
        assert!(snapshot.run_local_laya);
        assert_eq!(connection.snapshot().local, LocalSnapshot::Adopted);
    }

    #[test]
    fn another_program_on_the_port_is_port_taken() {
        let port = serve(r#"{"info":{"title":"Some other API"},"paths":{}}"#);
        let (_connection, snapshots) = start_on(port);
        wait_for(&snapshots, LocalSnapshot::PortTaken);
    }

    // The server Quay starts, against the fake `laya-serve` (`fake_laya_serve.mjs`) on a real
    // socket and a real process tree.

    /// A loopback port nothing listens on right now.
    fn free_port() -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    }

    /// The Command that runs the fake `laya-serve` under Node with `flags`.
    fn fake_command(flags: &str) -> String {
        let fake = concat!(env!("CARGO_MANIFEST_DIR"), "/src/slices/system_one/fake_laya_serve.mjs");
        format!(r#"node "{fake}" {flags}"#)
    }

    /// A connection started with running on, on `port`, running `command` with `models`.
    fn start_with(port: u16, command: String, models: &str) -> (SystemOne, mpsc::Receiver<Snapshot>) {
        let (sender, snapshots) = mpsc::channel();
        let config = Config { run_local_laya: true, port, command, models: models.to_string() };
        let connection = SystemOne::start(config, move |snapshot| {
            let _ = sender.send(snapshot);
        });
        (connection, snapshots)
    }

    fn accepts_connections(port: u16) -> bool {
        std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(5)).is_ok()
    }

    #[test]
    fn a_free_port_gets_a_server_of_quays_own_that_turning_it_off_kills() {
        let port = free_port();
        let dir = crate::test_support::TempDir::new("system-one-driver");
        let given = dir.join("laya-variables.json");
        let command = fake_command(&format!(r#"--slow-ms 1500 --env-out "{}""#, given.display()));
        let (connection, snapshots) = start_with(port, command, "english");

        let starting = wait_for_kind(&snapshots, "starting");
        assert!(matches!(starting.local, LocalSnapshot::Starting { .. }));
        wait_for(&snapshots, LocalSnapshot::Supervised);
        assert!(accepts_connections(port));

        let variables: serde_json::Value = serde_json::from_slice(&std::fs::read(&given).unwrap()).unwrap();
        assert_eq!(variables["LAYA_HOST"], "127.0.0.1");
        assert_eq!(variables["LAYA_PORT"], port.to_string());
        assert_eq!(variables["LAYA_MODELS"], "english");

        connection.settings_saved(Config { run_local_laya: false, port, command: String::new(), models: String::new() });
        wait_for(&snapshots, LocalSnapshot::Off);
        assert!(!accepts_connections(port), "the kill freed the port");
    }

    #[test]
    fn stopping_at_quay_exit_kills_the_server_it_started() {
        let port = free_port();
        let (connection, snapshots) = start_with(port, fake_command(""), "");
        wait_for(&snapshots, LocalSnapshot::Supervised);
        connection.stop_server();
        assert!(!accepts_connections(port), "the kill freed the port");
    }

    #[test]
    fn a_command_that_cannot_be_spawned_is_not_found() {
        let (_connection, snapshots) = start_with(free_port(), "quay-no-such-laya-serve-program".to_string(), "");
        wait_for(&snapshots, LocalSnapshot::NotFound);
    }

    #[test]
    fn a_server_that_exits_before_it_is_ready_shows_stopped() {
        let (_connection, snapshots) = start_with(free_port(), fake_command("--slow-ms 60000 --exit-ms 300"), "");
        wait_for(&snapshots, LocalSnapshot::Stopped);
    }

    /// Waits for a snapshot whose local state's `kind`, as the webview reads it, is `kind`.
    fn wait_for_kind(snapshots: &mpsc::Receiver<Snapshot>, kind: &str) -> Snapshot {
        let deadline = std::time::Instant::now() + WAIT;
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match snapshots.recv_timeout(left) {
                Ok(snapshot) if serde_json::to_value(snapshot.local).unwrap()["kind"] == kind => return snapshot,
                Ok(_) => continue,
                Err(_) => panic!("never reached {kind}"),
            }
        }
    }

    #[test]
    fn turning_it_off_is_reported() {
        let port = serve(LAYA_OPENAPI);
        let (connection, snapshots) = start_on(port);
        wait_for(&snapshots, LocalSnapshot::Adopted);
        connection.settings_saved(Config { run_local_laya: false, port, ..Config::default() });
        wait_for(&snapshots, LocalSnapshot::Off);
    }
}
