// Submit as Machina work orders, worked out from the room alone: the review list of work order
// drafts, the parse of its rows into the edit the room manager keeps, and whether the repository's
// factory config lets the target on. The room manager checks every draft again, and Machina its own
// admission; these only say what to offer.
import type { Room, WorkOrderDraft } from "./roomTypes.ts";
import { SEAT_CLI_IDS, type SeatCli } from "./seatClis.ts";

/** The most a work order's budget can be, in dollars, and its correction limit: Machina's `MAX_BUDGET_USD` and `MAX_CORRECTIONS_LIMIT`; `work_order_limits_match_the_review_list` fails when they drift apart. */
export const MAX_WORK_ORDER_BUDGET = 10_000;
export const MAX_CORRECTIONS = 10;

/** One row of the review list as the operator types it. */
export interface DraftForm {
  title: string;
  objective: string;
  /** The allowed output paths, separated by commas or new lines. */
  paths: string;
  /** The task numbers it depends on, separated by commas or spaces. */
  dependsOn: string;
  author: SeatCli;
  budget: string;
  corrections: string;
}

/** A draft as the tab sends it to the room manager. */
export interface DraftEdit {
  title: string;
  objective: string;
  allowedOutputPaths: string[];
  dependsOn: number[];
  author: SeatCli;
  budgetUsd: number;
  maxCorrections: number;
}

export interface ReviewRow {
  /** The task's number in the Work breakdown. */
  number: number;
  /** The task's text, word for word from the plan. */
  task: string;
  form: DraftForm;
  /** The id Machina gave the work order, once it was submitted: the row can't change then. */
  submittedId: string | null;
}

export interface ReviewList {
  /** The Synthesizer's drafting turn is under way. */
  drafting: boolean;
  rows: ReviewRow[];
  /** Why Quay fell back to blank drafts, when it did. */
  fellBack: string | null;
  /** Submit, naming how many work orders it sends. */
  submitLabel: string;
}

/** Submit's label for `count` work orders. */
export function submitLabel(count: number): string {
  return `Submit ${count} work order${count === 1 ? "" : "s"}`;
}

/** The form of `draft`. */
export function formOf(draft: WorkOrderDraft): DraftForm {
  return {
    title: draft.title,
    objective: draft.objective,
    paths: draft.allowedOutputPaths.join(", "),
    dependsOn: draft.dependsOn.join(", "),
    author: draft.author,
    budget: String(draft.budgetUsd),
    corrections: String(draft.maxCorrections),
  };
}

/** The plan the gate's actions apply to now. */
function planNow(room: Room): string | null {
  return room.chosenPlan ?? room.gate?.plan ?? null;
}

/** The review list of `room`'s work order drafts, or null when it has none, or only drafts of another plan. */
export function reviewList(room: Room): ReviewList | null {
  const orders = room.workOrders;
  if (!orders || orders.plan !== planNow(room)) return null;
  const rows = orders.tasks.map((task, at): ReviewRow => {
    const draft = orders.drafts[at];
    return {
      number: at + 1,
      task,
      form: draft ? formOf(draft) : { title: "", objective: "", paths: "", dependsOn: "", author: room.synthesizer.cli, budget: "", corrections: "" },
      submittedId: draft?.submittedId ?? null,
    };
  });
  return {
    drafting: orders.state === "drafting",
    rows,
    fellBack: orders.fellBack,
    submitLabel: submitLabel(rows.filter((r) => r.submittedId === null).length),
  };
}

/**
 * What the handoff picker says beside Draft the work orders when `room` holds drafts made for an
 * earlier plan, which drafting replaces, or null when it holds none. Drafts any of which was
 * submitted can't be drafted again, so they get no such line.
 */
export function staleDraftsLine(room: Room): string | null {
  const orders = room.workOrders;
  if (!orders || orders.state !== "ready" || orders.plan === planNow(room)) return null;
  if (orders.drafts.some((draft) => draft.submittedId !== null)) return null;
  return "The work order drafts in this room were made for an earlier plan, so they are out of date. Draft the work orders replaces them.";
}

const split = (text: string, by: RegExp) =>
  text
    .split(by)
    .map((part) => part.trim())
    .filter((part) => part !== "");

/** One row parsed, or what is wrong with it. */
function parseForm(form: DraftForm, number: number): DraftEdit | string {
  const dependsOn: number[] = [];
  for (const part of split(form.dependsOn, /[\s,]+/)) {
    if (!/^\d+$/.test(part) || Number(part) < 1) return `Work order ${number}: depends on takes task numbers, such as 1, 2.`;
    dependsOn.push(Number(part));
  }
  const budget = form.budget.trim();
  const budgetUsd = Number(budget);
  if (budget === "" || !Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > MAX_WORK_ORDER_BUDGET) {
    return `Work order ${number}: the budget is a number of dollars above 0 and at most ${MAX_WORK_ORDER_BUDGET}.`;
  }
  const corrections = form.corrections.trim();
  if (!/^\d+$/.test(corrections) || Number(corrections) > MAX_CORRECTIONS) {
    return `Work order ${number}: the correction limit is a whole number from 0 to ${MAX_CORRECTIONS}.`;
  }
  if (!SEAT_CLI_IDS.includes(form.author)) return `Work order ${number}: pick the author's CLI.`;
  return {
    title: form.title,
    objective: form.objective,
    allowedOutputPaths: split(form.paths, /[,\n]/),
    dependsOn,
    author: form.author,
    budgetUsd,
    maxCorrections: Number(corrections),
  };
}

/** Every row parsed into the edit the room manager keeps, or the first row's problem. */
export function parseForms(forms: DraftForm[]): { edits: DraftEdit[] } | { error: string } {
  const edits: DraftEdit[] = [];
  for (const [at, form] of forms.entries()) {
    const parsed = parseForm(form, at + 1);
    if (typeof parsed === "string") return { error: parsed };
    edits.push(parsed);
  }
  return { edits };
}

/** What Machina says of the repository's factory config, as `machina_get_project_info` answers. */
export interface FactoryInfo {
  configExists: boolean;
  configApproved: boolean;
  configError: string | null;
}

/** Whether the Machina target is on: checking, ready, or off with the reason. */
export type FactoryReadiness = { state: "checking" } | { state: "ready" } | { state: "off"; reason: string };

export const FACTORY_CHECKING: FactoryReadiness = { state: "checking" };

/** The Machina target's readiness for a repository whose factory config is as `info` says. */
export function factoryReadiness(info: FactoryInfo): FactoryReadiness {
  if (!info.configExists) return { state: "off", reason: "Off: this repository has no .machina/factory.json." };
  if (info.configError) return { state: "off", reason: `Off: this repository's .machina/factory.json can't be read: ${info.configError}` };
  if (!info.configApproved) return { state: "off", reason: "Off: this repository's .machina/factory.json isn't approved." };
  return { state: "ready" };
}

/** The Machina target's readiness when the factory config couldn't be read at all, for `error`. */
export function factoryUnreadable(error: unknown): FactoryReadiness {
  return { state: "off", reason: `Off: Quay couldn't read this folder's factory config: ${String(error)}` };
}
