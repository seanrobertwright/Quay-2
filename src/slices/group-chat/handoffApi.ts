// The room commands of Approve and start work: Approve as edited, and Run in one terminal.
import { invoke } from "@tauri-apps/api/core";
import type { PermissionMode, TerminalInfo } from "../terminal/types.ts";
import { parseRoom, type Room } from "./roomTypes.ts";

/** What the tab sends with Run in one terminal: whose session the terminal resumes, and its mode. */
export interface TerminalChoice {
  seatId: string;
  permissionMode: PermissionMode;
}

/**
 * What the workspace lends a Group chat tab for a handoff: the open terminals' names, the size a
 * new terminal is laid out at, and the ways to take in and bring forward the terminal a handoff
 * opened.
 */
export interface TerminalHandoff {
  terminalNames: ReadonlyMap<string, string>;
  terminalSize: () => { cols: number; rows: number };
  /** Takes in the terminal a handoff opened, and shows it on the stage for its folder. */
  onOpened: (terminal: TerminalInfo) => void;
  /** Brings the terminal `terminalId` in front. */
  onShow: (terminalId: string) => void;
}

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
  const t = terminal as Partial<TerminalInfo> | undefined;
  if (typeof t?.id !== "string" || typeof t.project_path !== "string") {
    throw new Error("The handoff didn't say which terminal it opened.");
  }
  return { room: parseRoom(room), terminal: t as TerminalInfo };
}
