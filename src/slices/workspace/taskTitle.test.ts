/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { taskTitle } from "./taskTitle.ts";

/** Prompts that title nothing, the first as Rust types it, and prompts that are titles. Rust's `return_tests` hold them too. */
const vectors: { title_nothing: string[]; titles: string[]; prompt_titles: [string, string][] } = JSON.parse(
  readFileSync(new URL("../../../src-tauri/src/slices/surface/typed_line.vectors.json", import.meta.url), "utf8"),
);

test("a turn's prompt titles its terminal by its first line", () => {
  assert.equal(taskTitle("  Fix the login bug\nmore detail"), "Fix the login bug");
  assert.equal(taskTitle("Review every open pull request and label it"), "Review every open pull request a");
  assert.equal(taskTitle(" \n"), "");
});

test("a message titles the terminal it reaches, without its peer prefix", () => {
  assert.equal(taskTitle("[Peer agent (asker)]: Read package.json"), "Read package.json");
  assert.equal(taskTitle("Read package.json"), "Read package.json");
});

test("a surface's answer that Quay typed in titles nothing", () => {
  assert.ok(vectors.title_nothing.length > 0);
  for (const prompt of vectors.title_nothing) {
    assert.equal(taskTitle(prompt), "", prompt);
  }
});

test("a prompt that only mentions a surface is a title", () => {
  assert.ok(vectors.titles.length > 0);
  for (const prompt of vectors.titles) {
    assert.equal(taskTitle(prompt), prompt);
  }
});

test("a pasted, peer or long prompt gives the title Rust's task_title gives it", () => {
  assert.ok(vectors.prompt_titles.length > 0);
  for (const [prompt, title] of vectors.prompt_titles) {
    assert.equal(taskTitle(prompt), title, prompt);
  }
});
