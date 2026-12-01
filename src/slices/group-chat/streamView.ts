// What a Group chat stage tab lists, worked out from the room alone: Quay's Opening and each phase
// prompt word for word, each reply or failed turn in the order it arrived, then the seats still
// writing, then the seats queued for a worker pool slot.
import type { Phase, Room } from "./roomTypes.ts";

export interface StreamRow {
  /** Unique within the room. */
  key: string;
  /** Quay, as moderator, or a seat's name. */
  speaker: string;
  kind: "problem" | "prompt" | "reply" | "failed" | "writing" | "queued";
  heading: string;
  /** Drawn as plain text: a reply is untrusted. */
  text: string;
  note?: string;
}

const PHASE_NAMES: Record<Phase, string> = { opening: "Opening", proposals: "Proposals" };
const REPLY_NAMES: Record<Phase, string> = { opening: "Reply", proposals: "Proposal" };
const WRITING: Record<Phase, string> = { opening: "Writing…", proposals: "Writing a proposal…" };

export function streamRows(room: Room): StreamRow[] {
  const nameOf = (seatId: string) => room.seats.find((seat) => seat.id === seatId)?.name ?? seatId;
  const rows = room.transcript.map((entry): StreamRow => {
    switch (entry.kind) {
      case "problem":
        return { key: "problem", speaker: "Quay", kind: "problem", heading: "Opening", text: entry.text };
      case "prompt":
        return { key: `prompt:${entry.phase}`, speaker: "Quay", kind: "prompt", heading: PHASE_NAMES[entry.phase], text: entry.text };
      case "reply":
        return {
          key: `reply:${entry.phase}:${entry.seatId}`,
          speaker: nameOf(entry.seatId),
          kind: "reply",
          heading: REPLY_NAMES[entry.phase],
          text: entry.text,
          ...(entry.truncated ? { note: "Quay kept only the first part of this reply." } : {}),
        };
      case "failed":
        return { key: `failed:${entry.phase}:${entry.seatId}`, speaker: nameOf(entry.seatId), kind: "failed", heading: "Turn failed", text: entry.reason };
    }
  });
  const writing = room.turns
    .filter((turn) => turn.state === "running")
    .map((turn): StreamRow => ({ key: `writing:${turn.seatId}`, speaker: nameOf(turn.seatId), kind: "writing", heading: PHASE_NAMES[room.phase], text: WRITING[room.phase] }));
  const queued = room.turns
    .filter((turn) => turn.state === "queued")
    .map((turn): StreamRow => ({ key: `queued:${turn.seatId}`, speaker: nameOf(turn.seatId), kind: "queued", heading: PHASE_NAMES[room.phase], text: "Queued for a pool slot" }));
  return [...rows, ...writing, ...queued];
}
