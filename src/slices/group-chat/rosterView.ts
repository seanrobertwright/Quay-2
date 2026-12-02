// The Group chat stage tab's roster, worked out from the room alone: a row per participant seat and
// the Synthesizer with where its turn stands, its CLI, its spend and one verdict square per Review
// round. Each seat's state comes from its tile in the latest phase card it has one in, so the
// roster and the stream always agree.
import { streamCards, type PhaseCard, type SeatTile, type TileState } from "./phaseCards.ts";
import { seatColour } from "./seatColours.ts";
import { seatCliLabel } from "./seatClis.ts";
import { formatTokens, formatUsd } from "./spendView.ts";
import { unpricedTokens, type Room } from "./roomTypes.ts";

/** Where a seat's turn stands, as the roster shows it. */
export type RosterState = "working" | "queued" | "held" | "satOut" | "done" | "benched" | "stopped" | "waiting";

/** A participant's verdict in one Review round. A round it hasn't answered yet has no square. */
export interface VerdictSquare {
  /** Unique within the row: the round. */
  key: string;
  round: number;
  verdict: "agreed" | "objected" | "satOut";
  /** "Round 2: objected", so the square never rests on colour alone. */
  text: string;
}

/** Who a seat is, as the roster and its record both draw it. */
export interface SeatIdentity {
  seatId: string;
  name: string;
  cli: string;
  /** The seat's colour, as a CSS colour. Its name is always drawn beside it. */
  colour: string;
}

export interface RosterRow extends SeatIdentity {
  /** Unique within the roster: the seat's id. */
  key: string;
  /** The Synthesizer's row: it drafts and never votes, so it has no squares. */
  synthesizer: boolean;
  state: RosterState;
  /** The state in words, so it never rests on colour alone. */
  stateText: string;
  /** "$0.42", "2,000 tokens · unpriced" for a seat whose CLI reports no dollars, or "$0.42 · 2,000 tokens unpriced" for a seat with runs that came to $0. */
  spend: string;
  benched: boolean;
  squares: VerdictSquare[];
}

export interface RosterView {
  /** "Seats · 3 and the Synthesizer". */
  heading: string;
  rows: RosterRow[];
}

/** What each tile state is on the roster, and its word. */
const ROSTER_STATES: Record<TileState, [RosterState, string]> = {
  working: ["working", "Working"],
  queued: ["queued", "Queued"],
  retrying: ["queued", "Waiting to retry"],
  held: ["held", "Held"],
  satOut: ["satOut", "Sat out"],
  unreadable: ["satOut", "Sat out"],
  benched: ["benched", "Benched"],
  answered: ["done", "Done"],
  // A turn Stop killed is not sat out
  stopped: ["stopped", "Stopped"],
};

/** A seat with no turn in any phase yet: every seat before Proposals starts, the Synthesizer until it drafts. */
const WAITING: [RosterState, string] = ["waiting", "Waiting"];

const SQUARE_WORDS: Record<VerdictSquare["verdict"], string> = { agreed: "agreed", objected: "objected", satOut: "sat out" };

type Seat = Room["seats"][number];

/** A seat's spend: its dollars, or its tokens marked unpriced when its CLI reports none, with the tokens of any runs that came to $0 beside its dollars. */
function spendText(spend: Seat["spend"]): string {
  if (spend.costUsd === null) return `${formatTokens(spend.inputTokens + spend.outputTokens)} · unpriced`;
  const unpriced = unpricedCount(spend);
  return unpriced > 0 ? `${formatUsd(spend.costUsd)} · ${formatTokens(unpriced)} unpriced` : formatUsd(spend.costUsd);
}

/** How many of a seat's tokens are unpriced, in and out together. */
function unpricedCount(spend: Seat["spend"]): number {
  const { inputTokens, outputTokens } = unpricedTokens(spend);
  return inputTokens + outputTokens;
}

function identity(room: Room, seat: Seat): SeatIdentity {
  return { seatId: seat.id, name: seat.name, cli: seatCliLabel(seat.cli), colour: seatColour(room, seat.id) };
}

/** The stream's phase cards, without the notices between them. */
function phaseCardsOf(room: Room): PhaseCard[] {
  return streamCards(room).filter((item): item is PhaseCard => item.kind === "card");
}

/** `seatId`'s tile in `card`, or null when the seat has none in that phase. */
function tileOf(card: PhaseCard, seatId: string): SeatTile | null {
  if (card.synthesizer?.seatId === seatId) return card.synthesizer;
  return card.tiles.find((tile) => tile.seatId === seatId) ?? null;
}

/** The roster of `room`: its participant seats in seat order, then the Synthesizer. */
export function rosterView(room: Room): RosterView {
  const cards = phaseCardsOf(room);
  const rows = [...room.seats, room.synthesizer].map((seat): RosterRow => {
    const synthesizer = seat.id === room.synthesizer.id;
    const latest = cards.map((card) => tileOf(card, seat.id)).filter((tile) => tile !== null).pop();
    const benched = !synthesizer && seat.benched;
    const [state, stateText] = benched ? ROSTER_STATES.benched : latest ? ROSTER_STATES[latest.state] : WAITING;
    const squares = synthesizer ? [] : cards.filter((card) => card.phase === "review").flatMap((card) => square(card, seat.id));
    return {
      key: seat.id,
      ...identity(room, seat),
      synthesizer,
      state,
      stateText,
      spend: spendText(seat.spend),
      benched,
      squares,
    };
  });
  return { heading: `Seats · ${room.seats.length} and the Synthesizer`, rows };
}

/** `seatId`'s verdict square for the Review `card`, or none while it hasn't answered or was benched. */
function square(card: PhaseCard, seatId: string): VerdictSquare[] {
  const tile = tileOf(card, seatId);
  const verdict = tile?.verdict === "Agree" ? "agreed" : tile?.verdict === "Object" ? "objected" : tile?.state === "satOut" || tile?.state === "unreadable" ? "satOut" : null;
  if (verdict === null) return [];
  return [{ key: `round:${card.round}`, round: card.round, verdict, text: `Round ${card.round}: ${SQUARE_WORDS[verdict]}` }];
}

/** One phase of a seat's record: how its turn came out, when, and what it spent. */
export interface RecordRow {
  /** Unique within the record: the phase card's key. */
  key: string;
  /** "Proposals", "Round 2 · Review". */
  phase: string;
  /** "Agree", "Answered", "Sat out: It timed out.", "Working". */
  result: string;
  /** When the reply came in, on the local clock, or "—" while there is none. */
  time: string;
  tokens: string;
  /** Dollars, "unpriced", or "—" while there is no reply. */
  cost: string;
}

/** What picking a seat on the roster shows: the whole of inspecting it, since a seat has no terminal. */
export interface SeatRecord extends SeatIdentity {
  /** Its perspective, or what the Synthesizer does. */
  about: string;
  rows: RecordRow[];
  /** "Total: 1,234 tokens · $0.42". */
  totals: string;
  /** Said when the seat is benched, and only then. */
  benchedNote: string | null;
}

const NONE = "—";

/** `seatId`'s record in `room`: one row per phase it had a turn in, in the order the room ran them; null when no seat has that id. */
export function seatRecord(room: Room, seatId: string): SeatRecord | null {
  const synthesizer = seatId === room.synthesizer.id;
  const seat = synthesizer ? room.synthesizer : room.seats.find((s) => s.id === seatId);
  if (!seat) return null;
  const rows = phaseCardsOf(room).flatMap((card): RecordRow[] => {
    const tile = tileOf(card, seatId);
    if (!tile) return [];
    return [
      {
        key: card.key,
        phase: card.title,
        result: tile.stateText,
        time: tile.reply?.time ?? NONE,
        tokens: tile.reply?.tokens ?? NONE,
        cost: tile.reply?.cost ?? NONE,
      },
    ];
  });
  const tokens = formatTokens(seat.spend.inputTokens + seat.spend.outputTokens);
  const dollars =
    seat.spend.costUsd === null
      ? "unpriced: its CLI reports no dollars, so it doesn't count against the room budget"
      : unpricedCount(seat.spend) > 0
        ? `${spendText(seat.spend)}: runs that reported $0 for their tokens don't count against the room budget`
        : formatUsd(seat.spend.costUsd);
  return {
    ...identity(room, seat),
    about: synthesizer
      ? "The Synthesizer: it drafts the plan and never votes."
      : `Perspective: ${seat.perspective?.trim() ? seat.perspective.trim() : "none, a generalist"}`,
    rows,
    totals: `Total: ${tokens} · ${dollars}`,
    benchedNote:
      !synthesizer && seat.benched ? "Benched after sitting out two phases in a row. It gets no more turns, and it still counts in the quorum." : null,
  };
}
