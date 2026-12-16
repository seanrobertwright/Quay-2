/// <reference types="node" />
// Tests for System One in the webview: the Local Laya group in Settings › Connections (its labelled
// controls, saving, a refused port, the announced status line) and `useSystemOne`, which reads the
// snapshot and follows the `system-one-changed` event.
import { emitEvent, fakeInvoke, mount, typeInto, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { SYSTEM_ONE_CHANGED_EVENT, type SystemOneSnapshot } from "./types.ts";

const { SystemOneSettings } = await import("./SystemOneSettings.tsx");
const { useSystemOne } = await import("./useSystemOne.ts");

afterEach(unmount);

const OFF: SystemOneSnapshot = { runLocalLaya: false, port: 8000, command: "", models: "", local: { kind: "off" } };
const ADOPTED: SystemOneSnapshot = { runLocalLaya: true, port: 8765, command: "", models: "", local: { kind: "adopted" } };

/** The element labelled `name` through `<label for>` or `aria-label`. */
function labelled<T extends HTMLElement>(name: string): T {
  const byLabel = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim() === name);
  const found = byLabel?.htmlFor
    ? document.getElementById(byLabel.htmlFor)
    : document.querySelector(`[aria-label="${name}"]`);
  assert.ok(found, `control labelled ${name}`);
  return found as T;
}

/** Fakes `system_one_save_settings`, answering with `refusal` when given, and returns the calls. */
function fakeSave(refusal?: string): Record<string, unknown>[] {
  const saves: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd !== "system_one_save_settings") throw new Error(`unexpected ${cmd}`);
    saves.push(args);
    if (refusal) throw refusal;
    return null;
  });
  return saves;
}

test("the System One section has a labelled Local Laya group with the run checkbox, Port and a status line", async () => {
  fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: ADOPTED }));
  const heading = [...document.querySelectorAll("h3")].find((h) => h.textContent === "System One");
  assert.ok(heading, "System One heading");
  const group = document.querySelector<HTMLElement>('[role="group"]');
  assert.ok(group);
  const groupName = document.getElementById(group.getAttribute("aria-labelledby") ?? "");
  assert.equal(groupName?.textContent, "Local Laya");

  const run = labelled<HTMLInputElement>("Run laya-serve when Quay starts");
  assert.equal(run.type, "checkbox");
  assert.equal(run.checked, true);
  assert.equal(labelled<HTMLInputElement>("Port").value, "8765");

  const status = group.querySelector('[role="status"]');
  assert.ok(status, "the status line is a live region");
  assert.equal(status.textContent, "Ready on port 8765, started outside Quay. Quay won't restart or stop it.");
});

test("the status line follows the snapshot", async () => {
  fakeSave();
  const line = () => document.querySelector('[role="status"]')?.textContent;
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  assert.equal(line(), "Off.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "port-taken" } } }));
  assert.equal(line(), "Port 8765 taken by a program that isn't laya-serve. Quay won't stop it.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "checking-port" } } }));
  assert.equal(line(), "Checking port 8765…");
});

test("the status line takes the status bar dot's colour for each state", async () => {
  fakeSave();
  const tone = () => document.querySelector('[role="status"]')?.className ?? "";
  const cases: [Exclude<SystemOneSnapshot["local"]["kind"], "starting">, string][] = [
    ["adopted", "text-[#3fb950]"],
    ["checking-port", "text-[#d29922]"],
    ["port-taken", "text-[#f85149]"],
    ["not-found", "text-[#f85149]"],
    ["supervised", "text-[#3fb950]"],
  ];
  for (const [kind, colour] of cases) {
    await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind } } }));
    assert.ok(tone().includes(colour), `${kind} reads ${colour}`);
  }
});

test("ticking the run checkbox saves it with the port shown", async () => {
  const saves = fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  await act(async () => labelled<HTMLInputElement>("Run laya-serve when Quay starts").click());
  assert.deepEqual(saves, [{ runLocalLaya: true, command: "", port: "8000", models: "" }]);
});

test("a port typed and confirmed with Enter is saved as typed, for the backend to parse", async () => {
  const saves = fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  const port = labelled<HTMLInputElement>("Port");
  await act(async () => typeInto(port, "8765"));
  await act(async () => port.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.deepEqual(saves, [{ runLocalLaya: false, command: "", port: "8765", models: "" }]);
});

test("a refused port shows the backend's message on the field", async () => {
  fakeSave("Port must be a whole number from 1 to 65535.");
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  const port = labelled<HTMLInputElement>("Port");
  await act(async () => typeInto(port, "70000"));
  await act(async () => port.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.equal(port.getAttribute("aria-invalid"), "true");
  const message = document.getElementById(port.getAttribute("aria-errormessage") ?? "");
  assert.equal(message?.textContent, "Port must be a whole number from 1 to 65535.");
});

test("Command and Models are labelled fields that show the saved values", async () => {
  fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, command: "uvx laya-serve", models: "english" } }));
  assert.equal(labelled<HTMLInputElement>("Command").value, "uvx laya-serve");
  assert.equal(labelled<HTMLInputElement>("Models").value, "english");
});

test("a Command and Models typed and confirmed are saved as typed with the other saved values", async () => {
  const saves = fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: ADOPTED }));
  const command = labelled<HTMLInputElement>("Command");
  await act(async () => typeInto(command, "  uvx laya-serve "));
  await act(async () => command.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const models = labelled<HTMLInputElement>("Models");
  await act(async () => typeInto(models, "english"));
  await act(async () => models.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.deepEqual(saves, [
    { runLocalLaya: true, command: "  uvx laya-serve ", port: "8765", models: "" },
    { runLocalLaya: true, command: "", port: "8765", models: "english" },
  ]);
});

test("a refused Models value shows the backend's message on the Models field only", async () => {
  const refusal = "Models must be names of lowercase letters, digits and hyphens, separated by commas, such as english.";
  fakeSave(refusal);
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  const models = labelled<HTMLInputElement>("Models");
  await act(async () => typeInto(models, "English,"));
  await act(async () => models.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.equal(models.getAttribute("aria-invalid"), "true");
  assert.equal(document.getElementById(models.getAttribute("aria-errormessage") ?? "")?.textContent, refusal);
  assert.equal(labelled<HTMLInputElement>("Port").getAttribute("aria-invalid"), "false");
});

test("Laya not found points at the Command field", async () => {
  fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "not-found" } } }));
  const command = labelled<HTMLInputElement>("Command");
  assert.equal(command.getAttribute("aria-invalid"), "true");
  const status = document.querySelector('[role="status"]');
  assert.ok(status?.id, "the status line has an id");
  assert.ok((command.getAttribute("aria-describedby") ?? "").split(" ").includes(status.id), "the Command field is described by the status line");
  assert.match(status.textContent ?? "", /Command field/);
});

test("the status line shows a start's time and, from 60 s, the first-run hint", async () => {
  fakeSave();
  const line = () => document.querySelector('[role="status"]')?.textContent;
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "starting", elapsedSecs: 5, stillStarting: false } } }));
  assert.equal(line(), "Starting on port 8765, 5 s so far.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "starting", elapsedSecs: 61, stillStarting: true } } }));
  assert.equal(line(), "Starting on port 8765, 61 s so far. Still starting. A first run downloads models.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "supervised" } } }));
  assert.equal(line(), "Ready on port 8765, started by Quay.");
});

test("useSystemOne reads the snapshot, then follows system-one-changed", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "system_one_snapshot") return OFF;
    throw new Error(`unexpected ${cmd}`);
  });
  const seen: (SystemOneSnapshot | null)[] = [];
  const Probe = () => {
    seen.push(useSystemOne());
    return null;
  };
  await mount(createElement(Probe));
  assert.deepEqual(seen[seen.length - 1], OFF);
  await act(async () => emitEvent(SYSTEM_ONE_CHANGED_EVENT, ADOPTED));
  assert.deepEqual(seen[seen.length - 1], ADOPTED);
});
