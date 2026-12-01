import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isSamePath } from "../../utils/paths.ts";
import { useOverlay } from "../overlay/useOverlay.ts";
import { CodexSandboxChoice } from "./CodexSandboxChoice.tsx";
import { liveRoomIn, startRoom, TEAM } from "./groupChatApi.ts";
import type { Room } from "./roomTypes.ts";
import { SEAT_CLIS, teamLine, type SeatCli } from "./seatClis.ts";

interface NewGroupChatDialogProps {
  isOpen: boolean;
  /** The selected folder, which the room belongs to and its seats run in. */
  folder: string;
  onClose: () => void;
  /** Called with the room once it has started. */
  onStarted: (room: Room) => void;
  /** Opens the tab of the folder's live room, when the operator takes the offer of it. Without it the dialog makes no offer. */
  onOpenRoom?: (room: Room) => void;
}

/**
 * New Group chat, opened from the palette: the problem, and a team of two participant seats, each
 * on the CLI chosen for it (Claude to start with). Once a seat is on Codex, it says which Windows
 * sandbox mode Codex seats would run under. Start creates the room for the selected folder;
 * Start is the confirmation. A folder has one live room: when the room manager refuses a start
 * because of it, the dialog offers to open that room.
 */
export const NewGroupChatDialog = ({ isOpen, folder, onClose, onStarted, onOpenRoom }: NewGroupChatDialogProps) => {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const { backdropProps, panelProps } = useOverlay({ isOpen, onClose, initialFocusRef: fieldRef });
  const titleId = useId();
  const fieldId = useId();
  const seatFieldId = useId();
  const [problem, setProblem] = useState("");
  const [clis, setClis] = useState<SeatCli[]>(() => [...TEAM]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The folder's live room, offered when a start is refused
  const [liveRoom, setLiveRoom] = useState<Room | null>(null);
  // A start that answers after the dialog has gone sets nothing in it
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  if (!isOpen) return null;

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (!problem.trim() || starting) return;
    setStarting(true);
    setError(null);
    setLiveRoom(null);
    try {
      const room = await startRoom(folder, problem, clis);
      onStarted(room);
      if (!live.current) return;
      setProblem("");
      onClose();
    } catch (err) {
      if (!live.current) return;
      setError(err instanceof Error ? err.message : String(err));
      // The room manager refuses a second room in a folder; the dialog offers the one there is
      const there = await liveRoomIn(folder).catch(() => null);
      if (live.current && there && isSamePath(there.folder, folder)) setLiveRoom(there);
    } finally {
      if (live.current) setStarting(false);
    }
  };

  return (
    <div {...backdropProps} className="fixed inset-0 z-50 flex items-start justify-center pt-24 bg-black/60 p-4">
      <div
        {...panelProps}
        aria-labelledby={titleId}
        className="focus:outline-hidden w-full max-w-lg bg-[#161b22] border border-[#30363d] rounded-lg shadow-2xl p-4 space-y-3 text-[#c9d1d9]"
      >
        <h2 id={titleId} className="text-sm font-semibold text-white">
          New Group chat
        </h2>
        <p className="text-xs text-[#8b949e] font-mono truncate" title={folder}>
          {folder}
        </p>
        <form onSubmit={start} className="space-y-3">
          <label htmlFor={fieldId} className="block text-xs font-medium text-[#c9d1d9]">
            Problem
          </label>
          <textarea
            id={fieldId}
            ref={fieldRef}
            value={problem}
            onChange={(e) => setProblem(e.target.value)}
            rows={6}
            placeholder="What should the room work on?"
            className="w-full px-2 py-1.5 rounded-md border border-[#30363d] bg-[#0d1117] text-xs text-white placeholder-[#8b949e] focus:border-(--quay-accent) focus:outline-hidden"
          />
          <div className="flex gap-3">
            {clis.map((cli, seat) => {
              // A seat's place in the team is its identity, as the room manager numbers its seats
              const seatId = `seat-${seat + 1}`;
              return (
                <div key={seatId} className="flex-1 space-y-1">
                  <label htmlFor={`${seatFieldId}-${seatId}`} className="block text-xs font-medium text-[#c9d1d9]">
                    Seat {seat + 1} CLI
                  </label>
                  <select
                    id={`${seatFieldId}-${seatId}`}
                    value={cli}
                    onChange={(e) => {
                      const chosen = SEAT_CLIS.find((c) => c.id === e.target.value)?.id;
                      if (chosen) setClis((current) => current.map((c, i) => (i === seat ? chosen : c)));
                    }}
                    className="w-full h-8 px-2 rounded-md border border-[#30363d] bg-[#0d1117] text-xs text-white focus:border-(--quay-accent) focus:outline-hidden"
                  >
                    {SEAT_CLIS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-[#8b949e]">{teamLine(clis)}</p>
          <CodexSandboxChoice clis={clis} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="h-8 px-3 rounded-md text-xs text-[#c9d1d9] hover:bg-[#21262d]">
              Cancel
            </button>
            <button
              type="submit"
              disabled={starting || !problem.trim()}
              className="h-8 px-3 rounded-md border border-[#1f6feb] bg-[#1f6feb] text-xs font-medium text-white enabled:hover:bg-[#388bfd] disabled:opacity-50"
            >
              Start Group chat
            </button>
          </div>
        </form>
        {error && (
          <p role="alert" className="text-[11px] text-[#f85149] whitespace-pre-wrap">
            {error}
          </p>
        )}
        {onOpenRoom && liveRoom && isSamePath(liveRoom.folder, folder) && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                onOpenRoom(liveRoom);
                onClose();
              }}
              className="h-8 px-3 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d]"
            >
              Open the live Group chat
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
