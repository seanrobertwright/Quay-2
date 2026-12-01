// What a Group chat stage tab lists, worked out from the room alone: Quay's Opening and each phase
// prompt word for word, each reply, draft or failed turn in the order it arrived, then the seats
// still writing.
import type { Phase, Room, Verdict } from "./roomTypes.ts";

export interface StreamRow {
  /** Unique within the room. */
  key: string;
  /** Quay, as moderator, or a seat's name. */
  speaker: string;
  kind: "problem" | "prompt" | "reply" | "draft" | "failed" | "writing";
  heading: string;
  /** Drawn as plain text: a reply is untrusted. */
  text: string;
  note?: string;
  /** A Review answer's verdict, in words. */
  verdict?: "Agree" | "Object";
  /** A draft's open disagreements, as the Synthesizer listed them. */
  disagreements?: string;
}

const PHASE_NAMES: Record<Phase, string> = { opening: "Opening", proposals: "Proposals", synthesis: "Synthesis", review: "Review" };
const REPLY_NAMES: Record<Phase, string> = { opening: "Reply", proposals: "Proposal", synthesis: "Draft", review: "Review answer" };
const WRITING: Record<Phase, string> = {
  opening: "Writing…",
  proposals: "Writing a proposal…",
  synthesis: "Writing the draft…",
  review: "Writing a Review answer…",
};
const VERDICTS: Record<Verdict, "Agree" | "Object"> = { agree: "Agree", object: "Object" };
const UNREADABLE = "Unreadable: it doesn't end in a verdict line, so it counts as no answer.";

/** A phase's name, with its round once rounds have begun: "Proposals", "Round 2 · Review". */
const phaseHeading = (phase: Phase, round: number, names = PHASE_NAMES) => (round > 0 ? `Round ${round} · ${names[phase]}` : names[phase]);

export function streamRows(room: Room): StreamRow[] {
  const nameOf = (seatId: string) =>
    seatId === room.synthesizer.id ? room.synthesizer.name : (room.seats.find((seat) => seat.id === seatId)?.name ?? seatId);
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
          ...(entry.verdict ? { verdict: VERDICTS[entry.verdict] } : {}),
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
      case "failed":
        return { key: `failed:${entry.phase}:${entry.round}:${entry.seatId}`, speaker: nameOf(entry.seatId), kind: "failed", heading: "Turn failed", text: entry.reason };
    }
  });
  const writing = room.turns
    .filter((turn) => turn.state === "running")
    .map((turn): StreamRow => ({
      key: `writing:${turn.seatId}`,
      speaker: nameOf(turn.seatId),
      kind: "writing",
      heading: phaseHeading(room.phase, room.round),
      text: WRITING[room.phase],
    }));
  return [...rows, ...writing];
}
