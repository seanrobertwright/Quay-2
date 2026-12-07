/**
 * Whether a project's folder can be used now, as the backend worked it out when it listed the
 * projects: `ok` for a folder that exists, `missing` for a full path with no folder there now or
 * one Quay can't read, `invalid` for an empty or relative path.
 */
export type FolderState = "ok" | "missing" | "invalid";

export interface Project {
  path: string;
  name: string;
  terminal_ids: string[];
  last_viewed_terminal?: string | null;
  env_vars?: Record<string, string>;
  default_flags?: string | null;
  /** Whether it is a hidden project, out of the Projects panel until shown again. Absent from an older backend, which hides none. */
  hidden?: boolean;
  /** While it is hidden, its worktree folders when it was hidden; Quay lists none for a hidden project. Absent from an older backend. */
  hidden_worktrees?: string[];
  /** Sent with every project the backend returns. A project the frontend builds itself has none, and counts as usable. */
  folder_state?: FolderState;
}

/** A project the stage would not open, and the backend's words for why. */
export interface ProjectRefusal {
  path: string;
  name: string;
  message: string;
}
