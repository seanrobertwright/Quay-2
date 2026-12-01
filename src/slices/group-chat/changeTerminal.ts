// View the change opens Topos, which works on a terminal's folder, so it goes through a terminal
// in the room's folder.
import { isSamePath } from "../../utils/paths.ts";

/**
 * The id of the terminal through which View the change shows `folder`'s working-tree changes: the
 * selected terminal when it is in `folder`, else the first terminal in it, or null when none is.
 */
export function changeTerminalOf(
  terminals: readonly { id: string; project_path: string }[],
  selectedId: string | null,
  folder: string,
): string | null {
  const inFolder = terminals.filter((t) => isSamePath(t.project_path, folder));
  return (inFolder.find((t) => t.id === selectedId) ?? inFolder[0])?.id ?? null;
}
