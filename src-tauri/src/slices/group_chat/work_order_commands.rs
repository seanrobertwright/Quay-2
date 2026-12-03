//! The commands behind Submit as Machina work orders: the room manager drafts, keeps and checks the
//! work order drafts and records the handoff, and Machina admits each work order the operator
//! confirms, as its own New work order form would have it. The target is off, and both the
//! drafting turn and the submission are refused, while the room's repository has no approved
//! `.machina/factory.json`; the room manager decides that through `MachinaFactoryCheck`, which Quay
//! gives it.

use std::path::Path;

use tauri::State;

use super::manager::handoff::run_kind;
use super::manager::work_order_handoff::{DraftEdit, WorkOrderSubmission};
use super::factory_check::{FactoryCheck, FactoryConfig};
use super::manager::RoomManager;
use super::room::RoomView;
use crate::slices::machina::config::load_config_pinned;
use crate::slices::machina::git;
use crate::slices::machina::models::SubmitWorkOrderRequest;
use crate::slices::machina::MachinaManager;

/// The factory check Quay runs: the factory config of the folder's repository as Machina has it,
/// and whether the operator approved it as it is now.
pub struct MachinaFactoryCheck(pub MachinaManager);

impl FactoryCheck for MachinaFactoryCheck {
    fn config(&self, folder: &Path) -> Result<FactoryConfig, String> {
        let repo = git::repo_root(folder)?;
        let sha = load_config_pinned(&repo)?.sha256;
        Ok(match sha {
            None => FactoryConfig::Missing,
            Some(_) if sha == self.0.approved_config(&repo) => FactoryConfig::Approved,
            Some(_) => FactoryConfig::Unapproved,
        })
    }
}

/// What Machina is asked to admit for `submission`: submitted by the operator, so no agent hold.
fn request(submission: &WorkOrderSubmission) -> SubmitWorkOrderRequest {
    SubmitWorkOrderRequest {
        project_path: submission.folder.clone(),
        title: submission.title.clone(),
        objective: submission.objective.clone(),
        allowed_output_paths: submission.allowed_output_paths.clone(),
        base_branch: None,
        author_agent: run_kind(submission.author).as_str().to_string(),
        max_corrections: submission.max_corrections,
        budget_usd: submission.budget_usd,
        depends_on: submission.depends_on.clone(),
    }
}

/// Submit as Machina work orders, and Draft again: the Synthesizer's read-only drafting turn for
/// the plan at room `room_id`'s gate. The room stays at its gate.
#[tauri::command]
pub async fn group_chat_draft_work_orders(
    room_id: String,
    rooms: State<'_, RoomManager>,
) -> Result<RoomView, String> {
    let rooms = rooms.inner().clone();
    // Off the async runtime: the factory check runs git
    tokio::task::spawn_blocking(move || rooms.draft_work_orders(&room_id))
    .await
    .map_err(|e| format!("The work orders couldn't be drafted: {e}"))?
}

/// Keeps the operator's edit of room `room_id`'s work order drafts.
#[tauri::command]
pub fn group_chat_edit_work_orders(
    room_id: String,
    drafts: Vec<DraftEdit>,
    rooms: State<'_, RoomManager>,
) -> Result<RoomView, String> {
    rooms.edit_work_orders(&room_id, drafts)
}

/// Submit, confirmed: Machina admits each of room `room_id`'s drafts not yet submitted, in task
/// order, and its own admission checks run on each. Once every one is in, the room is Handed off.
#[tauri::command]
pub async fn group_chat_hand_off_to_work_orders(
    room_id: String,
    rooms: State<'_, RoomManager>,
    machina: State<'_, MachinaManager>,
) -> Result<RoomView, String> {
    let rooms = rooms.inner().clone();
    let machina = machina.inner().clone();
    // Off the async runtime: Machina's admission runs git
    tokio::task::spawn_blocking(move || {
        rooms.hand_off_to_work_orders(&room_id, |submission| {
            machina.submit_work_order(request(submission), None).map(|wo| wo.id)
        })
    })
    .await
    .map_err(|e| format!("The work orders couldn't be submitted: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::group_chat::adapters::Cli;

    #[test]
    fn a_submission_becomes_an_operator_request_on_its_authors_agent() {
        let submission = WorkOrderSubmission {
            folder: "C:/repo".to_string(),
            title: "Cache deps".to_string(),
            objective: "Do it.".to_string(),
            allowed_output_paths: vec!["ci/**".to_string()],
            depends_on: vec!["WO-3".to_string()],
            author: Cli::OpenCode,
            budget_usd: 2.5,
            max_corrections: 1,
        };
        let request = request(&submission);
        assert_eq!(request.author_agent, "opencode");
        assert_eq!(request.project_path, "C:/repo");
        assert_eq!(request.depends_on, vec!["WO-3".to_string()]);
        assert_eq!(request.base_branch, None, "the repository's current branch");
        assert_eq!((request.budget_usd, request.max_corrections), (2.5, 1));
    }
}
