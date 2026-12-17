// The System One connection's snapshot, as the Rust slice `system_one` sends it with
// `system_one_snapshot` and the `system-one-changed` event.

/** The local Laya's state, as far as Quay knows. */
export type SystemOneLocal =
  | { kind: "off" }
  | { kind: "checking-port" }
  | { kind: "port-taken" }
  | { kind: "adopted" }
  /** An adopted laya-serve that answers 401: it wants a key Quay doesn't send, so it is unavailable. */
  | { kind: "adopted-needs-key" }
  /** Quay started laya-serve and waits for it to pass the identity check; there is no deadline. */
  | { kind: "starting"; elapsedSecs: number; stillStarting: boolean }
  /** Ready, started by Quay. */
  | { kind: "supervised" }
  | { kind: "stopping" }
  /** A server Quay started failed; restart `attempt` (of `RESTARTS_BEFORE_GIVING_UP`) follows a wait of `waitSecs`. */
  | { kind: "restarting"; attempt: number; waitSecs: number }
  /** The last restart failed too. Quay only adopts a laya-serve started by hand until Restart. */
  | { kind: "gave-up" }
  | { kind: "not-found" };

/** The System One choice: which backend answers. Local only never lets text or the key leave the machine. */
export type SystemOneChoice = "local-only" | "local-first" | "hosted-first";

/** What Quay knows of the Jev key. The key itself never reaches the webview. */
export type JevKeyState =
  /** Not read, because the choice is local only. */
  | { kind: "not-read" }
  /** Stored while the choice is local only, so not checked. */
  | { kind: "saved" }
  | { kind: "checking" }
  | { kind: "not-set" }
  /** Jev accepted it at `checkedAt` (epoch milliseconds). */
  | { kind: "valid"; checkedAt: number }
  /** Jev refused it (401). The key is kept. */
  | { kind: "rejected" }
  /** Quay couldn't reach Jev to check it; the next check tries again. */
  | { kind: "not-checked" };

/** What the last ask of Jev got: not asked yet, answered, or unavailable (unreachable, or busy with 429 or 529). */
export type JevReach = "unknown" | "answers" | "unreachable" | "busy";

export interface SystemOneSnapshot {
  /** "Run laya-serve when Quay starts". */
  runLocalLaya: boolean;
  /** The loopback port the local Laya answers on. */
  port: number;
  /** The Command field as saved; empty means `laya-serve` from PATH. */
  command: string;
  /** The Models field as saved; empty means laya-serve's default set. */
  models: string;
  choice: SystemOneChoice;
  local: SystemOneLocal;
  jevKey: JevKeyState;
  /** After a server Quay started failed, the last lines it wrote to stderr (at most the backend's `LAST_ERRORS_KEPT`), oldest first. Empty otherwise. */
  lastErrors: string[];
  /** The local Laya, adopted or supervised, last answered an ask 503 (busy). */
  layaBusy: boolean;
  jevReach: JevReach;
}

/** The event the backend sends each time the snapshot changes. */
export const SYSTEM_ONE_CHANGED_EVENT = "system-one-changed";

/**
 * A project's Local-only mark, from the marker file `.claude/system-one-local-only`: none, the
 * project's own marker, a marker in a folder above it, or a folder Quay couldn't read (which
 * counts as marked). Every kind but none makes it a Local-only project.
 */
export type ProjectMark = { kind: "none" } | { kind: "own" } | { kind: "parent" } | { kind: "unreadable" };

/** Whether `mark` makes the project a Local-only project: any mark read so far but none. */
export function isMarked(mark: ProjectMark | null): boolean {
  return mark !== null && mark.kind !== "none";
}

/** The event the backend sends, with the project path, each time a project's mark is set or cleared. */
export const SYSTEM_ONE_PROJECT_MARK_EVENT = "system-one-project-mark-changed";
