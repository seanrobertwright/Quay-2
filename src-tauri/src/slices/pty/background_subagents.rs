//! The background subagents a Claude Code launch's main agent has started and Quay still counts as
//! running, which keep the terminal Working after the main agent's turn ends (see
//! `PtyManager::apply_agent_event`). Quay learns of them only from the event-bridge plugin's
//! envelopes, so this reads what it needs from their `data`.

use serde_json::Value;

/// The most open `Agent` calls, and the most running subagents, a launch remembers. A main agent
/// starts a handful; past this many the oldest are dropped, so a stream of calls whose ends never
/// arrive can't grow without end.
const MOST: usize = 64;

/// The longest subagent id Quay takes from a result or a `<task-notification>`. Claude Code's are
/// 17 hex digits.
const LONGEST_ID: usize = 64;

/// A main-agent `Agent` call between its `tool.started` and its `tool.finished`.
#[derive(Debug, Clone)]
struct AgentCall {
    tool_use_id: String,
    /// The call's `input.prompt`, which the subagent's first turn starts with.
    prompt: Option<String>,
    /// Whether the call's input has `run_in_background` set.
    background: bool,
    /// Whether a subagent's first turn has started on the call's prompt.
    claimed: bool,
}

/// What one launch knows of its main agent's turn and the subagents it started.
#[derive(Debug, Clone, Default)]
pub struct BackgroundSubagents {
    open_calls: Vec<AgentCall>,
    /// The prompts of background `Agent` calls that finished before their subagent's first turn
    /// was heard. Each hook posts on its own, so that turn's `turn.started` can come after the
    /// call's `tool.finished`.
    unclaimed: Vec<String>,
    /// The `agentId`s of the background subagents still running, oldest first.
    running: Vec<String>,
    /// Whether the main agent's turn has started and not yet completed.
    main_turn: bool,
}

impl BackgroundSubagents {
    /// Follows one of the main agent's events, by its type and `data`:
    /// - `turn.started` starts the main turn, and one whose prompt begins with
    ///   `<task-notification>` forgets the subagent its `<task-id>` names;
    /// - `turn.completed` ends the main turn and forgets the `Agent` calls still open;
    /// - an `Agent` call's `tool.started` opens it, and its `tool.finished` closes it and, when it
    ///   ran with `run_in_background` set, remembers the subagent on its result's `agentId:` line,
    ///   and keeps the call's prompt for `claim_subagent_turn` when no first turn has taken it;
    /// - `session.started` and `session.ended` forget everything.
    pub fn follow_main(&mut self, event_type: &str, data: &Value) {
        match event_type {
            "session.started" | "session.ended" => *self = Self::default(),
            "turn.started" => {
                self.main_turn = true;
                if let Some(task) = data.get("prompt").and_then(Value::as_str).and_then(notified_task) {
                    self.forget(task);
                }
            }
            "turn.completed" => {
                self.main_turn = false;
                self.open_calls.clear();
            }
            "tool.started" if is_agent_call(data) => {
                let Some(tool_use_id) = data.get("toolUseId").and_then(Value::as_str) else {
                    return;
                };
                let input = data.get("input");
                let prompt = input.and_then(|input| input.get("prompt")).and_then(Value::as_str);
                let background = input.and_then(|input| input.get("run_in_background")).is_some_and(is_set);
                push_bounded(
                    &mut self.open_calls,
                    AgentCall {
                        tool_use_id: tool_use_id.to_string(),
                        prompt: prompt.map(str::to_string),
                        background,
                        claimed: false,
                    },
                );
            }
            "tool.finished" if is_agent_call(data) => {
                let Some(tool_use_id) = data.get("toolUseId").and_then(Value::as_str) else {
                    return;
                };
                let Some(at) = self.open_calls.iter().position(|call| call.tool_use_id == tool_use_id) else {
                    return;
                };
                let call = self.open_calls.remove(at);
                if let Some(prompt) = call.prompt.as_ref().filter(|_| call.background && !call.claimed) {
                    push_bounded(&mut self.unclaimed, prompt.clone());
                }
                let started = data.get("text").and_then(Value::as_str).and_then(launched_agent);
                if let Some(agent) = started.filter(|_| call.background) {
                    if !self.running.iter().any(|running| running == agent) {
                        push_bounded(&mut self.running, agent.to_string());
                    }
                }
            }
            _ => {}
        }
    }

    /// Whether a `turn.started` with no `agentId` and this prompt is a subagent's first turn, and
    /// if so takes the prompt as that turn's: its prompt is exactly that of an `Agent` call still
    /// open, or of a background one that finished before any first turn took its prompt.
    pub fn claim_subagent_turn(&mut self, prompt: &str) -> bool {
        if let Some(call) = self.open_calls.iter_mut().find(|call| !call.claimed && call.prompt.as_deref() == Some(prompt)) {
            call.claimed = true;
            return true;
        }
        let Some(at) = self.unclaimed.iter().position(|unclaimed| unclaimed == prompt) else {
            return false;
        };
        self.unclaimed.remove(at);
        true
    }

    /// Forgets background subagent `agent`. Returns whether it was remembered.
    pub fn forget(&mut self, agent: &str) -> bool {
        let before = self.running.len();
        self.running.retain(|running| running != agent);
        self.running.len() != before
    }

    /// Whether any background subagent is still running.
    pub fn any_running(&self) -> bool {
        !self.running.is_empty()
    }

    /// Whether the main agent's turn has started and not yet completed.
    pub fn main_turn_running(&self) -> bool {
        self.main_turn
    }
}

/// Whether an event is of a subagent call: Claude Code's `Agent` tool, which earlier versions
/// named `Task`.
fn is_agent_call(data: &Value) -> bool {
    matches!(data.get("tool").and_then(Value::as_str), Some("Agent" | "Task"))
}

/// Whether a `run_in_background` value is set: `true`, or the string `"true"`, which is how Claude
/// Code's hook input carried it in the recordings.
fn is_set(value: &Value) -> bool {
    value.as_bool() == Some(true) || value.as_str() == Some("true")
}

/// The subagent a background `Agent` call's result names on its `agentId:` line.
fn launched_agent(text: &str) -> Option<&str> {
    text.lines()
        .find_map(|line| line.trim_start().strip_prefix("agentId:"))
        .and_then(|rest| rest.split_whitespace().next())
        .filter(|id| is_agent_id(id))
}

/// The task a `<task-notification>` prompt names in its `<task-id>`, or `None` for any other prompt.
fn notified_task(prompt: &str) -> Option<&str> {
    let body = prompt.trim_start().strip_prefix("<task-notification>")?;
    let (_, rest) = body.split_once("<task-id>")?;
    let (id, _) = rest.split_once("</task-id>")?;
    Some(id.trim()).filter(|id| is_agent_id(id))
}

fn is_agent_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= LONGEST_ID
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn push_bounded<T>(items: &mut Vec<T>, item: T) {
    if items.len() >= MOST {
        items.remove(0);
    }
    items.push(item);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_result_names_its_subagent_on_its_agent_id_line() {
        let text = "Async agent launched successfully.\nagentId: ae6f74458de229495 (internal ID)\nMore";
        assert_eq!(launched_agent(text), Some("ae6f74458de229495"));
        assert_eq!(launched_agent("No id here"), None);
        assert_eq!(launched_agent("agentId: <script>"), None);
    }

    #[test]
    fn a_task_notification_names_its_task() {
        let prompt = "<task-notification>\n<task-id>ae6f74458de229495</task-id>\n<status>completed</status>";
        assert_eq!(notified_task(prompt), Some("ae6f74458de229495"));
        assert_eq!(notified_task("Please read <task-notification><task-id>x</task-id>"), None);
        assert_eq!(notified_task("<task-notification>\n<status>completed</status>"), None);
    }

    #[test]
    fn it_remembers_no_more_than_its_bound() {
        let mut subagents = BackgroundSubagents::default();
        for n in 0..MOST + 5 {
            let id = format!("toolu_{n}");
            subagents.follow_main(
                "tool.started",
                &serde_json::json!({ "tool": "Agent", "toolUseId": id, "input": { "run_in_background": true } }),
            );
            subagents.follow_main(
                "tool.finished",
                &serde_json::json!({ "tool": "Agent", "toolUseId": id, "text": format!("agentId: agent{n}") }),
            );
        }
        assert_eq!(subagents.running.len(), MOST);
        assert!(!subagents.forget("agent0"), "the oldest was dropped");
        assert!(subagents.forget(&format!("agent{}", MOST + 4)));
    }
}
