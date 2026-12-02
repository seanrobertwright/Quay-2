// The control bar's spend meter, worked out from the room alone: the priced seats' dollars against
// the room budget, the level of the bar in words as well as colour, and the unpriced seats' tokens.
// The room manager totals the spend and decides when the budget is reached.
import type { Room } from "./roomTypes.ts";
import { formatTokens, formatUsd } from "./spendView.ts";

/** Under 80% of the budget, from 80%, at 100% or over, or a room with no budget. */
export type MeterLevel = "under" | "near" | "reached" | "none";

export interface SpendMeter {
  /** "$3.75" */
  spent: string;
  /** "of $10.00", or "of no budget". */
  budget: string;
  /** How full the bar is, 0 to 100, or null with no budget and so no bar. */
  fillPercent: number | null;
  level: MeterLevel;
  /** "37% of the budget", "84% of the budget: nearing it", "104% of the budget: reached", or "No budget". */
  levelText: string;
  /** "+3,600 tokens unpriced", or null when every seat is priced or the unpriced seats have spent no tokens. */
  unpriced: string | null;
  /** The meter's accessible name: the whole reading, and what pressing it does. */
  label: string;
}

/** Where the level turns amber, in percent of the budget. */
const NEAR_PERCENT = 80;

export function spendMeter(room: Room): SpendMeter {
  const seats = [...room.seats, room.synthesizer];
  const dollars = seats.reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0);
  const unpricedSeats = seats.filter((seat) => seat.spend.costUsd === null);
  const unpricedTokens = unpricedSeats.reduce((sum, seat) => sum + seat.spend.inputTokens + seat.spend.outputTokens, 0);
  const unpriced = unpricedTokens === 0 ? null : `+${formatTokens(unpricedTokens)} unpriced`;
  const spent = formatUsd(dollars);
  if (room.budgetUsd === null) {
    return {
      spent,
      budget: "of no budget",
      fillPercent: null,
      level: "none",
      levelText: "No budget",
      unpriced,
      label: `Spend ${spent}, No budget${unpriced ? `, ${unpriced}` : ""}. Change the room budget`,
    };
  }
  const percent = Math.floor((dollars / room.budgetUsd) * 100);
  const level: MeterLevel = percent >= 100 ? "reached" : percent >= NEAR_PERCENT ? "near" : "under";
  const levelText = `${percent}% of the budget${level === "reached" ? ": reached" : level === "near" ? ": nearing it" : ""}`;
  const budget = formatUsd(room.budgetUsd);
  return {
    spent,
    budget: `of ${budget}`,
    fillPercent: Math.min(100, percent),
    level,
    levelText,
    unpriced,
    label: `Spend ${spent} of ${budget}, ${levelText}${unpriced ? `, ${unpriced}` : ""}. Change the room budget`,
  };
}
