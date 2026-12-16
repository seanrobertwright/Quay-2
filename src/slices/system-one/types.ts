// The System One connection's snapshot, as the Rust slice `system_one` sends it with
// `system_one_snapshot` and the `system-one-changed` event.

/** The local Laya's state, as far as Quay knows. */
export type SystemOneLocal =
  | { kind: "off" }
  | { kind: "checking-port" }
  | { kind: "port-taken" }
  | { kind: "adopted" }
  /** Quay started laya-serve and waits for it to pass the identity check; there is no deadline. */
  | { kind: "starting"; elapsedSecs: number; stillStarting: boolean }
  /** Ready, started by Quay. */
  | { kind: "supervised" }
  | { kind: "stopping" }
  | { kind: "stopped" }
  | { kind: "not-found" };

export interface SystemOneSnapshot {
  /** "Run laya-serve when Quay starts". */
  runLocalLaya: boolean;
  /** The loopback port the local Laya answers on. */
  port: number;
  /** The Command field as saved; empty means `laya-serve` from PATH. */
  command: string;
  /** The Models field as saved; empty means laya-serve's default set. */
  models: string;
  local: SystemOneLocal;
}

/** The event the backend sends each time the snapshot changes. */
export const SYSTEM_ONE_CHANGED_EVENT = "system-one-changed";
