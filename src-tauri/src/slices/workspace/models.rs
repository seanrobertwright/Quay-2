use std::collections::HashMap;
use serde::{Deserialize, Serialize};

use super::folder::{folder_state, FolderState};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub path: String,
    pub name: String,
    pub terminal_ids: Vec<String>,
    pub last_viewed_terminal: Option<String>,
    #[serde(default)]
    pub env_vars: HashMap<String, String>,
    #[serde(default)]
    pub default_flags: Option<String>,
    /// Whether the project is a hidden project: kept in Quay, with its views and its place in the
    /// project order, but out of the Projects panel until the operator shows it again.
    #[serde(default)]
    pub hidden: bool,
    /// While the project is hidden, the folders of its worktrees when it was hidden, other than its
    /// own. Quay lists no worktrees for a hidden project, so this is how it still knows which
    /// terminals are the project's after a restart. Empty while the project is shown.
    #[serde(default)]
    pub hidden_worktrees: Vec<String>,
}

/// A project as the workspace commands return it: with whether its folder can be used, worked out
/// when it was listed. The frontend reads the project's fields and `folder_state` side by side.
#[derive(Debug, Clone, Serialize)]
pub struct ListedProject {
    #[serde(flatten)]
    pub project: Project,
    pub folder_state: FolderState,
}

impl ListedProject {
    /// `project`, with its folder checked now. A slow drive makes this slow: never call it holding
    /// the workspace state lock.
    pub fn checked(project: Project) -> Self {
        let folder_state = folder_state(&project.path);
        Self { project, folder_state }
    }

    /// Each of `projects`, in order, with its folder checked now, as `checked`.
    pub fn checked_all(projects: Vec<Project>) -> Vec<Self> {
        projects.into_iter().map(Self::checked).collect()
    }
}

/// How a project's stage was last laid out: the layout, which terminal each pane shows, the
/// split ratio, zoom, the focused pane and the selected terminal. Saved per project path
/// (worktrees included) so switching projects or restarting Quay puts the stage back. The
/// frontend owns the meaning of these values and checks them on restore; every field has a
/// default so a partial or older record still loads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectView {
    pub layout: String,
    pub primary_terminal_id: Option<String>,
    pub secondary_terminal_id: Option<String>,
    pub grid_terminal_ids: Vec<Option<String>>,
    pub split_ratio: f64,
    pub zoomed_from_layout: Option<String>,
    pub focused_pane: String,
    pub active_terminal_id: Option<String>,
}

impl Default for ProjectView {
    fn default() -> Self {
        Self {
            layout: "single".to_string(),
            primary_terminal_id: None,
            secondary_terminal_id: None,
            grid_terminal_ids: vec![None; 4],
            split_ratio: 50.0,
            zoomed_from_layout: None,
            focused_pane: "primary".to_string(),
            active_terminal_id: None,
        }
    }
}
