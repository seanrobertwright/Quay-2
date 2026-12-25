//! A line of the card record, and the parse of what the frontend sends for one.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::slices::pty::models::{is_repo_name, LinkSlotName, LinkSource, SlotLinked};

/// The events the frontend may record. `linked` and `pull_request_linked` are not among them: Quay
/// writes those itself.
const CARD_EVENTS: [&str; 10] = ["shown", "opened", "edited", "confirmed", "sent", "refused", "dismissed", "undone", "restored", "gone"];

const CARD_TYPES: [&str; 2] = ["implement", "review"];

/// Where an Implement card sends.
const IMPLEMENT_TARGETS: [&str; 2] = ["new_worktree", "idle_terminal"];

/// Where a Review card sends.
const REVIEW_TARGETS: [&str; 2] = ["lane_terminal", "new_terminal_in_folder"];

/// Why a send stopped.
const REFUSE_REASONS: [&str; 7] =
    ["no_longer_qualifies", "changed", "target_busy", "target_gone", "branch_taken", "fetch_failed", "spawn_failed"];

/// Why a card stopped qualifying with no action of the operator's.
const GONE_REASONS: [&str; 7] =
    ["linked_elsewhere", "pr_closed_or_merged", "pr_draft", "head_moved", "review_decided", "terminal_working", "terminal_closed"];

/// The most characters of an `owner/name` repository.
const MOST_REPO: usize = 140;

/// The highest version of the eligibility rules a `shown` line may carry.
const MOST_RULES: u64 = 9_999;

/// The most characters a sent prompt may have been edited by, as the frontend caps it.
const MOST_EDIT_DISTANCE: u64 = 2_000;

/// One line of the card record, without its time. It holds what became of an action card, or that a
/// terminal's ticket or pull request slot was filled, and never a title, a prompt, a branch name or a
/// folder path.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct CardLine {
    event: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    card_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    card_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ticket: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pull_request: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head_sha: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    collapsed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rules: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_edited: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    edit_distance: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch_renamed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<LinkSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    via_card: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    archon: Option<bool>,
}

impl CardLine {
    /// The line for a terminal link slot that `linked` filled, which a card's send did when
    /// `via_card`: `linked` with the ticket for the ticket slot, `pull_request_linked` with the pull
    /// request for the pull request slot. It names the ref's repository when `linked` does.
    pub fn linked(linked: &SlotLinked, via_card: bool) -> Self {
        let number = Some(linked.target.number);
        let (event, ticket, pull_request) = match linked.slot {
            LinkSlotName::Ticket => ("linked", number, None),
            LinkSlotName::PullRequest => ("pull_request_linked", None, number),
        };
        Self {
            event,
            repo: linked.target.repo.clone(),
            ticket,
            pull_request,
            source: Some(linked.source),
            via_card: Some(via_card),
            archon: Some(linked.archon),
            ..Self::default()
        }
    }

    /// The line for the card event the frontend sent as `value`, or why it is not one. Every field is
    /// checked, and one that the event doesn't hold, a time among them, is refused. A refusal names the
    /// field and never repeats its value.
    pub fn parse(value: &Value) -> Result<Self, String> {
        let fields = value.as_object().ok_or("A card event must be a JSON object")?;
        if let Some(event @ ("linked" | "pull_request_linked")) = fields.get("event").and_then(Value::as_str) {
            return Err(format!("A card event is never `{event}`: Quay writes that itself as a link is saved"));
        }
        let mut read = Fields { fields, read: HashSet::new() };
        let event = read.one_of("event", &CARD_EVENTS)?;
        let card_type = read.one_of("card_type", &CARD_TYPES)?;
        let implement = card_type == "implement";
        let mut line = Self {
            event,
            card_id: Some(read.card_id()?),
            card_type: Some(card_type),
            repo: Some(read.repo()?),
            ..Self::default()
        };
        if implement {
            line.ticket = Some(read.number("ticket")?);
        } else {
            line.pull_request = Some(read.number("pull_request")?);
            line.head_sha = Some(read.sha("head_sha")?);
        }
        let targets: &[&'static str] = if implement { &IMPLEMENT_TARGETS } else { &REVIEW_TARGETS };
        match event {
            "shown" => {
                line.collapsed = Some(read.flag("collapsed")?);
                line.rules = Some(read.count("rules", 1, MOST_RULES)?);
            }
            "confirmed" => line.target_kind = Some(read.one_of("target_kind", targets)?),
            "sent" => {
                line.target_kind = Some(read.one_of("target_kind", targets)?);
                line.prompt_edited = Some(read.flag("prompt_edited")?);
                line.edit_distance = Some(read.count("edit_distance", 0, MOST_EDIT_DISTANCE)?);
                if implement {
                    line.branch_renamed = Some(read.flag("branch_renamed")?);
                }
            }
            "refused" => line.reason = Some(read.one_of("reason", &REFUSE_REASONS)?),
            "gone" => line.reason = Some(read.one_of("reason", &GONE_REASONS)?),
            _ => {}
        }
        read.nothing_else(event)?;
        Ok(line)
    }
}

/// The fields of a card event, and which of them were read.
struct Fields<'a> {
    fields: &'a Map<String, Value>,
    read: HashSet<&'static str>,
}

impl<'a> Fields<'a> {
    fn get(&mut self, name: &'static str) -> Result<&'a Value, String> {
        self.read.insert(name);
        self.fields.get(name).ok_or_else(|| format!("A card event needs `{name}`"))
    }

    /// The value of `name`, which must be one of `known`.
    fn one_of(&mut self, name: &'static str, known: &[&'static str]) -> Result<&'static str, String> {
        let value = self.get(name)?.as_str();
        value
            .and_then(|value| known.iter().copied().find(|k| *k == value))
            .ok_or_else(|| format!("A card event's `{name}` must be one of {}", known.join(", ")))
    }

    fn card_id(&mut self) -> Result<String, String> {
        let value = self.get("card_id")?.as_str();
        let id = value.and_then(|value| uuid::Uuid::try_parse(value).ok());
        id.map(|id| id.to_string()).ok_or_else(|| "A card event's `card_id` must be a UUID".to_string())
    }

    fn repo(&mut self) -> Result<String, String> {
        let value = self.get("repo")?.as_str();
        value
            .filter(|repo| repo.len() <= MOST_REPO && is_repo_name(repo))
            .map(str::to_string)
            .ok_or_else(|| format!("A card event's `repo` must be a repository, owner/name, of at most {MOST_REPO} characters"))
    }

    /// A ticket or pull request number.
    fn number(&mut self, name: &'static str) -> Result<u32, String> {
        let value = self.get(name)?.as_u64();
        value
            .filter(|n| *n > 0)
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| format!("A card event's `{name}` must be a number from 1 to {}", u32::MAX))
    }

    /// A whole number from `least` to `most`.
    fn count(&mut self, name: &'static str, least: u64, most: u64) -> Result<u64, String> {
        let value = self.get(name)?.as_u64();
        value.filter(|n| (least..=most).contains(n)).ok_or_else(|| format!("A card event's `{name}` must be a number from {least} to {most}"))
    }

    fn flag(&mut self, name: &'static str) -> Result<bool, String> {
        self.get(name)?.as_bool().ok_or_else(|| format!("A card event's `{name}` must be true or false"))
    }

    /// A commit's full SHA, 40 hex digits, in lower case.
    fn sha(&mut self, name: &'static str) -> Result<String, String> {
        let value = self.get(name)?.as_str();
        value
            .filter(|sha| sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(str::to_ascii_lowercase)
            .ok_or_else(|| format!("A card event's `{name}` must be a commit SHA of 40 hex digits"))
    }

    /// Fails when `fields` holds one that `event` doesn't, naming it when it is a plain name.
    fn nothing_else(&self, event: &str) -> Result<(), String> {
        let Some(other) = self.fields.keys().find(|name| !self.read.contains(name.as_str())) else {
            return Ok(());
        };
        if other == "time" {
            return Err("A card event holds no time: Quay stamps each line itself".to_string());
        }
        let plain = other.len() <= 40 && other.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
        Err(if plain {
            format!("A card event `{event}` holds no `{other}`")
        } else {
            format!("A card event `{event}` holds a field it doesn't know")
        })
    }
}
