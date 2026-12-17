//! The ask call's request and outcome, and how each backend's answer reads. The routing rule
//! (which backend is asked, and when the other one is) lives in `core`; `driver` makes the calls.
//!
//! Both backends answer the same `POST /v1/systemone`. Every request names `model`, which Jev
//! requires and Laya reads as "let the router choose"; of an answer only `answers` and `usage` are
//! read, so Laya's extra fields never matter, and confidence thresholds stay with each caller.

use std::time::Duration;

use hyper::body::Bytes;
use serde::Serialize;
use serde_json::{Map, Value};

use super::core::{Backend, RefusedBy, Reply, Unavailability};
use super::hosted::HostedError;

/// The model every ask names.
pub const ASK_MODEL: &str = "jev-latest";
/// How long one ask of the local Laya may take, connect included.
pub const LAYA_ASK_TIMEOUT: Duration = Duration::from_secs(30);
/// The route both backends answer asks on.
pub const ASK_PATH: &str = "/v1/systemone";

/// What a feature asks System One: the `state` the questions are about, and the questions, an
/// object keyed by question id.
#[derive(Debug, Clone, PartialEq)]
pub struct AskRequest {
    pub state: String,
    pub questions: Map<String, Value>,
}

impl AskRequest {
    /// The `POST /v1/systemone` body.
    pub fn body(&self) -> Bytes {
        let body = serde_json::json!({ "model": ASK_MODEL, "state": self.state, "questions": self.questions });
        Bytes::from(body.to_string())
    }
}

/// What the caller gets back from an ask.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AskOutcome {
    /// `backend` answered. `answers` is keyed by question id; an answer in it that failed or is
    /// unsure is the caller's to handle, never asked of the other backend.
    Answered { backend: Backend, answers: Value, usage: Value },
    /// `backend` answered with an error that isn't unavailability, such as a `422` for a question
    /// it can't take. It is never asked of the other backend.
    Failed { backend: Backend, message: String },
    /// Every backend allowed is unreachable.
    Unavailable,
    /// Every backend allowed is unavailable, and one of them is busy.
    Busy,
    /// The local Laya can't answer (`laya`), and the choice or the project (`by`) forbids Jev.
    Refused { by: RefusedBy, laya: Unavailability },
}

/// What one call to one backend got, with the answers when there are some.
#[derive(Debug, Clone, PartialEq)]
pub enum CallResult {
    Answered { answers: Value, usage: Value },
    Failed(String),
    Unreachable,
    Busy,
}

impl CallResult {
    /// The reply the routing rule reads.
    pub fn reply(&self) -> Reply {
        match self {
            CallResult::Answered { .. } => Reply::Answered,
            CallResult::Failed(_) => Reply::Failed,
            CallResult::Unreachable => Reply::Unreachable,
            CallResult::Busy => Reply::Busy,
        }
    }

    /// What an ask of the local Laya got: no connection or no answer in time is unreachable, and
    /// `503` is busy.
    pub fn from_laya(result: Result<(u16, Bytes), String>) -> CallResult {
        match result {
            Err(_) => CallResult::Unreachable,
            Ok((503, _)) => CallResult::Busy,
            Ok((status, body)) => answers_of(status, &body),
        }
    }

    /// What an ask of Jev got: no connection or no answer in time is unreachable, and `429` or
    /// `529` is busy. A redirect is refused, so it is a failure.
    pub fn from_jev(result: Result<(u16, Bytes), HostedError>) -> CallResult {
        match result {
            Err(HostedError::TimedOut | HostedError::Failed(_)) => CallResult::Unreachable,
            Err(HostedError::Redirected(status)) => CallResult::Failed(format!("Jev answered with a redirect ({status})")),
            Ok((429 | 529, _)) => CallResult::Busy,
            Ok((status, body)) => answers_of(status, &body),
        }
    }
}

/// A `200` whose body holds an `answers` object is answered, with its `usage` (null when absent);
/// anything else is a failure naming the status.
fn answers_of(status: u16, body: &[u8]) -> CallResult {
    if status != 200 {
        return CallResult::Failed(format!("HTTP {status}"));
    }
    let Ok(Value::Object(mut reply)) = serde_json::from_slice::<Value>(body) else {
        return CallResult::Failed("the answer is not a JSON object".to_string());
    };
    match reply.remove("answers") {
        Some(answers @ Value::Object(_)) => CallResult::Answered { answers, usage: reply.remove("usage").unwrap_or(Value::Null) },
        _ => CallResult::Failed("the answer has no answers object".to_string()),
    }
}

/// The outcome for an ask that ends on `backend` with `result`: answers, or a failure, which is
/// never asked of the other backend. `Err` says why `backend` is unavailable, so the ask goes on.
pub fn ended(backend: Backend, result: CallResult) -> Result<AskOutcome, Unavailability> {
    match result {
        CallResult::Answered { answers, usage } => Ok(AskOutcome::Answered { backend, answers, usage }),
        CallResult::Failed(message) => Ok(AskOutcome::Failed { backend, message }),
        CallResult::Unreachable => Err(Unavailability::Unreachable),
        CallResult::Busy => Err(Unavailability::Busy),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_answer_ends_the_ask_and_only_unavailability_passes_it_on() {
        let failed = ended(Backend::Laya, CallResult::Failed("HTTP 500".to_string()));
        assert_eq!(failed, Ok(AskOutcome::Failed { backend: Backend::Laya, message: "HTTP 500".to_string() }));
        let answered = ended(Backend::Jev, CallResult::Answered { answers: serde_json::json!({}), usage: Value::Null });
        assert_eq!(answered, Ok(AskOutcome::Answered { backend: Backend::Jev, answers: serde_json::json!({}), usage: Value::Null }));
        assert_eq!(ended(Backend::Jev, CallResult::Unreachable), Err(Unavailability::Unreachable));
        assert_eq!(ended(Backend::Laya, CallResult::Busy), Err(Unavailability::Busy));
    }
}
