/// <reference types="node" />
// Hook tests for the pie's selected pull request (#1239): it follows `githubChangeSeq`, keeps its
// last answer when a reload fails, and never lets an older answer replace a newer one. GitHub is
// reached through Tauri's `invoke`, the out-of-process boundary these tests fake.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { SelectedPullRequest } from "./useSelectedPullRequest.ts";

const { useSelectedPullRequest } = await import("./useSelectedPullRequest.ts");

afterEach(async () => {
  await unmount();
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
});

let selected: SelectedPullRequest | null = null;
let forget: () => void = () => {};
const Probe = ({ number, changeSeq }: { number: number; changeSeq: number }) => {
  ({ selected, forget } = useSelectedPullRequest({ repoPath: "E:/alpha", repo: null, number }, changeSeq));
  return null;
};
const draw = (changeSeq: number, number = 12) => mount(createElement(Probe, { number, changeSeq }));
const title = () => selected?.pr.title ?? null;

/** Holds every read until the test answers it, in the order they were made. */
function heldReads() {
  const held: { resolve: (value: unknown) => void; reject: (reason: unknown) => void }[] = [];
  fakeInvoke(() => new Promise((resolve, reject) => held.push({ resolve, reject })));
  return {
    held,
    answer: (index: number, text: string) => act(async () => held[index].resolve({ title: text })),
    fail: (index: number) => act(async () => held[index].reject(new Error("gh did not answer within 20 s"))),
  };
}

test("a GitHub change reads the selected pull request again, showing the last answer until then", async () => {
  const gh = heldReads();
  await draw(0);
  await gh.answer(0, "Before");
  assert.equal(title(), "Before");
  await draw(0);
  assert.equal(gh.held.length, 1, "no bump, no read");
  await draw(1);
  assert.equal(gh.held.length, 2);
  assert.equal(title(), "Before");
  await gh.answer(1, "After");
  assert.equal(title(), "After");
});

test("a reload that fails keeps the last answer, but a first read that fails gives none", async () => {
  const gh = heldReads();
  await draw(0);
  await gh.answer(0, "Before");
  await draw(1);
  await gh.fail(1);
  assert.equal(title(), "Before");
  await draw(1, 13);
  assert.equal(title(), null, "another pull request never shows the earlier one's answer");
  await gh.fail(2);
  assert.equal(title(), null);
});

test("an older read that answers late never replaces a newer one", async () => {
  const gh = heldReads();
  await draw(0);
  await draw(1);
  await gh.answer(1, "Newer");
  await gh.answer(0, "Older");
  assert.equal(title(), "Newer");
});

test("once forgotten, as after its merge, the pull request stays gone until a read answers", async () => {
  const gh = heldReads();
  await draw(0);
  await gh.answer(0, "Open");
  await act(async () => forget());
  await draw(1);
  assert.equal(title(), null);
  await gh.fail(1);
  assert.equal(title(), null, "a failed reload does not bring the open pull request back");
  await draw(2);
  await gh.answer(2, "Merged");
  assert.equal(title(), "Merged");
});
