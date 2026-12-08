// The order the app's stylesheets load in. @xyflow/react 13 ships its styles inside `@layer xyflow`,
// and cascade layers rank in the order they are first named. The canvas's stylesheet is imported
// from GraphCanvas.tsx and RunCanvas.tsx, which App.tsx reaches, so it loads wherever App is
// imported. index.css names Tailwind's layers. If App came first, `xyflow` would be the lowest
// layer, and Tailwind's reset would strip the borders, margins, padding and button backgrounds
// React Flow gives its own controls, panels and handles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** What each import statement of `source` imports from, in order. */
function importsOf(source: string): string[] {
  return [...source.matchAll(/^import\s(?:[^"']*?\sfrom\s)?["']([^"']+)["'];?\s*$/gm)].map((m) => m[1]);
}

test("main.tsx loads index.css before any of the app's own modules, so React Flow's layer ranks above Tailwind's", () => {
  const imports = importsOf(readFileSync(new URL("main.tsx", import.meta.url), "utf8"));
  const stylesheet = imports.indexOf("./index.css");
  const firstOwn = imports.findIndex((from) => from.startsWith(".") && from !== "./index.css");
  assert.notEqual(stylesheet, -1, "main.tsx doesn't import ./index.css");
  assert.notEqual(firstOwn, -1, "main.tsx imports none of the app's modules");
  assert.ok(stylesheet < firstOwn, `./index.css is import ${stylesheet + 1}, after ${imports[firstOwn]}, import ${firstOwn + 1}`);
});
