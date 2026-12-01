// What a Group chat stage tab lists, worked out from the room alone: Quay's Opening and each phase
// prompt word for word, each reply, draft, deadlock summary, interjection or failed turn in the order
// it arrived, then the seats still writing, then the seats queued for a worker pool slot or held
// while the room is paused.
import { seatName, VERDICT_WORDS } from "./roomLabels.ts";
import type { Phase, Room, TurnState } from "./roomTypes.ts";

export interface StreamRow {
  /** Unique within the room. */
  key: string;
  /** Quay, as moderator, or a seat's name. */
  speaker: string;
  kind: "problem" | "prompt" | "reply" | "draft" | "deadlock" | "interjection" | "failed" | "writing" | "queued";
  heading: string;
  /** Drawn as plain text: a reply is untrusted. */
  text: string;
  note?: string;
  /** A Review answer's verdict, in words. */
  verdict?: "Agree" | "Object";
  /** A draft's open disagreements, as the Synthesizer listed them. */
  disagreements?: string;
}

const PHASE_NAMES: Record<Phase, string> = { opening: "Opening", proposals: "Proposals", synthesis: "Synthesis", review: "Review", deadlock: "Deadlock summary" };
const REPLY_NAMES: Record<Phase, string> = { opening: "Reply", proposals: "Proposal", synthesis: "Draft", review: "Review answer", deadlock: "Deadlock summary" };
const WRITING: Record<Phase, string> = {
  opening: "Writing…",
  proposals: "Writing a proposal…",
  synthesis: "Writing the draft…",
  review: "Writing a Review answer…",
  deadlock: "Writing the deadlock summary…",
};
const UNREADABLE = "Unreadable: it doesn't end in a verdict line, so it counts as no answer.";

/** A phase's name, with its round once rounds have begun: "Proposals", "Round 2 · Review". */
export const phaseHeading = (phase: Phase, round: number, names = PHASE_NAMES) => (round > 0 ? `Round ${round} · ${names[phase]}` : names[phase]);

export function streamRows(room: Room): StreamRow[] {
  const nameOf = (seatId: string) => seatName(room, seatId);
  // An interjection's key is its time and its place among the room's interjections
  let interjections = 0;
  // The phases that started: an interjection joins one of these, or, once the room is at its gate, none
  const started = new Set(room.transcript.flatMap((entry) => (entry.kind === "prompt" ? [`${entry.phase}:${entry.round}`] : [])));
  const rows = room.transcript.map((entry): StreamRow => {
    switch (entry.kind) {
      case "problem":
        return { key: "problem", speaker: "Quay", kind: "problem", heading: "Opening", text: entry.text };
      case "prompt": {
        // A prompt with a seat went to that seat alone: a Review prompt to a seat that objected
        const row: StreamRow = {
          key: `prompt:${entry.phase}:${entry.round}:${entry.seatId ?? ""}`,
          speaker: "Quay",
          kind: "prompt",
          heading: phaseHeading(entry.phase, entry.round),
          text: entry.text,
        };
        return entry.seatId === null ? row : { ...row, note: `Sent to ${nameOf(entry.seatId)} only, without its own objection.` };
      }
      case "reply": {
        const note = entry.truncated ? "Quay kept only the first part of this reply." : entry.phase === "review" && entry.verdict === null ? UNREADABLE : undefined;
        return {
          key: `reply:${entry.phase}:${entry.round}:${entry.seatId}`,
          speaker: nameOf(entry.seatId),
          kind: "reply",
          heading: phaseHeading(entry.phase, entry.round, REPLY_NAMES),
          text: entry.text,
          ...(note ? { note } : {}),
          ...(entry.verdict ? { verdict: VERDICT_WORDS[entry.verdict] } : {}),
        };
      }
      case "draft":
        return {
          key: `draft:${entry.round}`,
          speaker: nameOf(entry.seatId),
          kind: "draft",
          heading: phaseHeading("synthesis", entry.round, REPLY_NAMES),
          text: entry.plan,
          disagreements: entry.disagreements,
        };
      case "interjection": {
        interjections += 1;
        const joins = phaseHeading(entry.phase, entry.round);
        // One sent during a Review that took the room to its gate joins no phase
        const missed = room.gate !== null && !started.has(`${entry.phase}:${entry.round}`);
        const heading = missed ? `Interjection · the room went to its gate instead of ${joins}, so no seat got it` : `Interjection · joins ${joins}`;
        return { key: `interjection:${entry.atMs}:${interjections}`, speaker: "You", kind: "interjection", heading, text: entry.text };
      }
      case "deadlock":
        return {
          key: `deadlock:${entry.round}`,
          speaker: nameOf(entry.seatId),
          kind: "deadlock",
          heading: phaseHeading("deadlock", entry.round, REPLY_NAMES),
          text: entry.text,
          ...(entry.truncated ? { note: "Quay kept only the first part of this reply." } : {}),
        };
      case "failed":
        return { key: `failed:${entry.phase}:${entry.round}:${entry.seatId}`, speaker: nameOf(entry.seatId), kind: "failed", heading: "Turn failed", text: entry.reason };
    }
  });
  const pending = (state: TurnState, kind: "writing" | "queued", text: string) =>
    room.turns
      .filter((turn) => turn.state === state)
      .map((turn): StreamRow => ({ key: `${kind}:${turn.seatId}`, speaker: nameOf(turn.seatId), kind, heading: phaseHeading(room.phase, room.round), text }));
  return [...rows, ...pending("running", "writing", WRITING[room.phase]), ...pending("queued", "queued", room.status === "paused" ? "Held while the room is paused" : "Queued for a pool slot")];
}
