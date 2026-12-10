import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  appendPage,
  canLoadMore,
  emptyPagedList,
  GITHUB_PAGE_SIZE,
  type GithubPage,
  type PagedList,
} from "./paging.ts";

export interface PagedGithubList<T> {
  /** The current repository's list; empty until its first page arrives. */
  list: PagedList<T>;
  /** Whether a first page has arrived for the current repository. */
  loaded: boolean;
  /** The state filter the list was loaded for, or null until a first page arrives. */
  loadedState: string | null;
  /** How many pages are loaded for the current repository. */
  pages: number;
  /** When the read of page one started (epoch ms), or null until it arrives. */
  readAt: number | null;
  /** Whether `markOutdated` was called since page one was last read. */
  outdated: boolean;
  /** Says the list no longer matches GitHub, until page one is read again. */
  markOutdated: () => void;
  /** Restarts from page one. Rejects when the fetch fails, so callers can show the error. */
  loadFirstPage: () => Promise<void>;
  /** Fetches the next page; does nothing while a fetch is running, when all are loaded, or at the cap. */
  loadMore: () => Promise<void>;
  isLoadingFirstPage: boolean;
  isLoadingMore: boolean;
  loadMoreError: string | null;
}

/** What is loaded: the list, the repository and state filter it is for, its pages, when page one's read started, and whether GitHub has moved on since. */
interface StoredList<T> {
  repoPath: string;
  state: string;
  list: PagedList<T>;
  pages: number;
  readAt: number;
  outdated: boolean;
}

/** The list a repository shows before its first page arrives; one value, so memos keep it. */
const NOTHING_LOADED: PagedList<never> = emptyPagedList();

/**
 * Cursor-paged issues or pull requests for one repository and state filter. A new
 * first page (refresh, filter change) supersedes any page still in flight: its
 * response is dropped instead of being appended to the new list. Paging stops once the list holds
 * `cap` items. The list belongs to the repository it was loaded for, so a change of `repoPath`
 * shows an empty list at once, and a late page for the earlier repository never shows under the
 * new one. A filter change within one repository keeps the old list until the new one arrives.
 */
export function usePagedGithubList<T extends { number: number }>(
  command: "list_github_issues" | "list_github_prs",
  repoPath: string,
  state: string,
  cap: number = Infinity,
): PagedGithubList<T> {
  const [stored, setStored] = useState<StoredList<T>>(() => ({ repoPath, state, list: NOTHING_LOADED, pages: 0, readAt: 0, outdated: false }));
  const [isLoadingFirstPage, setIsLoadingFirstPage] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  // Bumped by every first-page load; a response whose run is older is stale.
  const runRef = useRef(0);
  const fetchingRef = useRef(false);
  const listRef = useRef(stored.list);
  // The repo and filter the loaded list belongs to; a cursor only continues its own list.
  const loadedKeyRef = useRef<string | null>(null);
  const key = `${repoPath}\n${state}`;

  const fetchPage = useCallback(
    (after: string | null) =>
      invoke<GithubPage<T>>(command, { repoPath, state, after, pageSize: GITHUB_PAGE_SIZE }),
    [command, repoPath, state],
  );

  const loadFirstPage = useCallback(async () => {
    const run = ++runRef.current;
    const readAt = Date.now();
    fetchingRef.current = true;
    setIsLoadingFirstPage(true);
    setIsLoadingMore(false);
    setLoadMoreError(null);
    try {
      const page = await fetchPage(null);
      if (run !== runRef.current) return;
      const next = appendPage(listRef.current, page, true);
      listRef.current = next;
      loadedKeyRef.current = key;
      setStored({ repoPath, state, list: next, pages: 1, readAt, outdated: false });
    } catch (err) {
      // A superseded load's failure is no longer the list's problem
      if (run === runRef.current) throw err;
    } finally {
      if (run === runRef.current) {
        fetchingRef.current = false;
        setIsLoadingFirstPage(false);
      }
    }
  }, [fetchPage, key, repoPath, state]);

  const loadMore = useCallback(async () => {
    const current = listRef.current;
    if (fetchingRef.current || !canLoadMore(current, cap) || loadedKeyRef.current !== key) return;
    const run = runRef.current;
    fetchingRef.current = true;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await fetchPage(current.endCursor);
      if (run !== runRef.current) return;
      const next = appendPage(listRef.current, page, false);
      listRef.current = next;
      setStored((held) => ({ ...held, repoPath, state, list: next, pages: held.pages + 1 }));
    } catch (err) {
      if (run === runRef.current) setLoadMoreError(String(err));
    } finally {
      if (run === runRef.current) {
        fetchingRef.current = false;
        setIsLoadingMore(false);
      }
    }
  }, [fetchPage, key, cap, repoPath, state]);

  const markOutdated = useCallback(() => setStored((held) => ({ ...held, outdated: true })), []);

  const loaded = stored.repoPath === repoPath && stored.list !== NOTHING_LOADED;
  const list = loaded ? stored.list : NOTHING_LOADED;
  return {
    list,
    loaded,
    loadedState: loaded ? stored.state : null,
    pages: loaded ? stored.pages : 0,
    readAt: loaded ? stored.readAt : null,
    outdated: loaded && stored.outdated,
    markOutdated,
    loadFirstPage,
    loadMore,
    isLoadingFirstPage,
    isLoadingMore: loaded && isLoadingMore,
    loadMoreError: loaded ? loadMoreError : null,
  };
}

/**
 * Calls `onVisible` when the returned ref's element scrolls within 200px of its scroll
 * container. The observer is rebuilt when `itemCount` changes, so a sentinel that is
 * still on screen after a page lands asks for the next page too.
 */
export function useLoadMoreSentinel(onVisible: () => void, itemCount: number) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const onVisibleRef = useRef(onVisible);
  useEffect(() => {
    onVisibleRef.current = onVisible;
  }, [onVisible]);

  useEffect(() => {
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onVisibleRef.current();
      },
      { root: node.parentElement, rootMargin: "0px 0px 200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, itemCount]);

  return setNode;
}
