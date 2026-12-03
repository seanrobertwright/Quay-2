/// <reference types="node" />
// No code asks or tells the operator through `window.confirm`, `window.alert` or `window.prompt`
// (#1008): the dialog plugin replaces `window.confirm` with an async function, so a caller that
// reads its answer as a boolean goes ahead unasked, and its `window.alert` shows nothing. Read from the project's own ESLint configuration; each fixture is
// source linted as if it were a file at the path it names, since lint over the code itself must pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ESLint } from "eslint";

const eslint = new ESLint();

/** How many problems lint finds in `source` as a file at `path`. */
async function problemCount(path: string, source: string): Promise<number> {
  const [result] = await eslint.lintText(source, { filePath: path });
  return result.messages.length;
}

const PATHS = ["src/App.tsx", "src/slices/rail/ProjectsPanel.tsx", "src/slices/archon/ArchonRunMonitor.tsx", "src/slices/cards/QuayCard.tsx"];

for (const name of ["confirm", "alert", "prompt"]) {
  test(`lint refuses a call to ${name}, bare or through window, globalThis or self`, async () => {
    for (const path of PATHS) {
      for (const call of [`${name}("Remove it?")`, `window.${name}("Remove it?")`, `globalThis.${name}("Remove it?")`, `self.${name}("Remove it?")`]) {
        assert.equal(await problemCount(path, `export const answer = ${call};\n`), 1, `${call} in ${path}`);
      }
    }
  });
}

test("lint allows a local function or method of the same name", async () => {
  const source = [
    'import { dialogs } from "./dialogs.ts";',
    "export function run(confirm: (q: string) => boolean, prompt: { text: string }, toggleKey: { prompt: (k: string) => string }) {",
    '  return [confirm("Remove it?"), prompt.text, toggleKey.prompt("a"), dialogs.confirm({ title: "x" })];',
    "}",
    "",
  ].join("\n");
  assert.equal(await problemCount("src/slices/rail/ProjectsPanel.tsx", source), 0);
});
