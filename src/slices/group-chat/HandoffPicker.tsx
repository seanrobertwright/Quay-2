import { useEffect, useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { PermissionMode } from "../terminal/types.ts";
import { useGateCommand } from "./GateActions.tsx";
import { handOffToTerminal, type HandoffWorkspace } from "./handoffApi.ts";
import { onHandoffModeChange, rememberHandoffMode, rememberedHandoffMode } from "./handoffMode.ts";
import { handedOffLine, handoffPicker, permissionModes, trustQuestionNote } from "./handoffView.ts";
import type { Room } from "./roomTypes.ts";
import { WorkOrderReview } from "./WorkOrderReview.tsx";
import { draftWorkOrders, type MachinaHandoff } from "./workOrdersApi.ts";
import { FACTORY_CHECKING, factoryReadiness, factoryUnreadable, reviewList, staleDraftsLine, type FactoryReadiness } from "./workOrdersView.ts";
import { GATE_BUTTON } from "./gateButton.ts";

/**
 * What Machina says of the factory config of the repository `folder` is in, asked again when the
 * folder changes; only the newest answer is kept. Checking until it answers, and off without Machina.
 */
function useFactoryReadiness(folder: string, machina: MachinaHandoff | undefined): FactoryReadiness {
  const [readiness, setReadiness] = useState<FactoryReadiness>(FACTORY_CHECKING);
  useEffect(() => {
    if (!machina) return;
    let current = true;
    setReadiness(FACTORY_CHECKING);
    machina.readiness(folder).then(
      (info) => {
        if (current) setReadiness(factoryReadiness(info));
      },
      (e) => {
        if (current) setReadiness(factoryUnreadable(e));
      },
    );
    return () => {
      current = false;
    };
  }, [folder, machina]);
  return readiness;
}

/**
 * Approve and start work's picker: two target cards, Run in one terminal (the default) and Submit as
 * Machina work orders, on once the repository's factory config is approved and otherwise off with
 * the reason and a link to Factory config. For a terminal: whose session it resumes, the
 * handoff view's `defaultSeat` by default, with why each seat that can't take it is off and whether
 * its CLI may first ask to trust the folder, and the
 * permission mode it launches in, which starts on the one the project's last handoff used, or on
 * Interactive Approvals; Open terminal sends the choice to the room manager, which opens the
 * terminal and hands the room off. While that mode is Skip, the bar with Open terminal warns of it. For work orders: Draft the
 * work orders asks the Synthesizer for drafts and opens the review list, which a room with drafts
 * opens on; beside it, a line says when the room's drafts
 * were made for an earlier plan. In a short gate the choices scroll inside the picker, and its
 * buttons stay in view at its bottom.
 */
export function HandoffPicker({ room, handoff, onBack }: { room: Room; handoff: HandoffWorkspace; onBack: () => void }) {
  const headingId = useId();
  const targetName = useId();
  const modeName = useId();
  const seatFieldId = useId();
  const seatNoteId = useId();
  const factory = useFactoryReadiness(room.folder, handoff.machina);
  const picker = handoffPicker(room, factory);
  const hasDrafts = reviewList(room) !== null;
  // Drafts made for an earlier plan are out of date, said beside Draft the work orders
  const stale = staleDraftsLine(room);
  const staleId = useId();
  const [target, setTarget] = useState<"terminal" | "machina">(hasDrafts ? "machina" : "terminal");
  const [reviewing, setReviewing] = useState(hasDrafts);
  const [seatId, setSeatId] = useState(picker.defaultSeat);
  const seat = picker.seats.find((s) => s.id === seatId) ?? null;
  // The seats that can't take the handoff say why while another seat is selected
  const offSeats = picker.seats.filter((s) => !s.enabled && s.id !== seat?.id);
  const offSeatsId = useId();
  // The seat's CLI may ask whether to trust the folder before it starts, which Quay never answers
  const trustNote = seat ? trustQuestionNote(seat.cli) : null;
  const trustNoteId = useId();
  const seatDescribedBy = [seat ? seatNoteId : null, trustNote ? trustNoteId : null, offSeats.length > 0 ? offSeatsId : null].filter(Boolean).join(" ");
  const modes = seat ? permissionModes(seat.cli) : null;
  // The mode the project's last handoff used, until the operator picks one here
  const [remembered, setRemembered] = useState(() => rememberedHandoffMode(window.localStorage, room));
  // Another room of the project may take it off Skip while this picker is open. One that shows
  // Interactive Approvals never turns to Skip under the operator.
  useEffect(
    () => onHandoffModeChange(() => setRemembered((was) => (was === "skip" ? rememberedHandoffMode(window.localStorage, room) : was))),
    [room],
  );
  const [picked, setPicked] = useState<PermissionMode | null>(null);
  const mode = picked ?? remembered;
  const startsInSkip = mode === "skip" && modes !== null && modes.options.length > 0;
  const skipNoteId = useId();
  const { busy, error, run } = useGateCommand();

  const draft = () => {
    if (hasDrafts) {
      setReviewing(true);
      return;
    }
    void run(() => draftWorkOrders(room.id), () => setReviewing(true));
  };

  if (reviewing) {
    return <WorkOrderReview room={room} onBack={() => setReviewing(false)} />;
  }
  const machinaChosen = target === "machina";

  const open = () => {
    if (!seat) return;
    const cli = permissionModes(seat.cli);
    // A CLI that never asks has no mode to choose, so it takes none from the project and leaves none
    const offersMode = cli.options.length > 0;
    void run(async () => {
      const choice = { seatId: seat.id, permissionMode: offersMode ? mode : cli.defaultMode };
      const { terminal } = await handOffToTerminal(room.id, choice, handoff.terminalSize());
      if (offersMode) rememberHandoffMode(window.localStorage, room, mode);
      handoff.onOpened(terminal);
    });
  };

  return (
    <section aria-labelledby={headingId} className={`mt-3 flex min-h-0 flex-col gap-3 overflow-y-auto rounded border border-[#30363d] p-3 text-xs ${startsInSkip && !machinaChosen ? "scroll-pb-24" : "scroll-pb-12"}`}>
      <h3 id={headingId} className="text-sm font-semibold text-[#c9d1d9]">
        Approve and start work
      </h3>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[#8b949e]">Where the work runs</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {picker.targets.map((option) => (
            <label
              key={option.key}
              className={`flex gap-2 rounded-md border p-2 ${option.key === target ? "border-(--quay-accent) bg-[#161b22]" : "border-[#30363d]"} ${option.enabled ? "" : "opacity-60"}`}
            >
              <input
                type="radio"
                name={targetName}
                checked={option.key === target}
                disabled={!option.enabled}
                onChange={() => setTarget(option.key)}
                className="mt-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold text-[#c9d1d9]">{option.label}</span>
                <span className="text-[#8b949e]">{option.description}</span>
                {option.reason && <span className="text-[#8b949e]">{option.reason}</span>}
              </span>
            </label>
          ))}
        </div>
        {factory.state === "off" && handoff.machina && (
          <button type="button" onClick={handoff.machina.onOpenFactoryConfig} className={`${GATE_BUTTON} self-start`}>
            Open Factory config
          </button>
        )}
      </fieldset>
      {!machinaChosen && (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor={seatFieldId} className="text-[#c9d1d9]">
              Resume the session of
            </label>
            <select
              id={seatFieldId}
              value={seatId ?? ""}
              aria-describedby={seatDescribedBy || undefined}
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
            {trustNote && (
              <p id={trustNoteId} className="text-[#8b949e]">
                {trustNote}
              </p>
            )}
            {offSeats.length > 0 && (
              <ul id={offSeatsId} aria-label="Seats that can't take the handoff" className="text-[#8b949e]">
                {offSeats.map((s) => (
                  <li key={s.id}>
                    {s.label}: {s.note}
                  </li>
                ))}
              </ul>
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
                        aria-describedby={startsInSkip && option.mode === "skip" ? skipNoteId : undefined}
                        onChange={() => setPicked(option.mode)}
                        className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              )}
              {modes.note && <p className="text-[#8b949e]">{modes.note}</p>}
            </fieldset>
          )}
        </>
      )}
      {/* The choices scroll under the buttons, which stay in view at the picker's bottom; the picker's scroll padding keeps a focused choice clear of them */}
      <div data-picker-buttons="" className="sticky -bottom-3 -mb-3 flex flex-wrap items-center gap-2 bg-[#161b22] pb-3">
        {machinaChosen ? (
          <>
            <button type="button" disabled={busy} onClick={draft} aria-describedby={stale ? staleId : undefined} className={GATE_BUTTON}>
              {hasDrafts ? "Review the drafts" : "Draft the work orders"}
            </button>
            {stale && (
              <p id={staleId} className="text-[#8b949e]">
                {stale}
              </p>
            )}
          </>
        ) : (
          <>
            {/* In the bar, since the picker may open on Skip with the choices scrolled out of view */}
            {startsInSkip && (
              <div id={skipNoteId} className="flex w-full flex-col gap-1 pt-2">
                <p className="flex items-center gap-1 text-[#ff7b72]">
                  <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  The agent will run shell tools and edit files without asking.
                </p>
                {picked === null && <p className="text-[#8b949e]">Chosen because your last handoff in this project used it.</p>}
              </div>
            )}
            <button type="button" disabled={busy || !seat} onClick={open} aria-describedby={startsInSkip ? skipNoteId : undefined} className={GATE_BUTTON}>
              Open terminal
            </button>
          </>
        )}
        <button type="button" disabled={busy} onClick={onBack} className={GATE_BUTTON}>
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

/**
 * A Handed off room's line: the terminal its plan went to, which it focuses while the terminal is
 * open, or the work orders it went to, which it opens in the Workflows panel.
 */
export function HandedOffLine({ room, handoff }: { room: Room; handoff?: HandoffWorkspace }) {
  const line = handedOffLine(room, (id) => handoff?.terminalNames.get(id) ?? null);
  if (!line) return null;
  const { terminalId, workOrderIds } = line;
  const machina = handoff?.machina;
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl text-xs">
      {workOrderIds !== null && machina ? (
        <button
          type="button"
          onClick={() => machina.onOpenWorkOrders(workOrderIds)}
          className="text-(--quay-accent) underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        >
          {line.text}
        </button>
      ) : terminalId !== null && handoff ? (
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
