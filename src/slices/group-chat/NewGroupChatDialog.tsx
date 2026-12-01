import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useOverlay } from "../overlay/useOverlay.ts";
import { startRoom } from "./groupChatApi.ts";
import type { Room } from "./roomTypes.ts";

interface NewGroupChatDialogProps {
  isOpen: boolean;
  /** The selected folder, which the room belongs to and its seats run in. */
  folder: string;
  onClose: () => void;
  /** Called with the room once it has started. */
  onStarted: (room: Room) => void;
}

/**
 * New Group chat, opened from the palette: the problem, and a team fixed at two participant seats
 * on Claude. Start creates the room for the selected folder; Start is the confirmation.
 */
export const NewGroupChatDialog = ({ isOpen, folder, onClose, onStarted }: NewGroupChatDialogProps) => {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const { backdropProps, panelProps } = useOverlay({ isOpen, onClose, initialFocusRef: fieldRef });
  const titleId = useId();
  const fieldId = useId();
  const [problem, setProblem] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    try {
      const room = await startRoom(folder, problem);
      onStarted(room);
      if (!live.current) return;
      setProblem("");
      onClose();
    } catch (err) {
      if (live.current) setError(err instanceof Error ? err.message : String(err));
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
          <p className="text-xs text-[#8b949e]">Team: 2 participant seats on Claude, read-only while they deliberate.</p>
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
      </div>
    </div>
  );
};
