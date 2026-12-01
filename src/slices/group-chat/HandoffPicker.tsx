import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { PermissionMode } from "../terminal/types.ts";
import { useGateCommand } from "./GateActions.tsx";
import { handOffToTerminal, type TerminalHandoff } from "./handoffApi.ts";
import { handedOffLine, handoffPicker, permissionModes } from "./handoffView.ts";
import type { Room } from "./roomTypes.ts";

const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";

/**
 * Approve and start work's picker: two target cards, Run in one terminal (the default) and Submit as
 * Machina work orders (off until it is built); whose session the terminal resumes, the Synthesizer's
 * by default; and the permission mode it launches in, Interactive Approvals by default. Open
 * terminal sends the choice to the room manager, which opens the terminal and hands the room off.
 */
export function HandoffPicker({ room, handoff, onBack }: { room: Room; handoff: TerminalHandoff; onBack: () => void }) {
  const headingId = useId();
  const targetName = useId();
  const modeName = useId();
  const seatFieldId = useId();
  const seatNoteId = useId();
  const picker = handoffPicker(room);
  const [seatId, setSeatId] = useState(picker.defaultSeat);
  const seat = picker.seats.find((s) => s.id === seatId) ?? null;
  const modes = seat ? permissionModes(seat.cli) : null;
  const [mode, setMode] = useState<PermissionMode>(modes?.defaultMode ?? "normal");
  const { busy, error, run } = useGateCommand();

  const open = () => {
    if (!seat) return;
    void run(async () => {
      const { terminal } = await handOffToTerminal(room.id, { seatId: seat.id, permissionMode: mode }, handoff.terminalSize());
      handoff.onOpened(terminal);
    });
  };

  return (
    <section aria-labelledby={headingId} className="mt-3 flex flex-col gap-3 rounded border border-[#30363d] p-3 text-xs">
      <h3 id={headingId} className="text-sm font-semibold text-[#c9d1d9]">
        Approve and start work
      </h3>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[#8b949e]">Where the work runs</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {picker.targets.map((target) => (
            <label
              key={target.key}
              className={`flex gap-2 rounded-md border p-2 ${target.selected ? "border-(--quay-accent) bg-[#161b22]" : "border-[#30363d]"} ${target.enabled ? "" : "opacity-60"}`}
            >
              <input
                type="radio"
                name={targetName}
                checked={target.selected}
                disabled={!target.enabled}
                readOnly
                className="mt-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold text-[#c9d1d9]">{target.label}</span>
                <span className="text-[#8b949e]">{target.description}</span>
                {target.reason && <span className="text-[#8b949e]">{target.reason}</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1">
        <label htmlFor={seatFieldId} className="text-[#c9d1d9]">
          Resume the session of
        </label>
        <select
          id={seatFieldId}
          value={seatId ?? ""}
          aria-describedby={seat ? seatNoteId : undefined}
          onChange={(e) => setSeatId(e.target.value)}
          className="h-7 w-full max-w-xs rounded-md border border-[#30363d] bg-[#0d1117] px-2 text-xs text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        >
          {picker.seats.map((s) => (
            <option key={s.id} value={s.id} disabled={!s.enabled}>
              {s.label}
            </option>
          ))}
        </select>
        {seat && (
          <p id={seatNoteId} className="text-[#8b949e]">
            {seat.note}
          </p>
        )}
      </div>
      {modes && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-[#c9d1d9]">Permission mode</legend>
          {modes.options.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {modes.options.map((option) => (
                <label key={option.mode} className="flex items-center gap-1 text-[#c9d1d9]">
                  <input
                    type="radio"
                    name={modeName}
                    checked={mode === option.mode}
                    onChange={() => setMode(option.mode)}
                    className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
                  />
                  {option.label}
                </label>
              ))}
            </div>
          )}
          {modes.note && <p className="text-[#8b949e]">{modes.note}</p>}
          {mode === "skip" && modes.options.length > 0 && (
            <p className="flex items-center gap-1 text-[#ff7b72]">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              The agent will run shell tools and edit files without asking.
            </p>
          )}
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || !seat} onClick={open} className={BUTTON}>
          Open terminal
        </button>
        <button type="button" disabled={busy} onClick={onBack} className={BUTTON}>
          Back
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[#ff7b72]">
          {error}
        </p>
      )}
    </section>
  );
}

/** A Handed off room's line: the terminal its plan went to, which it focuses while the terminal is open. */
export function HandedOffLine({ room, handoff }: { room: Room; handoff?: TerminalHandoff }) {
  const line = handedOffLine(room, (id) => handoff?.terminalNames.get(id) ?? null);
  if (!line) return null;
  const { terminalId } = line;
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl text-xs">
      {terminalId !== null && handoff ? (
        <button
          type="button"
          onClick={() => handoff.onShow(terminalId)}
          className="text-(--quay-accent) underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        >
          {line.text}
        </button>
      ) : (
        <p className="text-[#c9d1d9]">{line.text}</p>
      )}
      <p className="text-[#8b949e]">{line.note}</p>
    </div>
  );
}
