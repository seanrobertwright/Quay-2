// The rows of the Agents panel's Group chats section: the selected folder's rooms, the live one on
// top, then the records newest first, and the rooms that couldn't be read. A removed worktree's
// room listed under its project says so and names the worktree's folder. Five rows show, then the
// list scrolls.
import { ThinkingOrb } from "../thinking-orbs/ThinkingOrb.tsx";
import { DeleteRoomRecord } from "./DeleteRoomRecord.tsx";
import { GROUP_CHAT_ROWS_SHOWN, WORKTREE_REMOVED, type GroupChatRow, type RowMark } from "./groupChatRows.ts";
import { ROOM_RECORD_BUTTON } from "./roomRecordButton.ts";

/** A row's height, in CSS px. */
const ROW_HEIGHT = 40;

export interface GroupChatsSectionProps {
  rows: readonly GroupChatRow[];
  /** Opens the room `roomId` in its stage tab: live for a live room, read-only for a record. */
  onOpen: (roomId: string) => void;
  /** Opens a folder in Explorer: a room that couldn't be read offers its own folder. */
  onOpenFolder: (folder: string) => void;
  /** Deletes the record of the room `roomId`, once the operator confirmed. */
  onDelete: (roomId: string) => Promise<void>;
}

const FOCUS = "focus-visible:outline focus-visible:outline-1 focus-visible:outline-(--quay-accent)";

/** What a room row says under its problem: its status, and for a removed worktree's room, that the worktree was removed and its folder. */
const statusLine = (row: Extract<GroupChatRow, { kind: "room" }>): string =>
  row.removedWorktree === null ? row.status : `${row.status} · ${WORKTREE_REMOVED}: ${row.removedWorktree}`;

/** How a row marks its status beside the words, which always say it too. */
const Mark = ({ mark }: { mark: RowMark }) => {
  switch (mark) {
    case "orb":
      return <ThinkingOrb design="connecting" size="small" className="h-3 w-3 shrink-0" />;
    case "waiting":
      return <span aria-hidden="true" className="shrink-0 w-2 h-2 rounded-full bg-[#d29922] shadow-[0_0_0_3px_#d2992233]" />;
    case "muted":
      return <span aria-hidden="true" className="shrink-0 w-2 h-2 rounded-full bg-[#6e7681]" />;
    case "none":
      return null;
  }
};

export const GroupChatsSection = ({ rows, onOpen, onOpenFolder, onDelete }: GroupChatsSectionProps) => {
  if (rows.length === 0) return <p className="px-4 py-1 text-[#8b949e]">No Group chats in this folder yet.</p>;
  return (
    <ul style={{ maxHeight: GROUP_CHAT_ROWS_SHOWN * ROW_HEIGHT, overflowY: "auto" }} className="px-2 pb-1">
      {rows.map((row) =>
        row.kind === "room" ? (
          <li key={row.key} style={{ height: ROW_HEIGHT }}>
            <button
              type="button"
              aria-label={`Open Group chat: ${row.problem}. ${statusLine(row)}, started ${row.started}, spent ${row.spend}`}
              title={row.removedWorktree === null ? row.problem : `${row.problem}\n${WORKTREE_REMOVED}: ${row.removedWorktree}`}
              onClick={() => onOpen(row.roomId)}
              className={`w-full h-full px-2 flex items-center gap-2 rounded-md text-left hover:bg-[#161b22] ${FOCUS}`}
            >
              <Mark mark={row.mark} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-white">{row.problem}</span>
                <span className={`block truncate text-[11px] ${row.mark === "waiting" ? "text-[#d29922]" : "text-[#8b949e]"}`}>
                  {statusLine(row)}
                </span>
              </span>
              <span className="shrink-0 text-right font-mono text-[10px] text-[#8b949e]">
                <span className="block">{row.started}</span>
                <span className="block">{row.spend}</span>
              </span>
            </button>
          </li>
        ) : (
          <li key={row.key} className="px-2 py-1 rounded-md">
            <span className="block text-white" title={row.reason}>
              {row.status}
            </span>
            <span className="block truncate text-[11px] text-[#8b949e]">{row.reason}</span>
            {row.project && <span className="block text-[11px] text-[#8b949e]">{row.project}</span>}
            <span className="mt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenFolder(row.folder)}
                className={ROOM_RECORD_BUTTON}
              >
                Open folder
              </button>
              <DeleteRoomRecord name="a Group chat that couldn't be read" onDelete={() => onDelete(row.roomId)} />
            </span>
          </li>
        ),
      )}
    </ul>
  );
};
