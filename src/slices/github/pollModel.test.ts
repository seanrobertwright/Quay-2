// The shared GitHub poll's decisions, driven through a fake clock: cadence by window state, immediate
// probes, skipped ticks, baselines after a switch, stale answers, trouble states with their backoff,
// the Polling marker and what a screen reader hears.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatShortClock } from "../../lib/dates.ts";
import {
  FOCUSED_POLL_MS,
  VISIBLE_POLL_MS,
  initialPollState,
  markerText,
  markerTooltip,
  pollMarker,
  pollStep,
  pollTrouble,
  POLL_TOOLTIP,
  type PollEvent,
  type PollHealth,
  type PollState,
  type ProbeAnswer,
} from "./pollModel.ts";

const PROJECT = "E:/repo/a";
const OTHER = "E:/repo/b";
const FAILED: PollHealth = { kind: "retrying", reason: null };
const NO_REMOTE: PollHealth = { kind: "noRemote" };
/** The marker `state` shows; it fails the test when none shows. */
const shownMarker = (state: PollState) => {
  const marker = pollMarker(state);
  assert.ok(marker, "a marker shows");
  return marker;
};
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
  /** Everything a screen reader was told, in order. */
  heard: string[] = [];
  /** How many times a check succeeded after trouble. */
  recoveries = 0;
  /** The project path of every look for a GitHub remote that asks GitHub nothing, in order. */
  looks: string[] = [];

  constructor(projectPath: string, focused = true) {
    this.state = initialPollState(focused ? "focused" : "visible");
    this.send({ type: "switch", projectPath });
  }

  send(event: PollEvent) {
    const step = pollStep(this.state, event);
    this.state = step.state;
    if (step.probe) this.probes.push(this.state.projectPath);
    if (step.bump) this.bumps++;
    if (step.announce) this.heard.push(step.announce);
    if (step.lookForRemote) this.looks.push(this.state.projectPath);
    if (step.recovered) this.recoveries++;
    if (step.delay !== "keep") this.timerAt = step.delay === null ? null : this.now + step.delay;
  }

  /** Moves the clock on, firing the timer each time it comes due. A timer that never moves on fails the test. */
  advance(ms: number) {
    const end = this.now + ms;
    let fired = 0;
    while (this.timerAt !== null && this.timerAt <= end) {
      assert.ok(++fired <= 1000, "the timer keeps coming due");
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
    let fired = 0;
    while (this.timerAt !== null && this.timerAt <= end) {
      assert.ok(++fired <= 1000, "the timer keeps coming due");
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
  assert.deepEqual(shownMarker(poll.state), { kind: "checking" });
  assert.equal(last(poll.probes), OTHER);
  poll.answer({ changed: true });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

test("the marker reads checking until the first probe, then the last successful check's clock time", () => {
  const poll = new FakePoller(PROJECT);
  assert.equal(markerText(shownMarker(poll.state)), "Polling · checking…");
  poll.now = 1_000_000;
  poll.answer();
  assert.deepEqual(shownMarker(poll.state), { kind: "checked", at: 1_000_000 });
  assert.equal(markerText(shownMarker(poll.state)), `Polling · checked ${formatShortClock(1_000_000)}`);

  // A 304 counts: an unchanged answer moves the time on.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: false });
  assert.deepEqual(shownMarker(poll.state), { kind: "checked", at: 1_000_000 + FOCUSED_POLL_MS });

  // A failed probe leaves the checked time where it was.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: FAILED });
  assert.equal(markerText(shownMarker(poll.state)), `Polling · checked ${formatShortClock(1_000_000 + FOCUSED_POLL_MS)} · retrying`);

  poll.send({ type: "switch", projectPath: OTHER });
  assert.equal(markerText(shownMarker(poll.state)), "Polling · checking…");
});

test("a failed baseline probe leaves the next successful one as the baseline", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ changed: false, health: FAILED });
  poll.advance(30_000);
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
  for (const changed of [true, false]) {
    const poll = new FakePoller(PROJECT);
    poll.answer();
    poll.send(acted());
    poll.advance(FOCUSED_POLL_MS);
    poll.answer({ health: FAILED });
    poll.advance(30_000);
    poll.answer({ changed });
    // The one bump is the action's reload asked for again (#1238), whatever the baseline answers.
    assert.equal(poll.bumps, 2);
    poll.advance(FOCUSED_POLL_MS);
    poll.answer({ changed: false });
    assert.equal(poll.bumps, 2);
  }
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

/** The gaps, in ms, between the answers of the next `n` checks, each answered at once with `health`. */
function waits(poll: FakePoller, health: PollHealth, n: number): number[] {
  const gaps: number[] = [];
  for (let i = 0; i < n; i++) {
    poll.answer({ health });
    const from = poll.now;
    const before = poll.probes.length;
    assert.ok(poll.timerAt !== null, "a check is due");
    poll.advance(poll.timerAt - poll.now);
    assert.equal(poll.probes.length, before + 1);
    gaps.push(poll.now - from);
  }
  return gaps;
}

test("a failed check backs off 30 s, 60 s, 120 s, then every 5 min, and one success returns to the normal cadence (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  assert.deepEqual(waits(poll, FAILED, 5), [30_000, 60_000, 120_000, 300_000, 300_000]);
  poll.answer();
  assert.equal(poll.timerAt, poll.now + FOCUSED_POLL_MS);
  poll.advance(FOCUSED_POLL_MS);
  // The backoff starts over after a success.
  assert.deepEqual(waits(poll, FAILED, 2), [30_000, 60_000]);
});

const LIMITED: PollHealth = { kind: "rateLimited", untilMs: null, reason: "API rate limit exceeded for user ID 1." };

test("a rate limit with a stated wait pauses until exactly then, with no checks in between (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  const until = poll.now + 17 * 60_000 + 321;
  poll.answer({ health: { ...LIMITED, untilMs: until } });
  assert.equal(markerText(shownMarker(poll.state)), `Paused by GitHub rate limit · until ${formatShortClock(until)}`);
  poll.advance(until - poll.now - 1);
  assert.equal(poll.probes.length, 2);
  poll.advance(1);
  assert.equal(poll.probes.length, 3);
  poll.answer();
  assert.deepEqual(shownMarker(poll.state), { kind: "checked", at: until });
  assert.equal(poll.timerAt, until + FOCUSED_POLL_MS);
});

test("a rate limit with no stated wait waits 60 s, then doubles up to 5 min (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: LIMITED });
  assert.equal(markerText(shownMarker(poll.state)), `Paused by GitHub rate limit · retrying ${formatShortClock(60_000)}`);
  poll.advance(60_000);
  assert.deepEqual(waits(poll, LIMITED, 4), [120_000, 240_000, 300_000, 300_000]);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  assert.deepEqual(waits(poll, LIMITED, 2), [60_000, 120_000]);
});

test("a stated wait that is already over, or longer than a timer can run, counts as none stated (#1238)", () => {
  for (const untilMs of [0, 5_000, 1e18]) {
    const poll = new FakePoller(PROJECT);
    poll.now = 5_000;
    assert.deepEqual(waits(poll, { ...LIMITED, untilMs }, 2), [60_000, 120_000], String(untilMs));
  }
});

test("a failed check after a rate limit, and the other way round, starts its own backoff (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  assert.deepEqual(waits(poll, FAILED, 2), [30_000, 60_000]);
  assert.deepEqual(waits(poll, LIMITED, 2), [60_000, 120_000]);
  assert.deepEqual(waits(poll, FAILED, 1), [30_000]);
});

test("focus, show, blur, hide and Refresh do not cut a backoff wait short (#1238)", () => {
  for (const health of [FAILED, LIMITED, { ...LIMITED, untilMs: 60_000 }]) {
    const poll = new FakePoller(PROJECT);
    poll.answer({ health });
    const due = poll.timerAt;
    for (const event of [
      { type: "blur" },
      { type: "focus" },
      { type: "refresh" },
      { type: "hide" },
      { type: "show", focused: false },
      { type: "focus" },
    ] satisfies PollEvent[]) {
      poll.advance(1_000);
      poll.send(event);
      assert.equal(poll.probes.length, 1, event.type);
      assert.equal(poll.timerAt, due, event.type);
    }
    assert.ok(due !== null);
    poll.advance(due - poll.now);
    assert.equal(poll.probes.length, 2);
  }
});

test("a wait that ends while Quay is hidden checks nothing until Quay shows again (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: FAILED });
  poll.send({ type: "hide" });
  poll.advance(10 * 60_000);
  assert.equal(poll.probes.length, 1);
  assert.equal(poll.timerAt, null);
  poll.send({ type: "show", focused: true });
  assert.equal(poll.probes.length, 2);
  poll.answer();
  assert.equal(poll.timerAt, poll.now + FOCUSED_POLL_MS);
});

const DENIED: PollHealth = { kind: "stopped", reason: "Resource protected by organization SAML enforcement. You must grant your token access." };

test("a permission error stops polling, and the marker says why in a few words (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: DENIED });
  assert.equal(markerText(shownMarker(poll.state)), "Polling stopped · Resource protected by organization SAML enforcement");
  assert.equal(poll.timerAt, null);
  poll.send({ type: "blur" });
  poll.advance(24 * 60 * 60_000);
  assert.equal(poll.probes.length, 1);
});

test("a stopped poll restarts on Refresh, a project switch or a return to the front (#1238)", () => {
  const restarts: PollEvent[][] = [
    [{ type: "refresh" }],
    [{ type: "switch", projectPath: OTHER }],
    [{ type: "blur" }, { type: "focus" }],
    [{ type: "hide" }, { type: "show", focused: false }],
  ];
  for (const events of restarts) {
    const poll = new FakePoller(PROJECT);
    poll.answer({ health: DENIED });
    events.forEach((event) => poll.send(event));
    const name = events.map((e) => e.type).join();
    assert.equal(poll.probes.length, 2, name);
    poll.answer();
    assert.equal(shownMarker(poll.state).kind, "checked", name);
    poll.advance(VISIBLE_POLL_MS);
    assert.ok(poll.probes.length > 2, `${name}: the cadence runs again`);
  }
});

test("a restart that fails the same way stops again (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: DENIED });
  poll.send({ type: "refresh" });
  poll.send({ type: "refresh" });
  assert.equal(poll.probes.length, 2, "a second Refresh does not add a second check");
  assert.equal(shownMarker(poll.state).kind, "stopped", "the marker stays until the check answers");
  // Leaving Quay while the check runs, then its success, still leaves a running cadence.
  poll.answer({ health: DENIED });
  assert.equal(poll.timerAt, null);
  poll.send({ type: "refresh" });
  poll.send({ type: "blur" });
  poll.answer();
  assert.equal(poll.timerAt, poll.now + VISIBLE_POLL_MS);
});

test("a project switch checks at once after a failed check, but waits out a rate limit, which is the account's (#1238)", () => {
  const failed = new FakePoller(PROJECT);
  failed.answer({ health: FAILED });
  failed.send({ type: "switch", projectPath: OTHER });
  assert.deepEqual(failed.probes, [PROJECT, OTHER]);
  assert.deepEqual(shownMarker(failed.state), { kind: "checking" });

  const limited = new FakePoller(PROJECT);
  limited.answer();
  limited.advance(FOCUSED_POLL_MS);
  limited.answer({ health: { ...LIMITED, untilMs: 600_000 } });
  limited.send({ type: "switch", projectPath: OTHER });
  limited.advance(600_000 - limited.now - 1);
  assert.deepEqual(limited.probes, [PROJECT, PROJECT]);
  assert.equal(shownMarker(limited.state).kind, "paused");
  limited.advance(1);
  assert.equal(last(limited.probes), OTHER);
  limited.answer({ changed: true });
  assert.equal(limited.bumps, 0, "the new project's first check is still its baseline");
});

test("a trouble state's tooltip carries the full reason and the last checked time (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  assert.equal(markerTooltip(shownMarker(poll.state)), POLL_TOOLTIP);
  poll.answer({ health: DENIED });
  assert.equal(
    markerTooltip(shownMarker(poll.state)),
    "Resource protected by organization SAML enforcement. You must grant your token access. Not checked yet.",
  );
  poll.send({ type: "refresh" });
  poll.answer();
  assert.equal(markerTooltip(shownMarker(poll.state)), POLL_TOOLTIP);
  const checked = `Last checked ${formatShortClock(poll.now)}.`;
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: LIMITED });
  assert.equal(markerTooltip(shownMarker(poll.state)), `API rate limit exceeded for user ID 1. ${checked}`);
  poll.advance(60_000);
  poll.answer({ health: FAILED });
  assert.equal(markerTooltip(shownMarker(poll.state)), `The last check failed or timed out. ${checked}`);
});

test("a screen reader hears each change of state once, and never a healthy check or a change (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advanceAnswering(60_000);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
  assert.deepEqual(poll.heard, []);

  poll.advance(FOCUSED_POLL_MS);
  waits(poll, FAILED, 3);
  assert.deepEqual(poll.heard.splice(0), ["GitHub polling retrying"]);
  const until = poll.now + 60_000;
  waits(poll, LIMITED, 3);
  assert.deepEqual(poll.heard.splice(0), [`GitHub polling paused by rate limit until ${formatShortClock(until)}`]);
  poll.answer({ health: DENIED });
  poll.send({ type: "refresh" });
  poll.answer({ health: DENIED });
  assert.deepEqual(poll.heard.splice(0), ["GitHub polling stopped: Resource protected by organization SAML enforcement"]);
  poll.send({ type: "refresh" });
  poll.answer({ changed: true });
  assert.deepEqual(poll.heard.splice(0), ["GitHub polling resumed"]);
  poll.advanceAnswering(60_000);
  assert.deepEqual(poll.heard, []);
});

test("a switch away from trouble says nothing until the new project's check answers (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: FAILED });
  poll.send({ type: "switch", projectPath: OTHER });
  poll.answer({ health: FAILED });
  assert.deepEqual(poll.heard, ["GitHub polling retrying"]);
  poll.send({ type: "switch", projectPath: PROJECT });
  poll.answer();
  assert.deepEqual(poll.heard, ["GitHub polling retrying", "GitHub polling resumed"]);
  assert.equal(poll.recoveries, 1);
});

test("the first success after trouble counts as a recovery, even as the baseline, and no other does (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  waits(poll, FAILED, 2);
  assert.equal(poll.recoveries, 0);
  poll.answer({ changed: true });
  assert.equal(poll.recoveries, 1);
  assert.equal(poll.bumps, 0);
  poll.advanceAnswering(60_000);
  assert.equal(poll.recoveries, 1);
});

test("a change whose reloads may have failed is reloaded again once polling recovers (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
  // The views' GraphQL reads hit the rate limit, which the next check reports.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: LIMITED });
  assert.equal(poll.bumps, 1, "nothing reloads during the wait");
  poll.advance(60_000);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 2, "GitHub reports no new change, yet the views still owe the last one");

  // The reloads hit the limit again, so the change is still owed.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: LIMITED });
  poll.advance(60_000);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 3);
  poll.advanceAnswering(60_000);
  assert.equal(poll.bumps, 3, "healthy checks reload nothing");
});

test("a reload that fails after the next check already answered is asked for again too (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  // A read may run for 20 s, longer than one 15 s check apart.
  poll.advance(FOCUSED_POLL_MS);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: LIMITED });
  poll.advance(60_000);
  poll.answer();
  assert.equal(poll.bumps, 2);
});

test("a recovery reloads nothing when no change was owed, and once when it brings a change of its own (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  poll.advanceAnswering(2 * FOCUSED_POLL_MS);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: FAILED });
  poll.advance(30_000);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 1);

  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true });
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: FAILED });
  poll.advance(30_000);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 3);
});

test("a change told with trouble reloads at once, and again once polling recovers (#1241)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  // The change probe found something, then the checks probe timed out.
  poll.answer({ changed: true, health: FAILED });
  assert.equal(poll.bumps, 1);
  assert.equal(markerText(shownMarker(poll.state)), `Polling · checked ${formatShortClock(0)} · retrying`);
  poll.advance(30_000);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 2);
  poll.advanceAnswering(60_000);
  assert.equal(poll.bumps, 2);
});

test("a change told with a rate limit reloads only once the wait is over (#1241)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ changed: true, health: LIMITED });
  assert.equal(poll.bumps, 0, "GitHub has just refused, so nothing more is read");
  poll.advance(60_000);
  poll.answer({ changed: false });
  assert.equal(poll.bumps, 1);
});

test("a switch's first probe is the baseline though its checks probe failed (#1241)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ changed: true, health: FAILED });
  assert.equal(poll.bumps, 0);
  poll.advance(30_000);
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1, "this change came after the baseline");
});

test("a project with no GitHub remote stops polling and shows and says nothing, where an offline one retries (#1290)", () => {
  const without = new FakePoller(PROJECT);
  without.answer({ health: NO_REMOTE });
  assert.equal(pollMarker(without.state), null);
  assert.equal(pollTrouble(pollMarker(without.state)), null);
  assert.deepEqual(without.heard, []);
  without.advance(60 * 60_000);
  assert.deepEqual(without.probes, [PROJECT], "no timer checks it again");

  const offline = new FakePoller(PROJECT);
  offline.answer({ health: FAILED });
  assert.equal(markerText(shownMarker(offline.state)), "Polling · retrying");
  assert.equal(pollTrouble(pollMarker(offline.state))?.text, "GitHub polling retrying");
  assert.deepEqual(offline.heard, ["GitHub polling retrying"]);
  offline.advance(30_000);
  assert.deepEqual(offline.probes, [PROJECT, PROJECT]);
});

test("a project with no GitHub remote is checked again on Refresh, a switch back, focus or show, and then polls (#1290)", () => {
  const returns: [string, (poll: FakePoller) => void][] = [
    ["Refresh", (poll) => poll.send({ type: "refresh" })],
    ["focus", (poll) => (poll.send({ type: "blur" }), poll.send({ type: "focus" }))],
    ["show", (poll) => (poll.send({ type: "hide" }), poll.send({ type: "show", focused: true }))],
    [
      "a switch back",
      (poll) => {
        poll.send({ type: "switch", projectPath: OTHER });
        poll.answer();
        poll.send({ type: "switch", projectPath: PROJECT });
      },
    ],
  ];
  for (const [name, comeBack] of returns) {
    const poll = new FakePoller(PROJECT);
    poll.answer({ health: NO_REMOTE });
    poll.advance(60_000);
    const before = poll.probes.length;
    comeBack(poll);
    assert.ok(poll.probes.length > before, name);
    assert.equal(last(poll.probes), PROJECT, name);
    // A remote was added meanwhile.
    poll.answer({ changed: true });
    assert.equal(shownMarker(poll.state).kind, "checked", name);
    assert.equal(poll.bumps, 0, `${name}: the first check is the baseline`);
    const polled = poll.probes.length;
    poll.advance(FOCUSED_POLL_MS);
    assert.equal(poll.probes.length, polled + 1, `${name}: the cadence runs again`);
    assert.deepEqual(poll.heard, [], name);
  }
});

test("a project still without a GitHub remote stays quiet through each re-check, and blur starts no timer (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: NO_REMOTE });
  poll.send({ type: "blur" });
  poll.advance(60 * 60_000);
  assert.equal(poll.probes.length, 1);
  poll.send({ type: "focus" });
  assert.equal(pollMarker(poll.state), null, "nothing flashes up while the check runs");
  poll.answer({ health: NO_REMOTE });
  poll.advance(60 * 60_000);
  assert.equal(poll.probes.length, 2);
  assert.deepEqual(poll.heard, []);
});

test("reads that failed for want of a remote are tried again once one is found (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: NO_REMOTE });
  poll.send({ type: "refresh" });
  poll.answer({ changed: true });
  assert.equal(poll.recoveries, 1);
  poll.advanceAnswering(60_000);
  assert.equal(poll.recoveries, 1);
});

test("losing the remote clears trouble and the marker, and says nothing (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: FAILED });
  poll.advance(30_000);
  poll.answer({ health: NO_REMOTE });
  assert.equal(pollMarker(poll.state), null);
  assert.equal(poll.timerAt, null);
  assert.deepEqual(poll.heard, ["GitHub polling retrying"]);
});

test("trouble told before a project with no GitHub remote is told again after it, and no resumption is (#1290)", () => {
  const afterNoRemote = () => {
    const poll = new FakePoller(PROJECT);
    poll.answer({ health: FAILED });
    poll.send({ type: "switch", projectPath: OTHER });
    poll.answer({ health: NO_REMOTE });
    poll.send({ type: "switch", projectPath: PROJECT });
    return poll;
  };
  const offline = afterNoRemote();
  offline.answer({ health: FAILED });
  assert.deepEqual(offline.heard, ["GitHub polling retrying", "GitHub polling retrying"]);
  const healthy = afterNoRemote();
  healthy.answer();
  assert.deepEqual(healthy.heard, ["GitHub polling retrying"]);
});

test("the old trouble's words are cleared, so the same words are heard again later (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: FAILED });
  poll.send({ type: "switch", projectPath: OTHER });
  const step = pollStep(poll.state, { type: "answer", now: 0, answer: { projectPath: OTHER, changed: false, health: NO_REMOTE } });
  assert.equal(step.announce, "");
});

test("a change made while a polled project had no remote reloads the views once it has one again (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer();
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: NO_REMOTE });
  poll.send({ type: "focus" });
  poll.answer({ changed: true });
  assert.equal(poll.bumps, 1);
});

test("a project with no GitHub remote shows no pause, though the account's rate limit is still waited out (#1290)", () => {
  const limited = new FakePoller(PROJECT);
  limited.answer({ health: { kind: "rateLimited", untilMs: 50 * 60_000, reason: null } });
  limited.send({ type: "switch", projectPath: OTHER });
  assert.deepEqual(limited.looks, [OTHER]);
  assert.deepEqual(limited.probes, [PROJECT], "GitHub is asked nothing");
  assert.equal(shownMarker(limited.state).kind, "paused", "until the look answers");
  limited.send({ type: "looked", projectPath: OTHER, hasRemote: false });
  assert.equal(pollMarker(limited.state), null);
  limited.send({ type: "refresh" });
  limited.send({ type: "focus" });
  assert.deepEqual(limited.probes, [PROJECT], "the wait is not cut short");
  assert.deepEqual(limited.looks, [OTHER, OTHER, OTHER], "each looks again for a remote added meanwhile");

  limited.send({ type: "switch", projectPath: PROJECT });
  assert.equal(shownMarker(limited.state).kind, "paused");
  limited.advance(50 * 60_000);
  assert.deepEqual(limited.probes, [PROJECT, PROJECT]);
  limited.answer();
  assert.deepEqual(limited.heard.slice(1), ["GitHub polling resumed"]);
});

test("a look that finds a remote brings the pause back, and one for an earlier project is dropped (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: { kind: "rateLimited", untilMs: 50 * 60_000, reason: null } });
  poll.send({ type: "switch", projectPath: OTHER });
  poll.send({ type: "looked", projectPath: PROJECT, hasRemote: false });
  assert.equal(shownMarker(poll.state).kind, "paused");
  poll.send({ type: "looked", projectPath: OTHER, hasRemote: false });
  poll.send({ type: "refresh" });
  poll.send({ type: "looked", projectPath: OTHER, hasRemote: true });
  assert.equal(shownMarker(poll.state).kind, "paused");
});

test("a look that answers once the wait is over changes nothing (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: { kind: "rateLimited", untilMs: 60_000, reason: null } });
  poll.send({ type: "switch", projectPath: OTHER });
  poll.advance(60_000);
  poll.answer();
  poll.send({ type: "looked", projectPath: OTHER, hasRemote: false });
  assert.equal(shownMarker(poll.state).kind, "checked");
});

test("a switch away from a project with no GitHub remote shows the new project's check (#1290)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: NO_REMOTE });
  poll.send({ type: "switch", projectPath: OTHER });
  assert.deepEqual(shownMarker(poll.state), { kind: "checking" });
  poll.answer();
  assert.equal(shownMarker(poll.state).kind, "checked");
});

test("the status bar's item names the state and what pressing it does, and is absent while healthy (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  assert.equal(pollTrouble(shownMarker(poll.state)), null);
  poll.answer();
  assert.equal(pollTrouble(shownMarker(poll.state)), null);
  poll.advance(FOCUSED_POLL_MS);
  poll.answer({ health: FAILED });
  const checked = formatShortClock(poll.now - FOCUSED_POLL_MS);
  assert.deepEqual(pollTrouble(shownMarker(poll.state)), {
    dotClass: "bg-[#d29922]",
    text: "GitHub polling retrying",
    tooltip: `Polling · checked ${checked} · retrying`,
  });
  poll.advance(30_000);
  poll.answer({ health: LIMITED });
  assert.deepEqual(pollTrouble(shownMarker(poll.state)), {
    dotClass: "bg-[#d29922]",
    text: `GitHub polling paused by rate limit until ${formatShortClock(poll.now + 60_000)}`,
    tooltip: `Paused by GitHub rate limit · retrying ${formatShortClock(poll.now + 60_000)}`,
  });
  poll.advance(60_000);
  poll.answer({ health: { kind: "stopped", reason: "not signed in. Run gh auth login in a terminal." } });
  assert.deepEqual(pollTrouble(shownMarker(poll.state)), {
    dotClass: "bg-[#f85149]",
    text: "GitHub polling stopped: not signed in",
    tooltip: "Polling stopped · not signed in",
  });
});

test("a long reason with no sentence to stop at is cut short in the marker (#1238)", () => {
  const poll = new FakePoller(PROJECT);
  poll.answer({ health: { kind: "stopped", reason: "x".repeat(200) } });
  assert.equal(markerText(shownMarker(poll.state)), `Polling stopped · ${"x".repeat(59)}…`);
});
