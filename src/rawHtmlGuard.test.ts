/// <reference types="node" />
// No non-test frontend source file may use `dangerouslySetInnerHTML` or `.innerHTML`: untrusted
// strings must render through React elements or `textContent` so they cannot inject HTML. Read
// from the project's own ESLint configuration; each fixture is source linted as if it were a file
// at the path it names, since lint over the code itself must pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ESLint } from "eslint";

const eslint = new ESLint();

const NO_RAW_HTML =
  "Never use dangerouslySetInnerHTML or .innerHTML in frontend source: render through React elements or textContent so untrusted input cannot inject HTML.";

/** What `no-restricted-syntax` says of `source` as a file at `path`, one message per problem. */
async function problems(path: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath: path });
  return result.messages
    .filter((message) => message.ruleId === "no-restricted-syntax")
    .map((message) => message.message);
}

// One source path under each boundary block, since each block lists its own restrictions.
const SOURCE_PATHS = [
  "src/App.tsx",
  "src/slices/cards/QuayCard.tsx",
  "src/slices/parts/Pill.tsx",
  "src/slices/surface/a2ui/A2uiSurface.tsx",
];

const TEST_PATHS = [
  "src/slices/praxis-builder/hostList.test.ts",
  "src/slices/cards/QuayCard.test.ts",
  "src/slices/parts/Pill.test.ts",
  "src/slices/surface/a2ui/catalog.test.ts",
];

const REFUSED_SNIPPETS = [
  'export const View = ({ html }: { html: string }) => <div dangerouslySetInnerHTML={{ __html: html }} />;\n',
  'import { createElement } from "react";\nexport const make = (html: string) => createElement("div", { dangerouslySetInnerHTML: { __html: html } });\n',
  'export function setRaw(el: HTMLElement, html: string) {\n  el.innerHTML = html;\n}\n',
  'export function readRaw(el: HTMLElement | null) {\n  return el?.innerHTML;\n}\n',
  'export function setBracket(el: HTMLElement, html: string) {\n  el["innerHTML"] = html;\n}\n',
];

test("lint refuses dangerouslySetInnerHTML and .innerHTML in non-test frontend source files", async () => {
  for (const path of SOURCE_PATHS) {
    for (const source of REFUSED_SNIPPETS) {
      assert.deepEqual(await problems(path, source), [NO_RAW_HTML], `${path}: ${source.trim()}`);
    }
  }
});

test("lint allows safe textContent in non-test source files and .innerHTML in test files", async () => {
  const safeSource = 'export function setText(el: HTMLElement, text: string) {\n  el.textContent = text;\n}\n';
  for (const path of SOURCE_PATHS) {
    assert.deepEqual(await problems(path, safeSource), [], path);
  }

  const testSource = 'export function clearDom() {\n  document.body.innerHTML = "";\n}\n';
  for (const path of TEST_PATHS) {
    assert.deepEqual(await problems(path, testSource), [], path);
  }
});
