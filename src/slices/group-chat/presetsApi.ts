// The preset store's commands, which the New Group chat dialog's presets column sends. Each answers
// with every preset of the operator's own, parsed at the boundary.
import { invoke } from "@tauri-apps/api/core";
import { parsePresets, type GroupChatPreset, type PresetDraft } from "./presets.ts";

/** The operator's own Group chat presets, in the order first saved. */
export async function listPresets(): Promise<GroupChatPreset[]> {
  return parsePresets(await invoke("group_chat_presets"));
}

/** Saves `draft` as a preset of the operator's own; one saved under the same name is replaced and keeps its id. The store checks every value. */
export async function savePreset(draft: PresetDraft): Promise<GroupChatPreset[]> {
  return parsePresets(await invoke("group_chat_save_preset", { draft }));
}

/** Removes the operator's preset `id`. The store refuses a built-in preset's id. */
export async function removePreset(id: string): Promise<GroupChatPreset[]> {
  return parsePresets(await invoke("group_chat_remove_preset", { id }));
}
