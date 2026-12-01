// What a Group chat tab's Export menu offers, worked out from the room alone: Export transcript
// always, live room or record, and Export plan once the Synthesizer has written a draft.
import type { Room } from "./roomTypes.ts";

export interface ExportView {
  canExportPlan: boolean;
  /** Why Export plan is off, shown beside it, or null when it is on. */
  planNote: string | null;
}

/** The Export menu of `room`. */
export function exportView(room: Room): ExportView {
  const canExportPlan = room.gate !== null || room.transcript.some((entry) => entry.kind === "draft");
  return { canExportPlan, planNote: canExportPlan ? null : "There is a plan to export once the Synthesizer has written a draft." };
}
