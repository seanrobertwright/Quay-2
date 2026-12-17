// The Local-only checkbox in a project's settings: it creates or deletes the marker file
// `.claude/system-one-local-only` at the project root at once, with no Save. A mark found in a
// folder above the project shows checked and locked, with the note "Marked by a parent folder",
// since only that folder's marker can clear it.
import { useId, useState } from "react";

import type { ProjectMark } from "./types.ts";
import { useProjectMark } from "./useProjectMark.ts";

/** The note under the checkbox for each mark the checkbox can't clear. */
function lockNote(mark: ProjectMark | null): string | null {
  if (mark?.kind === "parent") return "Marked by a parent folder";
  if (mark?.kind === "unreadable") return "Quay couldn't read this folder or one above it, so the project counts as Local-only";
  return null;
}

export function LocalOnlyCheckbox({ projectPath }: { projectPath: string }) {
  const { mark, setMarked } = useProjectMark(projectPath);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const boxId = useId();
  const noteId = useId();
  const errorId = useId();
  const note = lockNote(mark);
  const checked = mark !== null && mark.kind !== "none";

  const toggle = async (marked: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await setMarked(marked);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          id={boxId}
          type="checkbox"
          checked={checked}
          disabled={mark === null || note !== null || busy}
          aria-describedby={note !== null ? noteId : undefined}
          aria-errormessage={error !== null ? errorId : undefined}
          aria-invalid={error !== null ? true : undefined}
          onChange={(e) => void toggle(e.target.checked)}
          className="accent-(--quay-accent)"
        />
        <label htmlFor={boxId} className="text-xs font-semibold text-[#c9d1d9]">
          Local-only
        </label>
      </div>
      <p className="text-[11px] text-[#8b949e]">
        System One from this project uses the local Laya or nothing, whatever the app-wide choice says. Saved as{" "}
        <code className="text-[#c9d1d9]">.claude/system-one-local-only</code> in the project folder.
      </p>
      {note !== null && (
        <p id={noteId} className="text-[11px] text-[#d29922]">
          {note}
        </p>
      )}
      {error !== null && (
        <p id={errorId} role="alert" className="text-[11px] text-[#ff7b72]">
          {error}
        </p>
      )}
    </div>
  );
}
