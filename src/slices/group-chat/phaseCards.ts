// The Group chat stage tab's stream, worked out from the room alone: one card per phase the room
// ran, in the order it ran them, with the notices that sit between the cards. A Proposals, Debate or
// Review card holds a tile per participant seat; a Synthesis card holds the draft; a Deadlock
// summary card holds the Synthesizer's summary. A room that left its gate to run a round it had
// already drafted gets a second card for it. An interjection sits after the card of the phase it
// was sent in, labelled with the phase it joins.
import { formatClock } from "../../lib/dates.ts";
import { budgetNoticeText, isBudgetEntry, type BudgetEntry } from "./budgetNotices.ts";
import { OPERATOR_ID, seatName, VERDICT_WORDS } from "./roomLabels.ts";
import type { PauseReason, Phase, Room, RoomEntry } from "./roomTypes.ts";
import { seatCliLabel } from "./seatClis.ts";
import { formatTokens } from "./spendView.ts";
import { treeChangeNotice } from "./treeChangeView.ts";
import { seatColour } from "./seatColours.ts";

/** What a seat's turn in a phase came to, or where it stands while it hasn't answered. */
export type TileState = "answered" | "unreadable" | "working" | "queued" | "held" | "retrying" | "satOut" | "benched" | "stopped";

/** A seat's reply, opened in place at the card's full width. */
export interface ReplyDetail {
  /** The reply as Quay shared it with the other agents: all of it, or the part before Quay cut the shared copy. */
  shared: string;
  /** The rest of the reply past the cut, which the other agents didn't get, or null when nothing was cut. */
  pastCut: string | null;
  /** The verdict line Quay read, for a Review answer. */
  verdictLine: string | null;
  /** When the reply came in, on the local clock. */
  time: string;
  tokens: string;
  /** Dollars, or "unpriced" when the run has no price: its CLI reports no dollars, or it used tokens and reported $0. */
  cost: string;
  /** Anything else the reader should know: Quay kept only part of it, or it is unreadable. */
  note: string | null;
}

export interface SeatTile {
  /** Unique within the card. */
  key: string;
  seatId: string;
  name: string;
  cli: string;
  /** The seat's colour, as a CSS colour. Always given in text too: the name. */
  colour: string;
  state: TileState;
  /** The state in words, so it never rests on colour alone. */
  stateText: string;
  verdict: "Agree" | "Object" | null;
  /** The reply's first lines, or empty while there is no reply. */
  preview: string;
  /** For a Debate reply, the seats it addressed, as Quay read them: "to Alice, Bob". Null for any other tile. */
  to: string | null;
  reply: ReplyDetail | null;
}

/** One run of a draft section's lines that either changed since the previous draft or didn't. */
export interface DraftRun {
  /** Unique within the section: where the run starts in it. */
  key: string;
  text: string;
  changed: boolean;
}

export interface DraftSection {
  key: string;
  heading: string;
  /** Agreed approach and Work breakdown show first; the rest wait behind "Show all six sections". */
  lead: boolean;
  runs: DraftRun[];
}

/** What a Synthesis 1 card and the gate facts show for a debate room's Debate outcome. */
export interface DebateOutcomeView {
  /**
   * What the Synthesizer reported under Debate outcome, drawn as plain text, or
   * "The Synthesizer gave no debate outcome." when seats replied and it left the section out,
   * or "No seat sent a Debate reply." in its place when none replied.
   */
  text: string;
  /** Quay's line naming the seats that sent no Debate reply ("No Debate reply from Bob, Carol."), or null when all replied or none did. */
  noReply: string | null;
}

export interface DraftView {
  sections: DraftSection[];
  /** The open disagreements, as the Synthesizer listed them. */
  disagreements: string;
  /** Round 1's Debate outcome in a debate room whose Debate ran, or what the operator wrote as one in an edited draft, or null. */
  debateOutcome: DebateOutcomeView | null;
  /** The previous draft the changes are against, as "round 1" or "the first draft", or null for the first draft. */
  changedSince: string | null;
}

export interface Tally {
  agree: number;
  object: number;
  satOut: number;
  /** Turns Stop killed, or that never ran because the room was stopped. They aren't sat out. */
  stopped: number;
}

/** "N stopped" as a part of a summary when `stopped` is above zero, and no part otherwise. */
const stoppedPart = (stopped: number) => (stopped > 0 ? [`${stopped} stopped`] : []);

/** A Review's tally in words: "2 agree · 0 object · 0 sat out", and its stopped turns when it has any. */
export const tallyText = (tally: Tally) =>
  [`${tally.agree} agree · ${tally.object} object · ${tally.satOut} sat out`, ...stoppedPart(tally.stopped)].join(" · ");

export interface SeatPrompt {
  key: string;
  /** The seat the prompt went to alone: its own Proposals or Review prompt, which names it, or Quay's re-prompt. */
  to: string;
  text: string;
  /** "Sent to Claude 2 only.", and for a Review prompt to a seat that objected in the last Review, which leaves its own objection out, "…only, without its own objection." */
  caption: string;
}

export interface PhaseCard {
  kind: "card";
  /** Unique within the room: the phase and its round, and for a phase run again in the same round, its place in the stream. */
  key: string;
  phase: Phase;
  round: number;
  /** "Opening", "Proposals", "Round 2 · Review". */
  title: string;
  /** The phase the room is running now. */
  running: boolean;
  /** What the running card's header says of the room: Running, or Paused while the room is paused. Null on every other card. */
  statusText: "Running" | "Paused" | null;
  /** Whether the card opens unless the operator opened or folded it: the running phase and the latest finished draft. */
  open: boolean;
  /** The folded card's one line. */
  summary: string;
  /** The Opening's problem, word for word. */
  problem: string | null;
  /** Quay's prompt to every seat of the phase, word for word, once it is in. Null in a phase whose prompts each went to one seat. */
  prompt: string | null;
  /** Prompts that went to one seat alone, as each participant's Proposals and Review prompt does, since it names the seat. */
  seatPrompts: SeatPrompt[];
  /**
   * One per participant seat in Proposals, the Debate and Review: objections before agreements in a Review.
   * In a Deadlock summary, the Synthesizer's one tile, which holds the summary.
   */
  tiles: SeatTile[];
  /** The Synthesizer's turn, in Synthesis. */
  synthesizer: SeatTile | null;
  draft: DraftView | null;
  /** A Review's verdicts so far. */
  tally: Tally | null;
  /** A finished Review's result. */
  result: "Consensus" | "No consensus" | null;
}

/** Something that happened between the phases: a run failed, a seat sat out or was benched, the room paused, the round cap was reached. */
export interface StreamNotice {
  kind: "notice";
  key: string;
  text: string;
}

/** A message from the operator to the whole room, shown where it was sent. */
export interface StreamInterjection {
  kind: "interjection";
  key: string;
  /** The phase it joins, or that the room went to its gate so no seat got it. */
  heading: string;
  /** Drawn as plain text. */
  text: string;
}

export type StreamItem = PhaseCard | StreamNotice | StreamInterjection;

const PHASE_NAMES: Record<Phase, string> = {
  opening: "Opening",
  proposals: "Proposals",
  debate: "Debate",
  synthesis: "Synthesis",
  review: "Review",
  deadlock: "Deadlock summary",
};

/** The draft sections shown before "Show all six sections". */
const LEAD_SECTIONS = new Set(["Agreed approach", "Work breakdown"]);

/** The most words of a reply Quay shares with the other agents is twice the phase's cap. Synthesis drafts are never cut. */
const SHARED_WORD_LIMITS: Partial<Record<Phase, number>> = { proposals: 2 * 500, debate: 2 * 300, review: 2 * 200 };

/** How many lines of a reply a tile shows. */
const PREVIEW_LINES = 3;

const cardKey = (phase: Phase, round: number) => `card:${phase}:${round}`;
/** A phase's name, with its round once rounds have begun: "Proposals", "Round 2 · Review". */
export const cardTitle = (phase: Phase, round: number) => (round > 0 ? `Round ${round} · ${PHASE_NAMES[phase]}` : PHASE_NAMES[phase]);

/** A transcript entry that belongs to a card. Interjections, tree changes, extra rounds and the budget's entries show between the cards instead. */
type CardEntry = Exclude<RoomEntry, { kind: "interjection" | "treeChange" | "extraRound" } | BudgetEntry>;

/** The phase and round an entry belongs to. An interjection belongs to the phase it was sent in, not this one. */
function phaseOf(entry: CardEntry): { phase: Phase; round: number } {
  switch (entry.kind) {
    case "problem":
      return { phase: "opening", round: 0 };
    case "draft":
      return { phase: "synthesis", round: entry.round };
    case "deadlock":
      return { phase: "deadlock", round: entry.round };
    default:
      return { phase: entry.phase, round: entry.round };
  }
}

/** Whether the room is still in its current phase: it hasn't reached the gate and hasn't ended. */
const isUnderway = (room: Room) => room.gate === null && (room.status === "running" || room.status === "paused");

/** The last of `items`, or undefined when there are none. */
const lastOf = <T,>(items: readonly T[]): T | undefined => items[items.length - 1];

const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";

/**
 * Splits `text` where Quay cut the copy it shared with the other agents: after its first `limit`
 * words, when there are more. Words are runs of non-space, as the room manager counts them.
 */
function sharedCut(text: string, limit: number | undefined): { shared: string; pastCut: string | null } {
  if (!limit) return { shared: text, pastCut: null };
  const words = text.matchAll(/\S+/g);
  let count = 0;
  for (const word of words) {
    count += 1;
    if (count === limit) {
      const end = word.index + word[0].length;
      return words.next().done ? { shared: text, pastCut: null } : { shared: text.slice(0, end), pastCut: text.slice(end) };
    }
  }
  return { shared: text, pastCut: null };
}

/** A draft's plan split into its sections under their `## ` headings, in the order written. */
function planSections(plan: string): { heading: string; lines: string[] }[] {
  const sections: { heading: string; lines: string[] }[] = [];
  for (const line of plan.split("\n")) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) sections.push({ heading: heading[1].trim(), lines: [] });
    else lastOf(sections)?.lines.push(line);
  }
  for (const section of sections) {
    while (section.lines[0]?.trim() === "") section.lines.shift();
    while (lastOf(section.lines)?.trim() === "") section.lines.pop();
  }
  return sections;
}

/** Formats a Debate outcome from the Synthesizer's text and Quay's record of which seats sent no Debate reply. */
export function formatDebateOutcome(room: Room, text: string, anyReplied: boolean, noReplySeatIds: readonly string[]): DebateOutcomeView {
  if (!anyReplied) return { text: "No seat sent a Debate reply.", noReply: null };
  const trimmed = text.trim();
  const silent = noReplySeatIds.map((seatId) => seatName(room, seatId));
  return {
    text: trimmed || "The Synthesizer gave no debate outcome.",
    noReply: silent.length > 0 ? `No Debate reply from ${silent.join(", ")}.` : null,
  };
}

/** The Debate outcome of `room` from its transcript and `text`, or null when the room ran no Debate. */
export function debateOutcomeFromRoom(room: Room, text: string): DebateOutcomeView | null {
  const debated = room.transcript.some((entry) => (entry.kind === "prompt" || entry.kind === "reply") && entry.phase === "debate");
  if (!debated) return null;
  const replied = new Set(room.transcript.flatMap((entry) => (entry.kind === "reply" && entry.phase === "debate" ? [entry.seatId] : [])));
  const noReplySeatIds = room.seats.filter((seat) => !replied.has(seat.id)).map((seat) => seat.id);
  return formatDebateOutcome(room, text, replied.size > 0, noReplySeatIds);
}

/** The draft `plan`, with each line that isn't in the same section of `previous` marked changed. `previous.name` is how the card names that draft. */
export function draftView(
  plan: string,
  disagreements: string,
  previous: { name: string; plan: string } | null,
  debateOutcome: DebateOutcomeView | null = null,
): DraftView {
  const before = new Map(previous ? planSections(previous.plan).map((s) => [s.heading, new Set(s.lines.map((l) => l.trim()))]) : []);
  const sections = planSections(plan).map(({ heading, lines }): DraftSection => {
    const old = before.get(heading);
    const runs: DraftRun[] = [];
    let offset = 0;
    for (const line of lines) {
      const changed = previous !== null && line.trim() !== "" && !old?.has(line.trim());
      const last = lastOf(runs);
      // A blank line joins the run it sits in, so a paragraph that changed shows as one
      if (last && (last.changed === changed || line.trim() === "")) last.text += `\n${line}`;
      else runs.push({ key: `${heading}:${offset}`, text: line, changed });
      offset += line.length + 1;
    }
    return { key: heading, heading, lead: LEAD_SECTIONS.has(heading), runs };
  });
  return { sections, disagreements, debateOutcome, changedSince: previous?.name ?? null };
}

const usageTokens = (usage: { inputTokens: number; outputTokens: number }) => formatTokens(usage.inputTokens + usage.outputTokens);
const usageCost = (usage: { costUsd: number | null }) => (usage.costUsd === null ? "unpriced" : `$${usage.costUsd.toFixed(2)}`);

/** The stream of `room`: its phase cards in the order the room ran them, with the notices between them. */
export function streamCards(room: Room): StreamItem[] {
  const entries = new Map<string, RoomEntry[]>();
  const order: { phase: Phase; round: number; key: string }[] = [];
  // What sits after each card: its notices and the interjections sent while it was the latest
  const after = new Map<string, (StreamNotice | StreamInterjection)[]>();
  // The phases that started: an interjection joins one of these, or, once the room is at its gate, none
  const started = new Set(room.transcript.flatMap((entry) => (entry.kind === "prompt" ? [`${entry.phase}:${entry.round}`] : [])));
  let interjections = 0;
  const noticeCounts = new Map<string, number>();
  // Each phase and round's latest card, and the cards the room left behind when it left its gate.
  // A room that went to its gate with only a first draft then runs round 1 again, in new cards
  const latest = new Map<string, string>();
  const leftBehind = new Set<string>();
  const add = (phase: Phase, round: number) => {
    const name = cardKey(phase, round);
    const last = latest.get(name);
    if (last !== undefined && !leftBehind.has(last)) return last;
    const key = last === undefined ? name : `${name}:${order.length}`;
    latest.set(name, key);
    entries.set(key, []);
    order.push({ phase, round, key });
    return key;
  };
  // A room the operator sent to the gate from its budget pause didn't reach its round cap
  const wentEarly = room.transcript.some((entry) => entry.kind === "goingToGate");
  room.transcript.forEach((entry, index) => {
    if (isBudgetEntry(entry)) {
      const key = lastOf(order)?.key ?? add("opening", 0);
      after.set(key, [...(after.get(key) ?? []), { kind: "notice", key: `notice:${entry.kind}:${index}`, text: budgetNoticeText(entry) }]);
      return;
    }
    if (entry.kind === "extraRound") {
      // After the card the room left its gate from
      const key = lastOf(order)?.key ?? add("opening", 0);
      const title = cardTitle("synthesis", entry.round).replace(/ · .*$/, "");
      const text = entry.action === "sendToReview"
        ? `At the gate, the operator sent an edited plan to Review: ${title}.`
        : `At the gate, the operator asked for another round: ${title}.`;
      after.set(key, [...(after.get(key) ?? []), { kind: "notice", key: `notice:extra-round:${entry.round}:${index}`, text }]);
      for (const left of entries.keys()) leftBehind.add(left);
      return;
    }
    if (entry.kind === "treeChange") {
      // After the card of the phase it was found in
      const key = latest.get(cardKey(entry.change.phase, entry.change.round)) ?? add(entry.change.phase, entry.change.round);
      after.set(key, [...(after.get(key) ?? []), { kind: "notice", key: `notice:tree-change:${entry.atMs}`, text: treeChangeNotice(entry.change, cardTitle(entry.change.phase, entry.change.round)) }]);
      return;
    }
    if (entry.kind === "interjection") {
      interjections += 1;
      const joins = cardTitle(entry.phase, entry.round);
      // One sent during a Review that took the room to its gate joins no phase
      const missed = room.gate !== null && !started.has(`${entry.phase}:${entry.round}`);
      const heading = missed ? `Interjection · the room went to its gate instead of ${joins}, so no seat got it` : `Interjection · joins ${joins}`;
      const key = lastOf(order)?.key ?? add("opening", 0);
      after.set(key, [...(after.get(key) ?? []), { kind: "interjection", key: `interjection:${entry.atMs}:${interjections}`, heading, text: entry.text }]);
      return;
    }
    const { phase, round } = phaseOf(entry);
    const key = add(phase, round);
    entries.get(key)?.push(entry);
    const notice = noticeOf(room, entry);
    if (notice) {
      // Keyed by what it says of whom, and how many alike came before it
      const base = `notice:${entry.kind}:${phase}:${round}:${"seatId" in entry ? entry.seatId : ""}`;
      const seen = (noticeCounts.get(base) ?? 0) + 1;
      noticeCounts.set(base, seen);
      after.set(key, [...(after.get(key) ?? []), { ...notice, key: `${base}:${seen}` }]);
    }
  });
  if (isUnderway(room) && room.phase !== "opening") add(room.phase, room.round);
  // The card of the phase the room is in, or was in when it ended
  const currentKey = latest.get(cardKey(room.phase, room.round)) ?? null;
  const runningKey = isUnderway(room) ? currentKey : null;

  const drafts = room.transcript.filter((e): e is Extract<RoomEntry, { kind: "draft" }> => e.kind === "draft");
  const items: StreamItem[] = [];
  // The rounds the operator granted at the gate, each with how the room reached the gate it left:
  // their Review led to the gate, not the round cap
  const extraRounds = new Map(room.transcript.flatMap((entry) => (entry.kind === "extraRound" ? [[entry.round, entry.fromGate] as const] : [])));
  order.forEach(({ phase, round, key }, at) => {
    // A Review with a phase after it either went on to another round without consensus, or reached
    // a gate the operator left with an extra round, whose result the room manager recorded; the
    // room's last one ends at the gate
    const result =
      at < order.length - 1
        ? extraRounds.get(round + 1) === "consensus"
          ? "Consensus"
          : "No consensus"
        : room.gate
          ? room.gate.facts.result === "consensus"
            ? "Consensus"
            : "No consensus"
          : null;
    const card = buildCard(room, phase, round, entries.get(key) ?? [], key === runningKey, { key, current: key === currentKey, drafts, result });
    // The round cap, or the end of an extra round, is what leads to a deadlock summary, so its notice sits before that card
    if (phase === "deadlock" && !wentEarly) items.push(roundCapNotice(round, extraRounds.has(round)));
    items.push(card, ...(after.get(key) ?? []));
  });
  if (room.gate?.facts.result === "noConsensus" && !wentEarly && !order.some(({ phase }) => phase === "deadlock")) {
    items.push(roundCapNotice(room.gate.facts.roundsRun, false));
  }
  return items;
}

/** The notice that the room ran `rounds` rounds, its round cap, without consensus, or that the extra round the operator granted ended without it. */
function roundCapNotice(rounds: number, extra: boolean): StreamNotice {
  const text = extra
    ? "The extra round ended without consensus."
    : `The round cap was reached: ${rounds} ${rounds === 1 ? "round" : "rounds"} without consensus.`;
  return { kind: "notice", key: `notice:round-cap:${rounds}`, text };
}

/**
 * The notice for a pause with no seat to name, given the title of the card it follows. Quay
 * records a tree-change or budget pause with an entry of its own, which shows as its own notice;
 * a paused entry for either reads the same way.
 */
const PAUSE_NOTICES: Partial<Record<PauseReason, (title: string) => string>> = {
  interrupted: () => "The room paused: it was running when Quay stopped. Resume checks the working tree, then runs again only the turns that were cut off.",
  folderNotFound: () => "The room paused: its folder wasn't there when Quay started. Resume works once the folder is back; Stop works now.",
  saveFailed: () => "The room paused: Quay couldn't save it. Replies that finish are held until Resume saves them; no new turn starts.",
  treeChange: (title) => `The room paused: the working tree changed during ${title}. Resume takes the tree as it is now.`,
  budget: (title) => `The room paused: its spend reached the room budget after ${title}.`,
};

/** What Quay re-prompts a seat for in each phase, as a notice names it. */
const REPLY_WORDS: Partial<Record<Phase, string>> = { review: "answer", synthesis: "draft", deadlock: "deadlock summary" };

/**
 * The notice an entry puts after its card, or null: a failed run Quay retries, a re-prompt, a
 * seat that sat out or was benched, or a pause Quay made. A failed run Quay doesn't retry has a
 * re-prompt, a sit-out or a pause after it, which says what followed.
 */
function noticeOf(room: Room, entry: CardEntry): Omit<StreamNotice, "key"> | null {
  if (!("phase" in entry)) return null;
  const title = cardTitle(entry.phase, entry.round);
  const notice = (text: string) => ({ kind: "notice" as const, text });
  switch (entry.kind) {
    case "failed":
      return entry.retryAtMs === null
        ? null
        : notice(`${seatName(room, entry.seatId)}'s run in ${title} failed: ${entry.reason} Quay tries again at ${formatClock(entry.retryAtMs)}.`);
    case "reprompt":
      return notice(`Quay couldn't read ${seatName(room, entry.seatId)}'s ${REPLY_WORDS[entry.phase] ?? "reply"} in ${title}, so it asked once more.`);
    case "satOut":
      return notice(`${seatName(room, entry.seatId)} sat out ${title}: ${entry.reason}`);
    case "benched":
      return notice(`${seatName(room, entry.seatId)} sat out two phases in a row and is benched: it gets no further turn, and still counts in the quorum.`);
    case "paused":
      return notice(
        entry.reason === "synthesizerFailed"
          ? `The room paused: ${seatName(room, room.synthesizer.id)}'s turn in ${title} failed twice. Resume runs it again.`
          : entry.reason === "tooFewAnswers"
            ? `The room paused: fewer than 2 participants answered ${title}. Resume runs their failed turns again.`
            : (PAUSE_NOTICES[entry.reason]?.(title) ?? `The room paused after ${title}.`),
      );
    default:
      return null;
  }
}

/** What a card needs from the rest of the stream. */
interface CardContext {
  /** The card's key. */
  key: string;
  /** Whether this is the card of the phase the room is in, or was in when it ended. */
  current: boolean;
  /** Every draft in the room, in the order written. */
  drafts: Extract<RoomEntry, { kind: "draft" }>[];
  /** How the Review ended once it has: a phase after it, or the gate. */
  result: PhaseCard["result"];
}

function buildCard(room: Room, phase: Phase, round: number, entries: RoomEntry[], running: boolean, context: CardContext): PhaseCard {
  const card: PhaseCard = {
    kind: "card",
    key: context.key,
    phase,
    round,
    title: cardTitle(phase, round),
    running,
    statusText: running ? (room.status === "paused" ? "Paused" : "Running") : null,
    open: running,
    summary: "",
    problem: null,
    prompt: null,
    seatPrompts: [],
    tiles: [],
    synthesizer: null,
    draft: null,
    tally: null,
    result: null,
  };
  for (const entry of entries) {
    if (entry.kind === "problem") card.problem = entry.text;
    if (entry.kind === "prompt") {
      if (entry.seatId === null) card.prompt = entry.text;
      else {
        const withoutOwnObjection = entry.phase === "review" && objectedIn(room, entry.seatId, entry.round - 1);
        card.seatPrompts.push(seatPrompt(`prompt:${entry.seatId}`, seatName(room, entry.seatId), entry.text, withoutOwnObjection));
      }
    }
    if (entry.kind === "reprompt") {
      const earlier = card.seatPrompts.filter((p) => p.key.startsWith(`reprompt:${entry.seatId}:`)).length;
      card.seatPrompts.push(seatPrompt(`reprompt:${entry.seatId}:${earlier + 1}`, seatName(room, entry.seatId), entry.text, false));
    }
  }
  if (phase === "opening") {
    card.summary = firstLine(card.problem ?? "");
    return card;
  }
  if (phase === "synthesis") {
    const draft = entries.find((e) => e.kind === "draft");
    // A draft the operator edited and sent to Review is that round's draft, and the operator wrote it
    const byOperator = draft?.seatId === OPERATOR_ID;
    const synthesizer = seatTile(room, byOperator ? OPERATOR_ID : room.synthesizer.id, phase, context.current, entries, running);
    card.synthesizer = synthesizer;
    if (draft) {
      const previous = lastOf(context.drafts.slice(0, context.drafts.indexOf(draft)));
      // The operator's draft reports no Debate, so it shows only what the operator wrote there
      const ownOutcome = draft.debateOutcome.trim();
      const operatorsOutcome = ownOutcome === "" ? null : { text: ownOutcome, noReply: null };
      const outcome = byOperator ? operatorsOutcome : round === 1 ? debateOutcomeFromRoom(room, draft.debateOutcome) : null;
      const previousName = previous?.round === round ? "the first draft" : `round ${previous?.round}`;
      card.draft = draftView(draft.plan, draft.disagreements, previous ? { name: previousName, plan: previous.plan } : null, outcome);
      card.open = running || draft === lastOf(context.drafts);
    }
    card.summary = draft
      ? `${byOperator ? "Draft by the operator" : "Draft"}: ${firstLine(planSections(draft.plan).find((s) => s.heading === "Agreed approach")?.lines.join("\n") ?? draft.plan)}`
      : synthesizer.state === "working"
        ? `${synthesizer.name} writing the draft`
        : `${synthesizer.name}: ${synthesizer.stateText}`;
    return card;
  }
  if (phase === "deadlock") {
    const synthesizer = seatTile(room, room.synthesizer.id, phase, context.current, entries, running);
    card.tiles = [synthesizer];
    const summary = entries.find((e) => e.kind === "deadlock");
    const options = summary?.kind === "deadlock" ? summary.options.length : 0;
    card.summary = summary
      ? `The leading draft and ${options} competing ${options === 1 ? "option" : "options"}`
      : synthesizer.state === "working"
        ? `${synthesizer.name} writing the deadlock summary`
        : `${synthesizer.name}: ${synthesizer.stateText}`;
    return card;
  }
  const tiles = room.seats.map((seat) => seatTile(room, seat.id, phase, context.current, entries, running));
  if (phase === "proposals" || phase === "debate") {
    card.tiles = tiles;
    const answered = tiles.filter((t) => t.state === "answered").length;
    const satOut = tiles.filter((t) => t.state === "satOut").length;
    const stopped = tiles.filter((t) => t.state === "stopped").length;
    const [one, many] = phase === "debate" ? ["reply", "replies"] : ["proposal", "proposals"];
    card.summary = [
      `${answered} ${answered === 1 ? one : many}`,
      ...(satOut > 0 ? [`${satOut} sat out`] : []),
      ...stoppedPart(stopped),
    ].join(" · ");
    return card;
  }
  const rank = (tile: SeatTile) => (tile.verdict === "Object" ? 0 : tile.verdict === "Agree" ? 1 : 2);
  card.tiles = [...tiles].sort((a, b) => rank(a) - rank(b));
  const tally: Tally = {
    agree: tiles.filter((t) => t.verdict === "Agree").length,
    object: tiles.filter((t) => t.verdict === "Object").length,
    satOut: tiles.filter((t) => t.state === "satOut" || t.state === "unreadable" || t.state === "benched").length,
    stopped: tiles.filter((t) => t.state === "stopped").length,
  };
  card.tally = tally;
  card.result = running ? null : context.result;
  card.summary = [tallyText(tally), ...(card.result ? [card.result] : [])].join(" · ");
  return card;
}

/** What a benched seat's tile says. */
const BENCHED_TEXT = "Benched: it sat out two phases in a row";

/** What a turn that failed for good is called: the Synthesizer's failed, a participant sat out. */
function failedWord(room: Room, seatId: string): "Failed" | "Sat out" {
  return seatId === room.synthesizer.id ? "Failed" : "Sat out";
}

/** What a turn that Stop ended says. */
const STOPPED_TEXT = "Stopped: the room was stopped before this turn answered";

/** Whether `turn` hasn't ended yet: it waits for a slot, runs, or waits for its retry. */
const isOpen = (turn: Room["turns"][number]) => turn.state === "queued" || turn.state === "running" || turn.state === "retrying";

/** Whether Stop ended `turn`: the room marks it stopped, or a room saved by an earlier Quay left it open. */
const stoppedTurn = (room: Room, turn: Room["turns"][number] | undefined) =>
  turn !== undefined && (turn.state === "stopped" || (room.status === "stopped" && isOpen(turn)));

/** A reply's first `PREVIEW_LINES` lines that aren't blank: what its tile shows while it is folded. */
const previewOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, PREVIEW_LINES)
    .join("\n");

/**
 * A Review reply with its last line, the verdict line Quay read, taken off the part that ends it,
 * so an opened reply shows the verdict line once, under the reply. A reply with no verdict keeps
 * every line.
 */
function withoutVerdictLine(parts: { shared: string; pastCut: string | null }, hasVerdict: boolean): { shared: string; pastCut: string | null } {
  if (!hasVerdict) return parts;
  const strip = (text: string) => text.replace(/\s*VERDICT: (AGREE|OBJECT)\s*$/, "");
  return parts.pastCut === null ? { shared: strip(parts.shared), pastCut: null } : { shared: parts.shared, pastCut: strip(parts.pastCut) };
}

/**
 * `seatId`'s tile in a card of `phase` that holds `entries`: its reply when it has one, or where its
 * turn stands. `current` says the card is the one of the phase the room is in, or was in when it ended.
 */
function seatTile(room: Room, seatId: string, phase: Phase, current: boolean, entries: RoomEntry[], running: boolean): SeatTile {
  const seat = seatId === room.synthesizer.id ? room.synthesizer : room.seats.find((s) => s.id === seatId);
  const base = {
    key: `tile:${seatId}`,
    seatId,
    name: seatName(room, seatId),
    cli: seat ? seatCliLabel(seat.cli) : "",
    colour: seatColour(room, seatId),
    verdict: null,
    preview: "",
    to: null,
    reply: null,
  };
  const turn = room.turns.find((t) => t.seatId === seatId);
  // A turn still under way, as after a re-prompt or while it waits for its retry, shows where it stands
  if (running && turn && isOpen(turn)) return liveTile(room, base, turn, entries);
  // A turn Stop ended in the room's last phase says so, whatever the phase held of it before
  if (current && stoppedTurn(room, turn)) return { ...base, state: "stopped", stateText: STOPPED_TEXT };
  // The seat's latest outcome in the phase: a reply, or that it sat out
  const reply = lastOf(entries.filter((e) => (e.kind === "reply" || e.kind === "draft" || e.kind === "deadlock" || e.kind === "satOut") && e.seatId === seatId));
  if (reply?.kind === "satOut") return { ...base, state: "satOut", stateText: `Sat out: ${reply.reason}` };
  if (reply && (reply.kind === "reply" || reply.kind === "draft" || reply.kind === "deadlock")) {
    const text = reply.kind === "draft" ? reply.plan : reply.text;
    const verdict = reply.kind === "reply" && reply.verdict ? VERDICT_WORDS[reply.verdict] : null;
    const unreadable = phase === "review" && verdict === null;
    const { shared, pastCut } = withoutVerdictLine(sharedCut(text, SHARED_WORD_LIMITS[phase]), verdict !== null);
    const truncated = reply.kind !== "draft" && reply.truncated;
    return {
      ...base,
      state: unreadable ? "unreadable" : "answered",
      stateText: unreadable ? "Unreadable: no verdict line, so it counts as no answer" : verdict ?? "Answered",
      verdict,
      preview: previewOf(withoutVerdictLine({ shared: text, pastCut: null }, verdict !== null).shared),
      to: reply.kind === "reply" && reply.to.length > 0 ? `to ${reply.to.join(", ")}` : null,
      reply: {
        shared,
        pastCut,
        verdictLine: phase === "review" ? (verdict ? `VERDICT: ${verdict.toUpperCase()}` : "No verdict line") : null,
        time: formatClock(reply.atMs),
        tokens: usageTokens(reply.usage),
        cost: usageCost(reply.usage),
        note: truncated ? "Quay kept only the first part of this reply." : null,
      },
    };
  }
  const failed = lastOf(entries.filter((e) => e.kind === "failed" && e.seatId === seatId));
  if (failed?.kind === "failed") return { ...base, state: "satOut", stateText: `${failedWord(room, seatId)}: ${failed.reason}` };
  const benched: SeatTile = { ...base, state: "benched", stateText: BENCHED_TEXT };
  if (running && turn?.state === "benched") return benched;
  if (seat?.benched && seatId !== room.synthesizer.id) return benched;
  if (!running) return { ...base, state: "satOut", stateText: "Sat out" };
  return liveTile(room, base, turn, entries);
}

/** The tile of a turn in the running phase, from where the room reports it stands. */
function liveTile(room: Room, base: Omit<SeatTile, "state" | "stateText">, turn: Room["turns"][number] | undefined, entries: RoomEntry[]): SeatTile {
  switch (turn?.state) {
    case "running":
      return { ...base, state: "working", stateText: "Working" };
    case "retrying": {
      const failed = lastOf(entries.filter((e) => e.kind === "failed" && e.seatId === turn.seatId));
      const when = turn.retryAtMs === null ? "Retrying" : `Retrying at ${formatClock(turn.retryAtMs)}`;
      return { ...base, state: "retrying", stateText: failed?.kind === "failed" ? `${when}: ${failed.reason}` : when };
    }
    case "failed":
      return { ...base, state: "satOut", stateText: failedWord(room, turn.seatId) };
    case "unreadable":
    case "satOut":
      return { ...base, state: "satOut", stateText: "Sat out" };
    case "benched":
      return { ...base, state: "benched", stateText: BENCHED_TEXT };
    case "answered":
      return { ...base, state: "answered", stateText: "Answered" };
    case "stopped":
      return { ...base, state: "stopped", stateText: STOPPED_TEXT };
    case undefined:
      return { ...base, state: "satOut", stateText: "No turn in this phase" };
    case "queued":
      // A turn waiting for a slot while the room isn't running is held until it runs again
      return room.status === "running"
        ? { ...base, state: "queued", stateText: "Queued for a pool slot" }
        : { ...base, state: "held", stateText: "Held while the room is paused" };
  }
}

/** Whether `seatId` objected in round `round`'s Review, so its next Review prompt left its own objection out. */
function objectedIn(room: Room, seatId: string, round: number): boolean {
  return room.transcript.some((e) => e.kind === "reply" && e.phase === "review" && e.round === round && e.seatId === seatId && e.verdict === "object");
}

/** A prompt sent to the seat `to` alone, captioned with whether it leaves out that seat's own objection. */
function seatPrompt(key: string, to: string, text: string, withoutOwnObjection: boolean): SeatPrompt {
  const caption = withoutOwnObjection ? `Sent to ${to} only, without its own objection.` : `Sent to ${to} only.`;
  return { key, to, text, caption };
}

/** What the newest reply in `room` says to a screen reader: who gave it, in which phase, and its verdict. Null before the first reply. */
export function latestReply(room: Room): string | null {
  for (let at = room.transcript.length - 1; at >= 0; at -= 1) {
    const entry = room.transcript[at];
    if (entry.kind === "draft") return `${seatName(room, entry.seatId)} drafted ${cardTitle("synthesis", entry.round)}.`;
    if (entry.kind === "deadlock") return `${seatName(room, entry.seatId)} wrote ${cardTitle("deadlock", entry.round)}.`;
    if (entry.kind === "reply") {
      const verdict = entry.verdict ? `: ${VERDICT_WORDS[entry.verdict]}` : "";
      return `${seatName(room, entry.seatId)} answered ${cardTitle(entry.phase, entry.round)}${verdict}.`;
    }
  }
  return null;
}
