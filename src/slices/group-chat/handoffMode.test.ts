/// <reference types="node" />
// The remembered permission mode of a handoff (P27), over a storage in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import { HANDOFF_SKIP_KEY, MAX_SKIP_PROJECTS, rememberHandoffMode, rememberedHandoffMode } from "./handoffMode.ts";

const ALPHA = { folder: "E:/Projects/alpha", projectFolder: "E:/Projects/alpha" };
const BETA = { folder: "E:/Projects/beta", projectFolder: "E:/Projects/beta" };

test("a project starts on Interactive Approvals until a handoff in it used Skip", () => {
  const storage = memoryStorage();
  assert.equal(rememberedHandoffMode(storage, ALPHA), "normal");
  rememberHandoffMode(storage, ALPHA, "normal");
  assert.equal(rememberedHandoffMode(storage, ALPHA), "normal");
  rememberHandoffMode(storage, ALPHA, "skip");
  assert.equal(rememberedHandoffMode(storage, ALPHA), "skip");
});

test("each project has its own mode, and a handoff on Interactive Approvals takes its project off Skip", () => {
  const storage = memoryStorage();
  rememberHandoffMode(storage, ALPHA, "skip");
  assert.equal(rememberedHandoffMode(storage, BETA), "normal");
  rememberHandoffMode(storage, BETA, "skip");
  rememberHandoffMode(storage, ALPHA, "normal");
  assert.deepEqual([rememberedHandoffMode(storage, ALPHA), rememberedHandoffMode(storage, BETA)], ["normal", "skip"]);
});

test("a project's worktrees share its mode, whichever slashes its path is written with", () => {
  const storage = memoryStorage();
  rememberHandoffMode(storage, { folder: "E:/Projects/alpha/.wt/one", projectFolder: "e:\\Projects\\alpha\\" }, "skip");
  assert.equal(rememberedHandoffMode(storage, { folder: "E:/Projects/alpha/.wt/two", projectFolder: "E:/Projects/alpha" }), "skip");
  assert.equal(rememberedHandoffMode(storage, ALPHA), "skip");
});

test("a room with no project goes by its own folder", () => {
  const storage = memoryStorage();
  rememberHandoffMode(storage, { folder: "E:/loose", projectFolder: null }, "skip");
  assert.equal(rememberedHandoffMode(storage, { folder: "E:/loose", projectFolder: null }), "skip");
  assert.equal(rememberedHandoffMode(storage, { folder: "E:/other", projectFolder: null }), "normal");
});

test("a project handed off twice on Skip is stored once", () => {
  const storage = memoryStorage();
  rememberHandoffMode(storage, ALPHA, "skip");
  rememberHandoffMode(storage, ALPHA, "skip");
  assert.equal(storage.getItem(HANDOFF_SKIP_KEY), '["e:/Projects/alpha"]');
});

test("a damaged stored value reads as Interactive Approvals and can be written over", () => {
  for (const damaged of ["", "{", "null", '"e:/Projects/alpha"', '{"e:/Projects/alpha":"skip"}', "[7]"]) {
    const storage = memoryStorage({ [HANDOFF_SKIP_KEY]: damaged });
    assert.equal(rememberedHandoffMode(storage, ALPHA), "normal", damaged);
    rememberHandoffMode(storage, ALPHA, "skip");
    assert.equal(rememberedHandoffMode(storage, ALPHA), "skip", damaged);
  }
});

test("a storage that refuses the write does not fail the handoff", () => {
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.doesNotThrow(() => rememberHandoffMode(full, ALPHA, "skip"));
});

test("a stored list keeps its paths when another entry is damaged", () => {
  assert.equal(rememberedHandoffMode(memoryStorage({ [HANDOFF_SKIP_KEY]: '["e:/Projects/alpha",7]' }), ALPHA), "skip");
});

test("past the cap the project longest without a Skip handoff goes back to Interactive Approvals", () => {
  const storage = memoryStorage();
  const project = (i: number) => ({ folder: `E:/p/${i}`, projectFolder: `E:/p/${i}` });
  for (let i = 0; i < MAX_SKIP_PROJECTS; i++) rememberHandoffMode(storage, project(i), "skip");
  rememberHandoffMode(storage, project(0), "skip");
  rememberHandoffMode(storage, ALPHA, "skip");
  assert.deepEqual(
    [project(0), project(1), project(2), ALPHA].map((room) => rememberedHandoffMode(storage, room)),
    ["skip", "normal", "skip", "skip"]
  );
});
