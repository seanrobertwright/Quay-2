// The room commands of Submit as Machina work orders: the Synthesizer's drafting turn, the
// operator's edits of the drafts, and the submission that hands the room off.
import { invoke } from "@tauri-apps/api/core";
import { parseRoom, type Room } from "./roomTypes.ts";
import type { DraftEdit, FactoryInfo } from "./workOrdersView.ts";

/**
 * What the workspace lends a Group chat tab for Submit as Machina work orders: what Machina says of
 * a folder's factory config, and the ways to open Factory config and the work orders a room went to.
 */
export interface MachinaHandoff {
  /** What Machina says of the factory config of the repository `folder` is in. */
  readiness: (folder: string) => Promise<FactoryInfo>;
  /** Opens Factory config, where the repository's `.machina/factory.json` is set up and approved. */
  onOpenFactoryConfig: () => void;
  /** Opens the work orders `ids` in the Workflows panel. */
  onOpenWorkOrders: (ids: string[]) => void;
}

/** Submit as Machina work orders, and Draft again: the Synthesizer's read-only drafting turn. The room stays at its gate. */
export async function draftWorkOrders(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_draft_work_orders", { roomId }));
}

/** Keeps the operator's edit of the drafts, one per task, with the room. */
export async function editWorkOrders(roomId: string, drafts: DraftEdit[]): Promise<Room> {
  return parseRoom(await invoke("group_chat_edit_work_orders", { roomId, drafts }));
}

/** Submits every draft not yet submitted, and hands the room off to the work orders. */
export async function handOffToWorkOrders(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_hand_off_to_work_orders", { roomId }));
}
