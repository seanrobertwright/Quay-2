import { useEffect, useId, useRef, useState } from "react";
import type { ControlsView } from "./controlsView.ts";
import { interject, pauseRoom, resumeRoom, stopRoom } from "./groupChatApi.ts";

export const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
const DANGER =
  "rounded border border-[#f85149]/60 px-2 py-1 text-[#ff7b72] hover:bg-[#f85149]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";

/**
 * Sends one room command at a time and keeps why the last one was refused. Only the latest
 * command, while the component is drawn, may set anything.
 */
export function useRoomCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const send = async (command: () => Promise<unknown>): Promise<boolean> => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      await command();
      return id === request.current;
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      if (id === request.current) setBusy(false);
    }
  };
  return { busy, error, send };
}

interface ControlsProps {
  roomId: string;
  view: ControlsView;
  /** Opens Quay's view of the room folder's working-tree changes, for View the change. */
  onViewChange?: () => void;
}

/**
 * Pause or Resume, and Stop, which asks first in the bar itself. A room paused for a tree change
 * says what changed, and offers View the change and Resume the room beside Stop.
 */
export function GroupChatControls({ roomId, view, onViewChange }: ControlsProps) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, send } = useRoomCommand();
  const offered = view.pause !== null || view.canStop;
  const { treeChange } = view;
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl text-xs">
      {treeChange && (
        <div data-tree-change="" className="mb-2 rounded border border-[#d29922]/40 bg-[#d29922]/10 px-3 py-2 text-[#c9d1d9]">
          <p>{treeChange.says}</p>
          {treeChange.files.length > 0 && (
            <ul aria-label="Changed files" className="mt-1 max-h-40 list-disc overflow-auto pl-5 font-mono">
              {treeChange.files.map((file) => (
                <li key={file} className="break-all">
                  {file}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {offered && (
        <div role="group" aria-label="Room controls" className="flex flex-wrap items-center gap-2">
          {treeChange && onViewChange && (
            <button type="button" onClick={onViewChange} className={BUTTON}>
              View the change
            </button>
          )}
          {view.pause === "pause" && (
            <button type="button" disabled={busy} onClick={() => void send(() => pauseRoom(roomId))} className={BUTTON}>
              Pause
            </button>
          )}
          {view.pause === "resume" && (
            <button type="button" disabled={busy} onClick={() => void send(() => resumeRoom(roomId))} className={BUTTON}>
              {treeChange ? "Resume the room" : "Resume"}
            </button>
          )}
          {view.canStop && !confirming && (
            <button type="button" onClick={() => setConfirming(true)} className={BUTTON}>
              Stop
            </button>
          )}
          {view.canStop && confirming && (
            <div role="group" aria-label="Confirm stop" className="flex flex-wrap items-center gap-2">
              <span className="text-[#c9d1d9]">Stop this room? Running turns are killed and their partial replies thrown away.</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void send(() => stopRoom(roomId)).then((sent) => sent && setConfirming(false))}
                className={DANGER}
              >
                Stop room
              </button>
              <button type="button" onClick={() => setConfirming(false)} className={BUTTON}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      {view.strays.map((line) => (
        <p key={line} className="mt-1 text-[#d29922]">
          {line}
        </p>
      ))}
      {error && (
        <p role="alert" className="mt-1 text-[#ff7b72]">
          {error}
        </p>
      )}
    </div>
  );
}

/** The interject box: a message to the whole room, for every prompt of its next phase. */
export function GroupChatInterject({ roomId, view }: { roomId: string; view: ControlsView }) {
  const fieldId = useId();
  const hintId = useId();
  const [text, setText] = useState("");
  const { busy, error, send } = useRoomCommand();
  const { enabled, hint } = view.interject;
  const submit = async () => {
    if (await send(() => interject(roomId, text))) setText("");
  };
  return (
    <form
      className="mx-auto mt-3 w-full max-w-3xl text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={fieldId} className="mb-1 block text-[#8b949e]">
        Message the room
      </label>
      <div className="flex items-start gap-2">
        <textarea
          id={fieldId}
          aria-describedby={hintId}
          disabled={!enabled}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={2}
          className="min-w-0 flex-1 rounded border border-[#30363d] bg-[#0d1117] p-2 text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50"
        />
        <button type="submit" disabled={!enabled || busy || text.trim() === ""} className={BUTTON}>
          Send
        </button>
      </div>
      <p id={hintId} className="mt-1 text-[#8b949e]">
        {hint}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-[#ff7b72]">
          {error}
        </p>
      )}
    </form>
  );
}
