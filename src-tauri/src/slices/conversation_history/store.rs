use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;

pub const PAGE_SIZE: usize = 40;
pub const CHUNK_CHARS: usize = 2048;
pub const MAX_ENTRY_BYTES: usize = 16 * 1024 * 1024;
pub const DAY: i64 = 86_400_000;
pub type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    format!("Conversation history: {e}")
}

pub fn folder_key(folder: &str) -> String {
    folder
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

pub fn identity(source: &str, folder: &str, session: &str) -> String {
    serde_json::json!([source, folder_key(folder), session]).to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub folder: String,
    pub title: String,
    pub source: String,
    pub notice: String,
    pub started_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: i64,
    pub key: String,
    pub at: i64,
    pub speaker: String,
    pub participant: String,
    pub recipient: String,
    pub detail: String,
    pub content: String,
    pub chars: usize,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub struct Limits {
    pub days: i64,
    pub bytes: i64,
}
impl Limits {
    pub fn validate(self) -> Result<Self> {
        if !(1..=104_249_991).contains(&self.days)
            || !(65_536..=9_007_199_254_740_991).contains(&self.bytes)
        {
            return Err(error(
                "Use positive whole days (at most 104249991) and a whole-byte storage limit of at least 64 KiB within JavaScript's exact integer range",
            ));
        }
        Ok(self)
    }
}

#[derive(Clone, Serialize)]
pub struct Preview {
    pub token: String,
    pub affected: Vec<Conversation>,
    pub count: i64,
    pub entries: i64,
    pub limits: Limits,
}
struct Decision {
    token: String,
    revision: i64,
    now: i64,
    limits: Limits,
}
pub struct Store {
    db: Connection,
    decision: Option<Decision>,
}
impl Store {
    pub fn open(path: &Path, now: i64) -> Result<Self> {
        let db = Connection::open(path).map_err(error)?;
        db.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(error)?;
        db.execute_batch("PRAGMA auto_vacuum=FULL; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), days INTEGER NOT NULL, bytes INTEGER NOT NULL, revision INTEGER NOT NULL, started INTEGER NOT NULL, gap INTEGER NOT NULL DEFAULT 0, failure TEXT NOT NULL DEFAULT '');
            CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, folder TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, notice TEXT NOT NULL, started INTEGER NOT NULL, gap INTEGER NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS conversations_folder ON conversations(folder,id);
            CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL REFERENCES conversations(id), source_key TEXT NOT NULL, at INTEGER NOT NULL, speaker TEXT NOT NULL, participant TEXT NOT NULL, recipient TEXT NOT NULL, detail TEXT NOT NULL, content TEXT NOT NULL, UNIQUE(conversation,source_key));
            CREATE INDEX IF NOT EXISTS entries_page ON entries(conversation,at,id);
            CREATE INDEX IF NOT EXISTS entries_age ON entries(at,id);").map_err(error)?;
        db.execute("INSERT OR IGNORE INTO settings(id,days,bytes,revision,started) VALUES(1,90,1073741824,0,?1)", [now]).map_err(error)?;
        let mut store = Self { db, decision: None };
        store.cleanup(now)?;
        Ok(store)
    }

    pub fn record(&mut self, conversation: &Conversation, entry: &Entry, now: i64) -> Result<()> {
        if conversation.id.is_empty() || conversation.folder.is_empty() || entry.key.is_empty() {
            return Err(error(
                "Missing conversation, folder or source event identity",
            ));
        }
        if [
            &conversation.id,
            &conversation.folder,
            &conversation.title,
            &conversation.source,
            &conversation.notice,
            &entry.key,
            &entry.speaker,
            &entry.participant,
            &entry.recipient,
            &entry.detail,
        ]
        .iter()
        .any(|v| v.len() > 2048)
        {
            return Err(error(
                "Entry identity or metadata exceeds 2 KiB; this event was not retained",
            ));
        }
        if entry.content.len() > MAX_ENTRY_BYTES {
            return Err(error(
                "Entry exceeds the 16 MiB capture limit; this event was not retained",
            ));
        }
        if entry.content.len() as i64 * 2 + 32768 + 16384 + 65536 > self.limits()?.bytes {
            return Err(error(
                "This entry exceeds the configured storage budget including its metadata; it was not retained",
            ));
        }
        let tx = self.db.transaction().map_err(error)?;
        tx.execute("INSERT INTO conversations(id,folder,title,source,notice,started) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO NOTHING",
            params![conversation.id, folder_key(&conversation.folder), conversation.title, conversation.source, conversation.notice, conversation.started_at]).map_err(error)?;
        tx.execute("INSERT INTO entries(conversation,source_key,at,speaker,participant,recipient,detail,content) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
            ON CONFLICT(conversation,source_key) DO UPDATE SET detail=excluded.detail, content=excluded.content WHERE entries.detail != excluded.detail OR entries.content != excluded.content",
            params![conversation.id, entry.key, entry.at, entry.speaker, entry.participant, entry.recipient, entry.detail, entry.content]).map_err(error)?;
        if tx.changes() > 0 {
            tx.execute("UPDATE settings SET revision=revision+1 WHERE id=1", [])
                .map_err(error)?;
        }
        tx.commit().map_err(error)?;
        self.cleanup(now)
    }

    /// Latest first in SQL, chronological at the boundary. A cursor includes both ordering columns.
    pub fn page(
        &self,
        id: &str,
        before: Option<(i64, i64)>,
        participant: &str,
    ) -> Result<Vec<Entry>> {
        let (at, row) = before.unwrap_or((i64::MAX, i64::MAX));
        let mut statement = self.db.prepare("SELECT id,source_key,at,speaker,participant,recipient,detail,substr(content,1,2048),length(content) FROM entries
            WHERE conversation=?1 AND (at,id)<(?2,?3) AND (?4='' OR participant=?4 OR recipient=?4) ORDER BY at DESC,id DESC LIMIT 40").map_err(error)?;
        let mut entries = statement
            .query_map(params![id, at, row, participant], read_entry)
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        entries.reverse();
        Ok(entries)
    }

    pub fn chunk(&self, conversation: &str, id: i64, offset: usize) -> Result<String> {
        if offset > MAX_ENTRY_BYTES {
            return Err(error("Invalid content offset"));
        }
        self.db
            .query_row(
                "SELECT substr(content,?3,2048) FROM entries WHERE conversation=?1 AND id=?2",
                params![conversation, id, (offset + 1) as i64],
                |r| r.get(0),
            )
            .map_err(error)
    }

    pub fn list(&self, folder: &str, after: &str) -> Result<Vec<Conversation>> {
        let mut statement = self.db.prepare("SELECT id,folder,title,source,notice,started,gap FROM conversations WHERE folder=?1 AND id>?2 ORDER BY id LIMIT 40").map_err(error)?;
        statement
            .query_map(params![folder_key(folder), after], read_conversation)
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)
    }

    pub fn conversation(&self, id: &str) -> Result<Conversation> {
        self.db
            .query_row(
                "SELECT id,folder,title,source,notice,started,gap FROM conversations WHERE id=?1",
                [id],
                read_conversation,
            )
            .map_err(error)
    }

    pub fn conversation_for_entry(&self, key: &str) -> Result<Option<Conversation>> {
        self.db.query_row("SELECT c.id,c.folder,c.title,c.source,c.notice,c.started,c.gap FROM conversations c JOIN entries e ON e.conversation=c.id WHERE e.source_key=?1 LIMIT 1", [key], read_conversation).optional().map_err(error)
    }

    pub fn revision(&self) -> Result<i64> {
        self.db
            .query_row("SELECT revision FROM settings WHERE id=1", [], |r| r.get(0))
            .map_err(error)
    }
    pub fn capture_start(&self) -> Result<i64> {
        self.db
            .query_row("SELECT started FROM settings WHERE id=1", [], |r| r.get(0))
            .map_err(error)
    }

    pub fn limits(&self) -> Result<Limits> {
        self.db
            .query_row("SELECT days,bytes FROM settings WHERE id=1", [], |r| {
                Ok(Limits {
                    days: r.get(0)?,
                    bytes: r.get(1)?,
                })
            })
            .map_err(error)
    }

    pub fn has_gaps(&self) -> Result<bool> {
        self.db
            .query_row("SELECT gap FROM settings WHERE id=1", [], |r| r.get(0))
            .map_err(error)
    }

    pub fn failure(&self) -> Result<String> {
        self.db
            .query_row("SELECT failure FROM settings WHERE id=1", [], |r| r.get(0))
            .map_err(error)
    }
    pub fn note_failure(&self, message: &str) -> Result<()> {
        let bounded: String = message.chars().take(512).collect();
        self.db
            .execute("UPDATE settings SET gap=1,failure=?1 WHERE id=1", [bounded])
            .map_err(error)?;
        Ok(())
    }

    /// Account conservatively for payload, B-tree pages, indexes and conversation metadata.
    /// FULL auto-vacuum physically truncates freed pages at commit. No WAL is retained.
    fn plan(&self, limits: Limits, now: i64) -> Result<()> {
        limits.validate()?;
        self.db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS victims(id INTEGER PRIMARY KEY, conversation TEXT NOT NULL); DELETE FROM victims;").map_err(error)?;
        self.db
            .execute(
                "INSERT INTO victims SELECT id,conversation FROM entries WHERE at < ?1",
                [now.saturating_sub(limits.days * DAY)],
            )
            .map_err(error)?;
        let mut used: i64 = self.db.query_row("SELECT 65536 + coalesce(sum(length(CAST(content AS BLOB))*2+32768),0) + count(DISTINCT conversation)*16384 FROM entries WHERE id NOT IN (SELECT id FROM victims)", [], |r| r.get(0)).map_err(error)?;
        if used <= limits.bytes {
            return Ok(());
        }
        let mut rows = self.db.prepare("SELECT id,conversation,length(CAST(content AS BLOB))*2+32768 FROM entries WHERE id NOT IN (SELECT id FROM victims) ORDER BY at,id").map_err(error)?;
        let mut rows = rows.query([]).map_err(error)?;
        while used > limits.bytes {
            let Some(row) = rows.next().map_err(error)? else {
                break;
            };
            let id: i64 = row.get(0).map_err(error)?;
            let conversation: String = row.get(1).map_err(error)?;
            let cost: i64 = row.get(2).map_err(error)?;
            self.db
                .execute(
                    "INSERT INTO victims VALUES(?1,?2)",
                    params![id, conversation],
                )
                .map_err(error)?;
            used -= cost;
            let remains: bool = self.db.query_row("SELECT EXISTS(SELECT 1 FROM entries WHERE conversation=?1 AND id NOT IN (SELECT id FROM victims))", [&conversation], |r| r.get(0)).map_err(error)?;
            if !remains {
                used -= 16384;
            }
        }
        Ok(())
    }

    fn prune(db: &Connection) -> Result<()> {
        let count = db
            .execute(
                "UPDATE conversations SET gap=1 WHERE id IN (SELECT conversation FROM victims)",
                [],
            )
            .map_err(error)?;
        db.execute(
            "DELETE FROM entries WHERE id IN (SELECT id FROM victims)",
            [],
        )
        .map_err(error)?;
        // Empty conversations do not grow an unbounded tombstone index. The store keeps one gap bit.
        db.execute("DELETE FROM conversations WHERE NOT EXISTS(SELECT 1 FROM entries WHERE conversation=conversations.id)", []).map_err(error)?;
        if count > 0 {
            db.execute(
                "UPDATE settings SET gap=1, revision=revision+1 WHERE id=1",
                [],
            )
            .map_err(error)?;
        }
        Ok(())
    }

    pub fn cleanup(&mut self, now: i64) -> Result<()> {
        self.plan(self.limits()?, now)?;
        let tx = self.db.transaction().map_err(error)?;
        Self::prune(&tx)?;
        tx.commit().map_err(error)
    }

    pub fn preview(&mut self, limits: Limits, now: i64) -> Result<Preview> {
        self.plan(limits, now)?;
        let entries = self
            .db
            .query_row("SELECT count(*) FROM victims", [], |r| r.get(0))
            .map_err(error)?;
        let count = self
            .db
            .query_row(
                "SELECT count(DISTINCT conversation) FROM victims",
                [],
                |r| r.get(0),
            )
            .map_err(error)?;
        let affected = self.db.prepare("SELECT id,folder,title,source,notice,started,gap FROM conversations WHERE id IN (SELECT conversation FROM victims) ORDER BY id LIMIT 40").map_err(error)?
            .query_map([], read_conversation).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
        let token = uuid::Uuid::new_v4().to_string();
        self.db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS preview_victims(id INTEGER PRIMARY KEY); DELETE FROM preview_victims; INSERT INTO preview_victims SELECT id FROM victims;").map_err(error)?;
        self.decision = Some(Decision {
            token: token.clone(),
            revision: self.revision()?,
            now,
            limits,
        });
        Ok(Preview {
            token,
            affected,
            count,
            entries,
            limits,
        })
    }

    /// A successful save precedes the settings transaction. A crash at any earlier point keeps
    /// the old policy. The caller serializes capture and rejects stale previews before exporting.
    pub fn apply(&mut self, token: &str, export: Option<&Path>) -> Result<()> {
        self.apply_checked(token, export, || Ok(()))
    }

    pub fn apply_checked(
        &mut self,
        token: &str,
        export: Option<&Path>,
        check_arrivals: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let at = self
            .decision
            .as_ref()
            .ok_or_else(|| error("Preview the change again"))?
            .now;
        self.apply_with_clock(token, export, || at, check_arrivals)
    }

    pub fn apply_with_clock<G>(
        &mut self,
        token: &str,
        export: Option<&Path>,
        clock: impl Fn() -> i64,
        check_arrivals: impl FnOnce() -> Result<G>,
    ) -> Result<()> {
        let decision = self
            .decision
            .as_ref()
            .ok_or_else(|| error("Preview the change again"))?;
        if decision.token != token || decision.revision != self.revision()? {
            return Err(error(
                "History changed. Preview the limits again before applying.",
            ));
        }
        let limits = decision.limits;
        self.plan(limits, clock())?;
        self.check_preview()?;
        if let Some(path) = export {
            self.export(path)?;
        }
        self.plan(limits, clock())?;
        self.check_preview()?;
        // A caller may return a capture-admission guard, held through the settings commit.
        let _admission = check_arrivals()?;
        let tx = self.db.transaction().map_err(error)?;
        tx.execute(
            "UPDATE settings SET days=?1,bytes=?2,revision=revision+1 WHERE id=1",
            params![limits.days, limits.bytes],
        )
        .map_err(error)?;
        Self::prune(&tx)?;
        tx.commit().map_err(error)?;
        self.decision = None;
        Ok(())
    }

    fn check_preview(&self) -> Result<()> {
        let changed: bool = self
            .db
            .query_row(
                "SELECT EXISTS(SELECT id FROM victims EXCEPT SELECT id FROM preview_victims)",
                [],
                |r| r.get(0),
            )
            .map_err(error)?;
        if changed {
            Err(error(
                "More entries would now expire. Preview the change again; the old limits remain in force.",
            ))
        } else {
            Ok(())
        }
    }

    fn export(&self, path: &Path) -> Result<()> {
        let temp = path.with_extension(format!("md.tmp-{}", uuid::Uuid::new_v4()));
        let result = (|| -> Result<()> {
            let mut file = crate::atomic_file::create_private(&temp).map_err(error)?;
            writeln!(file, "# Conversation history\n\nTimes below are Unix epoch milliseconds. Capture began {}.\n", self.capture_start()?).map_err(error)?;
            let mut conversations = self.db.prepare("SELECT id,folder,title,source,notice,started,gap FROM conversations WHERE id IN (SELECT conversation FROM victims) ORDER BY id").map_err(error)?;
            for conversation in conversations
                .query_map([], read_conversation)
                .map_err(error)?
            {
                let c = conversation.map_err(error)?;
                writeln!(
                    file,
                    "## {}\n\nIdentity: {}\n\nFolder: {}\n\n{}\n",
                    markdown(&c.title),
                    markdown(&c.id),
                    markdown(&c.folder),
                    markdown(&c.notice)
                )
                .map_err(error)?;
                let mut entries = self.db.prepare("SELECT at,speaker,recipient,detail,content FROM entries WHERE conversation=?1 ORDER BY at,id").map_err(error)?;
                let mut entries = entries.query([&c.id]).map_err(error)?;
                while let Some(row) = entries.next().map_err(error)? {
                    let at: i64 = row.get(0).map_err(error)?;
                    let speaker: String = row.get(1).map_err(error)?;
                    let recipient: String = row.get(2).map_err(error)?;
                    let detail: String = row.get(3).map_err(error)?;
                    let content: String = row.get(4).map_err(error)?;
                    writeln!(
                        file,
                        "### {} — {}\n\nRecipient: {}\n\n{}\n",
                        markdown(&speaker),
                        at,
                        markdown(&recipient),
                        markdown(&detail)
                    )
                    .map_err(error)?;
                    // Indented code keeps untrusted transcript HTML inert in Markdown readers.
                    for line in content.lines() {
                        writeln!(file, "    {line}").map_err(error)?;
                    }
                    writeln!(file).map_err(error)?;
                }
            }
            file.sync_all().map_err(error)?;
            drop(file);
            publish_export(&temp, path).map_err(error)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result
    }
}

/// Publish only after the file's bytes were synced. Export success authorizes deletion, so the
/// namespace update needs durability too (MoveFileEx WRITE_THROUGH on Windows, directory fsync on Unix).
fn publish_export(temp: &Path, path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
        };
        let source: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: both paths are live, NUL-terminated UTF-16 buffers; this call retains no pointers.
        if unsafe {
            MoveFileExW(
                source.as_ptr(),
                target.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(temp, path)?;
        std::fs::File::open(path.parent().unwrap_or_else(|| Path::new(".")))?.sync_all()
    }
}

fn markdown(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\n', " ")
        .replace('*', "\\*")
        .replace('[', "\\[")
        .replace('`', "\\`")
}

fn read_entry(r: &rusqlite::Row<'_>) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: r.get(0)?,
        key: r.get(1)?,
        at: r.get(2)?,
        speaker: r.get(3)?,
        participant: r.get(4)?,
        recipient: r.get(5)?,
        detail: r.get(6)?,
        content: r.get(7)?,
        chars: r.get::<_, i64>(8)? as usize,
    })
}
fn read_conversation(r: &rusqlite::Row<'_>) -> rusqlite::Result<Conversation> {
    let mut notice: String = r.get(4)?;
    if r.get::<_, bool>(6)? {
        notice.push_str(" Older entries expired or were removed by the storage limit.");
    }
    Ok(Conversation {
        id: r.get(0)?,
        folder: r.get(1)?,
        title: r.get(2)?,
        source: r.get(3)?,
        notice,
        started_at: r.get(5)?,
    })
}
