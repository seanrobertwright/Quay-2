/// <reference types="node" />
// No test passes a whole element to an equality assert (#1013): when one fails, node prints both
// values, and printing a happy-dom element walks the whole document, so a failing assert can use
// gigabytes instead of failing. Read from the project's own ESLint configuration; each fixture is
// source linted as if it were a test file at the path it names, since lint over the code itself must pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ESLint } from "eslint";

const eslint = new ESLint();

const WHOLE_ELEMENT =
  "Compare a boolean or a text, such as `el === null` or `el?.textContent`, not a whole element: a failing assert prints both values, and printing a happy-dom element walks the whole document.";

/** What `no-restricted-syntax` says of `source` as a file at `path`, one message per problem. */
async function problems(path: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath: path });
  return result.messages.filter((message) => message.ruleId === "no-restricted-syntax").map((message) => message.message);
}

// One test path under each boundary block, since each block lists its own restrictions.
const TEST_PATHS = [
  "src/slices/praxis-builder/hostList.test.ts",
  "src/slices/cards/QuayCard.test.ts",
  "src/slices/parts/Pill.test.ts",
  "src/slices/surface/a2ui/catalog.test.ts",
];

const REFUSED = [
  "assert.equal(button.parentElement, document.body);",
  "assert.equal(button.lastElementChild, button);",
  "t.assert.equal(document.activeElement, button);",
  'assert.deepEqual(root.getElementsByTagName("li"), []);',
  'assert.equal(document.querySelector(\'[role="dialog"]\'), null);',
  "assert.equal(document.activeElement, button);",
  "assert.equal(button, document.activeElement);",
  'assert.strictEqual(root.getElementById("x"), null, "gone");',
  'assert.notEqual(button.closest("[inert]"), null);',
  'assert.deepEqual(root.querySelectorAll("li"), []);',
  'assert.equal(row?.querySelector("button"), null);',
  "assert.equal(document?.activeElement, button);",
];

test("lint refuses a whole element queried or focused in an equality assert in a test", async () => {
  for (const path of TEST_PATHS) {
    for (const line of REFUSED) {
      const source = `import assert from "node:assert/strict";\nexport function check(t: { assert: typeof assert }, root: Document, button: HTMLElement, row?: HTMLElement) {\n  ${line}\n}\n`;
      assert.deepEqual(await problems(path, source), [WHOLE_ELEMENT], `${line} in ${path}`);
    }
  }
});

test("lint allows a boolean or a text compared in place of the element, and the same assert outside a test", async () => {
  const allowed = [
    'assert.equal(document.querySelector(\'[role="dialog"]\') === null, true);',
    "assert.equal(document.activeElement === button, true);",
    'assert.equal(document.querySelector("h1")?.textContent, "Hosts");',
    "assert.equal(document.activeElement?.id, \"run\", \"focus is on Run\");",
    'assert.ok(document.querySelector("h1"));',
  ];
  for (const line of allowed) {
    const source = `import assert from "node:assert/strict";\nexport function check(button: HTMLElement) {\n  ${line}\n}\n`;
    assert.deepEqual(await problems("src/slices/praxis-builder/hostList.test.ts", source), [], line);
  }
  const source = 'import assert from "node:assert/strict";\nexport const check = () => assert.equal(document.querySelector("h1"), null);\n';
  assert.deepEqual(await problems("src/slices/praxis-builder/hostList.ts", source), []);
});

test("a test file keeps its boundary's import restrictions beside the whole-element one", async () => {
  const source = 'import { A2uiSurface } from "../surface/a2ui/A2uiSurface.tsx";\nexport const surface = A2uiSurface;\n';
  assert.deepEqual(await problems("src/slices/cards/QuayCard.test.ts", source), [
    "Quay's cards may not import the A2UI module: no agent content reaches a path that acts.",
  ]);
});
