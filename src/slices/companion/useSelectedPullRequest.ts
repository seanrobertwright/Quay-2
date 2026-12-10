import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PullRequestReadiness } from "../github/types.ts";
import { useReloadOn } from "./useGithubRead.ts";
import type { PullRequestLocation } from "./usePullRequestReadiness.ts";

/** The selected terminal's pull request as last read, with where it lives. */
export interface SelectedPullRequest {
  location: PullRequestLocation;
  pr: PullRequestReadiness;
}

const keyOf = (location: PullRequestLocation) => `${location.repoPath}|${location.repo ?? ""}#${location.number}`;

/**
 * Reads the pull request at `location` (the selected terminal's, or null when it has none) through
 * `get_github_pr_readiness`, again whenever the location or `changeSeq` (the shared poll's
 * `githubChangeSeq`) changes. Unlike the pull request view's read, an answer for an earlier location
 * is never handed out for a later one, so a Merge always acts on the pull request it was read for.
 * Null until the first answer; a reload that fails keeps the last one. `forget` drops the last
 * answer, as after a merge, so it is null until a read answers. An answer to a read that a newer
 * one replaced is dropped.
 */
export function useSelectedPullRequest(location: PullRequestLocation | null, changeSeq: number): { selected: SelectedPullRequest | null; forget: () => void } {
  const [answer, setAnswer] = useState<{ key: string; selected: SelectedPullRequest } | null>(null);
  const [generation, setGeneration] = useState(0);
  const repoPath = location?.repoPath ?? null;
  const repo = location?.repo ?? null;
  const number = location?.number ?? null;
  const key = repoPath !== null && number !== null ? keyOf({ repoPath, repo, number }) : null;
  useEffect(() => {
    if (repoPath === null || number === null || key === null) return;
    let stale = false;
    const at = { repoPath, repo, number };
    invoke<PullRequestReadiness>("get_github_pr_readiness", at)
      .then((pr) => {
        if (!stale) setAnswer({ key, selected: { location: at, pr } });
      })
      .catch(() => {
        if (!stale) setAnswer((held) => (held?.key === key ? held : null));
      });
    return () => {
      stale = true;
    };
  }, [key, repoPath, repo, number, generation]);
  useReloadOn(changeSeq, useCallback(() => setGeneration((g) => g + 1), []));
  const forget = useCallback(() => setAnswer(null), []);
  return { selected: answer?.key === key ? answer.selected : null, forget };
}
