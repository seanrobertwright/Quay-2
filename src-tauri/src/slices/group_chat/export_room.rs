//! Markdown export through the room manager: a room's plan or its whole transcript, written to the
//! file the operator confirmed in a save dialog, from a live room or one that is over. An export
//! never changes the room, except that a file it wrote into the room's own folder is kept in the
//! room's exported paths, so the working-tree check leaves it out. The manager opens no dialog
//! itself: the command that asks for an export does, and hands the manager only the path the
//! operator confirmed.

use std::path::{Path, PathBuf};

use super::RoomManager;
use crate::atomic_file::write_atomic;
use crate::dates::parse_day;
use crate::slices::group_chat::export::{plan_markdown, suggested_file_name, transcript_markdown, ExportKind};
use crate::slices::group_chat::room::{RoomId, RoomStatus, RoomView};
use crate::slices::group_chat::store::TRANSCRIPT_MARKDOWN_FILE;

impl RoomManager {
    /// Writes the room `id`'s plan or transcript as Markdown to `path`, the file the operator
    /// confirmed in a save dialog, and returns the room as it now is. A plan is refused while the
    /// room has no draft, and then nothing is written. A file in the room's own folder is kept in
    /// its exported paths, which is the one change an export makes to the room.
    pub fn export_to(&self, id: &str, kind: ExportKind, path: &Path) -> Result<RoomView, String> {
        let room_id = RoomId::parse(id)?;
        let markdown = self.export_markdown(room_id, kind)?;
        self.write_export(id, &markdown, path)
    }

    /// Writes the room `id`'s plan to `path` with `status` in its header in the room's place: the
    /// plan Save plan writes says Plan saved, how the room ends once it is written. Refused, and
    /// nothing is written, while the room has no draft.
    pub(crate) fn export_plan_as(&self, id: &str, status: RoomStatus, path: &Path) -> Result<RoomView, String> {
        let mut view = self.room(id)?;
        view.state.status = status;
        let markdown = plan_markdown(&view, (self.inner.clock)()).ok_or_else(no_plan)?;
        self.write_export(id, &markdown, path)
    }

    /// Writes `markdown`, an export of the room `id`, to `path`, and keeps the folder it went to for
    /// the next save dialog and, inside the room's own folder, the file in its exported paths.
    fn write_export(&self, id: &str, markdown: &str, path: &Path) -> Result<RoomView, String> {
        let room_id = RoomId::parse(id)?;
        write_atomic(path, markdown.as_bytes())
            .map_err(|e| format!("The export couldn't be written to {}: {e}", path.display()))?;
        if let Some(folder) = path.parent().filter(|folder| !folder.as_os_str().is_empty()) {
            self.inner.export_dirs.lock().insert(room_id, folder.to_path_buf());
        }
        self.note_export(id, path)
    }

    /// Where the save dialog for an export of `kind` of the room `id` opens, and the file name it
    /// suggests: the room's folder the first time, and the folder its last export went to after
    /// that. A transcript's name differs from the plan's, so one never offers to replace the other.
    /// The name starts with `local_day`, the operator's own day as the tab reads it, `YYYY-MM-DD`;
    /// any other text is refused, since the backend doesn't know the operator's time zone.
    pub fn export_target(&self, id: &str, kind: ExportKind, local_day: &str) -> Result<(PathBuf, String), String> {
        let room_id = RoomId::parse(id)?;
        let day = parse_day(local_day)
            .ok_or_else(|| format!("The export's day {local_day:?} isn't a date: Quay names an export for a day written YYYY-MM-DD."))?;
        let view = self.room(id)?;
        let folder = self
            .inner
            .export_dirs
            .lock()
            .get(&room_id)
            .cloned()
            .unwrap_or_else(|| PathBuf::from(&view.state.folder));
        Ok((folder, suggested_file_name(&view.state.setup.problem, kind, day)))
    }

    /// Writes the room `id`'s transcript as Markdown into the room's own storage folder, never into
    /// its project, and returns the file's path: the transcript a handoff points a fresh terminal
    /// at. The room doesn't change.
    pub fn write_transcript_file(&self, id: &str) -> Result<PathBuf, String> {
        let room_id = RoomId::parse(id)?;
        let markdown = self.export_markdown(room_id, ExportKind::Transcript)?;
        let path = self.inner.store.room_dir(&room_id).join(TRANSCRIPT_MARKDOWN_FILE);
        write_atomic(&path, markdown.as_bytes())
            .map_err(|e| format!("The room's transcript couldn't be written to {}: {e}", path.display()))?;
        Ok(path)
    }

    /// Refuses, with why, an export of the room `id` that `export_to` would refuse for the room as
    /// it is now, so a save dialog never opens for nothing.
    pub fn check_export(&self, id: &str, kind: ExportKind) -> Result<(), String> {
        self.export_markdown(RoomId::parse(id)?, kind).map(|_| ())
    }

    /// The room `id`'s plan or transcript as Markdown, as the room is now.
    fn export_markdown(&self, id: RoomId, kind: ExportKind) -> Result<String, String> {
        let view = self.room(&id.to_string())?;
        let now = (self.inner.clock)();
        match kind {
            ExportKind::Plan => plan_markdown(&view, now).ok_or_else(no_plan),
            ExportKind::Transcript => Ok(transcript_markdown(&view, now)),
        }
    }
}

/// Why a plan export is refused while the room has no draft.
fn no_plan() -> String {
    "This room has no plan to export yet: the Synthesizer hasn't written a draft.".to_string()
}
