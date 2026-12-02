// The room's spend against its budget, worked out from the room alone: a plain readout of the
// priced seats' dollars against the budget, the unpriced seats' tokens, and which budget actions
// the tab offers. The room manager totals the spend and decides when the budget is reached.
import { seatName } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";

export interface SpendView {
  /** "Spend: $3.75 of the $10.00 budget (37%) · 3,600 tokens", or "… · No budget · …". */
  readout: string;
  /** The seats whose CLI reports no dollars, and their tokens, or null when every seat is priced or the unpriced seats have spent no tokens. */
  unpriced: string | null;
  /** The room is paused because its spend reached its budget. */
  budgetPaused: boolean;
  /** The budget can be set, raised, lowered or cleared: the room hasn't ended. */
  canEdit: boolean;
}

/** `usd` as dollars to the cent: "$3.75". */
export const formatUsd = (usd: number) => `$${usd.toFixed(2)}`;

/** `n` as a count: "3,600". */
export const formatCount = (n: number) => n.toLocaleString("en-US");

/** `tokens` as a count: "3,600 tokens". */
export const formatTokens = (tokens: number) => `${formatCount(tokens)} tokens`;

type Seat = Room["seats"][number];

const tokensOf = (seats: Seat[]) => seats.reduce((sum, seat) => sum + seat.spend.inputTokens + seat.spend.outputTokens, 0);

/** The seats whose CLI reports no dollars, and the tokens they have spent between them. */
export interface Unpriced {
  seats: Seat[];
  tokens: number;
}

/**
 * What every seat of `room` has spent, the Synthesizer included: the priced seats' dollars,
 * everyone's tokens, and the unpriced seats with their tokens, or null until those seats have spent
 * a token, so nothing says "0 tokens" unpriced.
 */
export function spendTotals(room: Room): { dollars: number; tokens: number; unpriced: Unpriced | null } {
  const seats = [...room.seats, room.synthesizer];
  const unpricedSeats = seats.filter((seat) => seat.spend.costUsd === null);
  const unpricedTokens = tokensOf(unpricedSeats);
  return {
    dollars: seats.reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0),
    tokens: tokensOf(seats),
    unpriced: unpricedTokens === 0 ? null : { seats: unpricedSeats, tokens: unpricedTokens },
  };
}

export function spendView(room: Room): SpendView {
  const totals = spendTotals(room);
  const { dollars, tokens } = totals;
  const budget =
    room.budgetUsd === null ? "No budget" : `of the ${formatUsd(room.budgetUsd)} budget (${Math.floor((dollars / room.budgetUsd) * 100)}%)`;
  const readout = `Spend: ${formatUsd(dollars)}${room.budgetUsd === null ? " · " : " "}${budget} · ${formatTokens(tokens)}`;
  const unpriced =
    totals.unpriced &&
    `Unpriced, not counted against the budget: ${totals.unpriced.seats.map((seat) => seatName(room, seat.id)).join(", ")} · ${formatTokens(totals.unpriced.tokens)}`;
  const live = room.status === "running" || room.status === "paused" || room.status === "atTheGate";
  return {
    readout,
    unpriced,
    budgetPaused: room.status === "paused" && room.pauseReason === "budget",
    canEdit: live && !room.stopping,
  };
}

/** A budget as the operator typed it: dollars, to the cent at most. The room manager checks its range. */
export function parseBudgetText(text: string): { ok: true; usd: number } | { ok: false; reason: string } {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return { ok: false, reason: "Write the budget in dollars, such as 15 or 12.50." };
  return { ok: true, usd: Number.parseFloat(trimmed) };
}
