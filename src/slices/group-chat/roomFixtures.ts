// Test data for the Group chat tests: a room as the room manager reports it, before it is parsed,
// with two Claude seats working on one problem.

export const ROOM_ID = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f";
export const PROBLEM = "Why is the build slow?";
export const PROMPT = `You are a participant in a Group chat.\n\nThe problem:\n\n${PROBLEM}`;

/** The transcript a room starts with: the problem, then Quay's Proposals prompt. */
export const OPENING = [
  { kind: "problem", atMs: 1, text: PROBLEM },
  { kind: "prompt", atMs: 1, phase: "proposals", round: 0, seatId: null, text: PROMPT },
];

export const USAGE = { inputTokens: 10, outputTokens: 2, costUsd: 0.01 };

/** A draft plan as the room keeps it, with `marker` as its agreed approach. */
export function plan(marker = "Cache the index.") {
  return `## Problem\n\n${PROBLEM}\n\n## Agreed approach\n\n${marker}\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone`;
}

/** A room in Proposals for `folder`, with `turns` as `[seatId, state]` pairs. */
export function rawRoom(transcript: unknown[], turns: [string, string][], folder = "E:/Projects/alpha", id = ROOM_ID) {
  return {
    id,
    folder,
    createdAtMs: 1_764_460_800_000,
    status: "running",
    statusSinceMs: 1_764_460_800_000,
    phase: "proposals",
    round: 0,
    setup: { problem: PROBLEM },
    seats: [
      { id: "seat-1", name: "Claude 1", cli: "claude", sessionId: null },
      { id: "seat-2", name: "Claude 2", cli: "claude", sessionId: null },
    ],
    synthesizer: { id: "synthesizer", name: "Synthesizer", cli: "claude", sessionId: null },
    draft: null,
    gate: null,
    turns: turns.map(([seatId, state]) => ({ seatId, state, verdict: null })),
    treeSnapshot: { changed: [] },
    transcript,
  };
}

/** A reply entry from `seatId` in Proposals. */
export function replyEntry(seatId: string, text: string, truncated = false) {
  return { kind: "reply", atMs: 2, phase: "proposals", round: 0, seatId, text, truncated, usage: USAGE, verdict: null };
}

/** A Review reply from `seatId` in `round`, with the verdict Quay read from it. */
export function reviewEntry(seatId: string, text: string, round: number, verdict: "agree" | "object" | null) {
  return { kind: "reply", atMs: 4, phase: "review", round, seatId, text, truncated: false, usage: USAGE, verdict };
}

/** The Synthesizer's draft in `round`. */
export function draftEntry(round: number, marker?: string, disagreements = "- Hash or normalise?") {
  return { kind: "draft", atMs: 3, round, seatId: "synthesizer", plan: plan(marker), disagreements, usage: USAGE };
}

/** A two-seat room at its gate after `round` rounds, or Discarded, with the draft of that round as its plan. */
export function gateRoom(result: "consensus" | "noConsensus", status: "atTheGate" | "discarded" = "atTheGate", round = 1) {
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "Proposal one."),
    replyEntry("seat-2", "Proposal two."),
    { kind: "prompt", atMs: 2, phase: "synthesis", round, seatId: null, text: "You are the Synthesizer." },
    draftEntry(round),
    { kind: "prompt", atMs: 3, phase: "review", round, seatId: null, text: "Review the draft." },
    reviewEntry("seat-1", "Fine.\nVERDICT: AGREE", round, "agree"),
    result === "consensus" ? reviewEntry("seat-2", "Yes.\nVERDICT: AGREE", round, "agree") : reviewEntry("seat-2", "No tests.\nVERDICT: OBJECT", round, "object"),
  ];
  return {
    ...rawRoom(transcript, []),
    status,
    phase: "review",
    round,
    draft: { plan: plan(), disagreements: "- Hash or normalise?" },
    turns: [
      { seatId: "seat-1", state: "answered", verdict: "agree" },
      { seatId: "seat-2", state: "answered", verdict: result === "consensus" ? "agree" : "object" },
    ],
    gate: {
      plan: plan(),
      facts: {
        result,
        roundsRun: round,
        finalVerdicts: [
          { seatId: "seat-1", verdict: "agree" },
          { seatId: "seat-2", verdict: result === "consensus" ? "agree" : "object" },
        ],
      },
    },
  };
}
