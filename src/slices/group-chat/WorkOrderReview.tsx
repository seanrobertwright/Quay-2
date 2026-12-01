import { useEffect, useId, useRef, useState } from "react";
import { useGateCommand } from "./GateActions.tsx";
import type { Room } from "./roomTypes.ts";
import { SEAT_CLIS, type SeatCli } from "./seatClis.ts";
import { draftWorkOrders, editWorkOrders, handOffToWorkOrders } from "./workOrdersApi.ts";
import { parseForms, reviewList, type DraftForm } from "./workOrdersView.ts";

const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
const FIELD =
  "h-7 w-full min-w-0 rounded-md border border-[#30363d] bg-[#0d1117] px-2 text-xs text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-60";

/** Whether `forms` hold the same text, so a room report that echoes the operator's own save changes nothing. */
const sameForms = (a: DraftForm[], b: DraftForm[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The work order review list: the Synthesizer's drafts as an editable table, one row per task of the
 * Work breakdown, with its title, allowed output paths, depends on, author, budget and correction
 * limit. Each change is saved with the room; nothing is submitted until the operator presses Submit,
 * which saves the rows, then submits every draft not yet submitted. Back returns to the picker and
 * keeps the drafts; Draft again asks the Synthesizer for a fresh turn. A row Machina already took
 * can't change.
 */
export function WorkOrderReview({ room, onBack }: { room: Room; onBack: () => void }) {
  const headingId = useId();
  const list = reviewList(room);
  const drafted = list?.rows.map((row) => row.form) ?? [];
  const [forms, setForms] = useState<DraftForm[]>(drafted);
  const [shown, setShown] = useState<DraftForm[]>(drafted);
  // A report of other drafts, such as Draft again's, replaces what it changed; a field the room
  // reports as before keeps what the operator is typing in it
  if (!sameForms(drafted, shown)) {
    setShown(drafted);
    setForms(
      drafted.map((next, at) => {
        const before = shown[at];
        const typed = forms[at];
        if (!before || !typed) return next;
        const keys = Object.keys(next) as (keyof DraftForm)[];
        return Object.fromEntries(keys.map((key) => [key, next[key] !== before[key] ? next[key] : typed[key]])) as unknown as DraftForm;
      }),
    );
  }
  const [saveError, setSaveError] = useState<string | null>(null);
  const saves = useRef(0);
  useEffect(
    () => () => {
      saves.current += 1;
    },
    [],
  );
  const { busy, error, run } = useGateCommand();
  const drafting = list === null || list.drafting;

  const save = (next: DraftForm[]) => {
    const parsed = parseForms(next);
    if ("error" in parsed) {
      setSaveError(parsed.error);
      return;
    }
    setSaveError(null);
    // Only the newest save's failure is shown
    const id = ++saves.current;
    editWorkOrders(room.id, parsed.edits).catch((e) => {
      if (id === saves.current) setSaveError(String(e));
    });
  };

  const change = (at: number, field: keyof DraftForm, value: string, now = false) => {
    const next = forms.map((form, i) => (i === at ? { ...form, [field]: value } : form));
    setForms(next);
    if (now) save(next);
  };

  const submit = () => {
    void run(async () => {
      const parsed = parseForms(forms);
      if ("error" in parsed) throw parsed.error;
      saves.current += 1;
      await editWorkOrders(room.id, parsed.edits);
      await handOffToWorkOrders(room.id);
    });
  };

  return (
    <section aria-labelledby={headingId} className="mt-3 flex flex-col gap-3 rounded border border-[#30363d] p-3 text-xs">
      <h3 id={headingId} className="text-sm font-semibold text-[#c9d1d9]">
        Review the work order drafts
      </h3>
      <p role="status" className="text-[#8b949e]">
        {drafting
          ? "The Synthesizer is drafting a work order for each task of the Work breakdown, in one read-only turn."
          : "The Synthesizer drafted these from the Work breakdown in one read-only turn. Edit anything. Nothing is submitted until you confirm, and Machina's own admission checks still run."}
      </p>
      {list?.fellBack && <p className="text-[#e3b341]">{list.fellBack}</p>}
      {list && list.rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead className="text-[#8b949e]">
              <tr>
                <th scope="col" className="w-6 p-1">
                  #
                </th>
                <th scope="col" className="p-1">
                  Title
                </th>
                <th scope="col" className="p-1">
                  Allowed output paths
                </th>
                <th scope="col" className="w-20 p-1">
                  Depends on
                </th>
                <th scope="col" className="w-28 p-1">
                  Author
                </th>
                <th scope="col" className="w-20 p-1">
                  Budget $
                </th>
                <th scope="col" className="w-20 p-1">
                  Correction limit
                </th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row, at) => {
                const form = forms[at] ?? row.form;
                const locked = drafting || row.submittedId !== null;
                const text = (field: "title" | "paths" | "dependsOn" | "budget" | "corrections", label: string, inputMode?: "decimal" | "numeric") => (
                  <input
                    type="text"
                    aria-label={`${label} ${row.number}`}
                    value={form[field]}
                    disabled={locked}
                    inputMode={inputMode}
                    onChange={(e) => change(at, field, e.target.value)}
                    onBlur={() => save(forms)}
                    className={FIELD}
                  />
                );
                // The task's number is its identity: dependencies name it
                return (
                  <tr key={`task-${row.number}`} className="align-top">
                    <td className="p-1 text-[#8b949e]">{row.number}</td>
                    <td className="p-1">
                      {text("title", "Title")}
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-[#8b949e]">{row.task}</p>
                      {row.submittedId && <p className="text-[#3fb950]">Submitted as {row.submittedId}</p>}
                    </td>
                    <td className="p-1">{text("paths", "Allowed output paths")}</td>
                    <td className="p-1">{text("dependsOn", "Depends on", "numeric")}</td>
                    <td className="p-1">
                      <select
                        aria-label={`Author ${row.number}`}
                        value={form.author}
                        disabled={locked}
                        onChange={(e) => change(at, "author", e.target.value as SeatCli, true)}
                        className={FIELD}
                      >
                        {SEAT_CLIS.map((cli) => (
                          <option key={cli.id} value={cli.id}>
                            {cli.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="p-1">{text("budget", "Budget", "decimal")}</td>
                    <td className="p-1">{text("corrections", "Correction limit", "numeric")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 text-[#8b949e]">Author, budget and correction limit start from the team CLI and Machina's defaults.</span>
        <button type="button" disabled={busy} onClick={onBack} className={BUTTON}>
          Back
        </button>
        <button type="button" disabled={busy || drafting} onClick={() => void run(() => draftWorkOrders(room.id))} className={BUTTON}>
          Draft again
        </button>
        <button type="button" disabled={busy || drafting || !list} onClick={submit} className={BUTTON}>
          {list?.submitLabel ?? "Submit"}
        </button>
      </div>
      {(error ?? saveError) && (
        <p role="alert" className="text-[#ff7b72]">
          {error ?? saveError}
        </p>
      )}
    </section>
  );
}
