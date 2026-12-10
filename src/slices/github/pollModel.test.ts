// The shared GitHub poll's decisions, driven through a fake clock: cadence by window state, immediate
// probes, skipped ticks, baselines after a switch, stale answers and the Polling marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatShortClock } from "../../lib/dates.ts";
import {
  FOCUSED_POLL_MS,
  VISIBLE_POLL_MS,
  initialPollState,
  markerText,
  pollMarker,
  pollStep,
  type PollEvent,
  type PollState,
  type ProbeAnswer,
} from "./pollModel.ts";

const PROJECT = "E:/repo/a";
const OTHER = "E:/repo/b";
const last = (probes: string[]) => probes[probes.length - 1];

/**
 * Plays the model the way the hook does: one timer, rescheduled by each step's delay, and a probe
 * that answers only when the test says so.
 */
class FakePoller {
  now = 0;
  state: PollState;
  timerAt: number | null = null;
  /** The project path of every probe started, in order. */
  probes: string[] = [];
  bumps = 0;

  constructor(projectPath: string, focused = true) {
    this.state = initialPollState(focused ? "focused" : "visible");
    this.send({ type: "switch", projectPath });
  }

  send(event: PollEvent) {
    const step = pollStep(this.state, event);
    this.state = step.state;
    if (step.probe) this.probes.push(this.state.projectPath);
    if (step.bump) this.bumps++;
    if (step.delay !== "keep") this.timerAt = step.delay === null ? null : this.now + step.delay;
  }

  /** Moves the clock on, firing the timer each time it comes due. */
  advance(ms: number) {
    const end = this.now + ms;
    while (this.timerAt !== null && this.timerAt <= end) {
      this.now = this.timerAt;
      this.timerAt = null;
      this.send({ type: "tick" });
    }
    this.now = end;
  }

  answer(answer: Partial<ProbeAnswer> = {}) {
    this.send({
      type: "answer",
      now: this.now,
      answer: { projectPath: this.state.projectPath, changed: false, health: { kind: "healthy" }, ...answer },
    });
  }

  /** Advances, answering every probe at once as unchanged. */
  advanceAnswering(ms: number) {
    const end = this.now + ms;
    while (this.timerAt !== null && this.timerAt <= end) {
      const before = this.probes.length;
      this.advance(this.timerAt - this.now);
      if (this.probes.length > before) this.answer();
    }
    this.now = end;
  }
}

test("a switch probes at once, then every 15 s while Quay is in front", () => {
  const poll = new FakePoller(PROJECT);
  assert.deepEqual(poll.probes, [PROJECT]);
  poll.answer();
  poll.advanceAnswering(60_000);
  assert.equal(poll.probes.length, 1 + 60_000 / FOCUSED_POLL_MS);
  assert.equal(FOCUSED_POLL_MS, 15_000);
});

test("every 60 s while visible but not in front", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.send({ type: "blur" });
  poll.advanceAnswering(180_000);
  assert.equal(poll.probes.length, 1 + 180_000 / VISIBLE_POLL_MS);
  assert.equal(VISIBLE_POLL_MS, 60_000);
});

test("no ticks while hidden", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.send({ type: "hide" });
  poll.advanceAnswering(10 * 60_000);
  assert.equal(poll.probes.length, 1);
  assert.equal(poll.timerAt, null);
});

test("focus and show each probe at once and restart the cadence", () => {
  const poll = new FakePoller(PROJECT, false);
  poll.answer();
  poll.advance(20_000);
  poll.send({ type: "focus" });
  assert.equal(poll.probes.length, 2);
  poll.answer();
  assert.equal(poll.timerAt, poll.now + FOCUSED_POLL_MS);

  poll.send({ type: "hide" });
  poll.advance(5 * 60_000);
  poll.send({ type: "show", focused: false });
  assert.equal(poll.probes.length, 3);
  assert.equal(poll.timerAt, poll.now + VISIBLE_POLL_MS);
});

test("a tick that comes due while a call runs is skipped, not queued", () => {
  const poll = new FakePoller(PROJECT);
  // The switch's probe never answers through two ticks.
  poll.advance(2 * FOCUSED_POLL_MS);
  assert.equal(poll.probes.length, 1);
  poll.answer();
  assert.equal(poll.probes.length, 1, "the skipped ticks do not run once the call ends");
  poll.advance(FOCUSED_POLL_MS);
  assert.equal(poll.probes.length, 2);
});

test("a switch's first probe records a baseline and does not bump; later changes bump", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 0);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 1);

  poll.send({ type: "switch", projectPath: OTHER });
  assert.equal(last(poll.probes), OTHER);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

test("an answer for a path that is no longer selected is dropped", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  // A switch while the tick's call runs waits for that call, then probes the new project.
  poll.send({ type: "switch", projectPath: OTHER });
  assert.equal(last(poll.probes), PROJECT);
  poll.answer({ projectPath: PROJECT, changed: true });
  assert.equal(poll.bumps, 0);
  assert.deepEqual(pollMarker(poll.state), { kind: "checking" });
  assert.equal(last(poll.probes), OTHER);
  poll.answer({ changed: true });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

test("the marker reads checking until the first probe, then the last successful check's clock time", () => {
  const poll = new FakePoller(PROJECT);
  assert.equal(markerText(pollMarker(poll.state)), "Polling · checking…");
  poll.now = 1_000_000;
  poll.answer();
  assert.deepEqual(pollMarker(poll.state), { kind: "checked", at: 1_000_000 });
  assert.equal(markerText(pollMarker(poll.state)), `Polling · checked ${formatShortClock(1_000_000)}`);

  // A 304 counts: an unchanged answer moves the time on.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: false });
  assert.deepEqual(pollMarker(poll.state), { kind: "checked", at: 1_000_000 + FOCUSED_POLL_MS });

  // A failed probe leaves the checked time where it was.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: { kind: "retrying" } });
  assert.deepEqual(pollMarker(poll.state), { kind: "checked", at: 1_000_000 + FOCUSED_POLL_MS });

  poll.send({ type: "switch", projectPath: OTHER });
  assert.equal(markerText(pollMarker(poll.state)), "Polling · checking…");
});

test("a failed baseline probe leaves the next successful one as the baseline", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ changed: false, health: { kind: "retrying" } });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 0);
});

test("manual Refresh does not start a probe or move the cadence", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  const timerAt = poll.timerAt;
  poll.send({ type: "refresh" });
  assert.equal(poll.probes.length, 1);
  assert.equal(poll.timerAt, timerAt);
});

test("no project selected means no probes", () => {
  const poll = new FakePoller("");
  poll.advanceAnswering(60_000);
  assert.deepEqual(poll.probes, []);
});

test("a focus or show while a probe runs does not queue a second one", () => {
  const poll = new FakePoller(PROJECT, false);
  poll.answer();
  poll.send({ type: "hide" });
  // Restoring a minimized Quay sends show, then focus.
  poll.send({ type: "show", focused: true });
  poll.send({ type: "focus" });
  assert.equal(poll.probes.length, 2);
  poll.answer();
  assert.equal(poll.probes.length, 2);
});

test("a switch to the project already selected changes nothing", () => {
  const poll = new FakePoller(PROJECT);
  poll.send({ type: "switch", projectPath: PROJECT });
  poll.answer({ changed: true });
  assert.equal(poll.probes.length, 1);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

/** Quay changed something on the selected project's own repository, `o/a`, or on the one given. */
const acted = (over: Partial<Extract<PollEvent, { type: "acted" }>> = {}): PollEvent => ({
  type: "acted",
  repoPath: PROJECT,
  repo: null,
  selectedRepo: "o/a",
  ...over,
});

test("Quay's own action bumps at once, and the next changed probe only re-records the baseline (#1239)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  const { timerAt } = poll;
  poll.send(acted());
  assert.equal(poll.bumps, 1);
  assert.equal(poll.probes.length, 1, "the action starts no probe");
  assert.equal(poll.timerAt, timerAt, "and leaves the cadence alone");

  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1, "Quay's own write causes no second reload");
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 2, "a later change bumps as usual");
});

test("an action while a probe runs leaves the probe after it as the baseline too (#1239)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  // This probe may have read GitHub before the write, so it cannot stand in for the baseline.
  poll.send(acted());
  poll.answer({ changed: false });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 2);
});

test("a failed probe after an action leaves the next successful one as the baseline (#1239)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.send(acted());
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: { kind: "retrying" } });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

test("an action on another repository bumps, but the selected project's next change still does too (#1239)", () => {
  for (const elsewhere of [acted({ repoPath: OTHER }), acted({ repo: "o/other" }), acted({ repo: "o/a", selectedRepo: null })]) {
    const poll = new FakePoller(PROJECT);
    poll.answer();
    poll.send(elsewhere);
    assert.equal(poll.bumps, 1);
    poll.advance(FOCUSED_POLL_MS);
    poll.answer({ changed: true });
    assert.equal(poll.bumps, 2);
  }
});

test("an action that names the selected project's repository by owner/name records the baseline too (#1239)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.send(acted({ repo: "O/A" }));
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});
