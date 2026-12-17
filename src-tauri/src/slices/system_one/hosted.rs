//! The client for the hosted Jev. It talks only to `https://api.typesafe.ai`, over rustls with
//! the Mozilla roots, with a connect timeout and a total timeout, and never follows a redirect:
//! a `3xx` is an error, so the key never goes anywhere but Jev. `TYPESAFE_BASE_URL` is never read.
//!
//! The hyper client Quay already has for the local Laya speaks plain HTTP on loopback; this one
//! sits beside it and adds TLS.

use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE, HOST, USER_AGENT};
use hyper::{Method, Request};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_rustls::rustls;

use super::core::KeyCheck;

/// The only host hosted calls go to.
pub const JEV_HOST: &str = "api.typesafe.ai";
/// How long the TCP connect and TLS handshake may take.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a whole call may take, connect included.
pub const TOTAL_TIMEOUT: Duration = Duration::from_secs(20);
/// The largest answer body Quay reads from either System One backend: an `/openapi.json` is a few
/// kilobytes, and an ask's answers about as much.
pub const MAX_BODY_BYTES: usize = 1024 * 1024;

/// Why a hosted call gave no answer. None of these carries the key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostedError {
    /// The connect or the whole call ran out of time.
    TimedOut,
    /// The server answered with a redirect, which is never followed.
    Redirected(u16),
    /// The connection, TLS or HTTP failed.
    Failed(String),
}

/// Where the client connects.
#[derive(Clone)]
enum Target {
    /// `https://api.typesafe.ai`, the only target outside tests.
    Jev(Arc<rustls::ClientConfig>),
    /// Plain HTTP on a loopback port, standing in for Jev in tests.
    #[cfg(test)]
    Loopback(u16),
}

/// The hosted Jev client.
#[derive(Clone)]
pub struct HostedClient {
    target: Target,
    connect_timeout: Duration,
    total_timeout: Duration,
}

impl HostedClient {
    /// The client for `https://api.typesafe.ai`.
    pub fn jev() -> HostedClient {
        let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        let mut config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .expect("ring supports the default TLS versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        HostedClient { target: Target::Jev(Arc::new(config)), connect_timeout: CONNECT_TIMEOUT, total_timeout: TOTAL_TIMEOUT }
    }

    /// A client that stands in for Jev on loopback `port`, with the given timeouts.
    #[cfg(test)]
    pub fn loopback(port: u16, connect_timeout: Duration, total_timeout: Duration) -> HostedClient {
        HostedClient { target: Target::Loopback(port), connect_timeout, total_timeout }
    }

    /// Checks `key` with `GET /v1/models`, which runs no model and costs nothing. `200` is valid
    /// as of now, `401` is rejected, and anything else (a network error, a timeout, a redirect or
    /// another status) leaves it not checked.
    pub async fn check_key(&self, key: &str) -> KeyCheck {
        match self.get("/v1/models", key).await {
            Ok(200) => KeyCheck::Valid { checked_at: crate::dates::now_ms() },
            Ok(401) => KeyCheck::Rejected,
            Ok(status) => {
                tracing::warn!("Checking the Jev key got HTTP {}; it stays not checked", status);
                KeyCheck::NotChecked
            }
            Err(error) => {
                tracing::warn!("Checking the Jev key failed ({:?}); it stays not checked", error);
                KeyCheck::NotChecked
            }
        }
    }

    /// `GET path` with `key` as the bearer token: the status, or why there is none. A redirect
    /// is an error, and the body is never read.
    pub async fn get(&self, path: &str, key: &str) -> Result<u16, HostedError> {
        self.call(Method::GET, path, key, None).await.map(|(status, _)| status)
    }

    /// `POST path` with the JSON `body` and `key` as the bearer token: the status and at most
    /// `MAX_BODY_BYTES` of the answer, or why there is none. A redirect is an error.
    pub async fn post_json(&self, path: &str, key: &str, body: Bytes) -> Result<(u16, Bytes), HostedError> {
        self.call(Method::POST, path, key, Some(body)).await
    }

    /// One call within the total timeout, the answer read only when `body` was sent.
    async fn call(&self, method: Method, path: &str, key: &str, body: Option<Bytes>) -> Result<(u16, Bytes), HostedError> {
        match tokio::time::timeout(self.total_timeout, self.call_unbounded(method, path, key, body)).await {
            Ok(Ok((status, _))) if (300..400).contains(&status) => Err(HostedError::Redirected(status)),
            Ok(result) => result,
            Err(_) => Err(HostedError::TimedOut),
        }
    }

    /// `call` without the total timeout.
    async fn call_unbounded(&self, method: Method, path: &str, key: &str, body: Option<Bytes>) -> Result<(u16, Bytes), HostedError> {
        let mut authorization =
            HeaderValue::from_str(&format!("Bearer {key}")).map_err(|_| HostedError::Failed("the key is not a valid header".into()))?;
        authorization.set_sensitive(true);
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(HOST, JEV_HOST)
            .header(USER_AGENT, "Quay")
            .header(AUTHORIZATION, authorization);
        let read_answer = body.is_some();
        if read_answer {
            request = request.header(CONTENT_TYPE, "application/json");
        }
        let request = request.body(Full::new(body.unwrap_or_default())).map_err(|e| HostedError::Failed(e.to_string()))?;
        match &self.target {
            Target::Jev(config) => {
                let tcp = self.connect((JEV_HOST, 443)).await?;
                let server = rustls::pki_types::ServerName::try_from(JEV_HOST).expect("a valid host name");
                let tls = tokio::time::timeout(
                    self.connect_timeout,
                    tokio_rustls::TlsConnector::from(config.clone()).connect(server, tcp),
                )
                .await
                .map_err(|_| HostedError::TimedOut)?
                .map_err(|e| HostedError::Failed(format!("TLS: {e}")))?;
                send(tls, request, read_answer).await.map_err(HostedError::Failed)
            }
            #[cfg(test)]
            Target::Loopback(port) => {
                send(self.connect(("127.0.0.1", *port)).await?, request, read_answer).await.map_err(HostedError::Failed)
            }
        }
    }

    /// A TCP connection to `address`, within the connect timeout.
    async fn connect(&self, address: (&str, u16)) -> Result<tokio::net::TcpStream, HostedError> {
        tokio::time::timeout(self.connect_timeout, tokio::net::TcpStream::connect(address))
            .await
            .map_err(|_| HostedError::TimedOut)?
            .map_err(|e| HostedError::Failed(format!("connect: {e}")))
    }
}

/// Sends `request` over `stream` with HTTP/1.1 and returns the status, with at most
/// `MAX_BODY_BYTES` of the answer when `read_answer`, and an empty body otherwise. A redirect is
/// not followed. Shared by both backends' calls; the caller bounds the whole call in time.
pub(super) async fn send<S>(stream: S, request: Request<Full<Bytes>>, read_answer: bool) -> Result<(u16, Bytes), String>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.map_err(|e| e.to_string())?;
    tokio::spawn(connection);
    let response = sender.send_request(request).await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    if !read_answer {
        return Ok((status, Bytes::new()));
    }
    let body = Limited::new(response.into_body(), MAX_BODY_BYTES)
        .collect()
        .await
        .map_err(|e| format!("reading the answer: {e}"))?;
    Ok((status, body.to_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const KEY: &str = "ts-test-key-0123456789";

    /// Serves one canned HTTP response to every connection on a loopback port of its own, and
    /// counts the connections and keeps each request's head.
    struct Fake {
        port: u16,
        connections: Arc<AtomicUsize>,
        requests: Arc<parking_lot::Mutex<Vec<String>>>,
    }

    /// A fake that answers every request with `response`, or never answers when it is `None`.
    fn fake(response: Option<String>) -> Fake {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let connections = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let (seen, heads) = (connections.clone(), requests.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                seen.fetch_add(1, Ordering::SeqCst);
                let response = response.clone();
                let heads = heads.clone();
                std::thread::spawn(move || {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).map(|n| n == 1).unwrap_or(false) {
                        head.push(byte[0]);
                    }
                    heads.lock().push(String::from_utf8_lossy(&head).into_owned());
                    match response {
                        Some(response) => {
                            let _ = stream.write_all(response.as_bytes());
                        }
                        None => std::thread::sleep(Duration::from_secs(30)),
                    }
                });
            }
        });
        Fake { port, connections, requests }
    }

    fn status(code: u16, reason: &str) -> Option<String> {
        Some(format!("HTTP/1.1 {code} {reason}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}"))
    }

    fn client(port: u16) -> HostedClient {
        HostedClient::loopback(port, Duration::from_secs(5), Duration::from_secs(5))
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(future)
    }

    #[test]
    fn the_production_client_is_pinned_to_api_typesafe_ai_with_bounded_time() {
        let jev = HostedClient::jev();
        assert!(matches!(jev.target, Target::Jev(_)));
        assert_eq!(JEV_HOST, "api.typesafe.ai");
        assert!(jev.connect_timeout <= Duration::from_secs(10));
        assert!(jev.total_timeout <= Duration::from_secs(30));
    }

    #[test]
    fn a_key_check_is_a_get_of_v1_models_with_the_key_as_bearer_token() {
        let jev = fake(status(200, "OK"));
        assert!(matches!(block_on(client(jev.port).check_key(KEY)), KeyCheck::Valid { .. }));
        let heads = jev.requests.lock();
        assert_eq!(heads.len(), 1);
        assert!(heads[0].starts_with("GET /v1/models HTTP/1.1\r\n"), "{}", heads[0]);
        assert!(heads[0].to_ascii_lowercase().contains(&format!("authorization: bearer {}", KEY.to_ascii_lowercase())));
        assert!(heads[0].contains("host: api.typesafe.ai"), "{}", heads[0]);
    }

    #[test]
    fn a_401_is_rejected_and_other_answers_are_not_checked() {
        assert_eq!(block_on(client(fake(status(401, "Unauthorized")).port).check_key(KEY)), KeyCheck::Rejected);
        assert_eq!(block_on(client(fake(status(500, "Server Error")).port).check_key(KEY)), KeyCheck::NotChecked);
        assert_eq!(block_on(client(fake(status(429, "Too Many")).port).check_key(KEY)), KeyCheck::NotChecked);
    }

    #[test]
    fn a_closed_port_is_not_checked() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert_eq!(block_on(client(port).check_key(KEY)), KeyCheck::NotChecked);
    }

    #[test]
    fn the_client_refuses_a_redirect_and_never_sends_the_key_where_it_points() {
        let elsewhere = fake(status(200, "OK"));
        let redirect = format!(
            "HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:{}/v1/models\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
            elsewhere.port
        );
        let jev = fake(Some(redirect));
        assert_eq!(block_on(client(jev.port).get("/v1/models", KEY)), Err(HostedError::Redirected(302)));
        assert_eq!(block_on(client(jev.port).check_key(KEY)), KeyCheck::NotChecked);
        assert_eq!(elsewhere.connections.load(Ordering::SeqCst), 0, "the redirect was followed");
    }

    #[test]
    fn the_client_times_out_on_a_server_that_never_answers() {
        let silent = fake(None);
        let started = std::time::Instant::now();
        let client = HostedClient::loopback(silent.port, Duration::from_secs(5), Duration::from_millis(300));
        assert_eq!(block_on(client.get("/v1/models", KEY)), Err(HostedError::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(5), "took {:?}", started.elapsed());
        assert_eq!(block_on(client.check_key(KEY)), KeyCheck::NotChecked);
    }

    #[test]
    fn no_error_carries_the_key() {
        let silent = fake(None);
        let client = HostedClient::loopback(silent.port, Duration::from_secs(5), Duration::from_millis(200));
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        for error in [block_on(client.get("/v1/models", KEY)), block_on(self::client(closed).get("/v1/models", KEY))] {
            assert!(!format!("{error:?}").contains(KEY));
        }
    }
}
