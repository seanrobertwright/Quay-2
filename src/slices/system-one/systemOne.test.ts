/// <reference types="node" />
// Tests for System One in the webview: the System One section of Settings › Connections (the choice
// radio group, the Local Laya group's labelled controls, saving, a refused port, the announced status
// line, and the Hosted Jev group's write-only key field, status line, Check now and Remove key) and
// `useSystemOne`, which reads the snapshot and follows the `system-one-changed` event.
import { emitEvent, fakeInvoke, mount, typeInto, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { SYSTEM_ONE_CHANGED_EVENT, type SystemOneSnapshot } from "./types.ts";

const { SystemOneSettings } = await import("./SystemOneSettings.tsx");
const { useSystemOne } = await import("./useSystemOne.ts");

afterEach(unmount);

const OFF: SystemOneSnapshot = { runLocalLaya: false, port: 8000, choice: "local-only", local: { kind: "off" }, jevKey: { kind: "not-read" } };
const ADOPTED: SystemOneSnapshot = { runLocalLaya: true, port: 8765, choice: "local-only", local: { kind: "adopted" }, jevKey: { kind: "not-read" } };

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
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "not-running" } } }));
  assert.equal(line(), "Not running on port 8765. Start laya-serve on that port and Quay will use it.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...ADOPTED, local: { kind: "checking-port" } } }));
  assert.equal(line(), "Checking port 8765…");
});

test("the status line takes the status bar dot's colour for each state", async () => {
  fakeSave();
  const tone = () => document.querySelector('[role="status"]')?.className ?? "";
  const cases: [SystemOneSnapshot["local"]["kind"], string][] = [
    ["adopted", "text-[#3fb950]"],
    ["checking-port", "text-[#d29922]"],
    ["port-taken", "text-[#f85149]"],
    ["not-running", "text-[#f85149]"],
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
  assert.deepEqual(saves, [{ runLocalLaya: true, port: "8000", choice: "local-only" }]);
});

test("a port typed and confirmed with Enter is saved as typed, for the backend to parse", async () => {
  const saves = fakeSave();
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  const port = labelled<HTMLInputElement>("Port");
  await act(async () => typeInto(port, "8765"));
  await act(async () => port.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.deepEqual(saves, [{ runLocalLaya: false, port: "8765", choice: "local-only" }]);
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

/** Fakes every System One command, answering `system_one_save_key` with `keyRefusal` when given, and returns the calls. */
function fakeCommands(keyRefusal?: string): [string, Record<string, unknown>][] {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "system_one_save_key" && keyRefusal) throw keyRefusal;
    return null;
  });
  return calls;
}

const HOSTED: SystemOneSnapshot = { ...OFF, choice: "hosted-first", jevKey: { kind: "valid", checkedAt: Date.UTC(2026, 11, 16, 15, 4) } };

/** The group named `name` through `aria-labelledby`. */
function groupNamed(name: string): HTMLElement {
  const group = [...document.querySelectorAll<HTMLElement>('[role="group"], [role="radiogroup"]')].find(
    (g) => document.getElementById(g.getAttribute("aria-labelledby") ?? "")?.textContent === name,
  );
  assert.ok(group, `group ${name}`);
  return group;
}

test("the System One choice is a labelled radio group at the top of the section", async () => {
  fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: HOSTED }));
  const choice = groupNamed("System One choice");
  assert.equal(choice.getAttribute("role"), "radiogroup");
  const section = document.querySelector("section");
  const firstControl = section?.querySelector("input");
  assert.equal(firstControl?.closest('[role="radiogroup"]') === choice, true, "the choice comes before every other control");
  const radios = [...choice.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  assert.deepEqual(
    radios.map((r) => document.querySelector(`label[for="${r.id}"]`)?.textContent),
    ["Local only", "Local first", "Hosted first"],
  );
  assert.deepEqual(
    radios.map((r) => r.checked),
    [false, false, true],
  );
});

test("picking a position saves it with the Local Laya settings shown", async () => {
  const calls = fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: OFF }));
  await act(async () => labelled<HTMLInputElement>("Local first").click());
  assert.deepEqual(calls, [["system_one_save_settings", { runLocalLaya: false, port: "8000", choice: "local-first" }]]);
});

test("the Hosted Jev group has a write-only key field, a status line, Check now and Remove key", async () => {
  fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: HOSTED }));
  const jev = groupNamed("Hosted Jev");
  const field = labelled<HTMLInputElement>("Jev key");
  assert.equal(field.type, "password");
  assert.equal(field.value, "", "the key is never shown");
  assert.equal(field.placeholder, "Key set · type to replace");
  assert.ok(jev.contains(field));
  const status = jev.querySelector('[role="status"]');
  assert.ok(status, "the key status line is a live region");
  assert.match(status.textContent ?? "", /^Valid, checked /);
  const buttons = [...jev.querySelectorAll("button")].map((b) => b.textContent);
  assert.ok(buttons.includes("Check now") && buttons.includes("Remove key"), String(buttons));
});

test("the key status line names each key state", async () => {
  fakeCommands();
  const line = () => groupNamed("Hosted Jev").querySelector('[role="status"]')?.textContent;
  const cases: [SystemOneSnapshot["jevKey"], string][] = [
    [{ kind: "not-set" }, "No key set."],
    [{ kind: "rejected" }, "Rejected: Jev refused this key. Type a new one to replace it."],
    [{ kind: "not-checked" }, "Not checked: Quay couldn't reach Jev. Check now tries again."],
    [{ kind: "checking" }, "Checking the key…"],
  ];
  for (const [jevKey, want] of cases) {
    await mount(createElement(SystemOneSettings, { snapshot: { ...HOSTED, jevKey } }));
    assert.equal(line(), want, jevKey.kind);
  }
  await mount(createElement(SystemOneSettings, { snapshot: { ...OFF, jevKey: { kind: "not-read" } } }));
  assert.equal(line(), "System One is local only, so Quay doesn't read or check the key.");
});

test("the key field offers to replace the key for each state that means a key is stored", async () => {
  fakeCommands();
  const cases: [SystemOneSnapshot["jevKey"], string][] = [
    [{ kind: "valid", checkedAt: 1 }, "Key set · type to replace"],
    [{ kind: "rejected" }, "Key set · type to replace"],
    [{ kind: "not-checked" }, "Key set · type to replace"],
    [{ kind: "saved" }, "Key set · type to replace"],
    [{ kind: "not-set" }, "Paste a Jev key"],
    [{ kind: "not-read" }, "Paste a Jev key"],
    [{ kind: "checking" }, "Paste a Jev key"],
  ];
  for (const [jevKey, want] of cases) {
    await mount(createElement(SystemOneSettings, { snapshot: { ...HOSTED, jevKey } }));
    assert.equal(labelled<HTMLInputElement>("Jev key").placeholder, want, jevKey.kind);
  }
});

test("with no key set the field asks for one", async () => {
  fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: { ...HOSTED, jevKey: { kind: "not-set" } } }));
  assert.equal(labelled<HTMLInputElement>("Jev key").placeholder, "Paste a Jev key");
});

test("a key typed and saved goes to the backend once and the field is cleared", async () => {
  const calls = fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: { ...HOSTED, jevKey: { kind: "not-set" } } }));
  const field = labelled<HTMLInputElement>("Jev key");
  await act(async () => typeInto(field, "ts-typed-key"));
  await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.deepEqual(calls, [["system_one_save_key", { key: "ts-typed-key" }]]);
  assert.equal(field.value, "");
});

test("a refused key shows the backend's message on the field", async () => {
  fakeCommands("A Jev key is printable ASCII with no spaces inside. Check what was pasted.");
  await mount(createElement(SystemOneSettings, { snapshot: { ...HOSTED, jevKey: { kind: "not-set" } } }));
  const field = labelled<HTMLInputElement>("Jev key");
  await act(async () => typeInto(field, "ts bad key"));
  const save = [...groupNamed("Hosted Jev").querySelectorAll("button")].find((b) => b.textContent === "Save key");
  assert.ok(save);
  await act(async () => save.click());
  assert.equal(field.getAttribute("aria-invalid"), "true");
  const message = document.getElementById(field.getAttribute("aria-errormessage") ?? "");
  assert.equal(message?.textContent, "A Jev key is printable ASCII with no spaces inside. Check what was pasted.");
});

test("Check now and Remove key call the backend", async () => {
  const calls = fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: HOSTED }));
  const button = (name: string) => [...groupNamed("Hosted Jev").querySelectorAll("button")].find((b) => b.textContent === name);
  await act(async () => button("Check now")?.click());
  await act(async () => button("Remove key")?.click());
  assert.deepEqual(
    calls.map(([cmd]) => cmd),
    ["system_one_check_key", "system_one_remove_key"],
  );
});

test("Check now is off while the choice is local only", async () => {
  fakeCommands();
  await mount(createElement(SystemOneSettings, { snapshot: { ...OFF, jevKey: { kind: "saved" } } }));
  const check = [...groupNamed("Hosted Jev").querySelectorAll("button")].find((b) => b.textContent === "Check now");
  assert.equal(check?.disabled, true);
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
