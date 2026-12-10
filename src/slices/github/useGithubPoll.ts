import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  initialPollState,
  pollMarker,
  pollStep,
  type ActedOn,
  type GithubFollow,
  type PollEvent,
  type PollMarker,
  type ProbeAnswer,
  type WindowState,
} from "./pollModel.ts";

export interface GithubPoll {
  /**
   * What a view needs to follow the poll. Its `changeSeq` is bumped each time the selected project
   * changes on GitHub or Quay changes something there itself. A new object only with a new `changeSeq`.
   */
  follow: GithubFollow;
  /** What the Polling marker shows for the selected project. */
  marker: PollMarker;
}

function windowState(): WindowState {
  if (document.visibilityState === "hidden") return "hidden";
  return document.hasFocus() ? "focused" : "visible";
}

function sameMarker(a: PollMarker, b: PollMarker): boolean {
  return a.kind === b.kind && (a.kind === "checking" || (b.kind === "checked" && a.at === b.at));
}

/**
 * The shared GitHub poll, mounted once at the app root: it checks the selected project for
 * changes with `probe_github_changes` on the poll model's cadence, and owns the shared
 * `githubChangeSeq` counter. It only wires timers, window events and the probe to the model in
 * `pollModel.ts`, which makes every decision. `projectRepo` holds the selected project's
 * `owner/name`, or null while unknown, read when Quay acts on GitHub.
 */
export function useGithubPoll(projectPath: string, projectRepo: RefObject<string | null>): GithubPoll {
  const [changeSeq, setChangeSeq] = useState(0);
  const [marker, setMarker] = useState<PollMarker>({ kind: "checking" });
  const stateRef = useRef(initialPollState(windowState()));
  const timerRef = useRef<number | null>(null);
  const liveRef = useRef(true);

  const send = useCallback((event: PollEvent) => {
    if (!liveRef.current) return;
    const step = pollStep(stateRef.current, event);
    stateRef.current = step.state;
    if (step.delay !== "keep") {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = step.delay === null ? null : window.setTimeout(() => {
        timerRef.current = null;
        send({ type: "tick" });
      }, step.delay);
    }
    if (step.bump) setChangeSeq((n) => n + 1);
    const next = pollMarker(step.state);
    setMarker((prev) => (sameMarker(prev, next) ? prev : next));
    if (step.probe) {
      const path = step.state.projectPath;
      invoke<ProbeAnswer>("probe_github_changes", { repoPath: path }).then(
        (answer) => send({ type: "answer", answer, now: Date.now() }),
        // A probe the backend refused counts as a failed tick for the project it asked about.
        () => send({ type: "answer", answer: { projectPath: path, changed: false, health: { kind: "retrying" } }, now: Date.now() }),
      );
    }
  }, []);

  useEffect(() => {
    liveRef.current = true;
    const onFocus = () => send({ type: "focus" });
    const onBlur = () => send({ type: "blur" });
    const onVisibility = () =>
      send(document.visibilityState === "hidden" ? { type: "hide" } : { type: "show", focused: document.hasFocus() });
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      liveRef.current = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [send]);

  useEffect(() => {
    send({ type: "switch", projectPath });
  }, [send, projectPath]);

  const onActed = useCallback(
    ({ repoPath, repo }: ActedOn) => send({ type: "acted", repoPath, repo, selectedRepo: projectRepo.current }),
    [send, projectRepo],
  );
  const follow = useMemo(() => ({ changeSeq, onActed }), [changeSeq, onActed]);
  return { follow, marker };
}
