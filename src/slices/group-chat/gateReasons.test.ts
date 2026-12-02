/// <reference types="node" />
// The gate's action bar says a reason every off action shares once, and keeps each action's own
// reason beside it when they differ.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedReason } from "./gateReasons.ts";

const on = { enabled: true, reason: null };
const off = (reason: string | null) => ({ enabled: false, reason });

test("a reason is shared when at least two actions are off and every off action gives it", () => {
  const table: [string, { enabled: boolean; reason: string | null }[], string | null][] = [
    ["every action off for one reason", [off("Pick first."), off("Pick first."), off("Pick first.")], "Pick first."],
    ["two off for one reason, the rest on", [on, off("Pick first."), off("Pick first.")], "Pick first."],
    ["off for different reasons", [off("Pick first."), off("Budget reached.")], null],
    ["one action off", [on, off("Budget reached.")], null],
    ["an off action with no reason", [off("Pick first."), off(null)], null],
    ["every action on", [on, on], null],
  ];
  for (const [name, actions, shared] of table) assert.equal(sharedReason(actions), shared, name);
});
