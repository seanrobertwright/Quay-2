import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isSamePath } from "../../utils/paths.ts";
import { useOverlay } from "../overlay/useOverlay.ts";
import { CodexSandboxChoice } from "./CodexSandboxChoice.tsx";
import { BUTTON_FOCUS, FIELD, LABEL } from "./dialogStyles.ts";
import { GroupChatPresets } from "./GroupChatPresets.tsx";
import { liveRoomIn, seatCliStates, startRoom } from "./groupChatApi.ts";
import { formFromPreset } from "./presets.ts";
import type { Room } from "./roomTypes.ts";
import { SEAT_CLIS, seatCliLabel, type SeatCli } from "./seatClis.ts";
import { participantColour } from "./seatColours.ts";
import {
  cliOf,
  defaultTurnTimeout,
  formFromRoom,
  limitsLine,
  MAX_PERSPECTIVE_CHARS,
  MAX_ROUND_CAP,
  MAX_SEATS,
  MAX_TURN_TIMEOUT,
  MIN_ROUND_CAP,
  MIN_SEATS,
  MIN_TURN_TIMEOUT,
  newForm,
  resizeSeats,
  setupOf,
  NO_OFF_REASONS,
  type OffReasons,
  startBlocker,
  type SeatChoice,
  type SetupForm,
} from "./setupForm.ts";

interface NewGroupChatDialogProps {
  isOpen: boolean;
  /** The selected folder, which the room belongs to and its seats run in. */
  folder: string;
  /** The project `folder` is part of in the Projects panel, which the room records; null when the panel shows none. */
  projectFolder?: string | null;
  /** A room's record to fill the dialog in from, for New Group chat from this record. Read each time the dialog opens. */
  from?: Room | null;
  onClose: () => void;
  /** Called with the room once it has started. */
  onStarted: (room: Room) => void;
  /** Opens the tab of the folder's live room, when the operator takes the offer of it. Without it the dialog makes no offer. */
  onOpenRoom?: (room: Room) => void;
}

/** Every seat CLI as an option, a CLI that isn't installed, or can't run a seat in the folder, listed and off with the reason. */
const CliOptions = ({ installed, offReasons }: { installed: ReadonlySet<SeatCli> | null; offReasons: OffReasons }) =>
  SEAT_CLIS.map((cli) => {
    const missing = installed !== null && !installed.has(cli.id);
    const reason = missing ? "Not installed" : offReasons.get(cli.id);
    return (
      <option key={cli.id} value={cli.id} disabled={reason !== undefined}>
        {reason !== undefined ? `${cli.label} (${reason})` : cli.label}
      </option>
    );
  });

/** A select of the team default and every seat CLI. */
const ChoiceSelect = ({
  id,
  label,
  value,
  teamCli,
  installed,
  offReasons,
  onChange,
}: {
  id?: string;
  label?: string;
  value: SeatChoice;
  teamCli: SeatCli;
  installed: ReadonlySet<SeatCli> | null;
  offReasons: OffReasons;
  onChange: (choice: SeatChoice) => void;
}) => (
  <select
    id={id}
    aria-label={label}
    value={value}
    onChange={(e) => {
      const picked = e.target.value === "team" ? "team" : SEAT_CLIS.find((c) => c.id === e.target.value)?.id;
      if (picked) onChange(picked);
    }}
    className={`${FIELD} w-full`}
  >
    <option value="team">Team default ({seatCliLabel(teamCli)})</option>
    <CliOptions installed={installed} offReasons={offReasons} />
  </select>
);

const Field = ({ id, label, children, className = "" }: { id: string; label: string; children: ReactNode; className?: string }) => (
  <div className={`space-y-1 ${className}`}>
    <label htmlFor={id} className={LABEL}>
      {label}
    </label>
    {children}
  </div>
);

/**
 * New Group chat, opened from the Agents panel or the palette, for the selected folder: the
 * problem; the team CLI, its flags and the Synthesizer's CLI; the seat count; one row per seat with
 * its perspective and its CLI, the team default or an override with its own flags; and the round
 * cap, the turn timeout and the room budget. Until the operator types a turn timeout, or a preset
 * or a record sets one, it is `defaultTurnTimeout` for the seats' CLIs. The footer's limits line
 * shows the worst case as the form changes. Start is the confirmation, for a room of any size. A
 * folder has one live room: when the room manager refuses a start because of it, the dialog offers
 * to open that room. A CLI that isn't installed, or that the backend says can't run a seat in the folder (Antigravity
 * in a project with workspace hooks or custom agents), is listed and off with the reason. Once a seat, the Synthesizer
 * included, is on Codex, it says
 * which Windows sandbox mode Codex seats would run under. The presets column on the left fills the
 * team in from a built-in preset or one of the operator's own, and saves the team as a preset.
 */
export const NewGroupChatDialog = (props: NewGroupChatDialogProps) => {
  // Each opening from a record fills a new form in from it. A new team's form is kept between
  // openings, so a Cancel by mistake loses nothing.
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.isOpen);
  if (props.isOpen !== wasOpen) {
    setWasOpen(props.isOpen);
    if (props.isOpen && props.from) setOpening((before) => before + 1);
  }
  return <NewGroupChatForm key={props.from ? `${props.from.id} ${opening}` : "new"} {...props} />;
};

/** The dialog's form, which lives as long as its key: one opening from a record, or every opening for a new team. */
const NewGroupChatForm = ({ isOpen, folder, projectFolder = null, from, onClose, onStarted, onOpenRoom }: NewGroupChatDialogProps) => {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const { backdropProps, panelProps } = useOverlay({ isOpen, onClose, initialFocusRef: fieldRef });
  const idBase = useId();
  const ids = {
    title: `${idBase}-title`,
    problem: `${idBase}-problem`,
    teamCli: `${idBase}-team-cli`,
    teamFlags: `${idBase}-team-flags`,
    synthesizer: `${idBase}-synthesizer`,
    synthesizerFlags: `${idBase}-synthesizer-flags`,
    seatCount: `${idBase}-seat-count`,
    roundCap: `${idBase}-round-cap`,
    turnTimeout: `${idBase}-turn-timeout`,
    budget: `${idBase}-budget`,
    debate: `${idBase}-debate`,
    debateHint: `${idBase}-debate-hint`,
    limits: `${idBase}-limits`,
    blocker: `${idBase}-blocker`,
  };
  // Each seat row's key, which names it for React and never changes
  const rows = useRef(0);
  const newKey = () => `${idBase}-seat-${(rows.current += 1)}`;
  const [entered, setEntered] = useState<SetupForm>(() => (from ? formFromRoom(from, newKey) : newForm("claude", newKey)));
  // Until the operator types a turn timeout, or a preset or a record sets one, it is the default
  // for the seats' CLIs, and follows them as they change
  const [timeoutSet, setTimeoutSet] = useState(Boolean(from));
  const form: SetupForm = timeoutSet ? entered : { ...entered, turnTimeout: String(defaultTurnTimeout(entered)) };
  // The CLIs found installed, or null until they are known; until then none is marked off
  const [installed, setInstalled] = useState<ReadonlySet<SeatCli> | null>(null);
  // The CLIs that can't run a seat in the folder, and why; none until they are known
  const [offReasons, setOffReasons] = useState<OffReasons>(NO_OFF_REASONS);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The folder's live room, offered when a start is refused
  const [liveRoom, setLiveRoom] = useState<Room | null>(null);
  // Each opening shows no refusal and no offer from an earlier Start, and a Start that answers
  // after the dialog closed sets neither in a later opening
  const [shownOpen, setShownOpen] = useState(isOpen);
  const opening = useRef(0);
  if (isOpen !== shownOpen) {
    setShownOpen(isOpen);
    if (isOpen) {
      setError(null);
      setLiveRoom(null);
    }
  }
  useEffect(() => {
    if (isOpen) opening.current += 1;
  }, [isOpen]);
  // A start that answers after the dialog has gone sets nothing in it
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    seatCliStates(folder).then(
      (found) => {
        if (!current) return;
        setInstalled(found.installed);
        setOffReasons(found.offReasons);
      },
      // Not knowing which CLIs are installed marks none off; a seat on a missing one fails its turn,
      // and the room manager still refuses a CLI that can't run a seat in the folder
      () => {},
    );
    return () => {
      current = false;
    };
  }, [isOpen, folder]);
  if (!isOpen) return null;

  const update = (change: Partial<SetupForm>) => setEntered((before) => ({ ...before, ...change }));
  const updateSeat = (key: string, change: Partial<SetupForm["seats"][number]>) =>
    setEntered((before) => ({ ...before, seats: before.seats.map((s) => (s.key === key ? { ...s, ...change } : s)) }));
  const blocker = startBlocker(form, installed ?? new Set(SEAT_CLIS.map((c) => c.id)), offReasons);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (blocker || starting) return;
    setStarting(true);
    setError(null);
    setLiveRoom(null);
    const startedIn = opening.current;
    const stillShown = () => live.current && opening.current === startedIn;
    try {
      const room = await startRoom(folder, projectFolder, setupOf(form));
      onStarted(room);
      if (!live.current) return;
      setEntered(newForm(form.teamCli, newKey));
      setTimeoutSet(false);
      onClose();
    } catch (err) {
      if (!stillShown()) return;
      setError(err instanceof Error ? err.message : String(err));
      // The room manager refuses a second room in a folder; the dialog offers the one there is
      const there = await liveRoomIn(folder).catch(() => null);
      if (stillShown() && there && isSamePath(there.folder, folder)) setLiveRoom(there);
    } finally {
      if (live.current) setStarting(false);
    }
  };

  return (
    <div {...backdropProps} className="fixed inset-0 z-50 flex items-start justify-center pt-16 bg-black/60 p-4">
      <div
        {...panelProps}
        aria-labelledby={ids.title}
        className="focus:outline-hidden w-full max-w-5xl max-h-[calc(100vh-6rem)] overflow-y-auto bg-[#161b22] border border-[#30363d] rounded-lg shadow-2xl p-4 space-y-3 text-[#c9d1d9]"
      >
        <h2 id={ids.title} className="text-sm font-semibold text-white">
          New Group chat
        </h2>
        <p className="text-xs text-[#8b949e] font-mono truncate" title={folder}>
          {folder}
        </p>
        <div className="grid gap-3 sm:grid-cols-[13rem_1fr]">
        <GroupChatPresets
          form={form}
          onApply={(preset) => {
            setEntered((before) => formFromPreset(before, preset, newKey));
            setTimeoutSet(true);
          }}
        />
        <form onSubmit={start} className="min-w-0 space-y-3">
          <Field id={ids.problem} label="Problem">
            <textarea
              id={ids.problem}
              ref={fieldRef}
              value={form.problem}
              onChange={(e) => update({ problem: e.target.value })}
              rows={4}
              placeholder="What should the room work on?"
              className={`${FIELD} h-auto w-full py-1.5`}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field id={ids.teamCli} label="Team CLI">
              <select
                id={ids.teamCli}
                value={form.teamCli}
                onChange={(e) => {
                  const picked = SEAT_CLIS.find((c) => c.id === e.target.value)?.id;
                  if (picked) update({ teamCli: picked });
                }}
                className={`${FIELD} w-full`}
              >
                <CliOptions installed={installed} offReasons={offReasons} />
              </select>
            </Field>
            <Field id={ids.teamFlags} label="Team flags">
              <input
                id={ids.teamFlags}
                type="text"
                value={form.teamFlags}
                onChange={(e) => update({ teamFlags: e.target.value })}
                placeholder="e.g. --model opus"
                spellCheck={false}
                className={`${FIELD} w-full font-mono`}
              />
            </Field>
            <Field id={ids.synthesizer} label="Synthesizer CLI">
              <ChoiceSelect
                id={ids.synthesizer}
                value={form.synthesizer.cli}
                teamCli={form.teamCli}
                installed={installed}
                offReasons={offReasons}
                onChange={(cli) => update({ synthesizer: { ...form.synthesizer, cli } })}
              />
            </Field>
            {form.synthesizer.cli !== "team" && (
              <Field id={ids.synthesizerFlags} label="Synthesizer flags">
                <input
                  id={ids.synthesizerFlags}
                  type="text"
                  value={form.synthesizer.flags}
                  onChange={(e) => update({ synthesizer: { ...form.synthesizer, flags: e.target.value } })}
                  spellCheck={false}
                  className={`${FIELD} w-full font-mono`}
                />
              </Field>
            )}
          </div>
          <Field id={ids.seatCount} label={`Participant seats (${MIN_SEATS} to ${MAX_SEATS}), plus the Synthesizer`}>
            <select
              id={ids.seatCount}
              value={form.seats.length}
              onChange={(e) => setEntered((before) => resizeSeats(before, Number(e.target.value), newKey))}
              className={`${FIELD} w-24`}
            >
              {Array.from({ length: MAX_SEATS - MIN_SEATS + 1 }, (_, i) => MIN_SEATS + i).map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </Field>
          <ol aria-label="Seats" className="space-y-1.5">
            {form.seats.map((seat, at) => {
              const n = at + 1;
              return (
                <li key={seat.key} className="grid grid-cols-[1.5rem_1fr_11rem_10rem] items-center gap-2">
                  <span className="flex items-center gap-1 text-xs text-[#8b949e]">
                    <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: participantColour(at) }} />
                    {n}
                  </span>
                  <input
                    type="text"
                    aria-label={`Perspective for seat ${n}`}
                    value={seat.perspective}
                    onChange={(e) => updateSeat(seat.key, { perspective: e.target.value })}
                    placeholder={`Generalist, named ${seatCliLabel(cliOf(form, seat.cli))}`}
                    maxLength={MAX_PERSPECTIVE_CHARS}
                    className={`${FIELD} w-full`}
                  />
                  <ChoiceSelect
                    label={`CLI for seat ${n}`}
                    value={seat.cli}
                    teamCli={form.teamCli}
                    installed={installed}
                    offReasons={offReasons}
                    onChange={(cli) => updateSeat(seat.key, { cli })}
                  />
                  {seat.cli === "team" ? (
                    <span className="text-[11px] text-[#8b949e]">Team flags</span>
                  ) : (
                    <input
                      type="text"
                      aria-label={`Flags for seat ${n}`}
                      value={seat.flags}
                      onChange={(e) => updateSeat(seat.key, { flags: e.target.value })}
                      spellCheck={false}
                      className={`${FIELD} w-full font-mono`}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <div className="grid grid-cols-3 gap-3">
            <Field id={ids.roundCap} label={`Round cap (${MIN_ROUND_CAP} to ${MAX_ROUND_CAP})`}>
              <input
                id={ids.roundCap}
                type="number"
                min={MIN_ROUND_CAP}
                max={MAX_ROUND_CAP}
                step={1}
                value={form.roundCap}
                onChange={(e) => update({ roundCap: e.target.value })}
                className={`${FIELD} w-full`}
              />
            </Field>
            <Field id={ids.turnTimeout} label={`Turn timeout, minutes (${MIN_TURN_TIMEOUT} to ${MAX_TURN_TIMEOUT})`}>
              <input
                id={ids.turnTimeout}
                type="number"
                min={MIN_TURN_TIMEOUT}
                max={MAX_TURN_TIMEOUT}
                step={1}
                value={form.turnTimeout}
                onChange={(e) => {
                  update({ turnTimeout: e.target.value });
                  setTimeoutSet(true);
                }}
                className={`${FIELD} w-full`}
              />
            </Field>
            <Field id={ids.budget} label="Room budget, $ (empty for No budget)">
              <input
                id={ids.budget}
                type="text"
                inputMode="decimal"
                value={form.budget}
                onChange={(e) => update({ budget: e.target.value })}
                className={`${FIELD} w-full`}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <input
              id={ids.debate}
              type="checkbox"
              checked={form.debate}
              onChange={(e) => update({ debate: e.target.checked })}
              aria-describedby={ids.debateHint}
              className={`accent-[#58a6ff] ${BUTTON_FOCUS}`}
            />
            <label htmlFor={ids.debate} className="text-xs text-[#c9d1d9]">
              Debate round
            </label>
            <span id={ids.debateHint} className="text-[11px] text-[#8b949e]">
              After Proposals, each participant answers one or two other seats' proposals before the first draft.
            </span>
          </div>
          <p className="text-[11px] text-[#8b949e]">Every seat is read-only while the room deliberates.</p>
          <CodexSandboxChoice clis={[...form.seats.map((seat) => cliOf(form, seat.cli)), cliOf(form, form.synthesizer.cli)]} />
          <div className="flex flex-wrap items-center gap-2 border-t border-[#30363d] pt-3">
            <p id={ids.limits} aria-live="polite" className="min-w-0 flex-1 font-mono text-[11px] text-[#c9d1d9]">
              {limitsLine(form)}
            </p>
            <button type="button" onClick={onClose} className={`h-8 px-3 rounded-md text-xs text-[#c9d1d9] hover:bg-[#21262d] ${BUTTON_FOCUS}`}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={starting || blocker !== null}
              aria-describedby={blocker ? `${ids.limits} ${ids.blocker}` : ids.limits}
              className={`h-8 px-3 rounded-md border border-[#1f6feb] bg-[#1f6feb] text-xs font-medium text-white enabled:hover:bg-[#388bfd] disabled:opacity-50 ${BUTTON_FOCUS}`}
            >
              Start Group chat
            </button>
          </div>
          {blocker && (
            <p id={ids.blocker} className="text-[11px] text-[#8b949e]">
              {blocker}
            </p>
          )}
        </form>
        </div>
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
              className={`h-8 px-3 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] ${BUTTON_FOCUS}`}
            >
              Open the live Group chat
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
