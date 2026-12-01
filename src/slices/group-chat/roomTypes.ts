// A Group chat room as the room manager reports it. Rust owns the room; the tab only draws it, so
// what arrives from Rust is parsed here, at the boundary, before anything reads it.
import { z } from "zod";
import { SEAT_CLI_IDS } from "./seatClis.ts";

const phase = z.enum(["opening", "proposals", "synthesis", "review", "deadlock"]);
const verdict = z.enum(["agree", "object"]);
const usage = z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().nullable() });

const deadlockOption = z.object({ number: z.number(), title: z.string(), text: z.string(), backers: z.array(z.string()) });

const entry = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("problem"), atMs: z.number(), text: z.string() }),
  z.object({ kind: z.literal("prompt"), atMs: z.number(), phase, round: z.number(), seatId: z.string().nullable(), text: z.string() }),
  z.object({
    kind: z.literal("reply"),
    atMs: z.number(),
    phase,
    round: z.number(),
    seatId: z.string(),
    text: z.string(),
    truncated: z.boolean(),
    usage,
    verdict: verdict.nullable(),
  }),
  z.object({ kind: z.literal("draft"), atMs: z.number(), round: z.number(), seatId: z.string(), plan: z.string(), disagreements: z.string(), usage }),
  z.object({ kind: z.literal("interjection"), atMs: z.number(), phase, round: z.number(), text: z.string() }),
  z.object({
    kind: z.literal("deadlock"),
    atMs: z.number(),
    round: z.number(),
    seatId: z.string(),
    text: z.string(),
    truncated: z.boolean(),
    usage,
    options: z.array(deadlockOption),
  }),
  z.object({ kind: z.literal("failed"), atMs: z.number(), phase, round: z.number(), seatId: z.string(), reason: z.string() }),
  z.object({ kind: z.literal("budgetNotice"), atMs: z.number(), spentUsd: z.number(), budgetUsd: z.number() }),
  z.object({ kind: z.literal("budgetReached"), atMs: z.number(), spentUsd: z.number(), budgetUsd: z.number() }),
  z.object({ kind: z.literal("budgetSet"), atMs: z.number(), budgetUsd: z.number().nullable() }),
  z.object({ kind: z.literal("goingToGate"), atMs: z.number() }),
]);

const seat = z.object({
  id: z.string(),
  name: z.string(),
  cli: z.enum(SEAT_CLI_IDS),
  sessionId: z.string().nullable(),
  /** What the seat's turns have spent: tokens always, and dollars only when its CLI reports them; otherwise it is unpriced. */
  spend: usage.default({ inputTokens: 0, outputTokens: 0, costUsd: null }),
});

const gate = z.object({
  plan: z.string(),
  facts: z.object({
    result: z.enum(["consensus", "noConsensus"]),
    roundsRun: z.number(),
    finalVerdicts: z.array(z.object({ seatId: z.string(), verdict: verdict.nullable() })),
  }),
  // At a No-consensus gate: the leading draft, the competing options and the open objections
  deadlock: z
    .object({
      leadingDraft: z.string(),
      options: z.array(deadlockOption),
      objections: z.array(z.object({ seatId: z.string(), text: z.string() })),
    })
    .nullable()
    .default(null),
});

const room = z.object({
  id: z.string().uuid(),
  folder: z.string(),
  createdAtMs: z.number(),
  status: z.enum(["running", "paused", "atTheGate", "discarded", "stopped"]),
  /** Set while the room is paused, and only then. */
  pauseReason: z.enum(["operator", "budget"]).nullable().default(null),
  /** The room budget in dollars, or null for No budget. A room saved without one has the default. */
  budgetUsd: z.number().nullable().default(10),
  /** Set while a room the operator sent to the gate from its budget pause is on its way there. */
  goingToGate: z.enum(["afterRunningTurns", "closingTurn"]).nullable().default(null),
  /** Stop was asked for and the room waits for its process trees to go. */
  stopping: z.boolean().default(false),
  /** The process trees still alive when the room was Stopped. */
  strays: z.array(z.object({ seatId: z.string(), pid: z.number() })).default([]),
  statusSinceMs: z.number(),
  phase,
  round: z.number(),
  setup: z.object({ problem: z.string(), roundCap: z.number() }),
  seats: z.array(seat),
  synthesizer: seat,
  gate: gate.nullable(),
  turns: z.array(z.object({ seatId: z.string(), state: z.enum(["queued", "running", "answered", "failed", "unreadable"]), verdict: verdict.nullable() })),
  transcript: z.array(entry),
});

export type Room = z.infer<typeof room>;
export type RoomEntry = z.infer<typeof entry>;
export type Phase = z.infer<typeof phase>;
export type Verdict = z.infer<typeof verdict>;
export type TurnState = Room["turns"][number]["state"];

/** `value` read as a room, or an error that says what in it was wrong. */
export function parseRoom(value: unknown): Room {
  const parsed = room.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`A Group chat room couldn't be read: ${issue.path.join(".") || "the room"}: ${issue.message}`);
}
