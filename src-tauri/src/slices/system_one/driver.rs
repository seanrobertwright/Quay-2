//! The System One connection's driver: it holds the core, feeds it events one at a time, and
//! runs the effects the core asks for against the real world (a loopback port check, `GET`s to
//! the local Laya, timers, the `laya-serve` process Quay starts and kills, the Jev key store and
//! the hosted Jev), feeding each result back in. It decides nothing itself, and only reads the
//! Jev key when the core asks for a key check.
//!
//! The output of the server Quay starts goes to `laya-serve.log` (see `server_log`), and the
//! last lines it wrote to stderr go back to the core with the kill that follows any end of it.
//!
//! It also makes the ask call for later features: [`SystemOne::ask`] follows the core's routing
//! rule, call by call, and tells the core what each call got.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use http_body_util::Full;
use hyper::body::Bytes;
use hyper::{Method, Request};
use parking_lot::Mutex;
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use super::ask::{ended, AskOutcome, AskRequest, CallResult, ASK_PATH, LAYA_ASK_TIMEOUT};
use super::core::{transition, Backend, Call, Config, Core, Effect, Event, Health, KeyCheck, Launch, Snapshot, Step};
use super::hosted::{send, HostedClient};
use crate::spawn::ProcessTree;
use super::identity::is_laya_serve;
use super::key::{parse_jev_key, CredentialManager, KeyStore};
use super::project_mark;
use super::server_log::{LastLines, ServerLog};

/// How long connecting to the local Laya's port may take once it is known to listen.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the port check waits for a connection. Windows takes about 2 s to refuse one on a
/// free loopback port, so this is longer than that.
const PORT_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the identity check's whole `GET /openapi.json` may take.
const IDENTITY_TIMEOUT: Duration = Duration::from_secs(5);

/// How often Quay looks at whether a server it started has exited.
const EXIT_POLL_EVERY: Duration = Duration::from_millis(250);
/// How long, after a kill, Quay waits for the last of the server's output to reach the log.
const DRAIN_WAIT: Duration = Duration::from_secs(1);
/// The longest line of the server's output Quay keeps whole; a longer one is split.
const MAX_LINE_BYTES: u64 = 4096;

/// The `laya-serve` Quay started, and the `run` the core knows it by.
struct Server {
    run: u64,
    tree: ProcessTree,
    /// The last lines it wrote to stderr.
    tail: Arc<Mutex<LastLines>>,
    /// The threads copying its stdout and stderr to the log; they end when the pipes close.
    readers: Vec<std::thread::JoinHandle<()>>,
}

/// `laya-serve.log`, shared by the readers of the server's output and the stops that write to it.
type Log = Arc<Mutex<ServerLog>>;

/// Where the server Quay started is kept, if one runs.
type ServerSlot = Arc<Mutex<Option<Server>>>;

/// Whether a project folder is a Local-only project.
type ProjectMark = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

/// Whether `project` is a Local-only project, by the marker file in it or a folder above it. A
/// lookup that fails counts as marked.
fn marked_on_disk(project: &Path) -> bool {
    project_mark::look_up(project).is_marked()
}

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
    log: Log,
    /// The hosted Jev client, for the key check and for asks.
    hosted: HostedClient,
    project_mark: ProjectMark,
}

impl SystemOne {
    /// Starts the connection on `config` on Quay's async runtime, calling `on_change` with each
    /// new snapshot. The server Quay starts logs to `laya-serve.log` in Quay's logs folder.
    pub fn start(config: Config, on_change: impl Fn(Snapshot) + Send + Sync + 'static) -> SystemOne {
        SystemOne::start_with(config, Arc::new(CredentialManager), HostedClient::jev(), crate::slices::logging::logs_dir(), on_change)
    }

    /// Starts the connection on `config`, keeping the Jev key in `key_store`, checking it with
    /// `hosted`, and writing the output of the server Quay starts to `laya-serve.log` in `log_dir`.
    pub fn start_with(
        config: Config,
        key_store: Arc<dyn KeyStore>,
        hosted: HostedClient,
        log_dir: PathBuf,
        on_change: impl Fn(Snapshot) + Send + Sync + 'static,
    ) -> SystemOne {
        let (events, mut inbox) = unbounded_channel();
        let snapshot = Arc::new(Mutex::new(Core::new().snapshot()));
        let server = ServerSlot::default();
        let log: Log = Arc::new(Mutex::new(ServerLog::open(&log_dir)));
        let connection = SystemOne {
            snapshot: snapshot.clone(),
            events: events.clone(),
            key_store: key_store.clone(),
            saving: Arc::default(),
            server: server.clone(),
            log: log.clone(),
            hosted: hosted.clone(),
            project_mark: Arc::new(marked_on_disk),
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
                        Effect::Spawn { run, launch } => spawn(run, &launch, &server, &log, &events),
                        Effect::Kill { run, wait } => kill(run, wait, &server, &log, &events),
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

    /// Hard-kills the server Quay started, and everything it started, waits for it to be gone,
    /// and logs the stop. For Quay's exit; the job object it runs in ends it too if Quay crashes.
    pub fn stop_server(&self) {
        let taken = self.server.lock().take();
        if let Some(server) = taken {
            end(server, &self.log);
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

    /// This connection, with `mark` saying which projects are Local-only projects.
    #[cfg(test)]
    pub fn with_project_mark(self, mark: impl Fn(&Path) -> bool + Send + Sync + 'static) -> SystemOne {
        SystemOne { project_mark: Arc::new(mark), ..self }
    }

    /// Asks System One `request` on behalf of `project`: the answers, with the backend that gave
    /// them, or why there are none. The backend, its address and the key are chosen here, by the
    /// routing rule over the latest snapshot: a call to the local Laya goes to loopback with no
    /// key, and only a call to Jev reads the key. Each call's result goes to the core, so a failed
    /// call to the local Laya probes it at once and the status item shows what the asks found.
    pub async fn ask(&self, project: &Path, request: &AskRequest) -> AskOutcome {
        let routing = self.snapshot().routing((self.project_mark)(project));
        let body = request.body();
        let mut unavailable = Vec::new();
        loop {
            let call = match routing.next_step(&unavailable) {
                Step::Call(call) => call,
                Step::Unavailable => return AskOutcome::Unavailable,
                Step::Busy => return AskOutcome::Busy,
                Step::Refused { by, laya } => return AskOutcome::Refused { by, laya },
            };
            let (backend, result) = match call {
                Call::Laya { port } => (Backend::Laya, ask_laya(port, body.clone()).await),
                Call::Jev => (Backend::Jev, self.ask_jev(body.clone()).await),
            };
            let reply = result.reply();
            let _ = self.events.send(Event::Asked { backend, reply });
            match ended(backend, result) {
                Ok(outcome) => return outcome,
                Err(why) => unavailable.push((backend, why)),
            }
        }
    }

    /// Asks Jev with the stored key. A key that can't be read counts as Jev out of reach, and
    /// nothing is sent.
    async fn ask_jev(&self, body: Bytes) -> CallResult {
        let key_store = self.key_store.clone();
        let key = match tokio::task::spawn_blocking(move || key_store.get()).await {
            Ok(Ok(Some(key))) => key,
            Ok(Ok(None)) => return CallResult::Unreachable,
            Ok(Err(message)) => {
                tracing::error!("{}", message);
                return CallResult::Unreachable;
            }
            Err(e) => {
                tracing::error!("Reading the Jev key stopped: {}", e);
                return CallResult::Unreachable;
            }
        };
        CallResult::from_jev(self.hosted.post_json(ASK_PATH, &key, body).await)
    }
}

/// Asks the local Laya on loopback `port`, with no key.
async fn ask_laya(port: u16, body: Bytes) -> CallResult {
    let result = match tokio::time::timeout(LAYA_ASK_TIMEOUT, request(port, Method::POST, ASK_PATH, body)).await {
        Ok(result) => result,
        Err(_) => Err("no answer in time".to_string()),
    };
    CallResult::from_laya(result)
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
                Effect::Probe { epoch, port, timeout } => Event::Probed { epoch, health: probe(port, timeout).await },
                Effect::ProbeNow { epoch, port, timeout } => Event::ProbedNow { epoch, health: probe(port, timeout).await },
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

/// What `GET /health` on loopback `port` finds within `timeout`.
async fn probe(port: u16, timeout: Duration) -> Health {
    match tokio::time::timeout(timeout, get(port, "/health")).await {
        Ok(Ok((status, _))) if (200..300).contains(&status) => Health::Healthy,
        Ok(Ok((401, _))) => Health::NeedsKey,
        _ => Health::Missed,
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

/// Starts `launch` as server `run`, tied to Quay and with no console window, logging the start
/// and copying its output to the log, and watches it for an exit. A program that can't be
/// started is reported as `SpawnFailed`.
fn spawn(run: u64, launch: &Launch, server: &ServerSlot, log: &Log, events: &UnboundedSender<Event>) {
    log.lock().started(crate::dates::now_ms(), launch);
    let mut cmd = crate::spawn::hidden_command(&launch.program);
    cmd.args(&launch.args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    for (name, value) in &launch.set_env {
        cmd.env(name, value);
    }
    for name in &launch.remove_env {
        cmd.env_remove(name);
    }
    match crate::spawn::spawn_tree_tied(&mut cmd) {
        Ok(mut tree) => {
            let tail = Arc::new(Mutex::new(LastLines::default()));
            let mut readers = Vec::new();
            if let Some(stdout) = tree.child().stdout.take() {
                readers.push(copy_to_log(stdout, log.clone(), None));
            }
            if let Some(stderr) = tree.child().stderr.take() {
                readers.push(copy_to_log(stderr, log.clone(), Some(tail.clone())));
            }
            *server.lock() = Some(Server { run, tree, tail, readers });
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

/// Hard-kills server `run` and its whole tree, and reports `Killed`, with the last lines it wrote
/// to stderr, once it is gone or after `wait`, whichever is first.
fn kill(run: u64, wait: Duration, server: &ServerSlot, log: &Log, events: &UnboundedSender<Event>) {
    let taken = server.lock().take_if(|live| live.run == run);
    let events = events.clone();
    let log = log.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_errors = Vec::new();
        if let Some(server) = taken {
            let tail = server.tail.clone();
            let killing = tokio::task::spawn_blocking(move || end(server, &log));
            let _ = tokio::time::timeout(wait, killing).await;
            last_errors = tail.lock().lines();
        }
        let _ = events.send(Event::Killed { run, last_errors });
    });
}

/// Hard-kills `server` and its whole tree, waits up to `DRAIN_WAIT` for the rest of its output to
/// reach the log, then logs how it ended: an exit of its own with its code, or a stop by Quay.
fn end(mut server: Server, log: &Log) {
    let exited = server.tree.child().try_wait().ok().flatten();
    server.tree.kill();
    let deadline = std::time::Instant::now() + DRAIN_WAIT;
    while server.readers.iter().any(|reader| !reader.is_finished()) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let now = crate::dates::now_ms();
    match exited {
        Some(status) => log.lock().exited(now, status.code()),
        None => log.lock().stopped_by_quay(now),
    }
}

/// Copies `pipe`, a stream of the server's output, to the log line by line on a thread of its
/// own, until the pipe closes. Lines the log keeps go to `tail` too, when given. A line longer
/// than `MAX_LINE_BYTES` is split, and bytes that aren't UTF-8 are replaced.
fn copy_to_log(pipe: impl Read + Send + 'static, log: Log, tail: Option<Arc<Mutex<LastLines>>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(pipe);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match (&mut reader).take(MAX_LINE_BYTES).read_until(b'\n', &mut bytes) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let text = String::from_utf8_lossy(&bytes);
            let line = text.trim_end_matches(['\r', '\n']);
            let kept = log.lock().output(line);
            if let (true, Some(tail)) = (kept, &tail) {
                tail.lock().push(line);
            }
        }
    })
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

/// `GET path` on loopback `port`: the status and at most `hosted::MAX_BODY_BYTES` of body. Nothing is
/// sent but the path, and a redirect is not followed. The caller bounds the whole call in time.
async fn get(port: u16, path: &str) -> Result<(u16, Bytes), String> {
    request(port, Method::GET, path, Bytes::new()).await
}

/// `method path` on loopback `port` with `body` (JSON when not empty) and no key: the status and
/// at most `hosted::MAX_BODY_BYTES` of body. A redirect is not followed. The caller bounds the whole call
/// in time.
async fn request(port: u16, method: Method, path: &str, body: Bytes) -> Result<(u16, Bytes), String> {
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::TcpStream::connect(("127.0.0.1", port)))
        .await
        .map_err(|_| "connecting timed out".to_string())?
        .map_err(|e| e.to_string())?;
    let mut request = Request::builder().method(method).uri(path).header("host", format!("127.0.0.1:{}", port));
    if !body.is_empty() {
        request = request.header("content-type", "application/json");
    }
    let request = request.body(Full::new(body)).map_err(|e| e.to_string())?;
    send(stream, request, true).await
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

    // laya-serve.log, written to a folder of the test's own.

    use super::super::server_log::LOG_FILE;

    /// A connection started with running on, on `port`, running `command`, logging to `dir`.
    fn start_logging(port: u16, command: String, dir: &std::path::Path) -> (SystemOne, mpsc::Receiver<Snapshot>) {
        let (sender, snapshots) = mpsc::channel();
        let config = Config { run_local_laya: true, port, command, ..Config::default() };
        let hosted = HostedClient::loopback(closed_port(), Duration::from_secs(5), Duration::from_secs(5));
        let connection =
            SystemOne::start_with(config, Arc::new(FakeKeyStore::default()), hosted, dir.to_path_buf(), move |snapshot| {
                let _ = sender.send(snapshot);
            });
        (connection, snapshots)
    }

    /// `GET path` on loopback `port` from the test, as Quay's probe does for `/health`, and the
    /// reply's status line.
    fn get_from_test(port: u16, path: &str) -> String {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        reply.lines().next().unwrap_or_default().to_string()
    }

    /// The text of `laya-serve.log` in `dir` once it holds `wanted`, or a panic naming what it held.
    fn log_once_it_holds(dir: &std::path::Path, wanted: &str) -> String {
        let deadline = std::time::Instant::now() + WAIT;
        loop {
            let text = std::fs::read_to_string(dir.join(LOG_FILE)).unwrap_or_default();
            if text.contains(wanted) {
                return text;
            }
            assert!(std::time::Instant::now() < deadline, "{wanted:?} never reached the log: {text}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn a_failed_start_shows_the_last_20_error_lines_and_logs_them() {
        let dir = crate::test_support::TempDir::new("system-one-failed-start");
        let port = free_port();
        let (_connection, snapshots) = start_logging(port, fake_command("--slow-ms 60000 --stderr-lines 25 --exit-ms 300"), &dir);

        // The failed start is killed, and Quay waits to restart it with its error lines on show
        let failed = wait_for(&snapshots, LocalSnapshot::Restarting { attempt: 1, wait_secs: 2 });
        let want: Vec<String> = (6..=25).map(|i| format!("fake laya-serve error {i}")).collect();
        assert_eq!(failed.last_errors, want);

        let text = log_once_it_holds(&dir, "exited with code 3");
        let header = text.lines().next().unwrap();
        assert!(header.contains("started on port") && header.contains(&port.to_string()) && header.contains("fake_laya_serve.mjs"), "{text}");
        assert!(text.contains("fake laya-serve error 1\n") && text.contains("fake laya-serve error 25\n"), "{text}");
        assert!(!text.contains("stopped by Quay"), "an exit of its own is no stop by Quay: {text}");
    }

    #[test]
    fn a_stop_by_quay_is_logged_after_the_header_and_probe_lines_are_left_out() {
        let dir = crate::test_support::TempDir::new("system-one-stop-log");
        let port = free_port();
        let (connection, snapshots) = start_logging(port, fake_command(""), &dir);
        wait_for(&snapshots, LocalSnapshot::Supervised);
        let ready = log_once_it_holds(&dir, "GET /openapi.json");
        assert_eq!(get_from_test(port, "/health"), "HTTP/1.1 200 OK");
        // The server writes its access lines in order, so once the next request's line is in the
        // log, the probe's would be too had it been kept.
        assert_eq!(get_from_test(port, "/no-such-route"), "HTTP/1.1 404 Not Found");
        log_once_it_holds(&dir, "GET /no-such-route");

        connection.settings_saved(Config { run_local_laya: false, port, ..Config::default() });
        let off = wait_for(&snapshots, LocalSnapshot::Off);
        assert!(off.last_errors.is_empty());

        let text = log_once_it_holds(&dir, "stopped by Quay");
        assert!(text.lines().next().unwrap().contains("started on port"), "{text}");
        assert!(text.lines().last().unwrap().contains("stopped by Quay"), "{text}");
        assert!(text.starts_with(&ready), "{text}");
        assert!(!text.contains("/health"), "a probe line reached the log: {text}");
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
        let log_dir = crate::slices::logging::logs_dir();
        let connection =
            SystemOne::start_with(Config { run_local_laya: false, port: 8000, choice, ..Config::default() }, store, hosted, log_dir, move |snapshot| {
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

    // The ask call, against the fake `laya-serve` and a fake Jev on real sockets.

    use super::super::ask::{AskOutcome, AskRequest, ASK_MODEL};
    use super::super::core::{Backend, RefusedBy, Unavailability};

    /// Two questions keyed by id, as a caller sends them.
    fn two_questions() -> AskRequest {
        let questions = serde_json::json!({
            "is-test": { "type": "noul", "text": "Is this a test?" },
            "which": { "type": "choice", "text": "Which one?", "options": ["a", "b"] },
        });
        AskRequest { state: "A test state.".to_string(), questions: questions.as_object().unwrap().clone() }
    }

    /// The answers of an ask that answered, and the backend that did.
    fn answered(outcome: AskOutcome) -> (Backend, serde_json::Value, serde_json::Value) {
        match outcome {
            AskOutcome::Answered { backend, answers, usage } => (backend, answers, usage),
            other => panic!("no answers: {other:?}"),
        }
    }

    /// A fake Jev on a loopback port of its own that answers `GET /v1/models` and
    /// `POST /v1/systemone` with `status` for `KEY`, and `401` for any other bearer token. It
    /// counts the asks it got.
    fn fake_jev_answering(status: u16) -> (u16, Arc<AtomicUsize>) {
        use axum::http::{HeaderMap, StatusCode};
        use axum::routing::{get, post};
        let asks = Arc::new(AtomicUsize::new(0));
        let counted = asks.clone();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let keyed = |headers: &HeaderMap| headers.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {KEY}"));
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(async move {
                let app = axum::Router::new()
                    .route("/v1/models", get(move |headers: HeaderMap| async move { if keyed(&headers) { StatusCode::OK } else { StatusCode::UNAUTHORIZED } }))
                    .route(
                        "/v1/systemone",
                        post(move |headers: HeaderMap, body: axum::body::Bytes| async move {
                            counted.fetch_add(1, Ordering::SeqCst);
                            if !keyed(&headers) {
                                return (StatusCode::UNAUTHORIZED, String::new());
                            }
                            let request: serde_json::Value = serde_json::from_slice(&body).unwrap();
                            let ids: Vec<String> = request["questions"].as_object().unwrap().keys().cloned().collect();
                            let answers: serde_json::Map<String, serde_json::Value> =
                                ids.into_iter().map(|id| (id, serde_json::json!({ "jev": true }))).collect();
                            let reply = serde_json::json!({ "model": "jev-1.14.0", "answers": answers, "usage": { "model": request["model"] } });
                            (StatusCode::from_u16(status).unwrap(), reply.to_string())
                        }),
                    );
                axum::serve(tokio::net::TcpListener::from_std(listener).unwrap(), app).await.unwrap();
            });
        });
        (port, asks)
    }

    /// A connection on `config`, holding `KEY`, asking the fake Jev on `jev_port`, for which no
    /// project is a Local-only project.
    fn start_asking(config: Config, jev_port: u16) -> (SystemOne, mpsc::Receiver<Snapshot>) {
        let (sender, snapshots) = mpsc::channel();
        let hosted = HostedClient::loopback(jev_port, Duration::from_secs(5), Duration::from_secs(5));
        let dir = crate::slices::logging::logs_dir();
        let connection = SystemOne::start_with(config, Arc::new(FakeKeyStore::holding(KEY)), hosted, dir, move |snapshot| {
            let _ = sender.send(snapshot);
        })
        .with_project_mark(|_| false);
        (connection, snapshots)
    }

    /// Waits for a snapshot that satisfies `want`.
    fn wait_until(snapshots: &mpsc::Receiver<Snapshot>, want: impl Fn(&Snapshot) -> bool) -> Snapshot {
        let deadline = std::time::Instant::now() + WAIT;
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match snapshots.recv_timeout(left) {
                Ok(snapshot) if want(&snapshot) => return snapshot,
                Ok(_) => continue,
                Err(_) => panic!("never reached the state wanted"),
            }
        }
    }

    fn ask(connection: &SystemOne, request: &AskRequest) -> AskOutcome {
        tauri::async_runtime::block_on(connection.ask(std::path::Path::new("C:/work/some-project"), request))
    }

    #[test]
    fn an_ask_through_the_fake_laya_serve_returns_its_answers_and_never_the_key() {
        let (jev, jev_asks) = fake_jev_answering(200);
        let port = free_port();
        let config = Config { run_local_laya: true, port, command: fake_command(""), choice: Choice::LocalFirst, ..Config::default() };
        let (connection, snapshots) = start_asking(config, jev);
        wait_until(&snapshots, |s| s.local == LocalSnapshot::Supervised && matches!(s.jev_key, JevKey::Valid { .. }));

        let (backend, answers, usage) = answered(ask(&connection, &two_questions()));
        assert_eq!(backend, Backend::Laya);
        assert_eq!(answers, serde_json::json!({ "is-test": { "fake": true }, "which": { "fake": true } }));
        assert_eq!(usage["model"], ASK_MODEL, "every request names the model");
        assert_eq!(usage["authorization_seen"], false, "a key was sent to the Laya address");
        assert_eq!(jev_asks.load(Ordering::SeqCst), 0);
        connection.stop_server();
    }

    #[test]
    fn an_ask_under_hosted_first_goes_to_the_faked_jev_with_the_key() {
        let (jev, jev_asks) = fake_jev_answering(200);
        let config = Config { run_local_laya: false, choice: Choice::HostedFirst, ..Config::default() };
        let (connection, snapshots) = start_asking(config, jev);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));

        let (backend, answers, usage) = answered(ask(&connection, &two_questions()));
        assert_eq!(backend, Backend::Jev);
        assert_eq!(answers, serde_json::json!({ "is-test": { "jev": true }, "which": { "jev": true } }));
        assert_eq!(usage["model"], ASK_MODEL);
        assert_eq!(jev_asks.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_busy_laya_under_local_first_hands_the_ask_to_jev_and_shows_busy() {
        let (jev, jev_asks) = fake_jev_answering(200);
        let port = free_port();
        let config = Config { run_local_laya: true, port, command: fake_command("--busy"), choice: Choice::LocalFirst, ..Config::default() };
        let (connection, snapshots) = start_asking(config, jev);
        wait_until(&snapshots, |s| s.local == LocalSnapshot::Supervised && matches!(s.jev_key, JevKey::Valid { .. }));

        let (backend, _, _) = answered(ask(&connection, &two_questions()));
        assert_eq!(backend, Backend::Jev);
        assert_eq!(jev_asks.load(Ordering::SeqCst), 1);
        assert!(connection.snapshot().laya_busy);
        connection.stop_server();
    }

    #[test]
    fn busy_and_unreachable_backends_come_back_typed_and_a_failed_answer_is_not_asked_again() {
        // Jev busy (529) with no local Laya: busy.
        let (jev, _) = fake_jev_answering(529);
        let (connection, snapshots) = start_asking(Config { choice: Choice::HostedFirst, ..Config::default() }, jev);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        assert_eq!(ask(&connection, &two_questions()), AskOutcome::Busy);

        // Jev answering 500 under local first with the local Laya off: failed, asked once.
        let (jev, jev_asks) = fake_jev_answering(500);
        let (connection, snapshots) = start_asking(Config { choice: Choice::LocalFirst, ..Config::default() }, jev);
        wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
        assert!(matches!(ask(&connection, &two_questions()), AskOutcome::Failed { backend: Backend::Jev, .. }));
        assert_eq!(jev_asks.load(Ordering::SeqCst), 1);

        // Local only with nothing on the port: refused by the choice, the local Laya unreachable.
        let (connection, _) = start_asking(Config::default(), jev);
        assert_eq!(ask(&connection, &two_questions()), AskOutcome::Refused { by: RefusedBy::Choice, laya: Unavailability::Unreachable });
        assert_eq!(jev_asks.load(Ordering::SeqCst), 1, "local only asked Jev");
    }

    #[test]
    fn a_project_with_the_marker_file_never_reaches_jev_and_one_without_it_does() {
        let dir = crate::test_support::TempDir::new("system-one-mark");
        let marked = dir.join("client");
        let unmarked = dir.join("own");
        std::fs::create_dir_all(marked.join("repo")).unwrap();
        std::fs::create_dir_all(&unmarked).unwrap();
        project_mark::set_mark(&marked, true).unwrap();

        for choice in [Choice::HostedFirst, Choice::LocalFirst] {
            let (jev, jev_asks) = fake_jev_answering(200);
            let (sender, snapshots) = mpsc::channel();
            let hosted = HostedClient::loopback(jev, Duration::from_secs(5), Duration::from_secs(5));
            let config = Config { choice, ..Config::default() };
            let connection =
                SystemOne::start_with(config, Arc::new(FakeKeyStore::holding(KEY)), hosted, crate::slices::logging::logs_dir(), move |s| {
                    let _ = sender.send(s);
                });
            wait_for_key(&snapshots, |k| matches!(k, JevKey::Valid { .. }));
            let asked = |project: &Path| tauri::async_runtime::block_on(connection.ask(project, &two_questions()));

            let refused = AskOutcome::Refused { by: RefusedBy::Project, laya: Unavailability::Unreachable };
            assert_eq!(asked(&marked), refused, "{choice:?}: own mark");
            assert_eq!(asked(&marked.join("repo")), refused, "{choice:?}: a parent folder's mark");
            assert_eq!(jev_asks.load(Ordering::SeqCst), 0, "{choice:?}: a marked project reached Jev");
            assert!(matches!(asked(&unmarked), AskOutcome::Answered { backend: Backend::Jev, .. }), "{choice:?}");
            assert_eq!(jev_asks.load(Ordering::SeqCst), 1);
        }
    }
}
