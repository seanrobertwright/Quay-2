// What a Group chat room's gate shows, worked out from the room alone: the gate plan word for word
// and the facts panel Quay wrote, which no model touches: the result, the rounds run, each seat's
// final verdict, the seats that were benched when there were any, the seats that sat out and the
// phases they sat out, how many interjections the operator sent with each word for word, when Quay
// stopping cut off turns how many, and the token and dollar totals with the unpriced seats' tokens.
// The room manager computes those from the room's record; for a gate saved before it did, they are
// worked out here from the same record, by the same rules. At a No-consensus gate the plan is the leading draft, and the gate also shows the
// deadlock summary's competing options with the seats that back each, and the open objections word
// for word. Both gates offer the same actions; Approve and start work opens the handoff picker. At a
// No-consensus gate the operator first picks the leading draft or an option, and the actions apply
// to that pick; Discard alone needs no pick.
import { seatName, STATUS_WORDS, VERDICT_WORDS } from "./roomLabels.ts";
import { hasUnpriced, unpricedTokens, type PlanSource, type Room, type RoomEntry } from "./roomTypes.ts";
import { cardTitle, debateOutcomeFromRoom, formatDebateOutcome, type DebateOutcomeView } from "./phaseCards.ts";
import { formatCount, formatTokens, formatUsd } from "./spendView.ts";

export interface GateFact {
  /** Unique within the facts. */
  key: string;
  label: string;
  value: string;
}

/** One of the operator's interjections, as the gate lists it. */
export interface GateInterjection {
  /** Unique within the interjections. */
  key: string;
  /** "N · For <the phase it joined>". */
  label: string;
  /** The operator's message word for word, drawn as plain text. */
  text: string;
}

export interface GateOption {
  /** Unique within the options. */
  key: string;
  /** "Option N: <title>". */
  title: string;
  /** Drawn as plain text: the Synthesizer wrote it. */
  text: string;
  /** "Backed by <seat names>". */
  backers: string;
}

export interface GateObjection {
  /** Unique within the objections. */
  key: string;
  /** The name of the seat that objected. */
  seat: string;
  /** The objection word for word, drawn as plain text. */
  text: string;
}

/** One thing the operator can pick at a No-consensus gate: the leading draft or a competing option. */
export interface GateChoice {
  /** Unique within the choices. */
  key: string;
  label: string;
  /** What the tab sends to pick it. */
  choice: { kind: "leadingDraft" } | { kind: "option"; number: number };
  picked: boolean;
  /** What the choice says, drawn as plain text: an option's text, or the leading draft's agreed approach. */
  text: string;
  /** "Backed by <seat names>": for the leading draft, the seats that agreed with it in the final round. */
  backers: string;
}

/** One gate action: whether it is on, and why not when it is off. */
export interface GateAction {
  enabled: boolean;
  reason: string | null;
}

/** The gate's actions, in the order the action bar shows them, then the two that end an edit. */
export interface GateActions {
  approve: GateAction;
  edit: GateAction;
  anotherRound: GateAction;
  savePlan: GateAction;
  discard: GateAction;
  sendToReview: GateAction;
  approveEdited: GateAction;
}

export interface GateView {
  /** "At the gate", or how the room ended. */
  status: "At the gate" | "Plan saved" | "Discarded" | "Handed off";
  /** The gate's header: what the plan shown is, or once the room is handed off, the approved plan. */
  heading: string;
  result: "Consensus" | "No consensus";
  /** What the plan is: the agreed gate plan, the leading draft, or the operator's pick or edit. */
  planLabel: string;
  /** The plan the actions apply to, drawn as plain text: the draft came from a model. */
  plan: string;
  facts: GateFact[];
  /** Each interjection word for word, in the order sent. */
  interjections: GateInterjection[];
  /** Round 1's Debate outcome for a debate room whose Debate ran, shown collapsed in the facts panel, or null. */
  debateOutcome: DebateOutcomeView | null;
  /** The deadlock summary's options and objections at a No-consensus gate, otherwise null. */
  deadlock: { options: GateOption[]; objections: GateObjection[] } | null;
  /** What the operator can pick at a No-consensus gate while the room waits there, otherwise null. */
  pick: GateChoice[] | null;
  /** The actions, while the room waits at the gate; null once it has ended. */
  actions: GateActions | null;
  /** The operator's unfinished edit of the plan, kept with the room, or null. */
  planEdit: string | null;
}

/** Why an action is off at a No-consensus gate before the operator picks. */
export const PICK_FIRST = "Pick the leading draft or one of the competing options first.";
/** Why Another round and Send to Review are off while the budget is reached. */
export const BUDGET_REACHED = "Off: the room has reached its budget. Raise or clear the budget first.";

/** Where the plan came from, said two ways: what the plan shown is (`label`), and the facts panel's Plan line (`fact`). */
interface PlanOrigin {
  label: string;
  fact: string;
}

/** Where the plan came from, one row per plan source. A gate with none yet is as agreed at Consensus, and not picked at No consensus. */
function planOrigin(source: PlanSource | null, result: GateView["result"]): PlanOrigin {
  switch (source?.kind) {
    case "leadingDraft":
      return { label: "Leading draft", fact: "Chosen: the leading draft" };
    case "option":
      return { label: `Option ${source.number}, written into the leading draft`, fact: `Chosen from option ${source.number}` };
    case "editedByOperator":
      return { label: "Gate plan, edited by the operator", fact: "Edited by the operator" };
    case "asAgreed":
      return { label: "Gate plan", fact: "As agreed" };
    default:
      return result === "Consensus" ? { label: "Gate plan", fact: "As agreed" } : { label: "Leading draft", fact: "Not picked yet" };
  }
}

const RESULTS = { consensus: "Consensus", noConsensus: "No consensus" } as const;

/** "Backed by <seat names>", or `none` when no seat does. */
function backedBy(room: Room, seatIds: string[], none: string): string {
  return seatIds.length > 0 ? `Backed by ${seatIds.map((seatId) => seatName(room, seatId)).join(", ")}` : none;
}

/** A draft's Agreed approach section, or the whole draft when it has none. */
function agreedApproach(draft: string): string {
  return gatePlanParts(draft).sections.find((section) => section.heading === "Agreed approach")?.text ?? draft;
}

type Facts = NonNullable<Room["gate"]>["facts"];
type RecordFacts = { [K in "satOut" | "interjections" | "spend"]: NonNullable<Facts[K]> };

/**
 * The facts the room manager computes from the room's record: who sat out, the interjections and the
 * spend totals. A gate saved before it wrote them gets them worked out from the same record by the
 * same rules (`gate_facts.rs`): participants apart from the benched ones, in seat order; the
 * interjections in the order sent; every seat's spend, the Synthesizer's included.
 */
function recordFacts(room: Room, facts: Facts): RecordFacts {
  const seats = [...room.seats, room.synthesizer];
  return {
    satOut:
      facts.satOut ??
      room.seats
        .filter((seat) => !seat.benched)
        .map((seat) => ({
          seatId: seat.id,
          phases: room.transcript.flatMap((entry) => (entry.kind === "satOut" && entry.seatId === seat.id ? [{ phase: entry.phase, round: entry.round }] : [])),
        }))
        .filter(({ phases }) => phases.length > 0),
    interjections:
      facts.interjections ??
      room.transcript.flatMap((entry) => (entry.kind === "interjection" ? [{ phase: entry.phase, round: entry.round, text: entry.text }] : [])),
    spend: facts.spend ?? {
      inputTokens: seats.reduce((sum, seat) => sum + seat.spend.inputTokens, 0),
      outputTokens: seats.reduce((sum, seat) => sum + seat.spend.outputTokens, 0),
      costUsd: seats.reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0),
      unpriced: seats.filter((seat) => hasUnpriced(seat.spend)).map((seat) => ({ seatId: seat.id, ...unpricedTokens(seat.spend) })),
    },
  };
}

/** The seats that sat out, each with the phases it sat out, or one line that says none did: no other seat when some were benched, since those have their own line. */
function satOutFacts(room: Room, { satOut }: RecordFacts, benched: string[]): GateFact[] {
  if (satOut.length === 0) return [{ key: "satOut", label: "Sat out", value: benched.length > 0 ? "No other seat" : "No seat" }];
  return satOut.map(({ seatId, phases }) => ({
    key: `satOut:${seatId}`,
    label: "Sat out",
    value: `${seatName(room, seatId)}, in ${phases.map(({ phase, round }) => cardTitle(phase, round)).join(" and ")}`,
  }));
}

/** How many interjections the operator sent. */
function interjectionCount({ interjections }: RecordFacts): GateFact {
  return { key: "interjections", label: "Interjections", value: interjections.length === 0 ? "None" : String(interjections.length) };
}

/**
 * Each interjection word for word, numbered in the order sent, with the phase it joined. Its key is
 * the phase, the round and where it comes among that phase's interjections, never its place in the list.
 */
function interjectionList({ interjections }: RecordFacts): GateInterjection[] {
  const perPhase = new Map<string, number>();
  return interjections.map(({ phase, round, text }, at) => {
    const joined = `${phase}:${round}`;
    const nth = (perPhase.get(joined) ?? 0) + 1;
    perPhase.set(joined, nth);
    return { key: `interjection:${joined}:${nth}`, label: `${at + 1} · For ${cardTitle(phase, round)}`, text };
  });
}

/** The room's tokens in and out and its dollars, and each seat's unpriced tokens, which the dollars leave out. */
function spendFacts(room: Room, { spend }: RecordFacts): GateFact[] {
  const out: GateFact[] = [
    { key: "tokens", label: "Tokens", value: `${formatCount(spend.inputTokens)} in, ${formatCount(spend.outputTokens)} out` },
    { key: "dollars", label: "Dollars", value: formatUsd(spend.costUsd) },
  ];
  if (spend.unpriced.length > 0) {
    const seats = spend.unpriced.map(({ seatId, inputTokens, outputTokens }) => `${seatName(room, seatId)}, ${formatTokens(inputTokens + outputTokens)}`);
    out.push({ key: "unpriced", label: "Unpriced", value: `${seats.join("; ")}; not counted in the dollars` });
  }
  return out;
}

/** The gate of `room`, or null while it has none. */
export function gateView(room: Room): GateView | null {
  const { gate } = room;
  if (!gate) return null;
  const result = RESULTS[gate.facts.result];
  const source = gate.facts.plan;
  const origin = planOrigin(source, result);
  const waits = room.status === "atTheGate";
  const off = (reason: string): GateAction => ({ enabled: false, reason });
  const on: GateAction = { enabled: true, reason: null };
  const unpicked = gate.facts.result === "noConsensus" && source === null;
  const gated = unpicked ? off(PICK_FIRST) : on;
  const spending = unpicked ? off(PICK_FIRST) : room.budgetReached ? off(BUDGET_REACHED) : on;
  const recorded = recordFacts(room, gate.facts);
  const firstDraft = room.transcript.find((entry): entry is Extract<RoomEntry, { kind: "draft" }> => entry.kind === "draft" && entry.round === 1);
  const firstDraftOutcome = firstDraft?.debateOutcome ?? "";
  const debateOutcome = gate.facts.debateOutcome
    ? formatDebateOutcome(room, gate.facts.debateOutcome.text, gate.facts.debateOutcome.anyReplied, gate.facts.debateOutcome.noReply)
    : debateOutcomeFromRoom(room, firstDraftOutcome);
  return {
    status: room.status === "planSaved" || room.status === "discarded" || room.status === "handedOff" ? STATUS_WORDS[room.status] : "At the gate",
    heading: room.status === "handedOff" ? "Approved plan" : origin.label,
    result,
    planLabel: origin.label,
    plan: room.chosenPlan ?? gate.plan,
    facts: [
      { key: "result", label: "Result", value: result },
      { key: "rounds", label: "Rounds run", value: String(gate.facts.roundsRun) },
      { key: "plan", label: "Plan", value: origin.fact },
      ...gate.facts.finalVerdicts.map(({ seatId, verdict }) => ({
        key: `verdict:${seatId}`,
        label: seatName(room, seatId),
        value: verdict ? VERDICT_WORDS[verdict] : "No answer",
      })),
      ...(gate.facts.benched.length > 0
        ? [{ key: "benched", label: "Benched", value: gate.facts.benched.map((seatId) => seatName(room, seatId)).join(", ") }]
        : []),
      ...satOutFacts(room, recorded, gate.facts.benched),
      interjectionCount(recorded),
      ...(gate.facts.cutOffTurns > 0
        ? [{ key: "cutOff", label: "Cut off when Quay stopped", value: `${gate.facts.cutOffTurns} ${gate.facts.cutOffTurns === 1 ? "turn" : "turns"}` }]
        : []),
      ...spendFacts(room, recorded),
    ],
    interjections: interjectionList(recorded),
    debateOutcome,
    deadlock: gate.deadlock && {
      options: gate.deadlock.options.map((option) => ({
        key: `option:${option.number}`,
        title: `Option ${option.number}: ${option.title}`,
        text: option.text,
        backers: backedBy(room, option.backers, "No seat backs it"),
      })),
      objections: gate.deadlock.objections.map(({ seatId, text }) => ({ key: `objection:${seatId}`, seat: seatName(room, seatId), text })),
    },
    pick:
      waits && gate.deadlock
        ? [
            {
              key: "leadingDraft",
              label: "The leading draft",
              choice: { kind: "leadingDraft" },
              picked: source?.kind === "leadingDraft",
              text: agreedApproach(gate.deadlock.leadingDraft),
              backers: backedBy(
                room,
                gate.facts.finalVerdicts.filter(({ verdict }) => verdict === "agree").map(({ seatId }) => seatId),
                "No seat agreed with it in the final round",
              ),
            },
            ...gate.deadlock.options.map((option): GateChoice => ({
              key: `option:${option.number}`,
              label: `Option ${option.number}: ${option.title}`,
              choice: { kind: "option", number: option.number },
              picked: source?.kind === "option" && source.number === option.number,
              text: option.text,
              backers: backedBy(room, option.backers, "No seat backs it"),
            })),
          ]
        : null,
    actions: waits
      ? {
          approve: gated,
          edit: gated,
          anotherRound: spending,
          savePlan: gated,
          // Discarding keeps the record, whatever is picked, so it never waits for a pick
          discard: on,
          sendToReview: spending,
          approveEdited: gated,
        }
      : null,
    planEdit: room.planEdit,
  };
}

/** One section of the gate plan as drawn: its `## ` heading and the text under it, word for word. */
export interface GatePlanSection {
  /** Unique within the plan: where the section comes in it, and its heading. */
  key: string;
  heading: string;
  text: string;
}

/**
 * The gate plan split for drawing: the text written before its first `## ` heading, and each
 * section under its heading in the order written. Blank lines around a part are dropped and nothing
 * else, so a plan that doesn't follow the six headings still shows in full.
 */
export function gatePlanParts(plan: string): { preamble: string; sections: GatePlanSection[] } {
  const preamble: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  for (const line of plan.split(/\r?\n/)) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) sections.push({ heading: heading[1].trim(), lines: [] });
    else (sections[sections.length - 1]?.lines ?? preamble).push(line);
  }
  const trimmed = (lines: string[]) => lines.join("\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  return {
    preamble: trimmed(preamble),
    sections: sections.map(({ heading, lines }, index) => ({ key: `${index}:${heading}`, heading, text: trimmed(lines) })),
  };
}

/**
 * What the tab's live region says once `room` waits at its gate, so a screen reader hears the room
 * reach it; empty otherwise.
 */
export function gateAnnouncement(room: Room): string {
  if (room.status !== "atTheGate" || !room.gate) return "";
  return room.gate.facts.result === "consensus"
    ? "The room reached its gate: Consensus. Nothing starts until you pick an action."
    : "The room reached its gate: No consensus. Pick the leading draft or an option, then an action.";
}
