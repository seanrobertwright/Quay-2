/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GitWorktree } from "../git/types.ts";
import { removeProjectSafely } from "./projectRemoval.ts";
import { projectFolders } from "./projectFolder.ts";

const worktree = (path: string, is_main = false) => ({ path, is_main }) as GitWorktree;

test("a project's folders are the project and each worktree other than the main one", () => {
  const folders = projectFolders("E:/repo", [worktree("E:/repo", true), worktree("E:/repo/.wt/fix"), worktree("e:\\repo\\")]);
  assert.deepEqual(folders, ["E:/repo", "E:/repo/.wt/fix"]);
});

test("a project's live Group chats stop before its removal is saved", async () => {
  const calls: string[] = [];
  const saved = await removeProjectSafely({
    stopRooms: async () => void calls.push("stop rooms"),
    save: async () => {
      calls.push("save");
      return "saved";
    },
  });
  assert.equal(saved, "saved");
  assert.deepEqual(calls, ["stop rooms", "save"]);
});

test("when its Group chats can't be stopped, the removal is not saved and the error is thrown", async () => {
  const calls: string[] = [];
  await assert.rejects(
    removeProjectSafely({
      stopRooms: async () => {
        throw new Error("This room is already over");
      },
      save: async () => void calls.push("save"),
    }),
    /already over/,
  );
  assert.deepEqual(calls, []);
});
