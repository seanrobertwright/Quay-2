// A Group chat room as the room manager reports it. Rust owns the room; the tab only draws it, so
// what arrives from Rust is parsed here, at the boundary, before anything reads it.
import { z } from "zod";
import { SEAT_CLI_IDS } from "./seatClis.ts";

const phase = z.enum(["opening", "proposals"]);
const usage = z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().nullable() });

const entry = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("problem"), atMs: z.number(), text: z.string() }),
  z.object({ kind: z.literal("prompt"), atMs: z.number(), phase, text: z.string() }),
  z.object({ kind: z.literal("reply"), atMs: z.number(), phase, seatId: z.string(), text: z.string(), truncated: z.boolean(), usage }),
  z.object({ kind: z.literal("failed"), atMs: z.number(), phase, seatId: z.string(), reason: z.string() }),
]);

const room = z.object({
  id: z.string().uuid(),
  folder: z.string(),
  createdAtMs: z.number(),
  status: z.enum(["running"]),
  statusSinceMs: z.number(),
  phase,
  setup: z.object({ problem: z.string() }),
  seats: z.array(z.object({ id: z.string(), name: z.string(), cli: z.enum(SEAT_CLI_IDS), sessionId: z.string().nullable() })),
  turns: z.array(z.object({ seatId: z.string(), state: z.enum(["queued", "running", "answered", "failed"]) })),
  transcript: z.array(entry),
});

export type Room = z.infer<typeof room>;
export type RoomEntry = z.infer<typeof entry>;
export type Phase = z.infer<typeof phase>;
export type TurnState = Room["turns"][number]["state"];

/** `value` read as a room, or an error that says what in it was wrong. */
export function parseRoom(value: unknown): Room {
  const parsed = room.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`A Group chat room couldn't be read: ${issue.path.join(".") || "the room"}: ${issue.message}`);
}
