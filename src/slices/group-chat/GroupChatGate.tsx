import { useId, useState } from "react";
import { GateActions, PlanEditor, PlanPick } from "./GateActions.tsx";
import type { HandoffWorkspace } from "./handoffApi.ts";
import { HandoffPicker } from "./HandoffPicker.tsx";
import type { Room } from "./roomTypes.ts";
import { gatePlanParts, type GateInterjection, type GateObjection, type GateOption, type GateView } from "./gateView.ts";
import { reviewList } from "./workOrdersView.ts";

/** What the tab shows once the room has a gate: the gate itself, or the stream behind it. */
export type GateShows = "plan" | "transcript";

const SWITCH =
  "rounded-full border px-3 py-0.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-(--quay-accent) aria-pressed:border-(--quay-accent) aria-pressed:text-[#c9d1d9]";

/** The Plan and Transcript switch: the gate takes the stream's place, and Transcript brings the stream back. */
export function GateSwitch({ shows, onShow }: { shows: GateShows; onShow: (shows: GateShows) => void }) {
  return (
    <div role="group" aria-label="Show" className="mx-auto mb-3 flex w-full max-w-5xl items-center gap-2 text-xs text-[#8b949e]">
      <span aria-hidden="true">Show</span>
      {(["plan", "transcript"] as const).map((which) => (
        <button
          key={which}
          type="button"
          aria-pressed={shows === which}
          onClick={() => onShow(which)}
          className={`${SWITCH} ${shows === which ? "" : "border-[#30363d] text-[#8b949e] hover:bg-[#21262d]"}`}
        >
          {which === "plan" ? "Plan" : "Transcript"}
        </button>
      ))}
    </div>
  );
}

/**
 * A room's gate, in the tab in the stream's place: the plan the actions apply to on the left, each
 * of its sections under its heading and word for word, the facts Quay wrote on the right, and the
 * actions in a bar pinned along the bottom. At a No-consensus gate a row of cards above the plan
 * offers the leading draft and each competing option with the seats that back it, followed by the
 * open objections word for word, all drawn as plain text; the operator picks a card before any
 * action is on. Edit turns the plan into a Markdown editor in place, with its own actions in the bar.
 * Approve and start work, and Approve as edited, open the handoff picker when the tab can open a
 * terminal; a room with work order drafts opens on the picker's review list.
 */
export function GroupChatGate({
  room,
  view,
  handoff,
  onLeftGate,
}: {
  room: Room;
  view: GateView;
  handoff?: HandoffWorkspace;
  /** Takes focus to the room's status line once Send to Review or Another round has taken the room on from its gate. */
  onLeftGate?: () => void;
}) {
  const roomId = room.id;
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  // Whether Cancel closed the editor, so the action bar takes focus back to the control that opened it
  const [cancelled, setCancelled] = useState(false);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  // A room with work order drafts at its gate reopens on their review list
  const [picking, setPicking] = useState(() => reviewList(room) !== null);
  const canHandOff = handoff !== undefined;
  const { actions } = view;
  const editorOpen = editing && actions !== null;

  return (
    <section aria-labelledby={headingId} className="mx-auto mb-4 w-full max-w-5xl rounded-md border border-[#30363d] bg-[#161b22] p-3">
      <h2 id={headingId} className="mb-2 text-sm font-semibold text-[#c9d1d9]">
        {view.heading}
      </h2>
      {view.pick ? <PlanPick roomId={roomId} choices={view.pick} /> : view.deadlock && <DeadlockOptions options={view.deadlock.options} />}
      {view.deadlock && <OpenObjections objections={view.deadlock.objections} />}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_16rem]">
        {editorOpen ? (
          <PlanEditor
            roomId={roomId}
            plan={view.plan}
            planEdit={view.planEdit}
            actions={actions}
            onClose={(byCancel) => {
              setEditing(false);
              setCancelled(byCancel);
            }}
            onApproved={canHandOff ? () => setPicking(true) : undefined}
            onLeftGate={onLeftGate}
          />
        ) : (
          <GatePlan label={view.planLabel} plan={view.plan} />
        )}
        <div aria-label="Facts" role="group" className="border-[#30363d] md:col-start-2 md:row-start-1 md:border-l md:pl-3">
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#8b949e]">Facts · written by Quay, not by a model</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {view.facts.map((fact) => (
              <div key={fact.key} className="contents">
                <dt className="text-[#8b949e]">{fact.label}</dt>
                <dd className="text-[#c9d1d9]">{fact.value}</dd>
              </div>
            ))}
          </dl>
          {view.interjections.length > 0 && <InterjectionList interjections={view.interjections} />}
        </div>
        {actions && !editorOpen && (
          <GateActions
            roomId={roomId}
            actions={actions}
            planEdit={view.planEdit}
            editing={editorOpen}
            onEdit={() => setEditing(true)}
            onSaved={setSavedTo}
            onApprove={canHandOff ? () => setPicking(true) : undefined}
            returnFocus={cancelled}
            onLeftGate={onLeftGate}
          />
        )}
      </div>
      {actions && picking && handoff && <HandoffPicker room={room} handoff={handoff} onBack={() => setPicking(false)} />}
      {savedTo && (
        <p role="status" className="mt-2 text-xs text-[#8b949e]">
          Saved {savedTo}.
        </p>
      )}
    </section>
  );
}

/** The operator's interjections in the facts panel, word for word as plain text and numbered in the order sent. A long list scrolls, so it takes focus for keyboard scrolling. */
function InterjectionList({ interjections }: { interjections: GateInterjection[] }) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard
    <ol tabIndex={0}
      aria-label={`Interjections, ${interjections.length}`}
      className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-(--quay-accent)"
    >
      {interjections.map((interjection) => (
        <li key={interjection.key}>
          <div className="text-[#8b949e]">{interjection.label}</div>
          <div className="whitespace-pre-wrap break-words text-[#c9d1d9]">{interjection.text}</div>
        </li>
      ))}
    </ol>
  );
}

/** A record's competing options, once nothing is left to pick: each with the seats that back it, as plain text. */
function DeadlockOptions({ options }: { options: GateOption[] }) {
  return options.length === 0 ? (
    <p className="mb-3 text-xs text-[#8b949e]">The Synthesizer named no competing option.</p>
  ) : (
    <ol aria-label="Competing options" className="mb-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
      {options.map((option) => (
        <li key={option.key} className="rounded-md border border-[#30363d] p-2">
          <p className="font-semibold text-[#c9d1d9]">{option.title}</p>
          <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{option.text}</p>
          <p className="mt-1 text-[#8b949e]">{option.backers}</p>
        </li>
      ))}
    </ol>
  );
}

/** The final round's open objections, word for word and as plain text. */
function OpenObjections({ objections }: { objections: GateObjection[] }) {
  return (
    <div className="mb-3 text-xs">
      <h3 className="mb-1 font-semibold text-[#c9d1d9]">Open objections, word for word</h3>
      {objections.length === 0 ? (
        <p className="text-[#8b949e]">No seat objected in the final round.</p>
      ) : (
        <ul aria-label="Open objections" className="space-y-2">
          {objections.map((objection) => (
            <li key={objection.key} className="rounded border border-[#30363d] p-2">
              <p className="font-semibold text-[#c9d1d9]">{objection.seat}</p>
              <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{objection.text}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The plan the actions apply to, word for word: each of its sections under its heading, drawn as plain text. */
function GatePlan({ label, plan }: { label: string; plan: string }) {
  const { preamble, sections } = gatePlanParts(plan);
  return (
    <section aria-label={label} className="min-w-0 space-y-3 text-xs text-[#c9d1d9] md:col-start-1 md:row-start-1">
      {preamble && <p className="whitespace-pre-wrap break-words">{preamble}</p>}
      {sections.map((section) => (
        <div key={section.key}>
          <h3 className="mb-1 text-sm font-semibold text-[#c9d1d9]">{section.heading}</h3>
          <p className="whitespace-pre-wrap break-words">{section.text}</p>
        </div>
      ))}
    </section>
  );
}
