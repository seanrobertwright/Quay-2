/// <reference types="node" />
// The numeric constants of the Rust back end, for docs tests that check a page's numbers against
// the values Quay holds itself to.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The constant `name` of `file`, a path under `src-tauri/src/slices/`: a number, a product of
 * numbers, a shift, or a `Duration::from_secs` of one. Fails the test when the file has no such
 * constant.
 */
export function rustConstant(file: string, name: string): number {
  const source = readFileSync(new URL(`../../src-tauri/src/slices/${file}`, import.meta.url), "utf8");
  const pattern = new RegExp(`const ${escaped(name)}: [\\w:]+ = (?:Duration::from_secs\\()?([\\d_. *<]+?)\\)?;`);
  const [, value] = pattern.exec(source) ?? [];
  assert.ok(value !== undefined, `${name} in ${file}`);
  const number = (text: string) => Number(text.trim().replace(/_/g, ""));
  if (value.includes("<<")) {
    const [base, shift] = value.split("<<").map(number);
    return base * 2 ** shift;
  }
  return value.split("*").reduce((product, factor) => product * number(factor), 1);
}
