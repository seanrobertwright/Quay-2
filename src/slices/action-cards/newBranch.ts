// The new branch an action card's work goes on (#1109), made from the default branch on `origin`.
// The prompt, the send and the card all name it from here.

/** The remote an action card fetches the default branch from and makes the new branch from. The backend's `card_branch` fetches from the same remote. */
export const ORIGIN = "origin";

/** A new branch and the default branch it is made from. */
export interface NewBranch {
  branch: string;
  /** The default branch, such as `master`, without the remote. */
  base: string;
}

/** `base` as git names it on `ORIGIN`: `origin/master`. */
export function onOrigin(base: string): string {
  return `${ORIGIN}/${base}`;
}
