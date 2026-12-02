// The reason the gate's action bar says once, when several of its actions are off for it.
import type { GateAction } from "./gateView.ts";

/**
 * The reason every off action in `actions` gives, when at least two are off and all give the same
 * one; null when fewer are off or their reasons differ, so each says its own beside it.
 */
export function sharedReason(actions: readonly GateAction[]): string | null {
  const reasons = actions.filter((action) => !action.enabled).map((action) => action.reason);
  if (reasons.length < 2) return null;
  const [first] = reasons;
  return first !== null && reasons.every((reason) => reason === first) ? first : null;
}
