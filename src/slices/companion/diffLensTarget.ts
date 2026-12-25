import type { LinkRef } from "../terminal/types.ts";

/** What the diff lens shows: a terminal's pull request, opened on one of its files. */
export interface DiffLensTarget {
  /** The terminal whose pull request it is, which takes focus back when the lens closes. */
  terminalId: string;
  /** The terminal's repository, where `gh` runs. */
  repoPath: string;
  /** `owner/name`, or null for the repository at `repoPath`. */
  repo: string | null;
  number: number;
  /** The file the lens opens on, or null for the first. */
  file: string | null;
}

/** The diff lens for `pullRequest`, opened on `file`; null when there is none. */
export function diffLensFor(
  terminalId: string,
  repoPath: string,
  pullRequest: LinkRef | null | undefined,
  file: string | null = null,
): DiffLensTarget | null {
  return pullRequest ? { terminalId, repoPath, repo: pullRequest.repo ?? null, number: pullRequest.number, file } : null;
}
