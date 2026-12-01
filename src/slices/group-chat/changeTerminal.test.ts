// Which terminal View the change opens Topos through: one whose folder is the room's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changeTerminalOf } from "./changeTerminal.ts";

const TERMINALS = [
  { id: "t-beta", project_path: "E:/Projects/beta" },
  { id: "t-alpha-1", project_path: "E:/Projects/alpha" },
  { id: "t-alpha-2", project_path: "E:\\Projects\\alpha" },
];

test("the terminal View the change opens Topos through is one in the room's folder, the selected one when it is there", () => {
  const cases: [string, string | null, string, string | null][] = [
    ["the selected terminal is in the folder", "t-alpha-2", "E:/Projects/alpha", "t-alpha-2"],
    ["the selected terminal is in another folder", "t-beta", "E:/Projects/alpha", "t-alpha-1"],
    ["no terminal is selected", null, "E:/Projects/alpha", "t-alpha-1"],
    ["no terminal is in the folder", "t-beta", "E:/Projects/gamma", null],
  ];
  for (const [name, selected, folder, expected] of cases) {
    assert.equal(changeTerminalOf(TERMINALS, selected, folder), expected, name);
  }
});
