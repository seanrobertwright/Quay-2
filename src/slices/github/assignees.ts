// Who a ticket is for, by its assignees.

import type { GithubIssue } from "./types.ts";

/**
 * Whether `issue` is the operator's to take: assigned to no one, or with `viewer` (the signed-in
 * login, matched without case as GitHub matches logins) among its assignees. While the viewer is
 * not known (null), only an unassigned ticket is.
 */
export function forViewerOrNoOne(issue: Pick<GithubIssue, "assignees">, viewer: string | null): boolean {
  if (issue.assignees.length === 0) return true;
  return viewer !== null && issue.assignees.some((a) => a.login.toLowerCase() === viewer.toLowerCase());
}
