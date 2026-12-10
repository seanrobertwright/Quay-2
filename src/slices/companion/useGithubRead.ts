import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GithubFollow } from "../github/pollModel.ts";
import { errorText } from "./usePullRequestReadiness.ts";

/** What a read of GitHub last answered, and whether one is under way or failed. */
export interface GithubRead<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Reads again, as after posting a comment. */
  reload: () => void;
}

/**
 * Reads `command` with `args` through `invoke`, again whenever `args` changes in value or `reload`
 * is called. An answer to a read that a newer one replaced, or that arrives after unmount, is
 * dropped. The last answer stays while a new read is under way.
 */
export function useGithubRead<T>(command: string, args: Record<string, unknown>): GithubRead<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  // The read reruns on a change in what is asked for, not on a new object with the same values.
  const key = JSON.stringify(args);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    invoke<T>(command, JSON.parse(key) as Record<string, unknown>)
      .then((next) => {
        if (stale) return;
        setData(next);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!stale) setError(errorText(e));
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [command, key, generation]);
  const reload = useCallback(() => setGeneration((g) => g + 1), []);
  return { data, loading, error, reload };
}

/**
 * A view's `read` as its Refresh or Retry button runs it: the operator's own press also restarts a
 * poll that a permission error stopped, which a reload on `githubChangeSeq` must not do.
 */
export const byOperator = (github: GithubFollow | null, read: () => void) => () => {
  github?.onOperatorRefresh();
  read();
};

/**
 * Calls `reload` whenever `seq` changes from its value at mount, so the shared poll's
 * `githubChangeSeq` or a parent view's manual refresh can reload a mounted view without remounting
 * it or double-fetching when it mounts later.
 */
export function useReloadOn(seq: number | undefined, reload: () => void): void {
  const seen = useRef(seq);
  useEffect(() => {
    if (seq === undefined || seq === seen.current) return;
    seen.current = seq;
    reload();
  }, [seq, reload]);
}
