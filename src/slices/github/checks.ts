import type { PullRequestReadiness } from "./types.ts";

/** The checks of a pull request in words, from its counts: a lane's state line and a Review card's why line both use them. */
export function checksText({ failing, pending, passing }: PullRequestReadiness["checks"]): string {
  if (failing > 0) return "checks failing";
  if (pending > 0) return "checks running";
  if (passing > 0) return "checks passing";
  return "no checks";
}
