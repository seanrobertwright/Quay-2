import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useReloadOn } from "../companion/useGithubRead.ts";

/**
 * How many pull requests are open on the repository at `repoPath`, read again whenever the path
 * or `refreshSeq` changes and on no timer of its own. Null while unknown:
 * before the first answer, with no repository, or while `gh` has never answered for this path (no
 * GitHub remote, not signed in). A later failure keeps the last count. A late answer to a read
 * that a newer one replaced is dropped. When `recoverySeq` changes, as polling recovers from
 * trouble, the count is read again only if its last read has not succeeded.
 */
export function useOpenPrCount(repoPath: string, refreshSeq = 0, recoverySeq = 0): number | null {
  const [retrySeq, setRetrySeq] = useState(0);
  const lastReadSucceeded = useRef(false);
  useReloadOn(
    recoverySeq,
    useCallback(() => {
      if (!lastReadSucceeded.current) setRetrySeq((n) => n + 1);
    }, []),
  );
  const [count, setCount] = useState<{ repoPath: string; count: number | null }>({ repoPath, count: null });

  useEffect(() => {
    if (!repoPath) return;
    let live = true;
    lastReadSucceeded.current = false;
    void invoke<number>("count_open_github_prs", { repoPath })
      .then((n) => {
        if (!live) return;
        lastReadSucceeded.current = true;
        setCount({ repoPath, count: n });
      })
      // A failed refresh keeps the count already known for this path, so a brief network
      // error does not hide the badge until the next refresh.
      .catch(() => live && setCount((prev) => (prev.repoPath === repoPath ? prev : { repoPath, count: null })));
    return () => {
      live = false;
    };
  }, [repoPath, refreshSeq, retrySeq]);

  return repoPath && count.repoPath === repoPath ? count.count : null;
}
