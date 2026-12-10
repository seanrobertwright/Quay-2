import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * How many pull requests are open on the repository at `repoPath`, read again whenever the path
 * or `refreshSeq` changes and on no timer of its own. Null while unknown:
 * before the first answer, with no repository, or while `gh` has never answered for this path (no
 * GitHub remote, not signed in). A later failure keeps the last count. A late answer to a read
 * that a newer one replaced is dropped.
 */
export function useOpenPrCount(repoPath: string, refreshSeq = 0): number | null {
  const [count, setCount] = useState<{ repoPath: string; count: number | null }>({ repoPath, count: null });

  useEffect(() => {
    if (!repoPath) return;
    let live = true;
    void invoke<number>("count_open_github_prs", { repoPath })
      .then((n) => live && setCount({ repoPath, count: n }))
      // A failed refresh keeps the count already known for this path, so a brief network
      // error does not hide the badge until the next refresh.
      .catch(() => live && setCount((prev) => (prev.repoPath === repoPath ? prev : { repoPath, count: null })));
    return () => {
      live = false;
    };
  }, [repoPath, refreshSeq]);

  return repoPath && count.repoPath === repoPath ? count.count : null;
}
