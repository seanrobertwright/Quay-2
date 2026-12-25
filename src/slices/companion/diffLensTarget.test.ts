/// <reference types="node" />
// Which pull request the diff lens opens on (#640): the companion header, the Files detail and
// chord `d` all ask `diffLensFor`; with no pull request, chord `d` falls back to the Diff Inspector.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diffLensFor } from "./diffLensTarget.ts";

test("the lens opens on the pull request, in the terminal's repository, on the file asked for", () => {
  const pullRequest = { repo: "o/r", number: 12 };
  assert.deepEqual(diffLensFor("a", "E:/alpha", pullRequest, "src/a.ts"), {
    terminalId: "a",
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 12,
    file: "src/a.ts",
  });
  assert.equal(diffLensFor("a", "E:/alpha", pullRequest)?.file, null);
});

test("with no pull request there is no diff lens", () => {
  assert.equal(diffLensFor("a", "E:/alpha", null), null);
  assert.equal(diffLensFor("a", "E:/alpha", undefined), null);
});
