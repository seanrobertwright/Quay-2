//! Room records. A room that is over is a read-only record: its transcript, its latest plan, its
//! facts, each seat's spend and how it ended, all kept in its folder as the room left them. A record
//! is kept for 90 days after its room ended; the manager prunes older ones when it is made and when
//! `prune_room_records` is called, which Quay does once a day. A live room is never pruned, whatever
//! its age. Pruning and Delete record remove only Quay's folder for the room, never a CLI's
//! session files.

use std::collections::HashMap;
use std::sync::Arc;

use super::folders::folder_key;
use super::{Inner, RoomManager};
use crate::slices::group_chat::room::{RoomId, RoomView};

/// What is told of each room removed.
pub(super) type RemovedListener = Arc<dyn Fn(&RoomId) + Send + Sync>;

/// How long a record is kept after its room ended, in milliseconds: 90 days.
pub const ROOM_RECORD_KEEP_MS: i64 = 90 * 24 * 60 * 60 * 1_000;

/// How many room records of each folder the Group chats section loads, newest first.
pub const ROOM_RECORDS_LISTED: usize = 100;

impl RoomManager {
    /// The rooms the Group chats section loads, oldest first: every live room, and each folder's
    /// newest `ROOM_RECORDS_LISTED` room records. The manager keeps the older ones until they are
    /// pruned or deleted.
    pub fn listed_rooms(&self) -> Vec<RoomView> {
        let rooms = self.inner.rooms.lock();
        let mut newest_first: Vec<&RoomView> = rooms.values().collect();
        newest_first.sort_by_key(|room| std::cmp::Reverse(room.state.created_at_ms));
        let mut records_of: HashMap<String, usize> = HashMap::new();
        let mut listed: Vec<RoomView> = newest_first
            .into_iter()
            .filter(|room| {
                if !room.state.status.is_final() || room.state.stopping {
                    return true;
                }
                let records = records_of.entry(folder_key(&room.state.folder)).or_default();
                *records += 1;
                *records <= ROOM_RECORDS_LISTED
            })
            .cloned()
            .collect();
        listed.reverse();
        listed
    }

    /// Reports each room removed, by Delete record or a prune, by its id.
    pub fn on_removed(&self, listener: impl Fn(&RoomId) + Send + Sync + 'static) {
        *self.inner.removed_listener.lock() = Some(Arc::new(listener));
    }

    /// Deletes the record `id`: removes its folder, with everything Quay kept of the room, and
    /// forgets it. A room that couldn't be read is deleted the same way. Refused for a live room,
    /// so a room is deleted only once it is over. The tab asks the operator to confirm first.
    pub fn delete_room_record(&self, id: &str) -> Result<(), String> {
        let id = RoomId::parse(id)?;
        let unreadable = self.inner.unreadable.lock().iter().any(|room| room.id == id);
        if !unreadable {
            let rooms = self.inner.rooms.lock();
            let room = rooms.get(&id).ok_or_else(|| "This Group chat isn't in Quay any more.".to_string())?;
            if !room.state.status.is_final() || room.state.stopping {
                return Err("A live Group chat can't be deleted. Stop it first, or end it at its gate.".to_string());
            }
        }
        self.inner.remove_room(&id)
    }

    /// Removes every record whose room ended more than `ROOM_RECORD_KEEP_MS` ago by the manager's clock,
    /// and returns their ids. A record whose folder can't be removed is kept, for the next prune.
    pub fn prune_room_records(&self) -> Vec<RoomId> {
        let now = (self.inner.clock)();
        let old: Vec<RoomId> = self
            .inner
            .rooms
            .lock()
            .values()
            .filter(|room| room.state.status.is_final() && now - room.state.status_since_ms > ROOM_RECORD_KEEP_MS)
            .map(|room| room.state.id)
            .collect();
        old.into_iter()
            .filter(|id| match self.inner.remove_room(id) {
                Ok(()) => true,
                Err(e) => {
                    tracing::warn!("Group chat record {id} couldn't be pruned: {e}");
                    false
                }
            })
            .collect()
    }
}

impl Inner {
    /// Removes the room `id`'s folder, forgets the room and reports it removed. Called for a room
    /// that is over, or one that couldn't be read.
    fn remove_room(&self, id: &RoomId) -> Result<(), String> {
        let mut rooms = self.rooms.lock();
        self.store.remove(id)?;
        rooms.remove(id);
        self.unreadable.lock().retain(|room| room.id != *id);
        self.ties.lock().remove(id);
        self.held.lock().remove(id);
        self.unsaved.lock().remove(id);
        self.export_dirs.lock().remove(id);
        // Told with the rooms locked, so the removal arrives after the room's last change
        self.report_removed(id);
        Ok(())
    }

    /// Tells the removal listener that the room `id` is gone.
    fn report_removed(&self, id: &RoomId) {
        let listener = self.removed_listener.lock().clone();
        if let Some(listener) = listener {
            listener(id);
        }
    }
}
