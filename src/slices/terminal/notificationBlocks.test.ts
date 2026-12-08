/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { notificationBlocks } from "./types.ts";

test("each of the five types that need the operator blocks the agent", () => {
  for (const kind of [
    "permission_prompt",
    "elicitation_dialog",
    "elicitation_url_dialog",
    "quota_auto_resume_stale",
    "agent_needs_input",
  ]) {
    assert.ok(notificationBlocks(kind), kind);
  }
});

test("an informational type doesn't block the agent", () => {
  for (const kind of ["idle_prompt", "auth_success", "elicitation_response", "quota_auto_resume_fired"]) {
    assert.ok(!notificationBlocks(kind), kind);
  }
});

test("a type Quay doesn't know doesn't block the agent", () => {
  assert.ok(!notificationBlocks("something_new"));
});

test("a missing or malformed type doesn't block the agent", () => {
  for (const kind of [undefined, null, 7]) {
    assert.ok(!notificationBlocks(kind), String(kind));
  }
});
