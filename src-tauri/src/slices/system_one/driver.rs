//! The System One connection's driver: it holds the core, feeds it events one at a time, and
//! runs the effects the core asks for against the real world (a loopback port check, `GET`s to
//! the local Laya, timers, the `laya-serve` process Quay starts and kills, the Jev key store and
//! the hosted Jev), feeding each result back in. It decides nothing itself, and only reads the
//! Jev key when the core asks for a key check.

use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Empty, Limited};
use hyper::body::Bytes;
use hyper::Request;
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use super::core::{transition, Config, Core, Effect, Event, Health, KeyCheck, Launch, Snapshot};
use super::hosted::HostedClient;
use crate::spawn::ProcessTree;
use super::identity::is_laya_serve;
use super::key::{parse_jev_key, CredentialManager, KeyStore};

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
    /// Where the Jev key lives. Only the key check and the key commands touch it.
    key_store: Arc<dyn KeyStore>,
    /// Held while settings are written, so two saves never interleave their read and write.
    saving: Arc<Mutex<()>>,
    server: ServerSlot,
}

impl SystemOne {
    /// Starts the connection on `config` on Quay's async runtime, calling `on_change` with each
    /// new snapshot.
    pub fn start(config: Config, on_change: impl Fn(Snapshot) + Send + Sync + 'static) -> SystemOne {
        SystemOne::start_with(config, Arc::new(CredentialManager), HostedClient::jev(), on_change)
    }

    /// Starts the connection on `config`, keeping the Jev key in `key_store` and checking it with
    /// `hosted`.
    pub fn start_with(
        config: Config,
        key_store: Arc<dyn KeyStore>,
        hosted: HostedClient,
        on_change: impl Fn(Snapshot) + Send + Sync + 'static,
    ) -> SystemOne {
        let (events, mut inbox) = unbounded_channel();
        let snapshot = Arc::new(Mutex::new(Core::new().snapshot()));
        let server = ServerSlot::default();
        let connection = SystemOne {
            snapshot: snapshot.clone(),
            events: events.clone(),
            key_store: key_store.clone(),
            saving: Arc::default(),
            server: server.clone(),
        };
        let world = World { events: events.clone(), key_store, hosted };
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
                        effect => world.run(effect),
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

    /// Restart: a fresh start with the restart count reset. A server Quay started is killed
    /// first; an adopted one is only looked at again.
    pub fn restart(&self) {
        let _ = self.events.send(Event::RestartAsked);
    }

    /// Saves the Jev key as typed. A malformed key is refused with a message and never stored or
    /// sent; a well-formed one is stored, then checked once if the choice allows hosted.
    pub fn save_key(&self, typed: &str) -> Result<(), String> {
        let key = parse_jev_key(typed)?;
        let _saving = self.saving.lock();
        self.key_store.set(&key)?;
        let _ = self.events.send(Event::KeySaved);
        Ok(())
    }

    /// Checks the stored key again ("Check now"). Under local only, nothing happens.
    pub fn check_key(&self) {
        let _ = self.events.send(Event::CheckKeyAsked);
    }

    /// Deletes the stored key ("Remove key").
    pub fn remove_key(&self) -> Result<(), String> {
        let _saving = self.saving.lock();
        self.key_store.delete()?;
        let _ = self.events.send(Event::KeyRemoved);
        Ok(())
    }

    /// Hands the core settings just loaded or saved.
    pub fn settings_saved(&self, config: Config) {
        let _ = self.events.send(Event::SettingsSaved(config));
    }
}

/// What the driver runs effects against: the event inbox, the key store and the hosted client.
struct World {
    events: UnboundedSender<Event>,
    key_store: Arc<dyn KeyStore>,
    hosted: HostedClient,
}

impl World {
    /// Runs `effect` on a task of its own, sending its result back as an event.
    fn run(&self, effect: Effect) {
        let events = self.events.clone();
        let key_store = self.key_store.clone();
        let hosted = self.hosted.clone();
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
                    let health = match tokio::time::timeout(timeout, get(port, "/health")).await {
                        Ok(Ok((status, _))) if (200..300).contains(&status) => Health::Healthy,
                        Ok(Ok((401, _))) => Health::NeedsKey,
                        _ => Health::Missed,
                    };
                    Event::Probed { epoch, health }
                }
                Effect::ScheduleTimer { epoch, after, timer } => {
                    tokio::time::sleep(after).await;
                    Event::TimerFired { epoch, timer }
                }
                Effect::CheckKey { epoch } => Event::KeyChecked { epoch, found: check_key(key_store, &hosted).await },
                Effect::Spawn { .. } | Effect::Kill { .. } | Effect::EmitSnapshot => return,
            };
            let _ = events.send(event);
        });
    }
}

/// Reads the stored key and checks it with Jev. No key means nothing is sent; a key store that
/// can't be read counts as not checked.
async fn check_key(key_store: Arc<dyn KeyStore>, hosted: &HostedClient) -> KeyCheck {
    let stored = tokio::task::spawn_blocking(move || key_store.get()).await;
    let key = match stored {
        Ok(Ok(Some(key))) => key,
        Ok(Ok(None)) => return KeyCheck::NotSet,
        Ok(Err(message)) => {
            tracing::error!("{}", message);
            return KeyCheck::NotChecked;
        }
        Err(e) => {
            tracing::error!("Reading the Jev key stopped: {}", e);
            return KeyCheck::NotChecked;
        }
    };
    hosted.check_key(&key).await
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
    use super::super::core::{Choice, LocalSnapshot};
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
        let config = Config { run_local_laya: true, port, command, models: models.to_string(), choice: Choice::LocalOnly };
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

        connection.settings_saved(Config { run_local_laya: false, port, ..Config::default() });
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
    fn a_server_that_exits_before_it_is_ready_is_restarted_after_2_s() {
        let (_connection, snapshots) = start_with(free_port(), fake_command("--slow-ms 60000 --exit-ms 300"), "");
        wait_for(&snapshots, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
        wait_for_kind(&snapshots, "starting");
    }

    /// Tells the fake `laya-serve` on `port` to exit, as a crash would.
    fn tell_to_exit(port: u16) {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(b"POST /exit HTTP/1.1\r\nhost: 127.0.0.1\r\ncontent-length: 0\r\n\r\n").unwrap();
        let _ = stream.read(&mut [0; 64]);
    }

    #[test]
    fn a_server_told_to_exit_is_restarted() {
        let port = free_port();
        let (connection, snapshots) = start_with(port, fake_command(""), "");
        wait_for(&snapshots, LocalSnapshot::Supervised);

        tell_to_exit(port);
        wait_for(&snapshots, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
        wait_for_kind(&snapshots, "starting");
        wait_for(&snapshots, LocalSnapshot::Supervised);
        assert!(accepts_connections(port), "the restarted server answers on the port");

        connection.restart();
        wait_for(&snapshots, LocalSnapshot::Stopping);
        wait_for(&snapshots, LocalSnapshot::Supervised);
        connection.stop_server();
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

    // The Jev key, against a fake key store and a fake Jev on loopback.

    use super::super::core::JevKey;
    use super::super::hosted::HostedClient;
    use super::super::key::FakeKeyStore;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const KEY: &str = "ts-live-SECRET-0123456789";

    /// A fake Jev on a loopback port of its own: `GET /v1/models` answers `200` for `KEY`, `401`
    /// for any other bearer token, and counts the calls. A server that is down is a closed port.
    fn fake_jev() -> (u16, Arc<AtomicUsize>) {
        use axum::http::{HeaderMap, StatusCode};
        use axum::routing::get;
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(async move {
                let app = axum::Router::new().route(
                    "/v1/models",
                    get(move |headers: HeaderMap| async move {
                        counted.fetch_add(1, Ordering::SeqCst);
                        let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
                        if bearer == format!("Bearer {KEY}") { StatusCode::OK } else { StatusCode::UNAUTHORIZED }
                    }),
                );
                axum::serve(tokio::net::TcpListener::from_std(listener).unwrap(), app).await.unwrap();
            });
        });
        (port, calls)
    }

    fn closed_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    /// A connection with running the local Laya off, on `choice`, reading `store` and checking
    /// keys with the fake Jev on `jev_port`.
    fn start_with_key(choice: Choice, store: Arc<FakeKeyStore>, jev_port: u16) -> (SystemOne, mpsc::Receiver<Snapshot>) {
        let (sender, snapshots) = mpsc::channel();
        let hosted = HostedClient::loopback(jev_port, Duration::from_secs(5), Duration::from_secs(5));
        let connection =
            SystemOne::start_with(Config { run_local_laya: false, port: 8000, choice, ..Config::default() }, store, hosted, move |snapshot| {
                let _ = sender.send(snapshot);
            });
        (connection, snapshots)
    }

    /// Waits for a snapshot whose key state satisfies `want`.
    fn wait_for_key(snapshots: &mpsc::Receiver<Snapshot>, want: impl Fn(JevKey) -> bool) -> Snapshot {
        let deadline = std::time::Instant::now() + WAIT;
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match snapshots.recv_timeout(left) {
                Ok(snapshot) if want(snapshot.jev_key) => return snapshot,
                Ok(_) => continue,
                Err(_) => panic!("never reached the key state wanted"),
            }
        }
    }

    #[test]
    fn a_stored_key_jev_accepts_is_valid_with_the_check_time() {
        let (jev, calls) = fake_jev();
        let before = crate::dates::now_ms();
        let (_connection, snapshots) = start_with_key(Choice::HostedFirst, Arc::new(FakeKeyStore::holding(KEY)), jev);
        let snapshot = wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        let JevKey::Valid { checked_at } = snapshot.jev_key else { unreachable!() };
        assert!(checked_at >= before && checked_at <= crate::dates::now_ms());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_key_jev_refuses_is_rejected_and_kept() {
        let (jev, _) = fake_jev();
        let store = Arc::new(FakeKeyStore::holding("ts-wrong-key"));
        let (_connection, snapshots) = start_with_key(Choice::LocalFirst, store.clone(), jev);
        wait_for_key(&snapshots, |k| k == JevKey::Rejected);
        assert_eq!(store.held().as_deref(), Some("ts-wrong-key"));
    }

    #[test]
    fn no_stored_key_is_no_jev_key_and_nothing_is_sent() {
        let (jev, calls) = fake_jev();
        let (_connection, snapshots) = start_with_key(Choice::HostedFirst, Arc::new(FakeKeyStore::default()), jev);
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn jev_out_of_reach_is_not_checked_and_check_now_tries_again() {
        let (_connection, snapshots) = start_with_key(Choice::HostedFirst, Arc::new(FakeKeyStore::holding(KEY)), closed_port());
        wait_for_key(&snapshots, |k| k == JevKey::NotChecked);

        let (jev, calls) = fake_jev();
        let store = Arc::new(FakeKeyStore::holding(KEY));
        let (connection, snapshots) = start_with_key(Choice::HostedFirst, store, jev);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        connection.check_key();
        wait_for_key(&snapshots, |k| k == JevKey::Checking);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn saving_a_key_stores_it_trimmed_and_checks_it_once() {
        let (jev, calls) = fake_jev();
        let store = Arc::new(FakeKeyStore::default());
        let (connection, snapshots) = start_with_key(Choice::HostedFirst, store.clone(), jev);
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        connection.save_key(&format!("  {KEY}\n")).unwrap();
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        assert_eq!(store.held().as_deref(), Some(KEY));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_malformed_key_is_refused_before_it_is_stored_or_sent() {
        let (jev, calls) = fake_jev();
        let store = Arc::new(FakeKeyStore::default());
        let (connection, snapshots) = start_with_key(Choice::HostedFirst, store.clone(), jev);
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        let writes = store.writes();
        for typed in ["", "   ", "ts key with spaces", "ts-\u{7}bell", "ts-ключ"] {
            assert!(connection.save_key(typed).is_err(), "{typed:?}");
        }
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(store.writes(), writes, "nothing was stored");
        assert_eq!(store.held(), None);
        assert_eq!(calls.load(Ordering::SeqCst), 0, "nothing was sent");
    }

    #[test]
    fn local_only_never_reads_or_checks_the_key() {
        let (jev, calls) = fake_jev();
        let store = Arc::new(FakeKeyStore::holding(KEY));
        let (connection, snapshots) = start_with_key(Choice::LocalOnly, store.clone(), jev);
        connection.save_key("ts-another-key").unwrap();
        wait_for_key(&snapshots, |k| k == JevKey::Saved);
        connection.check_key();
        connection.remove_key().unwrap();
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(store.reads(), 0, "the key was read under local only");
        assert_eq!(calls.load(Ordering::SeqCst), 0, "the key was checked under local only");
    }

    #[test]
    fn remove_key_deletes_it() {
        let (jev, _) = fake_jev();
        let store = Arc::new(FakeKeyStore::holding(KEY));
        let (connection, snapshots) = start_with_key(Choice::HostedFirst, store.clone(), jev);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        connection.remove_key().unwrap();
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        assert_eq!(store.held(), None);
    }

    #[test]
    fn no_ipc_reply_or_snapshot_carries_the_key() {
        let (jev, _) = fake_jev();
        let store = Arc::new(FakeKeyStore::default());
        let (connection, snapshots) = start_with_key(Choice::HostedFirst, store, jev);
        let mut replies: Vec<String> = Vec::new();
        let mut reply = |value: serde_json::Value| replies.push(value.to_string());

        reply(serde_json::to_value(connection.save_key(KEY)).unwrap());
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        reply(serde_json::to_value(connection.snapshot()).unwrap());
        connection.check_key();
        // A refused key whose text holds the real key, and a store that fails, answer with
        // messages that name neither.
        reply(serde_json::to_value(connection.save_key(&format!("{KEY} {KEY}"))).unwrap());
        let failing = Arc::new(FakeKeyStore::failing("Credential Manager is locked"));
        let (broken, _) = start_with_key(Choice::HostedFirst, failing, jev);
        reply(serde_json::to_value(broken.save_key(KEY)).unwrap());
        reply(serde_json::to_value(broken.remove_key()).unwrap());
        reply(serde_json::to_value(connection.remove_key()).unwrap());
        wait_for_key(&snapshots, |k| k == JevKey::NotSet);
        reply(serde_json::to_value(connection.snapshot()).unwrap());
        while let Ok(snapshot) = snapshots.try_recv() {
            reply(serde_json::to_value(snapshot).unwrap());
        }

        assert!(replies.len() >= 7);
        for reply in &replies {
            assert!(!reply.contains("SECRET"), "an IPC reply carries the key: {reply}");
        }
    }
}
