import { isSamePath } from "../../utils/paths.ts";
import { sameRepo } from "./repos.ts";
import type { GithubPullRequest, PullRequestReadiness } from "./types.ts";

/** The most head commits one checks probe asks about; `probe_github_changes` refuses more. */
export const CHECKS_PROBE_LIMIT = 5;

/** One read of a repository's pull request list, as `list_github_prs` pages it. */
export interface PullRequestListRead {
  /** The folder `gh` ran in. */
  repoPath: string;
  /** When the read of its first page started (epoch ms). */
  readAt: number;
  /** Whether `items` holds every open pull request, rather than stopping at a page. */
  complete: boolean;
  items: readonly GithubPullRequest[];
}

/** What a lane last read about its pull request. */
export interface LaneRead {
  /** Where the pull request is: the project's folder, and `owner/name` or null for that folder's own repository. */
  location: { repoPath: string; repo: string | null; number: number };
  /** When the read started (epoch ms). */
  readAt: number;
  read: PullRequestReadiness;
}

/** One pull request's head commit, and whether the checks probe should ask about it. */
interface Head {
  sha: string;
  /** GitHub's ISO 8601 UTC timestamp, which sorts as text. */
  updatedAt: string;
  /** When the read it came from started (epoch ms). */
  readAt: number;
  pending: boolean;
  /** Whether a check failed and the read does not say if others still run. */
  othersMayRun: boolean;
}

/** GitHub's check rollup states that mean a check has not finished. */
const PENDING_ROLLUPS = ["PENDING", "EXPECTED"];

/** The rollup states GitHub gives at the first check that fails, though others may still run. */
const FAILED_ROLLUPS = ["FAILURE", "ERROR"];

/**
 * The head commits the checks probe asks about: those of `project`'s open pull requests with a
 * pending check, the most recently updated first, at most `CHECKS_PROBE_LIMIT`, each once. They
 * come from reads the views already made: pull request lists, and what each lane read. One pull
 * request may be in several, and the read that started last speaks for it. Reads older than a
 * complete list are left out, since a pull request it lacks is not open. One older read still
 * counts: where a newer list only says that a check failed, the lane that read the same commit
 * says whether others still run, since a lane counts every check.
 */
export function pendingHeads(
  project: { path: string; repo: string | null },
  lists: readonly (PullRequestListRead | null)[],
  lanes: readonly LaneRead[],
): string[] {
  const heads = new Map<number, Head>();
  let completeAt = -Infinity;
  const own = lists.filter((list): list is PullRequestListRead => list !== null && isSamePath(list.repoPath, project.path));
  for (const list of own.sort((a, b) => b.readAt - a.readAt)) {
    for (const pr of list.items) {
      if (heads.has(pr.number)) continue;
      const open = pr.state === "OPEN";
      const rollup = pr.statusCheckRollup?.state ?? "";
      heads.set(pr.number, {
        sha: pr.headRefOid,
        updatedAt: pr.updatedAt,
        readAt: list.readAt,
        pending: open && PENDING_ROLLUPS.includes(rollup),
        othersMayRun: open && FAILED_ROLLUPS.includes(rollup),
      });
    }
    if (list.complete) {
      completeAt = list.readAt;
      break;
    }
  }
  for (const { location, read, readAt } of lanes) {
    const inProject = location.repo === null || (project.repo !== null && sameRepo(location.repo, project.repo));
    if (!inProject || !isSamePath(location.repoPath, project.path)) continue;
    const held = heads.get(location.number);
    const isNewest = readAt >= (held?.readAt ?? completeAt);
    if (!isNewest && !(held?.othersMayRun && held.sha === read.headRefOid)) continue;
    const pending = read.state === "OPEN" && read.checks.pending > 0;
    heads.set(location.number, { sha: read.headRefOid, updatedAt: read.updatedAt, readAt, pending, othersMayRun: false });
  }
  const newestFirst = [...heads.values()]
    .filter((head) => head.pending && head.sha !== "")
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return [...new Set(newestFirst.map((head) => head.sha))].slice(0, CHECKS_PROBE_LIMIT);
}
