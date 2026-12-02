// The room commands of Approve and start work: Approve as edited, and Run in one terminal.
import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { RUN_KINDS, type ClaudeStatus, type PermissionMode, type TerminalInfo } from "../terminal/types.ts";
import { parseRoom, type Room } from "./roomTypes.ts";
import type { MachinaHandoff } from "./workOrdersApi.ts";

/** What the tab sends with Run in one terminal: whose session the terminal resumes, and its mode. */
export interface TerminalChoice {
  seatId: string;
  permissionMode: PermissionMode;
}

/**
 * What the workspace lends a Group chat tab for a handoff: the open terminals' names, the size a
 * new terminal is laid out at, and the ways to take in and bring forward the terminal a handoff
 * opened, and what Submit as Machina work orders needs.
 */
export interface HandoffWorkspace {
  terminalNames: ReadonlyMap<string, string>;
  terminalSize: () => { cols: number; rows: number };
  /** Takes in the terminal a handoff opened, and shows it on the stage for its folder. */
  onOpened: (terminal: TerminalInfo) => void;
  /** Brings the terminal `terminalId` in front. */
  onShow: (terminalId: string) => void;
  /** What Submit as Machina work orders needs from the workspace; without it the target stays off. */
  machina?: MachinaHandoff;
}

const PERMISSION_MODE = z.enum(["skip", "normal"]) satisfies z.ZodType<PermissionMode>;

/**
 * The terminal a handoff opened: every field `TerminalInfo` requires is checked; its optional fields
 * pass through as the backend sent them.
 */
const OpenedTerminal = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    project_path: z.string().min(1),
    run_kind: z.enum(RUN_KINDS),
    permission_mode: PERMISSION_MODE,
    live_mode: PERMISSION_MODE,
    claude_status: z.enum(["starting", "working", "waiting", "idle", "exited", "unknown"]) satisfies z.ZodType<ClaudeStatus>,
    auto_approved_count: z.number().int().nonnegative(),
  })
  .passthrough();

/** Approves the operator's edit of the plan as edited: it becomes the plan, and no seat reviews it. */
export async function approveEdit(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_approve_edit", { roomId }));
}

/**
 * Run in one terminal: the room manager opens one terminal in the room's folder that resumes the
 * chosen seat's session with the brief as its first message, and hands the room off. Answers the
 * room, now Handed off, and the terminal it opened.
 */
export async function handOffToTerminal(
  roomId: string,
  choice: TerminalChoice,
  size: { cols: number; rows: number },
): Promise<{ room: Room; terminal: TerminalInfo }> {
  const answer = await invoke<unknown>("group_chat_hand_off_to_terminal", { roomId, choice, cols: size.cols, rows: size.rows });
  const { room, terminal } = (answer ?? {}) as { room?: unknown; terminal?: unknown };
  const parsed = OpenedTerminal.safeParse(terminal);
  if (!parsed.success) {
    throw new Error("The handoff didn't say which terminal it opened.");
  }
  return { room: parseRoom(room), terminal: parsed.data as TerminalInfo };
}
