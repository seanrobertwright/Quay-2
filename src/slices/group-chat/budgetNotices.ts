// What the stream says about the room budget: the 80% notice, the budget reached, a changed budget,
// and the operator's choice of Go to the gate now. Each sits between the phase cards.
import type { RoomEntry } from "./roomTypes.ts";
import { formatUsd } from "./spendView.ts";

/** The transcript entries that show only as a notice between the cards. */
export type BudgetEntry = Extract<RoomEntry, { kind: "budgetNotice" | "budgetReached" | "budgetSet" | "goingToGate" }>;

export function isBudgetEntry(entry: RoomEntry): entry is BudgetEntry {
  return entry.kind === "budgetNotice" || entry.kind === "budgetReached" || entry.kind === "budgetSet" || entry.kind === "goingToGate";
}

/** The notice's text, in words. */
export function budgetNoticeText(entry: BudgetEntry): string {
  switch (entry.kind) {
    case "budgetNotice":
      return `Spend reached 80% of the room budget: ${formatUsd(entry.spentUsd)} of ${formatUsd(entry.budgetUsd)}. Nothing stops.`;
    case "budgetReached":
      return `The budget was reached: ${formatUsd(entry.spentUsd)} of ${formatUsd(entry.budgetUsd)}. The room paused: running turns finish and no new turn starts.`;
    case "budgetSet":
      return entry.budgetUsd === null ? "The budget was cleared: No budget." : `The budget was set to ${formatUsd(entry.budgetUsd)}.`;
    case "goingToGate":
      return "You chose Go to the gate now: the Synthesizer writes one closing turn, then the room goes to its gate.";
  }
}
