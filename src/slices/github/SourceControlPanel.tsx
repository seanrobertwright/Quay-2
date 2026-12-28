import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useChordHint } from "../workspace/useChordHint.ts";
import { FileDiff, GitGraph, GitPullRequest, Search, ShieldCheck, Zap } from "lucide-react";
import { ThinkingOrb } from "../thinking-orbs/ThinkingOrb.tsx";
import type { LinkRef, LinkSlotName } from "../terminal/types.ts";
import { LauncherList, type PanelLauncher } from "../shell/ModulePanel.tsx";
import type { GithubIssue, GithubPullRequest, GithubRepoInfo } from "./types.ts";
import type { PullRequestListRead } from "./pendingHeads.ts";
import { canLoadMore, GITHUB_LIST_CAP, loadedCountLabel, reloadsOnChange } from "./paging.ts";
import { RefreshButton } from "./RefreshButton.tsx";
import { useLoadMoreSentinel, usePagedGithubList, type PagedGithubList } from "./usePagedGithubList.ts";
import { useReloadOn } from "../companion/useGithubRead.ts";
import { markerText, markerTooltip, POLL_DOT, type PollMarker } from "./pollModel.ts";

interface SourceControlPanelProps {
  /** Whether the panel shows; it reads GitHub only while it does. */
  isOpen: boolean;
  /** The selected repository, whose pull requests and issues the panel lists. */
  repoPath: string;
  /** The selected repository's name in the Projects panel, shown until GitHub names it. */
  repoName: string;
  /** The selected terminal's name, whose companion a pick opens in, or null when none is selected. */
  pickTarget: string | null;
  /**
   * Opens `ref` in the companion for the selected terminal, in `slot`'s view, without linking it to
   * the terminal.
   */
  onPick: (slot: LinkSlotName, ref: LinkRef) => void;
  onOpenTopos: () => void;
  /** Opens the repo-wide Diffs. */
  onOpenDiffs: () => void;
  onOpenPrePrAudit: () => void;
  /** Starts Archon's conflict resolution on a pull request that conflicts with its base. */
  onResolveConflicts?: (pr: GithubPullRequest) => void;
  /**
   * Called when the operator presses Refresh, Retry or the "Updated on GitHub" note, so the module
   * bar's open PR count refreshes too and a stopped poll restarts.
   */
  onRefresh?: () => void;
  /**
   * The shared poll's `githubChangeSeq`: each bump reloads the repository info and each list with
   * only page one loaded in place, and shows a note over a list with more pages loaded.
   */
  changeSeq?: number;
  /** The shared poll's marker for the selected repository, shown left of Refresh; null shows none. */
  pollMarker?: PollMarker | null;
  /** Called with the pull request list each time a page of it lands, so the shared poll can follow pending checks. Keep it stable. */
  onPullRequestsRead?: (read: PullRequestListRead) => void;
}

type ListKind = "prs" | "issues";

/**
 * How long, in ms, the selected repository must stay before the closed panel loads it, so a quick
 * run of switches starts `gh` only for the last repository. An open panel loads at once.
 */
export const REPO_SETTLE_MS = 300;

/** Each repository's GitHub `owner/name` once read this session, by repository path. */
const knownRepoNames = new Map<string, string>();

/**
 * Runs `load` at once while the panel is open, or once its inputs have stayed for
 * REPO_SETTLE_MS while it is closed. A closed panel does not rerun a load it already ran for the
 * same inputs, so closing the panel never reloads.
 */
function useEagerLoad(load: () => void, isOpen: boolean, repoPath: string) {
  const ranRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!repoPath) return;
    if (isOpen) {
      ranRef.current = load;
      load();
      return;
    }
    if (ranRef.current === load) return;
    const timer = setTimeout(() => {
      ranRef.current = load;
      load();
    }, REPO_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [isOpen, load, repoPath]);
}
type StateFilter = "open" | "all";

/** A row's state word when it is not simply open: Draft, Merged or Closed. */
function stateWord(state: string, isDraft = false): string | null {
  if (state === "MERGED") return "Merged";
  if (state === "CLOSED") return "Closed";
  return isDraft ? "Draft" : null;
}

/** Whether a pull request's number, title or head branch contains `query`, lower-cased. */
function prMatches(pr: GithubPullRequest, query: string): boolean {
  return String(pr.number).includes(query) || pr.title.toLowerCase().includes(query) || pr.headRefName.toLowerCase().includes(query);
}

/** Whether an issue's number, title or a label contains `query`, lower-cased. */
function issueMatches(issue: GithubIssue, query: string): boolean {
  return (
    String(issue.number).includes(query) ||
    issue.title.toLowerCase().includes(query) ||
    issue.labels.some((l) => l.name.toLowerCase().includes(query))
  );
}

/** What a loaded list with no rows says: the list, its state filter and the repository's name. */
function emptyListMessage(kind: ListKind, state: StateFilter, repoName: string): string {
  const what = kind === "prs" ? "pull requests" : "issues";
  return `No ${state === "open" ? "open " : ""}${what}${repoName ? ` in ${repoName}` : ""}`;
}

/**
 * The last row of a paged list, a status line. While another page may load it is the
 * infinite-scroll sentinel; a failed page offers Retry; otherwise it gives the count, which at the
 * cap tells the operator to filter.
 */
const LoadMoreRow = ({ pages, sentinelRef }: { pages: PagedGithubList<unknown>; sentinelRef: (node: HTMLElement | null) => void }) => {
  const { list, isLoadingMore, loadMoreError, loadMore } = pages;
  if (list.items.length === 0 && !list.hasNextPage) return null;
  const count = loadedCountLabel(list, GITHUB_LIST_CAP);
  const more = canLoadMore(list, GITHUB_LIST_CAP);
  return (
    <div
      role="status"
      ref={more && !loadMoreError ? sentinelRef : undefined}
      className="px-3 py-3 flex items-center justify-center gap-2 text-center text-[11px] text-[#8b949e]"
    >
      {more && loadMoreError ? (
        <>
          <span className="text-[#ff7b72]" title={loadMoreError}>
            Couldn&apos;t load more ({count})
          </span>
          <button
            type="button"
            onClick={() => void loadMore()}
            className="min-h-6 px-2 rounded bg-[#21262d] hover:bg-[#30363d] text-white font-medium"
          >
            Retry
          </button>
        </>
      ) : more ? (
        <span>
          {isLoadingMore ? "Loading more" : "Scroll for more"} ({count})
        </span>
      ) : (
        <span>{count}</span>
      )}
    </div>
  );
};

/**
 * How fresh the lists are: a dot and the shared poll's text, styled like the status bar's Archon
 * item. Plain text, not a live region, so its time is not read out on every check.
 */
const PollingMarker = ({ marker }: { marker: PollMarker }) => (
  <span data-poll-marker title={markerTooltip(marker)} className="ml-auto min-w-0 flex items-center gap-1.5 text-[11px] text-[#8b949e]">
    <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${POLL_DOT[marker.kind]}`} />
    <span className="truncate">{markerText(marker)}</span>
  </span>
);

/** An exclusive choice drawn as a radio group; arrow keys move the choice and focus together. */
const Choice = <T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) => {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, by: number) => {
    const next = (from + by + options.length) % options.length;
    onChange(options[next][0]);
    buttons.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center bg-[#0d1117] border border-[#30363d] rounded p-0.5">
      {options.map(([id, name], index) => (
        <button
          key={id}
          ref={(el) => {
            buttons.current[index] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              e.preventDefault();
              move(index, 1);
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              e.preventDefault();
              move(index, -1);
            }
          }}
          className={`flex-1 min-h-6 px-2 rounded text-[11px] font-medium ${
            value === id ? "bg-[#21262d] text-white" : "text-[#8b949e] hover:text-[#c9d1d9]"
          }`}
        >
          {name}
        </button>
      ))}
    </div>
  );
};

const LIST_OPTIONS = [
  ["prs", "Pull requests"],
  ["issues", "Issues"],
] as const;
const STATE_OPTIONS = [
  ["open", "Open"],
  ["all", "All"],
] as const;

const ROW =
  "flex-1 min-w-0 w-full min-h-10 flex flex-col px-2.5 py-2 rounded-md text-left text-xs enabled:hover:bg-[#161b22] disabled:opacity-60";
const TAG = "shrink-0 px-1.5 rounded bg-[#21262d] text-[#c9d1d9]";
const ALERT_TAG = "shrink-0 px-1.5 rounded bg-[#f85149]/20 text-[#ff7b72]";
const EMPTY = "py-8 text-center text-xs text-[#8b949e]";

/**
 * The Source control module's panel: Topos, the repo-wide Diffs and the Pre-PR Audit, then the
 * repository's pull requests or issues: filtered by state, search and label, paged as the list
 * scrolls and capped at GITHUB_LIST_CAP. A loaded list with no rows says so. Picking a row pins it
 * to the selected terminal, which opens it in the companion. It shows only the selected
 * repository's lists, name and errors: a switch clears them, and the search and label, at once, and
 * loads the new repository even while the panel is closed. A list scrolled past page one does not
 * follow a change on GitHub by itself: it shows "Updated on GitHub · Refresh" above its rows. A read
 * that fails shows its error above the rows already loaded, and alone only when the list has none for
 * the state chosen.
 */
export const SourceControlPanel = ({
  isOpen,
  repoPath,
  repoName,
  pickTarget,
  onPick,
  onOpenTopos,
  onOpenDiffs,
  onOpenPrePrAudit,
  onResolveConflicts,
  onRefresh,
  changeSeq,
  pollMarker,
  onPullRequestsRead,
}: SourceControlPanelProps) => {
  const id = useId();
  const [repoInfo, setRepoInfo] = useState<{ repoPath: string; info: GithubRepoInfo | null } | null>(null);
  const [repoLoading, setRepoLoading] = useState(false);
  const repoRunRef = useRef(0);
  const [kind, setKind] = useState<ListKind>("prs");
  const [prState, setPrState] = useState<StateFilter>("open");
  const [issueState, setIssueState] = useState<StateFilter>("open");
  const [search, setSearch] = useState("");
  const [label, setLabel] = useState("");
  // Each list's last error, kept with the repository it came from.
  const [errors, setErrors] = useState<Record<ListKind, { repoPath: string; message: string } | null>>({ prs: null, issues: null });
  // A switch of repository clears the search and the label, which belong to the old one's rows.
  const [filtersRepo, setFiltersRepo] = useState(repoPath);
  if (filtersRepo !== repoPath) {
    setFiltersRepo(repoPath);
    setSearch("");
    setLabel("");
  }
  const prPages = usePagedGithubList<GithubPullRequest>("list_github_prs", repoPath, prState, GITHUB_LIST_CAP);
  const issuePages = usePagedGithubList<GithubIssue>("list_github_issues", repoPath, issueState, GITHUB_LIST_CAP);
  const { loadFirstPage: loadFirstPrPage, list: prList, readAt: prsReadAt } = prPages;
  const { loadFirstPage: loadFirstIssuePage } = issuePages;
  const prSentinelRef = useLoadMoreSentinel(prPages.loadMore, prPages.list.items.length);
  const issueSentinelRef = useLoadMoreSentinel(issuePages.loadMore, issuePages.list.items.length);

  useEffect(() => {
    if (prsReadAt === null) return;
    onPullRequestsRead?.({ repoPath, readAt: prsReadAt, complete: !prList.hasNextPage, items: prList.items });
  }, [repoPath, prList, prsReadAt, onPullRequestsRead]);

  const listRef = useRef<HTMLDivElement>(null);
  // The list whose note was pressed, while focus still waits to go to its first item.
  const focusFirst = useRef<{ kind: ListKind; repoPath: string } | null>(null);

  // Each load spawns `gh`, so each reruns only when its own inputs change: a filter change
  // refetches its own list and nothing else.
  // A quiet load is the shared poll's: a failure keeps what is shown, and the next bump retries.
  const loadRepo = useCallback((quiet = false) => {
    if (!repoPath) return;
    const run = ++repoRunRef.current;
    setRepoLoading(true);
    invoke<GithubRepoInfo | null>("get_github_repo_info", { repoPath }).then(
      (info) => {
        if (run !== repoRunRef.current) return;
        if (info) knownRepoNames.set(repoPath, info.nwo);
        setRepoInfo({ repoPath, info });
        setRepoLoading(false);
      },
      () => {
        if (run !== repoRunRef.current) return;
        if (!quiet) setRepoInfo({ repoPath, info: null });
        setRepoLoading(false);
      },
    );
  }, [repoPath]);
  const loadPrs = useCallback(() => {
    if (!repoPath) return;
    setErrors((e) => ({ ...e, prs: null }));
    loadFirstPrPage().catch((err) => {
      if (focusFirst.current?.kind === "prs") focusFirst.current = null;
      setErrors((e) => ({ ...e, prs: { repoPath, message: String(err) } }));
    });
  }, [repoPath, loadFirstPrPage]);
  const loadIssues = useCallback(() => {
    if (!repoPath) return;
    setErrors((e) => ({ ...e, issues: null }));
    loadFirstIssuePage().catch((err) => {
      if (focusFirst.current?.kind === "issues") focusFirst.current = null;
      setErrors((e) => ({ ...e, issues: { repoPath, message: String(err) } }));
    });
  }, [repoPath, loadFirstIssuePage]);

  useEagerLoad(loadRepo, isOpen, repoPath);
  useEagerLoad(loadPrs, isOpen, repoPath);
  useEagerLoad(loadIssues, isOpen, repoPath);

  const errorOf = (list: ListKind) => (errors[list]?.repoPath === repoPath ? errors[list].message : null);
  /** Follows a change on GitHub in one list, keeping its filters and search. */
  const followChange = (list: ListKind, pages: PagedGithubList<unknown>, load: () => void) => {
    if (!reloadsOnChange(pages)) {
      pages.markOutdated();
      return;
    }
    // A failed reload keeps the rows shown instead of an error. Its failure shows, as Refresh's does,
    // when no rows are shown or when it replaces a read under way, which may be the operator's Refresh.
    if (pages.loaded && !pages.isLoadingFirstPage && errorOf(list) === null) pages.loadFirstPage().catch(() => undefined);
    else load();
  };
  // A closed panel skips a change: opening the panel reads the lists again anyway.
  useReloadOn(changeSeq, () => {
    if (!isOpen || !repoPath) return;
    loadRepo(true);
    followChange("prs", prPages, loadPrs);
    followChange("issues", issuePages, loadIssues);
  });

  const query = search.trim().toLowerCase();
  const prs = useMemo(() => prPages.list.items.filter((pr) => !query || prMatches(pr, query)), [prPages.list.items, query]);
  const labels = useMemo(
    () => [...new Set(issuePages.list.items.flatMap((i) => i.labels.map((l) => l.name)))].sort(),
    [issuePages.list.items],
  );
  const issues = useMemo(
    () =>
      issuePages.list.items.filter(
        (i) => (!label || i.labels.some((l) => l.name === label)) && (!query || issueMatches(i, query)),
      ),
    [issuePages.list.items, label, query],
  );

  // Each list's own state, pages and loader, so the controls below index the shown list once.
  const lists = {
    prs: { state: prState, setState: setPrState, load: loadPrs, pages: prPages, sentinelRef: prSentinelRef },
    issues: { state: issueState, setState: setIssueState, load: loadIssues, pages: issuePages, sentinelRef: issueSentinelRef },
  };
  const shown = lists[kind];
  const nwo = (repoInfo?.repoPath === repoPath ? repoInfo.info?.nwo : undefined) ?? knownRepoNames.get(repoPath) ?? null;
  const canPick = pickTarget !== null;
  const hintId = `${id}-hint`;
  const shownError = errorOf(kind);
  const answered = shown.pages.loaded && shown.pages.loadedState === shown.state;
  const forRepo = repoName ? ` for ${repoName}` : "";
  // An empty list answers only for the state it was loaded for. After a change of state it says
  // nothing about the new one, so the panel shows loading until the new state's list arrives.
  const isEmpty = shown.pages.loaded && shown.pages.list.items.length === 0 && !shown.pages.list.hasNextPage;
  const isLoading = !shown.pages.loaded || (isEmpty && shown.pages.loadedState !== shown.state);
  const outdated = shown.pages.outdated;
  const pressNote = () => {
    focusFirst.current = { kind, repoPath };
    onRefresh?.();
    shown.load();
  };
  const retry = () => {
    onRefresh?.();
    shown.load();
  };
  // Once page one is in, the note is gone and focus goes to the first item: its button, the item
  // itself while no terminal can take a pick, or the list's area when the filter leaves no item.
  useEffect(() => {
    if (outdated || focusFirst.current === null) return;
    const asked = focusFirst.current;
    focusFirst.current = null;
    if (asked.kind !== kind || asked.repoPath !== repoPath) return;
    const area = listRef.current;
    (area?.querySelector<HTMLElement>("button[data-row]:not([disabled]), li[tabindex]") ?? area)?.focus();
  }, [outdated, kind, repoPath]);
  const chord = useChordHint();
  const tools: PanelLauncher[] = [
    { id: "topos", label: "Topos", shortcut: chord("c"), icon: <GitGraph className="w-4 h-4 text-[#58a6ff]" />, onClick: onOpenTopos },
    { id: "diffs", label: "Diffs", shortcut: chord("d"), icon: <FileDiff className="w-4 h-4 text-[#3fb950]" />, onClick: onOpenDiffs },
    { id: "audit", label: "Pre-PR Audit", shortcut: chord("a"), icon: <ShieldCheck className="w-4 h-4 text-[#f85149]" />, onClick: onOpenPrePrAudit },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col select-none text-[#c9d1d9]">
      <div className="h-12 shrink-0 pl-4 pr-2 flex items-center gap-2 border-b border-[#30363d] bg-[#161b22]">
        <h2 className="shrink-0 text-[11px] font-semibold text-[#8b949e] uppercase tracking-wider">Source control</h2>
        {nwo ? (
          <span className="min-w-0 truncate font-mono text-[11px] text-[#58a6ff]">{nwo}</span>
        ) : (
          repoName && <span className="min-w-0 truncate text-[11px] text-[#c9d1d9]">{repoName}</span>
        )}
        {pollMarker && <PollingMarker marker={pollMarker} />}
        <RefreshButton
          label="Refresh pull requests and issues"
          refreshing={repoLoading || prPages.isLoadingFirstPage || issuePages.isLoadingFirstPage}
          onClick={() => {
            loadRepo();
            loadPrs();
            loadIssues();
            onRefresh?.();
          }}
          className={pollMarker ? "" : "ml-auto"}
        />
      </div>

      <LauncherList
        label="Source control tools"
        launchers={tools}
        className="shrink-0 p-2 space-y-1 border-b border-[#30363d]"
      />

      <div className="shrink-0 p-2 space-y-2 border-b border-[#30363d] text-xs">
        <Choice label="List" options={LIST_OPTIONS} value={kind} onChange={setKind} />
        <Choice
          label="State"
          options={STATE_OPTIONS}
          value={shown.state}
          onChange={shown.setState}
        />
        <div className="relative">
          <Search aria-hidden="true" className="w-3.5 h-3.5 text-[#8b949e] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter by title, number, branch or label"
            placeholder="Filter by title, #, branch or label"
            className="w-full h-8 pl-8 pr-2.5 bg-[#0d1117] border border-[#30363d] rounded text-xs text-white placeholder-[#8b949e] focus:outline-hidden focus:border-(--quay-accent)"
          />
        </div>
        {kind === "issues" && labels.length > 0 && (
          <select
            aria-label="Label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className="w-full h-8 px-2 bg-[#0d1117] border border-[#30363d] rounded text-xs text-white focus:outline-hidden focus:border-(--quay-accent)"
          >
            <option value="">All labels</option>
            {labels.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <p id={hintId} className="text-[11px] text-[#8b949e]">
          {canPick ? `Opens in the companion for ${pickTarget}.` : "Select a terminal to open a pull request or issue in the companion."}
        </p>
      </div>

      {/* Announced from a region of its own, always there, so the note is read out once when it appears. */}
      <p data-list-updated aria-live="polite" className="sr-only">
        {outdated ? "Updated on GitHub" : ""}
      </p>
      {outdated && (
        <button
          type="button"
          aria-busy={shown.pages.isLoadingFirstPage || undefined}
          onClick={pressNote}
          // Focus the operator moved elsewhere while the list loads stays there.
          onBlur={(e) => {
            if (e.relatedTarget) focusFirst.current = null;
          }}
          className="shrink-0 min-h-8 px-3 border-b border-[#30363d] bg-[#1f6feb26] text-xs font-medium text-[#58a6ff] hover:bg-[#1f6feb40]"
        >
          Updated on GitHub · Refresh
        </button>
      )}

      {/* The scroll container is the load-more sentinel's parent, which the sentinel watches against. */}
      <div ref={listRef} tabIndex={-1} className="flex-1 min-h-0 overflow-y-auto focus:outline-hidden">
        {shownError && (
          <div role="alert" className={`p-4 space-y-2 text-center text-xs ${answered ? "border-b border-[#30363d]" : ""}`}>
            <p className="font-semibold text-white">Couldn&apos;t read GitHub{forRepo}</p>
            <p className="text-[#8b949e] break-words">{shownError}</p>
            <button
              type="button"
              onClick={retry}
              className="min-h-6 px-3 rounded bg-[#21262d] hover:bg-[#30363d] text-white font-medium"
            >
              Retry
            </button>
          </div>
        )}
        {shownError && !answered ? null : repoPath && isLoading ? (
          <div role="status" className="py-8 flex flex-col items-center justify-center gap-2.5 text-xs text-[#8b949e]">
            <ThinkingOrb design="connecting" size="regular" />
            <span>
              Loading {kind === "prs" ? "pull requests" : "issues"}
              {forRepo}
            </span>
          </div>
        ) : isEmpty ? (
          <div role="status" className={EMPTY}>
            {emptyListMessage(kind, shown.state, repoName)}
          </div>
        ) : kind === "prs" ? (
          <ul aria-label="Pull requests" className="p-2 space-y-1">
            {prs.length === 0 && prPages.list.items.length > 0 && <li className={EMPTY}>No pull request matches the filter</li>}
            {prs.map((item) => {
              const word = stateWord(item.state, item.isDraft);
              const conflicting = item.mergeable === "CONFLICTING";
              return (
                <li key={item.number} tabIndex={canPick ? undefined : -1} className="flex items-start gap-1">
                  <button
                    type="button"
                    data-row
                    disabled={!canPick}
                    aria-describedby={hintId}
                    onClick={() => onPick("pull_request", { repo: nwo, number: item.number })}
                    className={ROW}
                  >
                    <span className="flex items-start gap-1.5">
                      <GitPullRequest
                        aria-hidden="true"
                        className={`mt-0.5 w-3.5 h-3.5 shrink-0 ${item.state === "OPEN" ? "text-[#3fb950]" : "text-[#8b949e]"}`}
                      />
                      <span className="font-mono font-bold text-[#58a6ff]">#{item.number}</span>
                      <span className="min-w-0 line-clamp-2 text-white">{item.title}</span>
                    </span>
                    <span className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-[#8b949e]">
                      <span className="min-w-0 truncate">
                        {item.headRefName} → {item.baseRefName}
                      </span>
                      {word && <span className={TAG}>{word}</span>}
                      {conflicting && <span className={ALERT_TAG}>Conflict</span>}
                    </span>
                  </button>
                  {conflicting && onResolveConflicts && (
                    <button
                      type="button"
                      onClick={() => onResolveConflicts(item)}
                      aria-label={`Resolve the conflicts of #${item.number} with Archon`}
                      title="Run Archon's conflict resolution workflow"
                      className="shrink-0 w-8 h-8 mt-1 grid place-items-center rounded text-[#d2a8ff] hover:bg-[#a371f7]/20"
                    >
                      <Zap aria-hidden="true" className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <ul aria-label="Issues" className="p-2 space-y-1">
            {issues.length === 0 && issuePages.list.items.length > 0 && <li className={EMPTY}>No issue matches the filter</li>}
            {issues.map((item) => {
              const word = stateWord(item.state);
              const blockers = Math.max(item.openBlockerCount ?? 0, item.blockedBy?.length ?? 0);
              return (
                <li key={item.number} tabIndex={canPick ? undefined : -1}>
                  <button
                    type="button"
                    data-row
                    disabled={!canPick}
                    aria-describedby={hintId}
                    onClick={() => onPick("ticket", { repo: nwo, number: item.number })}
                    className={ROW}
                  >
                    <span className="flex items-start gap-1.5">
                      <span className="font-mono font-bold text-[#58a6ff]">#{item.number}</span>
                      <span className="min-w-0 line-clamp-2 text-white">{item.title}</span>
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[10px] text-[#8b949e]">
                      {word && <span className={TAG}>{word}</span>}
                      {blockers > 0 && <span className={ALERT_TAG}>Blocked by {blockers}</span>}
                      {item.labels.map((l) => (
                        <span key={l.name} className={TAG}>
                          {l.name}
                        </span>
                      ))}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {(!shownError || answered) && shown.pages.loaded && <LoadMoreRow key={kind} pages={shown.pages} sentinelRef={shown.sentinelRef} />}
      </div>
    </div>
  );
};
