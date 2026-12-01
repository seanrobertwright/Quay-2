// Test data for the Group chat tests: a room as the room manager reports it, before it is parsed,
// with two Claude seats working on one problem.

export const ROOM_ID = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f";
export const PROBLEM = "Why is the build slow?";
export const PROMPT = `You are a participant in a Group chat.\n\nThe problem:\n\n${PROBLEM}`;

/** The transcript a room starts with: the problem, then Quay's Proposals prompt. */
export const OPENING = [
  { kind: "problem", atMs: 1, text: PROBLEM },
  { kind: "prompt", atMs: 1, phase: "proposals", text: PROMPT },
];

export const USAGE = { inputTokens: 10, outputTokens: 2, costUsd: 0.01 };

/** A room in Proposals for `folder`, with `turns` as `[seatId, state]` pairs. */
export function rawRoom(transcript: unknown[], turns: [string, string][], folder = "E:/Projects/alpha", id = ROOM_ID) {
  return {
    id,
    folder,
    createdAtMs: 1_764_460_800_000,
    status: "running",
    statusSinceMs: 1_764_460_800_000,
    phase: "proposals",
    setup: { problem: PROBLEM },
    seats: [
      { id: "seat-1", name: "Claude 1", cli: "claude", sessionId: null },
      { id: "seat-2", name: "Claude 2", cli: "claude", sessionId: null },
    ],
    turns: turns.map(([seatId, state]) => ({ seatId, state })),
    treeSnapshot: { changed: [] },
    transcript,
  };
}

/** A reply entry from `seatId` in Proposals. */
export function replyEntry(seatId: string, text: string, truncated = false) {
  return { kind: "reply", atMs: 2, phase: "proposals", seatId, text, truncated, usage: USAGE };
}
