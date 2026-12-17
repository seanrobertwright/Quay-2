// A project's Local-only mark, read from the backend for one project path and read again each
// time Quay sets or clears a mark (the `system-one-project-mark-changed` event).
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { SYSTEM_ONE_PROJECT_MARK_EVENT, type ProjectMark } from "./types.ts";

/** The mark of the project at `projectPath` (null before the first read, or with no project), and a setter that creates or deletes its own marker. */
export function useProjectMark(projectPath: string | null): {
  mark: ProjectMark | null;
  setMarked: (marked: boolean) => Promise<void>;
} {
  const [mark, setMark] = useState<ProjectMark | null>(null);
  // Each read gets a number; only the latest one's answer is kept, so a slow read for a project
  // the operator has left never overwrites the mark of the one they're in.
  const latest = useRef(0);

  const read = useCallback(() => {
    const request = ++latest.current;
    if (!projectPath) {
      setMark(null);
      return;
    }
    invoke<ProjectMark>("system_one_project_mark", { project: projectPath })
      .then((found) => {
        if (request === latest.current) setMark(found);
      })
      .catch(() => {
        // A lookup that fails counts as marked, as the backend counts it.
        if (request === latest.current) setMark({ kind: "unreadable" });
      });
  }, [projectPath]);

  useEffect(() => {
    read();
    const stopListening = listen(SYSTEM_ONE_PROJECT_MARK_EVENT, () => read());
    return () => {
      latest.current += 1;
      void stopListening.then((stop) => stop());
    };
  }, [read]);

  const setMarked = useCallback(
    async (marked: boolean) => {
      if (!projectPath) return;
      const request = ++latest.current;
      const found = await invoke<ProjectMark>("system_one_set_project_mark", { project: projectPath, marked });
      if (request === latest.current) setMark(found);
    },
    [projectPath],
  );

  return { mark, setMarked };
}
