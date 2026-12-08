import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GithubIssue, PullRequestReadiness } from "../github/types.ts";
import type { GithubPage } from "../github/paging.ts";
import type { PullRequestLocation } from "../companion/usePullRequestReadiness.ts";
import { formatUtcTimestamp, startOfLocalDay } from "../../lib/dates.ts";
import { normalizePath } from "../../utils/paths.ts";

/** Tickets asked for per page. */
export const TICKETS_PAGE_SIZE = 100;
/** Most open tickets read per repository; the +N link says "or more" past it. */
export const OPEN_TICKETS_READ_CAP = 300;
/** Most tickets closed today read per repository. */
export const CLOSED_TICKETS_READ_CAP = 200;
/** How often the pipeline reads GitHub again while the app runs, in ms. */
export const PIPELINE_REFRESH_MS = 120_000;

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
 * Forgets each key in `fetched` that `given` does not hold, and bumps its run counter so a read in
 * flight for it is dropped when it lands.
 */
function forgetNotGiven(fetched: Map<string, number>, runs: Map<string, number>, given: (key: string) => boolean): void {
  for (const key of fetched.keys()) {
    if (given(key)) continue;
    fetched.delete(key);
    runs.set(key, (runs.get(key) ?? 0) + 1);
  }
}

/**
 * Keeps the pipeline's reads: each repository's tickets, and each lane's pull request through
 * `get_github_pr_readiness` with when its last read that landed started, read when the
 * repositories or pull requests change, every
 * `PIPELINE_REFRESH_MS`, when `open` turns true as the Projects panel opens, on `reload` (all
 * repositories), and on `reloadRepo` (one repository and its lanes). `rereadRepo` is `reloadRepo`
 * that resolves to what it read, once every read has landed or failed. A read that a newer one
 * replaced, or that arrives after unmount, is dropped; a failed read keeps what was read before.
 * A repository or pull request no longer given keeps no read, and is read afresh if given again.
 */
export function usePipelineReads(
  repoPaths: readonly string[],
  pullRequests: readonly PullRequestLocation[],
  open = true,
): {
  tickets: Readonly<Record<string, RepoTickets>>;
  readiness: Readonly<Record<string, PullRequestReadiness>>;
  /** When the read each entry of `readiness` came from started, in epoch ms, by the same key. */
  readinessReadAt: Readonly<Record<string, number>>;
  reload: () => void;
  reloadRepo: (repoPath: string) => void;
  rereadRepo: (repoPath: string) => Promise<RepoReread>;
  isRefreshing: (repoPath: string) => boolean;
} {
  const [tickets, setTickets] = useState<Readonly<Record<string, RepoTickets>>>({});
  const [readiness, setReadiness] = useState<Readonly<Record<string, PullRequestReadiness>>>({});
  const [readinessReadAt, setReadinessReadAt] = useState<Readonly<Record<string, number>>>({});
  const [globalGen, setGlobalGen] = useState(0);
  const [repoGens, setRepoGens] = useState<Readonly<Record<string, number>>>({});
  const [inFlight, setInFlight] = useState<Readonly<Record<string, number>>>({});
  const mountedRef = useRef(true);
  const fetchedTicketGenRef = useRef(new Map<string, number>());
  const fetchedPrGenRef = useRef(new Map<string, number>());
  const ticketRunRef = useRef(new Map<string, number>());
  const prRunRef = useRef(new Map<string, number>());
  const repoKey = [...new Set(repoPaths)].sort().join("\n");
  const prKey = [...new Set(pullRequests.map(pullRequestKey))].sort().join("\n");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const bumpInFlight = useCallback((normPath: string, delta: 1 | -1) => {
    if (!mountedRef.current) return;
    setInFlight((prev) => {
      const next = Math.max(0, (prev[normPath] ?? 0) + delta);
      if (next === (prev[normPath] ?? 0)) return prev;
      return { ...prev, [normPath]: next };
    });
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setGlobalGen((g) => g + 1), PIPELINE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  // A read when the Projects panel opens, beside the timed one; the first read covers a panel that
  // is open from the start.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) setGlobalGen((g) => g + 1);
    wasOpen.current = open;
  }, [open]);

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

  useEffect(() => {
    const paths = repoKey ? repoKey.split("\n") : [];
    const active = new Set(paths.map(normalizePath));
    // A repository no longer given, as a hidden project's, keeps no read: one in flight is dropped
    // when it lands, and the one kept goes, so it is read afresh if it is given again.
    forgetNotGiven(fetchedTicketGenRef.current, ticketRunRef.current, (key) => active.has(key));
    setTickets((prev) => keepGiven(prev, (path) => active.has(normalizePath(path))));
    for (const repoPath of paths) {
      const norm = normalizePath(repoPath);
      const gen = globalGen + (repoGens[norm] ?? 0);
      if (fetchedTicketGenRef.current.get(norm) === gen) continue;
      fetchedTicketGenRef.current.set(norm, gen);
      void readTickets(repoPath);
    }
  }, [repoKey, globalGen, repoGens, readTickets]);

  useEffect(() => {
    const keys = prKey ? prKey.split("\n") : [];
    const active = new Set(keys);
    // Likewise a pull request no longer given keeps no read.
    const given = (key: string) => active.has(key);
    forgetNotGiven(fetchedPrGenRef.current, prRunRef.current, given);
    setReadiness((prev) => keepGiven(prev, given));
    setReadinessReadAt((prev) => keepGiven(prev, given));
    const byKey = new Map(pullRequests.map((location) => [pullRequestKey(location), location]));
    for (const key of keys) {
      const location = byKey.get(key);
      if (!location) continue;
      const norm = normalizePath(location.repoPath);
      const gen = globalGen + (repoGens[norm] ?? 0);
      if (fetchedPrGenRef.current.get(key) === gen) continue;
      fetchedPrGenRef.current.set(key, gen);
      void readPullRequest(location);
    }
    // `pullRequests` is read through `prKey`, which changes whenever a location does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prKey, globalGen, repoGens, readPullRequest]);

  // The repositories and the lanes' pull requests as last given, for `rereadRepo`.
  const givenRef = useRef({ repoPaths, pullRequests });
  useEffect(() => {
    givenRef.current = { repoPaths, pullRequests };
  }, [repoPaths, pullRequests]);

  const reload = useCallback(() => setGlobalGen((g) => g + 1), []);
  const reloadRepo = useCallback((repoPath: string) => {
    const norm = normalizePath(repoPath);
    setRepoGens((prev) => ({ ...prev, [norm]: (prev[norm] ?? 0) + 1 }));
  }, []);
  const rereadRepo = useCallback(
    async (repoPath: string): Promise<RepoReread> => {
      const norm = normalizePath(repoPath);
      // Kept under the repository's path as given, so the read replaces the one the panel draws from.
      const given = givenRef.current.repoPaths.find((path) => normalizePath(path) === norm) ?? repoPath;
      const lanes = [...new Map(givenRef.current.pullRequests.filter((l) => normalizePath(l.repoPath) === norm).map((l) => [pullRequestKey(l), l])).values()];
      const [tickets, ...reads] = await Promise.all([readTickets(given), ...lanes.map(readPullRequest)]);
      return { tickets, pullRequests: reads.filter((read): read is PullRequestRead => read !== null) };
    },
    [readTickets, readPullRequest],
  );
  const isRefreshing = useCallback((repoPath: string) => (inFlight[normalizePath(repoPath)] ?? 0) > 0, [inFlight]);
  return { tickets, readiness, readinessReadAt, reload, reloadRepo, rereadRepo, isRefreshing };
}
