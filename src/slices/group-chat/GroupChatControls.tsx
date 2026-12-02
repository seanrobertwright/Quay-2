import { useEffect, useId, useRef, useState } from "react";
import type { ControlsView } from "./controlsView.ts";
import { interject, pauseRoom, resumeRoom, stopRoom } from "./groupChatApi.ts";

export const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
export const DANGER =
  "rounded border border-[#f85149]/60 px-2 py-1 text-[#ff7b72] hover:bg-[#f85149]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
/**
 * The control bar's row of controls, which every control bar part's popover is placed against, so
 * a popover opens inside the tab however narrow its part is. Its parts set no position of their own.
 */
export const POPOVER_ANCHOR = "relative";
/** Where a control bar part's popover sits: under the `POPOVER_ANCHOR` row, from its right edge, over the content below. */
export const POPOVER = "absolute right-0 top-full z-10 mt-1";

/**
 * Sends one room command at a time and keeps why the last one was refused. A command sent while
 * one is in flight is ignored and `send` answers false, so a control marked `aria-disabled={busy}`
 * can call `send` on every press. Only the latest command, while the component is drawn, may set
 * anything.
 */
export function useRoomCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const inFlight = useRef(false);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const send = async (command: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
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
      inFlight.current = false;
      if (id === request.current) setBusy(false);
    }
  };
  return { busy, error, send };
}

interface ControlsProps {
  roomId: string;
  view: ControlsView;
  /** Whether the room is paused by the operator, the one pause the bar's Resume ends; every other pause goes on from its band. */
  pausedByYou: boolean;
  /** Counts the times a band's Stop was pressed: each new count opens the confirmation here, in the bar. */
  stopAsked?: number;
  /** Takes focus to where the room's status shows once Stop room has removed the controls, so it never drops to the page. */
  onStopSent?: () => void;
}

/**
 * The control bar's Pause or Resume, and Stop, which asks first in the bar itself. Resume here
 * ends a pause by the operator; a room paused for any other reason goes on from its band.
 *
 * Keyboard focus never drops to the page: Pause and Resume are one button whose name changes, so
 * focus stays on the control that took the pressed one's place. Stop, here or on a band, takes
 * focus to Stop room, Cancel takes it back to Stop, and Stop room hands it to `onStopSent`. A
 * button that is busy is marked with `aria-disabled` and `useRoomCommand` ignores its presses,
 * rather than it being disabled, since a disabled button loses focus.
 */
export function GroupChatControls({ roomId, view, pausedByYou, stopAsked = 0, onStopSent }: ControlsProps) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, send } = useRoomCommand();
  const stopButton = useRef<HTMLButtonElement>(null);
  const stopRoomButton = useRef<HTMLButtonElement>(null);
  // Which of Stop and Stop room takes focus once the confirmation opens or closes; none until a press
  const [focusAfterToggle, setFocusAfterToggle] = useState(false);
  useEffect(() => {
    if (!focusAfterToggle) return;
    setFocusAfterToggle(false);
    (confirming ? stopRoomButton : stopButton).current?.focus();
  }, [confirming, focusAfterToggle]);
  const toggleConfirming = (open: boolean) => {
    setConfirming(open);
    setFocusAfterToggle(true);
  };
  // A band's Stop opens the same confirmation
  const seenAsk = useRef(stopAsked);
  useEffect(() => {
    if (stopAsked === seenAsk.current) return;
    seenAsk.current = stopAsked;
    if (!view.canStop) return;
    setConfirming(true);
    setFocusAfterToggle(true);
  }, [stopAsked, view.canStop]);
  const pause = view.pause === "resume" && !pausedByYou ? null : view.pause;
  return (
    <>
      {pause !== null && (
        <button
          type="button"
          data-bar-part="pause"
          aria-disabled={busy}
          onClick={() => void send(() => (pause === "pause" ? pauseRoom(roomId) : resumeRoom(roomId)))}
          className={BUTTON}
        >
          {pause === "pause" ? "Pause" : "Resume"}
        </button>
      )}
      {view.canStop && !confirming && (
        <button ref={stopButton} type="button" data-bar-part="stop" onClick={() => toggleConfirming(true)} className={DANGER}>
          Stop
        </button>
      )}
      {view.canStop && confirming && (
        <div role="group" aria-label="Confirm stop" data-bar-part="stop" className="flex min-w-0 basis-full flex-wrap items-center justify-end gap-2">
          <span className="text-[#c9d1d9]">Stop this room? Running turns are killed and their partial replies thrown away.</span>
          {/* The two buttons stay together on one line whatever the width */}
          <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <button
              ref={stopRoomButton}
              type="button"
              aria-disabled={busy}
              onClick={() => {
                void send(() => stopRoom(roomId)).then((sent) => {
                  if (!sent) return;
                  setConfirming(false);
                  onStopSent?.();
                });
              }}
              className={DANGER}
            >
              Stop room
            </button>
            <button type="button" onClick={() => toggleConfirming(false)} className={BUTTON}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="basis-full text-[#ff7b72]">
          {error}
        </p>
      )}
    </>
  );
}

/** The interject box: a message to the whole room, for every prompt of its next phase. */
export function GroupChatInterject({ roomId, view }: { roomId: string; view: ControlsView }) {
  const fieldId = useId();
  const hintId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const { busy, error, send } = useRoomCommand();
  const { enabled, hint } = view.interject;
  const submit = async () => {
    if (!(await send(() => interject(roomId, text)))) return;
    setText("");
    // Send turns off with the box empty, so focus goes back to the box for the next message
    field.current?.focus();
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
          ref={field}
          id={fieldId}
          aria-describedby={hintId}
          disabled={!enabled}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={2}
          className="min-w-0 flex-1 rounded border border-[#30363d] bg-[#0d1117] p-2 text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50"
        />
        <button type="submit" disabled={!enabled || text.trim() === ""} aria-disabled={busy} className={BUTTON}>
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
