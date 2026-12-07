//! Source adapters preserve recorded identity and distinguish dialogue from status.
use super::store::{Conversation, Entry, identity};
use crate::slices::bridge::models::{Envelope, PermissionRequestPayload};
use crate::slices::orchestrator::models::A2AMessage;
use crate::slices::pty::models::{RunKind, TerminalInfo};

pub fn capability(kind: RunKind) -> &'static str {
    match kind {
        RunKind::Claude => {
            "Partial history: reported prompts, replies and Quay permission exchanges only. CLI-native decisions, missing plugin events and pre-upgrade dialogue are not available."
        }
        RunKind::Codex => {
            "Partial history: completed-turn inputs and answers only. Interrupted turns, CLI-native questions and permissions are not reported."
        }
        RunKind::OpenCode => {
            "History unavailable: OpenCode currently reports a terminal ID instead of a resumable session identity."
        }
        RunKind::Pig => {
            "History unavailable: PiG currently reports a bridge process ID instead of a resumable session identity."
        }
        _ => {
            "History unavailable: this integration does not report attributable session dialogue. A2A and Group chat records remain available."
        }
    }
}

pub fn session(terminal: &TerminalInfo, session: &str, at: i64) -> Option<Conversation> {
    if !matches!(terminal.run_kind, RunKind::Claude | RunKind::Codex) || session.trim().is_empty() {
        return None;
    }
    Some(Conversation {
        id: identity(terminal.run_kind.as_str(), &terminal.project_path, session),
        folder: terminal.project_path.clone(),
        title: format!(
            "{} · {} · {}",
            terminal.name,
            terminal.run_kind.display_name(),
            session
        ),
        source: "session".into(),
        notice: capability(terminal.run_kind).into(),
        started_at: at,
    })
}

pub fn capture_issue(terminal: &TerminalInfo, e: &Envelope) -> Option<&'static str> {
    let question = matches!(e.event_type.as_str(), "tool.started" | "tool.finished")
        && e.data.get("tool").and_then(|v| v.as_str()) == Some("AskUserQuestion");
    if !matches!(terminal.run_kind, RunKind::Claude | RunKind::Codex)
        || !(question || matches!(e.event_type.as_str(), "turn.started" | "turn.completed"))
    {
        return None;
    }
    if e.session_id.trim().is_empty() {
        return Some(
            "History unavailable: the integration omitted its session identity. No sessions were combined.",
        );
    }
    if terminal.run_kind == RunKind::Claude && e.boot.is_empty() {
        return Some(
            "Partial history: a Claude event omitted its source boot identity and could not be deduplicated or saved.",
        );
    }
    if terminal.run_kind == RunKind::Codex
        && e.data
            .get("turnId")
            .and_then(|v| v.as_str())
            .is_none_or(str::is_empty)
    {
        return Some(
            "Partial history: a Codex event omitted its turn identity and could not be deduplicated or saved.",
        );
    }
    None
}

fn entry(
    key: String,
    at: i64,
    speaker: &str,
    participant: &str,
    recipient: &str,
    detail: String,
    content: String,
) -> Entry {
    Entry {
        id: 0,
        key,
        at,
        speaker: speaker.into(),
        participant: participant.into(),
        recipient: recipient.into(),
        detail,
        chars: content.chars().count(),
        content,
    }
}

pub fn a2a(folder: &str, m: &A2AMessage) -> (Conversation, Vec<Entry>) {
    let c = Conversation { id:identity("a2a", folder, ""), folder:folder.into(), title:"A2A exchanges".into(), source:"a2a".into(),
        notice:"Capture starts with upgraded Quay; earlier A2A exchanges are not imported. Broadcasts appear once per recipient.".into(), started_at:m.timestamp as i64 };
    let from = m.from_name.as_deref().unwrap_or(&m.from_terminal);
    let to = m.to_name.as_deref().unwrap_or(&m.to_terminal);
    let detail = format!(
        "{} to {to} · {:?}{}",
        if m.broadcast {
            "Broadcast delivery"
        } else {
            "Direct message"
        },
        m.status,
        m.note
            .as_ref()
            .map(|n| format!(" · {n}"))
            .unwrap_or_default()
    );
    let mut entries = vec![entry(
        m.id.clone(),
        m.timestamp as i64,
        from,
        &m.from_terminal,
        &m.to_terminal,
        detail,
        m.content.clone(),
    )];
    if let Some(answer) = m
        .response
        .as_ref()
        .filter(|a| !a.trim().is_empty() && a.as_str() != "Turn completed")
    {
        entries.push(entry(
            format!("{}:reply", m.id),
            m.completed_at.unwrap_or(m.timestamp) as i64,
            to,
            &m.to_terminal,
            &m.from_terminal,
            format!("Reply to {} from {from}", m.id),
            answer.clone(),
        ));
    }
    (c, entries)
}

pub fn envelope(
    terminal: &TerminalInfo,
    e: &Envelope,
    delivery: Option<&A2AMessage>,
) -> Option<(Conversation, Vec<Entry>)> {
    if capture_issue(terminal, e).is_some() {
        return None;
    }
    let c = session(terminal, &e.session_id, e.ts as i64)?;
    let key = if terminal.run_kind == RunKind::Codex {
        format!("codex:{}", e.data.get("turnId")?.as_str()?)
    } else {
        if e.boot.is_empty() {
            return None;
        }
        format!("{}:{}", e.boot, e.seq)
    };
    let mut entries = Vec::new();
    let input = |text: &str, suffix: &str| {
        // Peer delivery prefixes are explicit provenance; never infer broadcast identity from text.
        let peer = delivery.filter(|m| m.from_terminal != "user");
        let speaker = peer
            .map(|m| m.from_name.as_deref().unwrap_or(&m.from_terminal))
            .unwrap_or_else(|| {
                if text.starts_with("[Peer agent (") {
                    "Peer agent (A2A input)"
                } else {
                    "Operator"
                }
            });
        entry(
            format!("{key}:{suffix}"),
            e.ts as i64,
            speaker,
            peer.map(|m| m.from_terminal.as_str()).unwrap_or("operator"),
            &terminal.id,
            delivery
                .map(|m| format!("A2A input · message {}", m.id))
                .unwrap_or_else(|| "Prompt".into()),
            text.into(),
        )
    };
    match e.event_type.as_str() {
        "turn.started" => {
            if let Some(text) = ["prompt", "text", "query", "user_input"]
                .iter()
                .find_map(|k| e.data.get(k).and_then(|v| v.as_str()))
            {
                entries.push(input(text, "prompt"));
            } else {
                entries.push(entry(
                    key.clone(),
                    e.ts as i64,
                    "Quay",
                    "system",
                    "",
                    "Missing prompt".into(),
                    "The integration reported a turn start without its prompt.".into(),
                ));
            }
        }
        "turn.completed" => {
            if terminal.run_kind == RunKind::Codex {
                if let Some(inputs) = e.data.get("inputMessages").and_then(|v| v.as_array()) {
                    // Codex may send the whole thread's input list. Only the last input belongs to
                    // this completed turn; importing its earlier inputs would invent capture history.
                    if let Some(text) = inputs.last().and_then(|v| v.as_str()) {
                        entries.push(input(text, "input"));
                    }
                }
            }
            if let Some(answer) = e
                .data
                .get("answer")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty() && *s != "Turn completed")
            {
                entries.push(entry(
                    format!("{key}:answer"),
                    e.ts as i64,
                    &terminal.name,
                    &terminal.id,
                    "operator",
                    "Agent reply".into(),
                    answer.into(),
                ));
            } else {
                entries.push(entry(
                    format!("{key}:missing"),
                    e.ts as i64,
                    "Quay",
                    "system",
                    "",
                    "Missing answer".into(),
                    "The turn ended without a recorded answer.".into(),
                ));
            }
        }
        "tool.started"
            if e.data.get("tool").and_then(|v| v.as_str()) == Some("AskUserQuestion") =>
        {
            if let Some(questions) = e.data.get("input").and_then(|v| v.get("questions")) {
                entries.push(entry(
                    key.clone(),
                    e.ts as i64,
                    &terminal.name,
                    &terminal.id,
                    "operator",
                    "Agent question (AskUserQuestion)".into(),
                    questions.to_string(),
                ));
            }
        }
        "tool.finished"
            if e.data.get("tool").and_then(|v| v.as_str()) == Some("AskUserQuestion") =>
        {
            let text = e
                .data
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("No answer text reported");
            // The hook reports a tool result, not whether a human or an automatic policy answered.
            entries.push(entry(
                key.clone(),
                e.ts as i64,
                "Quay",
                "system",
                &terminal.id,
                "Question result reported by the CLI; answer origin unreported".into(),
                text.into(),
            ));
        }
        _ => return None,
    }
    Some((c, entries))
}

pub fn permission(
    terminal: &TerminalInfo,
    p: &PermissionRequestPayload,
    now: i64,
) -> Option<(Conversation, Entry)> {
    let c = session(terminal, &p.session_id, now)?;
    let content = format!(
        "{}\n{}\n{}",
        p.tool,
        p.input,
        p.reason.as_deref().unwrap_or("")
    );
    Some((
        c,
        entry(
            format!("permission:{}:request", p.request_id),
            now,
            &terminal.name,
            &terminal.id,
            "operator",
            "Permission requested".into(),
            content,
        ),
    ))
}

pub fn decision(request: &str, decision: &str, origin: &str, reason: &str, at: i64) -> Entry {
    entry(
        format!("permission:{request}:{origin}"),
        at,
        origin,
        origin,
        "agent",
        format!("Permission {decision} · request {request}"),
        reason.into(),
    )
}
