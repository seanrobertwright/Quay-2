// The Windows MSI's WiX template, as tauri.conf.json names it. Quay replaces the stock template only
// so the Start menu shortcut takes its icon from tauri-app.exe instead of the MSI's cached
// ProductIcon, which each upgrade deletes along with the old product: a taskbar pin copies the
// shortcut's icon location, so a pin made from a ProductIcon shortcut goes blank on the next upgrade.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const TAURI = new URL("../src-tauri/", import.meta.url);

function templateFile(): string {
  const { bundle } = JSON.parse(readFileSync(new URL("tauri.conf.json", TAURI), "utf8"));
  return readFileSync(new URL(bundle.windows.wix.template, TAURI), "utf8");
}

function shortcut(template: string, id: string): string {
  const element = template.match(new RegExp(`<Shortcut Id="${id}"[^>]*>`));
  assert.ok(element, `the template has no ${id} shortcut`);
  return element[0];
}

test("the MSI's Start menu shortcut sets no icon of its own, so it shows the exe's icon", () => {
  const startMenu = shortcut(templateFile(), "ApplicationStartMenuShortcut");
  assert.ok(startMenu.includes('Target="[!Path]"'), startMenu);
  assert.doesNotMatch(startMenu, /\bIcon=/);
});

test("the MSI still gives Apps and Features the product icon", () => {
  assert.match(templateFile(), /<Property Id="ARPPRODUCTICON" Value="ProductIcon" \/>/);
});

// The template is a copy of one bundler's, so a Tauri upgrade must merge the new stock template in.
test("the template's header names the Tauri CLI the project builds with", () => {
  const cli = JSON.parse(
    readFileSync(new URL("../node_modules/@tauri-apps/cli/package.json", import.meta.url), "utf8"),
  );
  const header = templateFile().match(/^<!--([\s\S]*?)-->/);
  assert.ok(header, "the template starts with no header comment");
  assert.ok(header[1].includes(`@tauri-apps/cli ${cli.version} `), header[1]);
});
