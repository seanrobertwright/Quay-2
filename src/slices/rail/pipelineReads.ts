import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GithubIssue, PullRequestReadiness } from "../github/types.ts";
import type { GithubPage } from "../github/paging.ts";
import type { PullRequestLocation } from "../companion/usePullRequestReadiness.ts";
import { formatUtcTimestamp, startOfLocalDay } from "../../lib/dates.ts";
import { normalizePath } from "../../utils/paths.ts";
import { useDocumentVisible } from "../../lib/useDocumentVisible.ts";

/** Tickets asked for per page. */
export const TICKETS_PAGE_SIZE = 100;
/** Most open tickets read per repository; the +N link says "or more" past it. */
export const OPEN_TICKETS_READ_CAP = 300;
/** Most tickets closed today read per repository. */
export const CLOSED_TICKETS_READ_CAP = 200;

/** What the pipeline read about one repository's tickets. */
export interface RepoTickets {
  open: GithubIssue[];
  /** Whether `open` holds every open ticket, or stopped at the cap. */
  openComplete: boolean;
  /** Tickets closed and updated since local midnight. */
  closed: GithubIssue[];
  /** The signed-in login, or null when `gh` is not signed in. */
  viewer: string | null;
  /** When this read started, in epoch ms: how old what it read is. */
  readAt: number;
}

/** Reads `state` tickets a page at a time until GitHub has no more or `cap` are read. */
async function readPaged(repoPath: string, state: "open" | "closed", cap: number, since?: string): Promise<{ items: GithubIssue[]; complete: boolean }> {
  const items: GithubIssue[] = [];
  const seen = new Set<number>();
  let after: string | null = null;
  for (;;) {
    const args: Record<string, unknown> = { repoPath, state, pageSize: Math.min(TICKETS_PAGE_SIZE, cap - items.length) };
    if (after) args.after = after;
    if (since) args.since = since;
    const page: GithubPage<GithubIssue> = await invoke<GithubPage<GithubIssue>>("list_github_issues", args);
    // A ticket created between reads shifts the rest down a page; it is kept once.
    for (const item of page.items) if (!seen.has(item.number)) (seen.add(item.number), items.push(item));
    const more = page.hasNextPage && page.endCursor !== null;
    if (!more) return { items, complete: true };
    if (items.length >= cap) return { items: items.slice(0, cap), complete: false };
    after = page.endCursor;
  }
}

/**
 * One repository's tickets for the pipeline: its open tickets, paged up to `OPEN_TICKETS_READ_CAP`;
 * those closed since this machine's local midnight, paged up to `CLOSED_TICKETS_READ_CAP`; and the
 * signed-in login, stamped with `now` as when it was read. Rejects when a list cannot be read.
 */
export async function readRepoTickets(repoPath: string, now: number): Promise<RepoTickets> {
  const since = formatUtcTimestamp(startOfLocalDay(now));
  const [open, closed, viewer] = await Promise.all([
    readPaged(repoPath, "open", OPEN_TICKETS_READ_CAP),
    readPaged(repoPath, "closed", CLOSED_TICKETS_READ_CAP, since),
    invoke<string | null>("get_github_viewer", { repoPath }).catch(() => null),
  ]);
  return { open: open.items, openComplete: open.complete, closed: closed.items, viewer, readAt: now };
}

/** A pull request's key in the reads. */
export const pullRequestKey = (location: PullRequestLocation) => `${location.repoPath}|${location.repo ?? ""}#${location.number}`;

/** The locations by their key, one for each pull request. */
const byPullRequest = (locations: readonly PullRequestLocation[]) => new Map(locations.map((l) => [pullRequestKey(l), l]));

/** A lane's pull request as one read found it, with when that read started in epoch ms. */
export interface PullRequestRead {
  location: PullRequestLocation;
  read: PullRequestReadiness;
  readAt: number;
}

/** What `rereadRepo` read for one repository: its tickets, null when that read failed, and each of its lanes' pull requests whose read landed. */
export interface RepoReread {
  tickets: RepoTickets | null;
  pullRequests: readonly PullRequestRead[];
}

/** `prev` with only the entries whose key `given` holds; `prev` itself when it already holds no other. */
function keepGiven<T>(prev: Readonly<Record<string, T>>, given: (key: string) => boolean): Readonly<Record<string, T>> {
  const kept = Object.entries(prev).filter(([key]) => given(key));
  return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
}

/**
 * Forgets each key in `reads` that `given` does not hold, and bumps its run counter so a read in
 * flight for it is dropped when it lands.
 */
function forgetNotGiven(reads: Map<string, unknown> | Set<string>, runs: Map<string, number>, given: (key: string) => boolean): void {
  for (const key of reads.keys()) {
    if (given(key)) continue;
    reads.delete(key);
    runs.set(key, (runs.get(key) ?? 0) + 1);
  }
}

/** What the pipeline follows to know when to read GitHub again. */
export interface PipelineFollowing {
  /** Whether the Projects panel is open. */
  open: boolean;
  /** The selected project's folder, which follows the shared poll; absent or empty when none is. */
  selected?: string;
  /** The shared poll's `githubChangeSeq`: each bump reads the selected project again. */
  changeSeq?: number;
  /** Bumped as polling recovers from trouble: reads the selected project again if its last read has not succeeded. */
  recoverySeq?: number;
}

/** How a project's last read went, with each lane's read since; one never read has none. */
type ReadState = "running" | "landed" | "failed";

/**
 * Keeps the pipeline's reads: each repository's tickets, and each lane's pull request through
 * `get_github_pr_readiness` with when its last read that landed started. No timer reads any of it
 * (#1240):
 *
 * - The selected project is read when it is selected, on each `changeSeq` bump, and on a
 *   `recoverySeq` bump if its last read has not succeeded.
 * - Every repository is read when `open` turns true as the Projects panel opens.
 * - `reloadOthers` reads every repository but the selected one, at once or, while Quay is minimized,
 *   when its window is next shown.
 * - `rereadRepo` reads one repository and its lanes and resolves to what it read, once every read
 *   has landed or failed.
 * - A repository or lane that has never been read, as at launch, gets its first read once it is the
 *   selected project's, or once the panel is open in a window that is not minimized.
 *
 * A read that a newer one replaced, or that arrives after unmount, is dropped; a failed read keeps
 * what was read before. A repository or pull request no longer given keeps no read, and is read
 * afresh if given again.
 */
export function usePipelineReads(
  repoPaths: readonly string[],
  pullRequests: readonly PullRequestLocation[],
  { open, selected, changeSeq, recoverySeq }: PipelineFollowing,
): {
  tickets: Readonly<Record<string, RepoTickets>>;
  readiness: Readonly<Record<string, PullRequestReadiness>>;
  /** When the read each entry of `readiness` came from started, in epoch ms, by the same key. */
  readinessReadAt: Readonly<Record<string, number>>;
  reloadOthers: () => void;
  rereadRepo: (repoPath: string) => Promise<RepoReread>;
  isRefreshing: (repoPath: string) => boolean;
  /**
   * When the last read of the repository whose tickets landed finished, its lanes' reads included,
   * in epoch ms; null before one. A lane's failed read does not hold it back.
   */
  checkedAt: (repoPath: string) => number | null;
} {
  const [tickets, setTickets] = useState<Readonly<Record<string, RepoTickets>>>({});
  const [readiness, setReadiness] = useState<Readonly<Record<string, PullRequestReadiness>>>({});
  const [readinessReadAt, setReadinessReadAt] = useState<Readonly<Record<string, number>>>({});
  const [inFlight, setInFlight] = useState<Readonly<Record<string, number>>>({});
  const [checked, setChecked] = useState<Readonly<Record<string, number>>>({});
  const mountedRef = useRef(true);
  const visible = useDocumentVisible();
  // How each repository's last read went, by normalized path, and the key of each pull request read.
  const repoReadsRef = useRef(new Map<string, ReadState>());
  const prReadsRef = useRef(new Set<string>());
  const ticketRunRef = useRef(new Map<string, number>());
  const prRunRef = useRef(new Map<string, number>());
  const repoKey = [...new Set(repoPaths)].sort().join("\n");
  const prKey = [...new Set(pullRequests.map(pullRequestKey))].sort().join("\n");
  const selectedNorm = normalizePath(selected);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The repositories, the lanes' pull requests and the selected project as last given. Set before
  // the effects below, which read from it.
  const givenRef = useRef({ repoPaths, pullRequests, selectedNorm });
  useEffect(() => {
    givenRef.current = { repoPaths, pullRequests, selectedNorm };
  }, [repoPaths, pullRequests, selectedNorm]);

  const bumpInFlight = useCallback((normPath: string, delta: 1 | -1) => {
    if (!mountedRef.current) return;
    setInFlight((prev) => {
      const next = Math.max(0, (prev[normPath] ?? 0) + delta);
      if (next === (prev[normPath] ?? 0)) return prev;
      return { ...prev, [normPath]: next };
    });
  }, []);

  /** Reads the tickets of `repoPath` and keeps them unless a newer read started; resolves to them, or to null when the read failed. */
  const readTickets = useCallback(
    (repoPath: string): Promise<RepoTickets | null> => {
      const norm = normalizePath(repoPath);
      const run = (ticketRunRef.current.get(norm) ?? 0) + 1;
      ticketRunRef.current.set(norm, run);
      bumpInFlight(norm, 1);
      return readRepoTickets(repoPath, Date.now())
        .then((read) => {
          if (mountedRef.current && ticketRunRef.current.get(norm) === run) {
            setTickets((prev) => ({ ...prev, [repoPath]: read }));
          }
          return read;
        })
        .catch((err) => {
          console.warn(`Could not read the tickets of ${repoPath}:`, err);
          return null;
        })
        .finally(() => bumpInFlight(norm, -1));
    },
    [bumpInFlight],
  );

  /** Reads the pull request at `location` and keeps it unless a newer read started; resolves to it, or to null when the read failed. */
  const readPullRequest = useCallback(
    (location: PullRequestLocation): Promise<PullRequestRead | null> => {
      const key = pullRequestKey(location);
      prReadsRef.current.add(key);
      const norm = normalizePath(location.repoPath);
      const run = (prRunRef.current.get(key) ?? 0) + 1;
      prRunRef.current.set(key, run);
      bumpInFlight(norm, 1);
      const startedAt = Date.now();
      return invoke<PullRequestReadiness>("get_github_pr_readiness", { repoPath: location.repoPath, repo: location.repo, number: location.number })
        .then((pr) => {
          if (mountedRef.current && prRunRef.current.get(key) === run) {
            setReadiness((prev) => ({ ...prev, [key]: pr }));
            setReadinessReadAt((prev) => ({ ...prev, [key]: startedAt }));
          }
          return { location, read: pr, readAt: startedAt };
        })
        .catch((err) => {
          console.warn(`Could not read pull request #${location.number}:`, err);
          return null;
        })
        .finally(() => bumpInFlight(norm, -1));
    },
    [bumpInFlight],
  );

  /** Reads the repository at `repoPath` and its lanes' pull requests; resolves once every read has landed or failed. */
  const rereadRepo = useCallback(
    async (repoPath: string): Promise<RepoReread> => {
      const norm = normalizePath(repoPath);
      // Kept under the repository's path as given, so the read replaces the one the panel draws from.
      const given = givenRef.current.repoPaths.find((path) => normalizePath(path) === norm) ?? repoPath;
      const lanes = [...byPullRequest(givenRef.current.pullRequests.filter((l) => normalizePath(l.repoPath) === norm)).values()];
      repoReadsRef.current.set(norm, "running");
      const ticketRead = readTickets(given);
      const run = ticketRunRef.current.get(norm);
      const [tickets, ...reads] = await Promise.all([ticketRead, ...lanes.map(readPullRequest)]);
      // A newer read of the repository, or its leaving the panel, took this one's place.
      if (mountedRef.current && ticketRunRef.current.get(norm) === run) {
        repoReadsRef.current.set(norm, tickets !== null && !reads.includes(null) ? "landed" : "failed");
        if (tickets !== null) {
          const now = Date.now();
          setChecked((prev) => ({ ...prev, [norm]: now }));
        }
      }
      return { tickets, pullRequests: reads.filter((read): read is PullRequestRead => read !== null) };
    },
    [readTickets, readPullRequest],
  );

  /**
   * Reads each given repository `due` is true for, with its lanes, and then each given pull request
   * still unread that `laneDue` is true for. A lane of a folder that is no given repository, as a
   * terminal outside every project has, is read when either is.
   */
  const readDue = useCallback(
    (due: (norm: string) => boolean, laneDue: (norm: string) => boolean = () => false) => {
      const { repoPaths: paths, pullRequests: lanes } = givenRef.current;
      const repos = new Map(paths.map((path) => [normalizePath(path), path]));
      for (const [norm, path] of repos) if (due(norm)) void rereadRepo(path);
      for (const [key, lane] of byPullRequest(lanes)) {
        const norm = normalizePath(lane.repoPath);
        const unread = !prReadsRef.current.has(key) && laneDue(norm);
        if (!unread && (repos.has(norm) || !due(norm))) continue;
        void readPullRequest(lane).then((read) => {
          if (read === null && repoReadsRef.current.get(norm) === "landed") repoReadsRef.current.set(norm, "failed");
        });
      }
    },
    [rereadRepo, readPullRequest],
  );

  // A repository no longer given, as a hidden project's, keeps no read: one in flight is dropped
  // when it lands, and the one kept goes, so it is read afresh if it is given again. Likewise a
  // pull request. `repoKey` and `prKey` stand for those read through `givenRef`.
  useEffect(() => {
    const repos = new Set(givenRef.current.repoPaths.map(normalizePath));
    const prs = new Set(givenRef.current.pullRequests.map(pullRequestKey));
    forgetNotGiven(repoReadsRef.current, ticketRunRef.current, (norm) => repos.has(norm));
    forgetNotGiven(prReadsRef.current, prRunRef.current, (key) => prs.has(key));
    setTickets((prev) => keepGiven(prev, (path) => repos.has(normalizePath(path))));
    setChecked((prev) => keepGiven(prev, (norm) => repos.has(norm)));
    setReadiness((prev) => keepGiven(prev, (key) => prs.has(key)));
    setReadinessReadAt((prev) => keepGiven(prev, (key) => prs.has(key)));
  }, [repoKey, prKey]);

  // Starts the reads that are due. Declared after the effect above, so what was just forgotten is
  // not counted as read.
  const seenRef = useRef<{ open: boolean; selectedNorm: string; changeSeq?: number; recoverySeq?: number } | null>(null);
  // Whether `reloadOthers` was called while Quay was minimized and waits for its window to show.
  const othersWaitRef = useRef(false);
  useEffect(() => {
    const repos = new Set(givenRef.current.repoPaths.map(normalizePath));
    const seen = seenRef.current;
    seenRef.current = { open, selectedNorm, changeSeq, recoverySeq };
    const opened = seen !== null && open && !seen.open;
    const readOfSelected = repoReadsRef.current.get(selectedNorm);
    const followed =
      seen !== null &&
      // A read already running, as the first one at launch, also serves the switch to its project.
      ((selectedNorm !== seen.selectedNorm && readOfSelected !== "running") ||
        changeSeq !== seen.changeSeq ||
        (recoverySeq !== seen.recoverySeq && readOfSelected !== "landed"));
    const othersDue = visible && othersWaitRef.current;
    if (othersDue) othersWaitRef.current = false;
    const mayStart = (norm: string) => norm === selectedNorm || (open && visible);
    const firstDue = (norm: string) => repos.has(norm) && !repoReadsRef.current.has(norm) && mayStart(norm);
    readDue((norm) => opened || (norm === selectedNorm ? followed : othersDue) || firstDue(norm), mayStart);
    // `repoKey` and `prKey` stand for the repositories and pull requests read through `givenRef`.
  }, [repoKey, prKey, open, visible, selectedNorm, changeSeq, recoverySeq, readDue]);

  const reloadOthers = useCallback(() => {
    if (visible) readDue((norm) => norm !== givenRef.current.selectedNorm);
    else othersWaitRef.current = true;
  }, [visible, readDue]);
  const isRefreshing = useCallback((repoPath: string) => (inFlight[normalizePath(repoPath)] ?? 0) > 0, [inFlight]);
  const checkedAt = useCallback((repoPath: string) => checked[normalizePath(repoPath)] ?? null, [checked]);
  return { tickets, readiness, readinessReadAt, reloadOthers, rereadRepo, isRefreshing, checkedAt };
}
