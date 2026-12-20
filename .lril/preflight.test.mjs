// When the lril preflight decides a ticket needs agy, and how it reads `agy usage --json`.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { agyReason, agyTutorials, readUsage } from "./preflight.mjs";

const repo = resolve(import.meta.dirname, "..");

describe("agyTutorials", () => {
  test("finds the tutorials whose page lists the Antigravity CLI as a prerequisite", () => {
    assert.deepEqual(agyTutorials(repo), ["polyglot-trio"]);
  });
});

describe("agyReason", () => {
  const tutorials = ["polyglot-trio"];

  test("a ticket that says agy, Antigravity or an agy pane needs agy", () => {
    assert.match(agyReason("Sign in to agy first.", tutorials), /mentions "agy"/);
    assert.match(agyReason("Drive the Antigravity CLI.", tutorials), /mentions "Antigravity"/);
    assert.match(agyReason("Wait for `agy-planner` to read Ready.", tutorials), /mentions "agy"/);
  });

  test("a ticket that names a tutorial which uses agy needs agy", () => {
    assert.match(agyReason("Retake the 9 stills of `polyglot-trio`.", tutorials), /polyglot-trio tutorial/);
    assert.match(agyReason("See docs/tutorials/swarm/polyglot-trio/index.md", tutorials), /polyglot-trio tutorial/);
  });

  test("a ticket without those does not, even with agy inside a longer word", () => {
    assert.equal(agyReason("Fold the companion in `swarm/first-swarm`; the strategy is unchanged.", tutorials), undefined);
    assert.equal(agyReason("Retake `polyglot-trio-extra`.", tutorials), undefined);
  });
});

describe("readUsage", () => {
  const signedIn = JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models" }] } } });

  test("a SUCCESS report with quota groups is a signed-in agy", () => {
    assert.deepEqual(readUsage({ code: 0, stdout: signedIn, timedOut: false }), { state: "ok" });
    assert.deepEqual(readUsage({ code: 0, stdout: `starting\n${signedIn}\n`, timedOut: false }), { state: "ok" });
  });

  test("agy's own error is the evidence when it does not answer for an account", () => {
    const stdout = JSON.stringify({ status: "ERROR", error: "not logged in " });
    assert.deepEqual(readUsage({ code: 1, stdout, timedOut: false }), { state: "failed", evidence: "not logged in" });
  });

  test("an agy that cannot be started is missing, not signed out", () => {
    assert.deepEqual(readUsage({ code: 1, stdout: "", timedOut: false, spawnError: "ENOENT" }), {
      state: "missing",
      evidence: "agy could not be started (ENOENT)",
    });
  });

  test("a timeout, or output that is not a report, is a failure", () => {
    assert.equal(readUsage({ code: 1, stdout: "", timedOut: true }).state, "failed");
    assert.deepEqual(readUsage({ code: 1, stdout: "Waiting for Google OAuth", timedOut: false }), {
      state: "failed",
      evidence: "agy usage exited with code 1",
    });
  });

  test("exit 2 with no report is an agy older than the usage command", () => {
    assert.deepEqual(readUsage({ code: 2, stdout: "unknown command", timedOut: false }), { state: "unsupported" });
  });
});
