import { useId, useState } from "react";
import { GateActions, PlanEditor, PlanPick } from "./GateActions.tsx";
import { gatePlanParts, type GateObjection, type GateOption, type GateView } from "./gateView.ts";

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
 * A room's bare gate: the plan the actions apply to, word for word, and the facts Quay wrote. At a
 * No-consensus gate the plan is the leading draft, and the competing options with the seats that
 * back each and the open objections follow it, all drawn as plain text; the operator picks the
 * leading draft or an option before any action is on. The actions are plain buttons until the
 * gate's approved layout lands. Edit turns the plan into a Markdown editor in place.
 */
export function GroupChatGate({ roomId, view }: { roomId: string; view: GateView }) {
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  const [savedTo, setSavedTo] = useState<string | null>(null);
  const { actions } = view;
  const editorOpen = editing && actions !== null;

  return (
    <section aria-labelledby={headingId} className="mx-auto mb-4 w-full max-w-5xl rounded-md border border-[#30363d] bg-[#161b22] p-3">
      <h2 id={headingId} className="mb-2 text-sm font-semibold text-[#c9d1d9]">
        {view.planLabel}
      </h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_16rem]">
        {editorOpen ? (
          <PlanEditor roomId={roomId} initial={view.planEdit ?? view.plan} actions={actions} onClose={() => setEditing(false)} />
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
        </div>
        {actions && !editorOpen && (
          <GateActions roomId={roomId} actions={actions} planEdit={view.planEdit} editing={editorOpen} onEdit={() => setEditing(true)} onSaved={setSavedTo} />
        )}
      </div>
      {view.deadlock && <DeadlockSummary options={view.deadlock.options} objections={view.deadlock.objections} />}
      {view.pick && <PlanPick roomId={roomId} choices={view.pick} />}
      {savedTo && (
        <p role="status" className="mt-2 text-xs text-[#8b949e]">
          Saved {savedTo}.
        </p>
      )}
    </section>
  );
}

/** The deadlock summary's competing options and open objections, as plain text. */
function DeadlockSummary({ options, objections }: { options: GateOption[]; objections: GateObjection[] }) {
  return (
    <div className="mt-3 flex flex-col gap-3">
      <div>
        <h3 className="mb-1 text-xs font-semibold text-[#c9d1d9]">
          Competing options
        </h3>
        {options.length === 0 ? (
          <p className="text-xs text-[#8b949e]">The Synthesizer named no competing option.</p>
        ) : (
          <ol aria-label="Competing options" className="space-y-2">
            {options.map((option) => (
              <li key={option.key} className="rounded border border-[#30363d] p-2 text-xs">
                <p className="font-semibold text-[#c9d1d9]">{option.title}</p>
                <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{option.text}</p>
                <p className="mt-1 text-[#8b949e]">{option.backers}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div>
        <h3 className="mb-1 text-xs font-semibold text-[#c9d1d9]">
          Open objections
        </h3>
        {objections.length === 0 ? (
          <p className="text-xs text-[#8b949e]">No seat objected in the final round.</p>
        ) : (
          <ul aria-label="Open objections" className="space-y-2">
            {objections.map((objection) => (
              <li key={objection.key} className="rounded border border-[#30363d] p-2 text-xs">
                <p className="font-semibold text-[#c9d1d9]">{objection.seat}</p>
                <p className="whitespace-pre-wrap break-words text-[#c9d1d9]">{objection.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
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
