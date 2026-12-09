import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  initialPollState,
  pollMarker,
  pollStep,
  type PollEvent,
  type PollMarker,
  type ProbeAnswer,
  type WindowState,
} from "./pollModel.ts";

export interface GithubPoll {
  /** Bumped each time the selected project changes on GitHub; views reload on it with `useReloadOn`. */
  changeSeq: number;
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
 * `pollModel.ts`, which makes every decision.
 */
export function useGithubPoll(projectPath: string): GithubPoll {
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

  return { changeSeq, marker };
}
