// A Group chat room as the room manager reports it. Rust owns the room; the tab only draws it, so
// what arrives from Rust is parsed here, at the boundary, before anything reads it.
import { z } from "zod";
import { SEAT_CLI_IDS } from "./seatClis.ts";

const phase = z.enum(["opening", "proposals", "debate", "synthesis", "review", "deadlock"]);
const verdict = z.enum(["agree", "object"]);
const usage = z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().nullable() });
/**
 * What a seat's turns have spent: tokens always, and the dollars of its priced runs when its CLI
 * reports dollars, or null when it doesn't and the whole seat is unpriced. A run that used tokens
 * but came to $0 is unpriced too: it adds no dollars and its tokens are the seat's unpriced tokens.
 */
const seatSpend = usage.extend({ unpricedInputTokens: z.number().default(0), unpricedOutputTokens: z.number().default(0) });

/** A Windows sandbox mode Codex documents. */
const windowsSandboxMode = z.enum(["elevated", "unelevated", "mxc"]);

const pauseReason = z.enum(["operator", "budget", "treeChange", "tooFewAnswers", "synthesizerFailed", "interrupted", "folderNotFound", "saveFailed"]);

const deadlockOption = z.object({ number: z.number(), title: z.string(), text: z.string(), backers: z.array(z.string()) });

/** What a check of the working tree after a phase found: the phase, the seats whose turns ran in it, and the changed paths, or why it couldn't check. */
const treeChange = z.object({
  phase,
  round: z.number(),
  seatIds: z.array(z.string()),
  files: z.array(z.string()),
  /** How many more paths changed than `files` lists. */
  moreFiles: z.number().default(0),
  /** HEAD names another commit than at the snapshot: a commit, a checkout or a reset. */
  headMoved: z.boolean().default(false),
  error: z.string().nullable().default(null),
});

/** How a room reached its gate. */
const gateResult = z.enum(["consensus", "noConsensus"]);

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
    /** The seats a Debate reply addressed, as Quay read them from its headings; empty for any other reply. */
    to: z.array(z.string()).default([]),
  }),
  z.object({
    kind: z.literal("draft"),
    atMs: z.number(),
    round: z.number(),
    seatId: z.string(),
    plan: z.string(),
    disagreements: z.string(),
    /** What the Synthesizer reported under Debate outcome in a debate room's first draft; empty otherwise. */
    debateOutcome: z.string().default(""),
    usage,
  }),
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
  z.object({ kind: z.literal("budgetNotice"), atMs: z.number(), spentUsd: z.number(), budgetUsd: z.number() }),
  z.object({ kind: z.literal("budgetReached"), atMs: z.number(), spentUsd: z.number(), budgetUsd: z.number() }),
  z.object({ kind: z.literal("budgetSet"), atMs: z.number(), budgetUsd: z.number().nullable() }),
  z.object({ kind: z.literal("goingToGate"), atMs: z.number() }),
  z.object({ kind: z.literal("treeChange"), atMs: z.number(), change: treeChange }),
  // A run that failed or whose reply couldn't be read; `retryAtMs` is when Quay retries it, when it does
  z.object({
    kind: z.literal("failed"),
    atMs: z.number(),
    phase,
    round: z.number(),
    seatId: z.string(),
    reason: z.string(),
    retryAtMs: z.number().nullable().default(null),
  }),
  // Quay's one corrective re-prompt to a seat whose reply it couldn't read, word for word
  z.object({ kind: z.literal("reprompt"), atMs: z.number(), phase, round: z.number(), seatId: z.string(), text: z.string() }),
  z.object({ kind: z.literal("satOut"), atMs: z.number(), phase, round: z.number(), seatId: z.string(), reason: z.string() }),
  z.object({ kind: z.literal("benched"), atMs: z.number(), phase, round: z.number(), seatId: z.string() }),
  // Quay paused the room after this phase, for this reason
  z.object({ kind: z.literal("paused"), atMs: z.number(), phase, round: z.number(), reason: pauseReason }),
  // The operator granted one extra round at the gate the room reached with `fromGate`: Another round, or Send to Review with an edited plan
  z.object({ kind: z.literal("extraRound"), atMs: z.number(), round: z.number(), action: z.enum(["anotherRound", "sendToReview"]), fromGate: gateResult }),
]);

const seat = z.object({
  id: z.string(),
  name: z.string(),
  cli: z.enum(SEAT_CLI_IDS),
  sessionId: z.string().nullable(),
  /** What the seat's turns have spent; see `seatSpend`. */
  spend: seatSpend.default({ inputTokens: 0, outputTokens: 0, costUsd: null, unpricedInputTokens: 0, unpricedOutputTokens: 0 }),
  /** The seat sat out two phases in a row and gets no further turn. */
  benched: z.boolean().default(false),
  /** The participant's one-line point of view, which named it, or null for a generalist and the Synthesizer. */
  perspective: z.string().nullable().default(null),
  /** The seat's own flags, which every run of it gets. */
  flags: z.array(z.string()).default([]),
});

/** Where the plan the gate's actions apply to came from. */
const planSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asAgreed") }),
  z.object({ kind: z.literal("leadingDraft") }),
  z.object({ kind: z.literal("option"), number: z.number() }),
  z.object({ kind: z.literal("editedByOperator") }),
]);

const gate = z.object({
  plan: z.string(),
  facts: z.object({
    result: gateResult,
    roundsRun: z.number(),
    finalVerdicts: z.array(z.object({ seatId: z.string(), verdict: verdict.nullable() })),
    /** The benched participant seats. */
    benched: z.array(z.string()).default([]),
    /** How many turns Quay stopping cut off: their runs never reported their usage. */
    cutOffTurns: z.number().default(0),
    /** Where the plan came from; null at a No-consensus gate until the operator picks. */
    plan: planSource.nullable().default(null),
    /** The participants that sat out a phase, apart from the benched ones, each with the phases it sat out; null for a gate saved before Quay wrote it. */
    satOut: z
      .array(z.object({ seatId: z.string(), phases: z.array(z.object({ phase, round: z.number() })) }))
      .nullable()
      .default(null),
    /** The operator's interjections word for word, with the phase each joined, in the order sent; null for a gate saved before Quay wrote them. */
    interjections: z
      .array(z.object({ phase, round: z.number(), text: z.string() }))
      .nullable()
      .default(null),
    /** The room's token and dollar totals, by the spend meter's sums, and each seat's unpriced tokens; null for a gate saved before Quay wrote them. */
    spend: z
      .object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        costUsd: z.number(),
        unpriced: z.array(z.object({ seatId: z.string(), inputTokens: z.number(), outputTokens: z.number() })),
      })
      .nullable()
      .default(null),
    /** What the Debate produced, from round 1's draft and Quay's record of Debate turns; null when the room ran no Debate or for a gate saved before Quay wrote it. */
    debateOutcome: z
      .object({
        text: z.string(),
        anyReplied: z.boolean(),
        noReply: z.array(z.string()),
      })
      .nullable()
      .default(null),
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

/** Why a waiting room can't go on without the operator, as the room manager names it. */
const waitingReason = z.enum([
  "consensusGate",
  "noConsensusGate",
  "treeChange",
  "budgetReached",
  "tooFewAnswered",
  "synthesizerFailed",
  "interrupted",
  "saveFailed",
  "folderNotFound",
]);

/**
 * Where an approved plan went: Run in one terminal, the terminal it opened, whose session it resumed,
 * or the transcript a fresh one was pointed at; or Submit as Machina work orders, the ids Machina
 * gave them in task order.
 */
const handoff = z.object({
  atMs: z.number(),
  target: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("terminal"),
      terminalId: z.string(),
      seatId: z.string(),
      sessionId: z.string().nullable().default(null),
      resumed: z.boolean(),
      transcriptPath: z.string().nullable().default(null),
    }),
    z.object({ kind: z.literal("workOrders"), workOrderIds: z.array(z.string()) }),
  ]),
});

/** One work order draft in the review list, as the room manager keeps it. */
const workOrderDraft = z.object({
  title: z.string(),
  objective: z.string(),
  allowedOutputPaths: z.array(z.string()),
  /** The task numbers it needs done first, each an earlier task's. */
  dependsOn: z.array(z.number().int().positive()),
  author: z.enum(SEAT_CLI_IDS),
  budgetUsd: z.number(),
  maxCorrections: z.number().int().nonnegative(),
  /** The id Machina gave it, once it was submitted. */
  submittedId: z.string().nullable().default(null),
});

/** A room's work orders for Submit as Machina work orders, from the drafting turn to the handoff. */
const workOrders = z.object({
  state: z.enum(["drafting", "ready"]),
  /** The plan they were drafted from; drafts of another plan are stale. */
  plan: z.string(),
  tasks: z.array(z.string()),
  drafts: z.array(workOrderDraft),
  /** Why Quay fell back to blank drafts, when it did. */
  fellBack: z.string().nullable().default(null),
  /** When the drafting turn's run got its pool slot, while it is working; null while it waits for one and once it ended. */
  runningSinceMs: z.number().nullable().default(null),
});

const room = z.object({
  id: z.string().uuid(),
  folder: z.string(),
  /**
   * The project `folder` was part of in the Projects panel when the room started: `folder` itself,
   * or the project whose worktree it is. Null for a room started without one, as every room saved
   * before Quay recorded it was.
   */
  projectFolder: z.string().nullable().default(null),
  createdAtMs: z.number(),
  status: z.enum(["running", "paused", "atTheGate", "planSaved", "discarded", "stopped", "handedOff"]),
  /** Set while the room is paused, and only then. */
  pauseReason: pauseReason.nullable().default(null),
  /** The room budget in dollars, or null for No budget. The backend always sends it and owns its default. */
  budgetUsd: z.number().nullable(),
  /** Set while a room the operator sent to the gate from its budget pause is on its way there. */
  goingToGate: z.enum(["afterRunningTurns", "closingTurn"]).nullable().default(null),
  /** What the working-tree check found, while the room is paused for it. */
  treeChange: treeChange.nullable().default(null),
  /** Stop was asked for and the room waits for its process trees to go. */
  stopping: z.boolean().default(false),
  /** The process trees still alive when the room was Stopped. */
  strays: z.array(z.object({ seatId: z.string(), pid: z.number() })).default([]),
  /** The seats whose turns Quay stopping cut off in the current phase, until each runs again. */
  cutOffSeatIds: z.array(z.string()).default([]),
  /** Why the room's last save failed, while it is paused for that. */
  saveError: z.string().nullable().default(null),
  statusSinceMs: z.number(),
  /** Set while the room waits on the operator, and only then: why, and since when. */
  waiting: z.object({ reason: waitingReason, sinceMs: z.number() }).nullable().default(null),
  phase,
  round: z.number(),
  setup: z.object({
    problem: z.string(),
    roundCap: z.number(),
    turnTimeoutMinutes: z.number().default(10),
    /** Whether the room runs a Debate between Proposals and Synthesis 1; off for a room saved before it had the setting. */
    debate: z.boolean().default(false),
  }),
  seats: z.array(seat),
  synthesizer: seat,
  gate: gate.nullable(),
  /** The plan the gate's actions apply to: the agreed plan, or the operator's pick at a No-consensus gate; null until there is one. */
  chosenPlan: z.string().nullable().default(null),
  /** Whether the room's spend has reached its budget: the room manager refuses Another round and Send to Review then. */
  budgetReached: z.boolean().default(false),
  /** The operator's unfinished edit of the gate plan, kept with the room. */
  planEdit: z.string().nullable().default(null),
  /** How many extra rounds the operator granted at the gate. */
  extraRounds: z.number().default(0),
  /** The round after whose Review the room goes to its gate, once the operator granted an extra round; null is the round cap. */
  roundLimit: z.number().nullable().default(null),
  turns: z.array(
    z.object({
      seatId: z.string(),
      state: z.enum(["queued", "running", "answered", "failed", "unreadable", "retrying", "satOut", "benched", "stopped"]),
      verdict: verdict.nullable(),
      /** When a retrying turn's retry may start. */
      retryAtMs: z.number().nullable().default(null),
    }),
  ),
  transcript: z.array(entry),
  /** The Windows sandbox mode the room's Codex seats run under, read from the operator's Codex configuration when it started; null for none. */
  codexWindowsSandbox: windowsSandboxMode.nullable().default(null),
  /** Where the approved plan went, once the room is Handed off. */
  handoff: handoff.nullable().default(null),
  /** The work order drafts for Submit as Machina work orders, once the Synthesizer was asked for them. */
  workOrders: workOrders.nullable().default(null),
});

export type Room = z.infer<typeof room>;
export type SeatSpend = z.infer<typeof seatSpend>;

/** A seat's unpriced tokens in and out: all its tokens when its CLI reports no dollars, otherwise those of its runs that used tokens but came to $0. */
export function unpricedTokens(spend: SeatSpend): { inputTokens: number; outputTokens: number } {
  return spend.costUsd === null
    ? { inputTokens: spend.inputTokens, outputTokens: spend.outputTokens }
    : { inputTokens: spend.unpricedInputTokens, outputTokens: spend.unpricedOutputTokens };
}

/** How many of a seat's tokens are unpriced, in and out together: see `unpricedTokens`. */
export function unpricedCount(spend: SeatSpend): number {
  const { inputTokens, outputTokens } = unpricedTokens(spend);
  return inputTokens + outputTokens;
}

/** Whether a seat has unpriced tokens to name: always when its CLI reports no dollars, otherwise once a run came to $0 for tokens. */
export function hasUnpriced(spend: SeatSpend): boolean {
  return spend.costUsd === null || unpricedCount(spend) > 0;
}
export type RoomEntry = z.infer<typeof entry>;
export type Phase = z.infer<typeof phase>;
export type Verdict = z.infer<typeof verdict>;
export type RoomWaitingReason = z.infer<typeof waitingReason>;
/** Every reason a room can wait on the operator, in the order the schema lists them. */
export const WAITING_REASONS: readonly RoomWaitingReason[] = waitingReason.options;
export type TurnState = Room["turns"][number]["state"];
export type TreeChange = z.infer<typeof treeChange>;
export type PauseReason = z.infer<typeof pauseReason>;
export type WindowsSandboxMode = z.infer<typeof windowsSandboxMode>;
export type PlanSource = z.infer<typeof planSource>;
export type Handoff = z.infer<typeof handoff>;
export type WorkOrders = z.infer<typeof workOrders>;
export type WorkOrderDraft = z.infer<typeof workOrderDraft>;

/** A room in Quay's storage folder that couldn't be read, as the room manager reports it. */
export interface UnreadableRoom {
  id: string;
  /** The room's own folder in Quay's storage folder, which Open folder opens. */
  folder: string;
  /** The folder the room belonged to, when its state file still says; null when it can't. */
  projectFolder: string | null;
  /** Why it couldn't be read. */
  reason: string;
}

/** `value` read as a room, or an error that says what in it was wrong. */
export function parseRoom(value: unknown): Room {
  const parsed = room.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`A Group chat room couldn't be read: ${issue.path.join(".") || "the room"}: ${issue.message}`);
}

/** `value` read as the Windows sandbox mode Codex seats would run under, null for none, or an error. */
export function parseWindowsSandboxMode(value: unknown): WindowsSandboxMode | null {
  const parsed = windowsSandboxMode.nullable().safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(`The Codex Windows sandbox mode couldn't be read: ${parsed.error.issues[0].message}`);
}
