// The System One connection's snapshot, as the Rust slice `system_one` sends it with
// `system_one_snapshot` and the `system-one-changed` event.

/** The local Laya's state, as far as Quay knows. */
export type SystemOneLocal =
  | { kind: "off" }
  | { kind: "checking-port" }
  | { kind: "not-running" }
  | { kind: "port-taken" }
  | { kind: "adopted" };

export interface SystemOneSnapshot {
  /** "Run laya-serve when Quay starts". */
  runLocalLaya: boolean;
  /** The loopback port the local Laya answers on. */
  port: number;
  local: SystemOneLocal;
}

/** The event the backend sends each time the snapshot changes. */
export const SYSTEM_ONE_CHANGED_EVENT = "system-one-changed";
