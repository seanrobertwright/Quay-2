import { BUTTON, DANGER, useRoomCommand } from "./GroupChatControls.tsx";
import { DeleteRoomRecord } from "./DeleteRoomRecord.tsx";
import { deleteRoomRecord, goToGateNow, raiseBudget, resumeRoom } from "./groupChatApi.ts";
import type { BandAction, PauseBand } from "./pauseBand.ts";
import { roomName } from "./roomFolders.ts";
import type { Room } from "./roomTypes.ts";

const TONE: Record<PauseBand["tone"], string> = {
  amber: "border-l-[#d29922] bg-[#d29922]/10",
  red: "border-l-[#f85149] bg-[#f85149]/10",
  muted: "border-l-[#8b949e] bg-[#161b22]",
};

interface BandProps {
  room: Room;
  band: PauseBand;
  /** Opens Quay's view of the room folder's working-tree changes, for View the change; absent when it can't. */
  onViewChange?: () => void;
  /** Opens the bar's Stop confirmation, so Stop asks in the bar itself. */
  onStop: () => void;
  /** Opens the New Group chat dialog filled in from this room, on a record. */
  onNewFrom?: (room: Room) => void;
  /** Told once the room manager took Resume or Resume the room, so focus goes to the room's status line, even when the band went first. */
  onResumed?: () => void;
  /** Told once the room's record was deleted. */
  onDeleted?: (roomId: string) => void;
}

/**
 * The band under the control bar: why the room isn't running, and the actions for it. A pause's
 * actions send the room manager's commands; its Stop opens the bar's confirmation. A record's band
 * carries New Group chat from this record and Delete record. Its words scroll inside the band past a
 * few lines, so a long reason never pushes the stream out of the tab.
 */
export function GroupChatBand({ room, band, onViewChange, onStop, onNewFrom, onResumed, onDeleted }: BandProps) {
  const { busy, error, send } = useRoomCommand();
  const command = (run: () => Promise<unknown>) => () => void send(run);
  const control = (action: BandAction) => {
    switch (action.kind) {
      case "resume":
      case "resumeRoom":
        // Told from inside the command, so it is told even when the room's report of running again
        // took the band away before the room manager's answer came
        return commandButton(
          action,
          action.off
            ? () => {}
            : command(async () => {
                await resumeRoom(room.id);
                onResumed?.();
              }),
          true,
        );
      case "raiseBudget":
        return commandButton(action, command(() => raiseBudget(room.id)), true);
      case "goToGate":
        return commandButton(action, command(() => goToGateNow(room.id)));
      case "viewChange":
        return onViewChange && commandButton(action, onViewChange);
      case "stop":
        return (
          <button key={action.kind} type="button" onClick={onStop} className={DANGER}>
            {action.label}
          </button>
        );
      case "newFrom":
        return onNewFrom && commandButton(action, () => onNewFrom(room));
      case "deleteRecord":
        return (
          onDeleted && (
            <DeleteRoomRecord
              key={action.kind}
              name={`the record of ${roomName(room)}`}
              onDelete={async () => {
                await deleteRoomRecord(room.id);
                onDeleted(room.id);
              }}
            />
          )
        );
    }
  };
  const commandButton = (action: BandAction, onClick: () => void, primary = false) => (
    <button key={action.kind} type="button" aria-disabled={busy || action.off} onClick={onClick} className={primary ? `${BUTTON} font-semibold` : BUTTON}>
      {action.label}
    </button>
  );
  const controls = band.actions.map(control).filter(Boolean);
  return (
    <section data-pause-band="" aria-label={band.title} className={`mb-2 border-l-4 px-3 py-2 text-xs text-[#c9d1d9] ${TONE[band.tone]}`}>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard */}
      <div role="group" aria-label={`${band.title} in full`} tabIndex={0} data-band-says=""
        className="max-h-24 overflow-y-auto pr-1 outline-none focus-visible:ring-1 focus-visible:ring-(--quay-accent)"
      >
        <p className="break-words">
          <strong>{band.title}</strong> {band.says}
        </p>
        {band.files.length > 0 && (
          <ul aria-label="Changed files" className="mt-1 list-disc pl-5 font-mono">
            {band.files.map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
        )}
        {band.strays.map((line) => (
          <p key={line} className="mt-1 text-[#d29922]">
            {line}
          </p>
        ))}
      </div>
      {controls.length > 0 && (
        <div role="group" aria-label={`Actions: ${band.title}`} className="mt-2 flex flex-wrap items-center gap-2">
          {controls}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1 text-[#ff7b72]">
          {error}
        </p>
      )}
    </section>
  );
}
