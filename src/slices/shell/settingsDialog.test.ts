/// <reference types="node" />
// Component tests for the Settings dialog: its four sections (General, Pie menu, Connections,
// Quay), instant-apply controls, chime volume & test buttons, live pie preview, modal hand-offs,
// deep-link focus requests, Escape dismissal, and programmatic labels.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ShellPrefKey, ShellPrefs } from "./shellPrefs.ts";

const { SettingsDialog } = await import("./SettingsDialog.tsx");
const { AntigravityRow } = await import("../connect/AntigravityRow.tsx");

const DEFAULTS: ShellPrefs = {
  piePalette: "spectrum",
  pieLabelOutline: true,
  pieDisplayDelayMs: 150,
  mergeUndoSeconds: 5,
  companionOpensOn: "pull-request",
  chordPrefix: "ctrl-shift-b",
  statusBar: true,
  soundChime: true,
  chimeVolume: 0.3,
  dailySpendLimitUsd: null,
};

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

type Props = Parameters<typeof SettingsDialog>[0];

async function render(over: Partial<Props> = {}) {
  const calls: string[] = [];
  const set: [ShellPrefKey, unknown][] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const props: Props = {
    isOpen: true,
    onClose: () => calls.push("close"),
    prefs: DEFAULTS,
    onSetPref: (key, value) => set.push([key, value]),
    spendTodayUsd: 4.12,
    appVersion: "0.9.0",
    connectRow: null,
    systemOneSection: null,
    focusRequest: null,
    onOpenTokenSpend: () => calls.push("spend"),
    onOpenLogsFolder: () => calls.push("logs"),
    onCheckForUpdates: () => calls.push("updates"),
    onTestCompletionChime: () => calls.push("test-completion"),
    onTestAttentionChime: () => calls.push("test-attention"),
    ...over,
  };
  await act(async () => root.render(createElement(SettingsDialog, props)));
  const rerender = (next: Partial<Props>) =>
    act(async () => root.render(createElement(SettingsDialog, { ...props, ...next })));
  return { container, calls, set, rerender };
}

const dialog = (container: HTMLElement): HTMLElement => {
  const found = container.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(found, "dialog");
  return found;
};

const navButton = (scope: HTMLElement, name: string): HTMLButtonElement => {
  const nav = scope.querySelector<HTMLElement>('nav[aria-label="Settings sections"]');
  assert.ok(nav, "settings sections nav");
  const found = [...nav.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === name
  );
  assert.ok(found, `nav button ${name}`);
  return found;
};

const buttonNamed = (scope: HTMLElement, name: string): HTMLButtonElement => {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name
  );
  assert.ok(found, `button ${name}`);
  return found;
};

const radioGroup = (scope: HTMLElement, name: string): HTMLElement => {
  const found = [...scope.querySelectorAll<HTMLElement>("[role=radiogroup]")].find(
    (el) => el.getAttribute("aria-label") === name
  );
  assert.ok(found, `radio group ${name}`);
  return found;
};

const radios = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLElement>("[role=radio]")].map((r) => [
    r.textContent?.trim(),
    r.getAttribute("aria-checked"),
  ]);

const isFocused = (el: HTMLElement) => document.activeElement === el;

test("renders nothing while closed", async () => {
  const { container } = await render({ isOpen: false });
  assert.equal(container.querySelector('[role="dialog"]') === null, true);
});

test("opens as a modal dialog with four sections, starting on General", async () => {
  const { container } = await render();
  const dlg = dialog(container);
  assert.equal(dlg.getAttribute("aria-modal"), "true");
  const labelledBy = dlg.getAttribute("aria-labelledby");
  assert.ok(labelledBy && document.getElementById(labelledBy)?.textContent?.trim() === "Settings");

  const nav = dlg.querySelector<HTMLElement>('nav[aria-label="Settings sections"]')!;
  const names = [...nav.querySelectorAll("button")].map((b) => b.textContent?.trim());
  assert.deepEqual(names, ["General", "Pie menu", "Connections", "Quay"]);
  assert.equal(navButton(dlg, "General").getAttribute("aria-current"), "page");
  assert.equal(navButton(dlg, "Pie menu").getAttribute("aria-current"), null);
});

test("General holds companion, merge undo, and sound chime settings with volume and test buttons", async () => {
  const { container, set, calls, rerender } = await render();
  const dlg = dialog(container);
  assert.deepEqual(radios(radioGroup(dlg, "Companion opens on")), [
    ["Pull request", "true"],
    ["Ticket", "false"],
    ["Activity", "false"],
  ]);
  assert.deepEqual(radios(radioGroup(dlg, "Merge undo window")), [
    ["Off", "false"],
    ["3 s", "false"],
    ["5 s", "true"],
    ["10 s", "false"],
  ]);
  const chimeToggle = buttonNamed(dlg, "Sound chime");
  assert.equal(chimeToggle.getAttribute("aria-pressed"), "true");
  const chimeDetailId = chimeToggle.getAttribute("aria-describedby");
  assert.ok(chimeDetailId && document.getElementById(chimeDetailId)?.textContent?.includes("agent turn completes"));

  const volume = dlg.querySelector<HTMLInputElement>('input[type="range"]')!;
  assert.ok(volume, "chime volume range input");
  assert.equal(volume.value, "0.3");
  assert.match(dlg.textContent ?? "", /30%/);

  await act(async () => buttonNamed(dlg, "Test completion chime").click());
  await act(async () => buttonNamed(dlg, "Test attention ping").click());
  assert.deepEqual(calls, ["test-completion", "test-attention"]);

  const radio = (groupName: string, label: string) =>
    [...radioGroup(dlg, groupName).querySelectorAll<HTMLElement>("[role=radio]")].find(
      (r) => r.textContent?.trim() === label
    )!;
  await act(async () => radio("Companion opens on", "Activity").click());
  await act(async () => radio("Merge undo window", "10 s").click());
  await act(async () => buttonNamed(dlg, "Status bar").click());
  await act(async () => buttonNamed(dlg, "Sound chime").click());
  assert.deepEqual(set, [
    ["companionOpensOn", "activity"],
    ["mergeUndoSeconds", 10],
    ["statusBar", false],
    ["soundChime", false],
  ]);

  // With Sound chime off, volume and test buttons hide.
  await rerender({ prefs: { ...DEFAULTS, soundChime: false } });
  assert.equal(dlg.querySelector('input[type="range"]') === null, true);
});

test("Pie menu shows the live preview pie and pie settings with arrow-key radio navigation", async () => {
  const { container, set, rerender } = await render();
  const dlg = dialog(container);
  await act(async () => navButton(dlg, "Pie menu").click());
  assert.equal(navButton(dlg, "Pie menu").getAttribute("aria-current"), "page");

  const preview = () => dlg.querySelector('svg[role="img"][aria-label="Pie preview"]');
  assert.ok(preview(), "live pie preview");
  assert.equal(preview()!.querySelector('[data-wedge="N"] path')!.getAttribute("stroke"), "hsl(170 100% 62%)");
  assert.equal(preview()!.querySelector('[data-wedge="E"] text')!.getAttribute("stroke"), "#0d1117");

  const delay = radioGroup(dlg, "Pie display delay");
  const tabbable = [...delay.querySelectorAll<HTMLElement>("[role=radio]")].map((r) => r.tabIndex);
  assert.deepEqual(tabbable, [-1, 0, -1]);
  const checked = delay.querySelector<HTMLElement>("[aria-checked=true]")!;
  await act(async () => checked.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  await act(async () => checked.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  await act(async () => buttonNamed(dlg, "Pie label outline").click());
  assert.deepEqual(set, [
    ["pieDisplayDelayMs", 300],
    ["pieDisplayDelayMs", 0],
    ["pieLabelOutline", false],
  ]);

  await rerender({ prefs: { ...DEFAULTS, piePalette: "acid", pieLabelOutline: false } });
  assert.equal(preview()!.querySelector('[data-wedge="E"] text')!.getAttribute("stroke"), null);
  assert.equal(preview()!.querySelector('[data-wedge="E"] path')!.getAttribute("stroke"), "#b6ff1a");
});

test("Connections holds the Antigravity Connect row and a focus request switches to it and opens it", async () => {
  fakeInvoke(async (cmd) =>
    cmd === "antigravity_connection"
      ? { file: "C:/a/mcp_config.json", entry: '"quay": {}', state: "missing", found: null, problem: null }
      : null
  );
  const { container, rerender } = await render({
    connectRow: createElement(AntigravityRow),
  });
  const dlg = dialog(container);
  assert.equal(navButton(dlg, "General").getAttribute("aria-current"), "page");

  await rerender({
    focusRequest: { target: "connect-antigravity", seq: 1 },
    connectRow: createElement(AntigravityRow, { openRequest: 1 }),
  });

  assert.equal(navButton(dlg, "Connections").getAttribute("aria-current"), "page");
  const row = [...dlg.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((b) =>
    b.textContent?.includes("Antigravity")
  );
  assert.ok(row, "Antigravity Connect row");
  assert.equal(row.getAttribute("aria-expanded"), "true");
  assert.equal(isFocused(row), true);

  // Collapse it, leave Connections, and return: stale openRequest must not re-expand or steal focus.
  await act(async () => row.click());
  assert.equal(row.getAttribute("aria-expanded"), "false");
  await act(async () => navButton(dlg, "General").click());
  const connectionsNav = navButton(dlg, "Connections");
  await act(async () => {
    connectionsNav.focus();
    connectionsNav.click();
  });
  assert.equal(row.getAttribute("aria-expanded"), "false");
  assert.equal(isFocused(connectionsNav), true);
});

test("Quay holds Token spend, Logs folder, and Check for updates; modal hand-offs close Settings first", async () => {
  const { container, calls, rerender } = await render();
  const dlg = dialog(container);
  await act(async () => navButton(dlg, "Quay").click());

  assert.match(dlg.textContent ?? "", /\$4\.12 today/);
  assert.match(dlg.textContent ?? "", /Quay v0\.9\.0/);

  await act(async () => buttonNamed(dlg, "Logs folder").click());
  assert.deepEqual(calls, ["logs"]);

  await act(async () => buttonNamed(dlg, "Token spend").click());
  assert.deepEqual(calls, ["logs", "close", "spend"]);

  await act(async () => buttonNamed(dlg, "Check for updates").click());
  assert.deepEqual(calls, ["logs", "close", "spend", "close", "updates"]);

  // Focus request for check-for-updates jumps to Quay and focuses Check for updates, even on repeat.
  await act(async () => navButton(dlg, "General").click());
  await rerender({ focusRequest: { target: "check-for-updates", seq: 1 } });
  assert.equal(navButton(dlg, "Quay").getAttribute("aria-current"), "page");
  const updates = buttonNamed(dlg, "Check for updates");
  assert.equal(isFocused(updates), true);
  updates.blur();
  await rerender({ focusRequest: { target: "check-for-updates", seq: 2 } });
  assert.equal(isFocused(updates), true);
});

test("a request for System One opens Connections at the System One section and focuses the chosen position", async () => {
  const { SystemOneSettings } = await import("../system-one/SystemOneSettings.tsx");
  const { container } = await render({
    focusRequest: { target: "system-one", seq: 1 },
    systemOneSection: createElement(SystemOneSettings, {
      snapshot: {
        runLocalLaya: true,
        port: 8765,
        command: "",
        models: "",
        choice: "local-first",
        local: { kind: "adopted" },
        jevKey: { kind: "not-set" },
        lastErrors: [],
        layaBusy: false,
        jevReach: "unknown",
      },
    }),
  });
  const dlg = dialog(container);
  assert.equal(navButton(dlg, "Connections").getAttribute("aria-current"), "page");
  const section = dlg.querySelector<HTMLElement>('[data-settings-anchor="system-one"]');
  assert.ok(section, "System One section");
  assert.equal(section.closest("[hidden]") === null, true, "shown");
  const chosen = section.querySelector<HTMLInputElement>('input[type="radio"][value="local-first"]');
  assert.ok(chosen);
  assert.equal(chosen.checked, true);
  assert.equal(isFocused(chosen), true);
});

test("Escape closes the Settings dialog via the overlay stack", async () => {
  const { calls } = await render();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.deepEqual(calls, ["close"]);
});

test("reopening Settings normally after visiting another section returns to General", async () => {
  const { container, rerender } = await render();
  const dlg = dialog(container);
  await act(async () => navButton(dlg, "Quay").click());
  assert.equal(navButton(dlg, "Quay").getAttribute("aria-current"), "page");

  await rerender({ isOpen: false });
  await rerender({ isOpen: true, focusRequest: null });
  assert.equal(navButton(dialog(container), "General").getAttribute("aria-current"), "page");
});

test("adjusting Chime volume updates the chimeVolume preference immediately", async () => {
  const { container, set } = await render();
  const volume = dialog(container).querySelector<HTMLInputElement>('input[type="range"]')!;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(volume), "value")!.set!;
  await act(async () => {
    setter.call(volume, "0.75");
    volume.dispatchEvent(new Event("input", { bubbles: true }));
    volume.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.deepEqual(set, [["chimeVolume", 0.75]]);
});

test("Tab and Shift+Tab wrap inside Pie menu without landing on unchecked roving-tabindex radios", async () => {
  const { container } = await render();
  const dlg = dialog(container);
  await act(async () => navButton(dlg, "Pie menu").click());

  const closeBtn = buttonNamed(dlg, "Close settings");
  const delayChecked = radioGroup(dlg, "Pie display delay").querySelector<HTMLElement>("[aria-checked=true]")!;
  assert.equal(delayChecked.tabIndex, 0);

  // Tab from the last tabbable control (checked radio in Pie display delay) wraps to Close settings.
  delayChecked.focus();
  await act(async () => {
    dlg.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  });
  assert.equal(isFocused(closeBtn), true);

  // Shift+Tab from Close settings wraps back to the checked radio, skipping unchecked 300 ms.
  await act(async () => {
    dlg.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
  });
  assert.equal(isFocused(delayChecked), true);
});

test("Close button and backdrop click close the Settings dialog", async () => {
  const { container, calls } = await render();
  const dlg = dialog(container);
  await act(async () => buttonNamed(dlg, "Close settings").click());
  const backdrop = dlg.parentElement!;
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  assert.deepEqual(calls, ["close", "close"]);
});

test("every control in every section has a programmatic label", async () => {
  const { container } = await render();
  const dlg = dialog(container);
  for (const section of ["General", "Pie menu", "Connections", "Quay"]) {
    await act(async () => navButton(dlg, section).click());
    const controls = [...dlg.querySelectorAll<HTMLElement>("button, input, select")];
    assert.ok(controls.length > 0, section);
    for (const control of controls) {
      const id = control.getAttribute("id");
      const hasForLabel = id ? dlg.querySelector(`label[for="${id}"]`) !== null : false;
      const name = control.getAttribute("aria-label") ?? control.textContent?.trim();
      assert.ok(name || hasForLabel, `${section}: ${control.outerHTML}`);
    }
  }
});

const spendLimitField = (scope: HTMLElement): HTMLInputElement => {
  const found = [...scope.querySelectorAll<HTMLInputElement>("input")].find((input) =>
    input.labels?.[0]?.textContent?.includes("Daily spend limit")
  );
  assert.ok(found, "Daily spend limit field");
  return found;
};

const typeAmount = (field: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

test("General shows the daily spend limit, empty when there is none", async () => {
  const { container, rerender } = await render();
  const field = spendLimitField(dialog(container));
  assert.equal(field.value, "");
  assert.equal(field.getAttribute("aria-invalid"), "false");
  await rerender({ prefs: { ...DEFAULTS, dailySpendLimitUsd: 12.5 } });
  assert.equal(spendLimitField(dialog(container)).value, "12.50");
});

test("a daily spend limit typed in is stored when the field loses focus or on Enter", async () => {
  const { container, set } = await render();
  const field = spendLimitField(dialog(container));
  await act(async () => typeAmount(field, "25"));
  assert.deepEqual(set, [], "nothing is stored while typing");
  await act(async () => field.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.deepEqual(set, [["dailySpendLimitUsd", 25]]);
  await act(async () => typeAmount(field, "$7.50"));
  await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.deepEqual(set[set.length - 1], ["dailySpendLimitUsd", 7.5]);
});

test("clearing the daily spend limit stores no limit", async () => {
  const { container, set } = await render({ prefs: { ...DEFAULTS, dailySpendLimitUsd: 20 } });
  const field = spendLimitField(dialog(container));
  await act(async () => typeAmount(field, ""));
  await act(async () => field.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.deepEqual(set, [["dailySpendLimitUsd", null]]);
});

test("an amount the daily spend limit can't take is not stored and says why", async () => {
  const { container, set } = await render({ prefs: { ...DEFAULTS, dailySpendLimitUsd: 20 } });
  const field = spendLimitField(dialog(container));
  for (const bad of ["0", "-5", "abc", "NaN"]) {
    await act(async () => typeAmount(field, bad));
    await act(async () => field.dispatchEvent(new Event("focusout", { bubbles: true })));
    assert.equal(field.getAttribute("aria-invalid"), "true", bad);
    const errorId = field.getAttribute("aria-errormessage");
    assert.ok(errorId && document.getElementById(errorId)?.textContent?.trim(), `error shown for ${bad}`);
  }
  assert.deepEqual(set, []);
  await act(async () => typeAmount(field, "30"));
  await act(async () => field.dispatchEvent(new Event("focusout", { bubbles: true })));
  assert.equal(field.getAttribute("aria-invalid"), "false");
  assert.deepEqual(set, [["dailySpendLimitUsd", 30]]);
});

test("General holds the Chord prefix setting, and the picked prefix says what it takes from the terminal", async () => {
  const { container, set, rerender } = await render();
  const dlg = dialog(container);
  const group = () => radioGroup(dlg, "Chord prefix");
  assert.deepEqual(radios(group()), [
    ["Ctrl+Shift+B", "true"],
    ["Ctrl+B", "false"],
    ["Ctrl+A", "false"],
    ["Alt+Q", "false"],
    ["Ctrl+Space", "false"],
  ]);
  const described = () => {
    const checked = group().querySelector<HTMLElement>('[role=radio][aria-checked="true"]');
    const id = checked?.getAttribute("aria-describedby");
    return id ? document.getElementById(id)?.textContent ?? "" : "";
  };
  assert.match(described(), /takes no key from the terminal/);
  assert.equal(
    group().querySelectorAll("[role=radio][aria-describedby]").length,
    1,
    "only the picked prefix is described"
  );

  const ctrlA = [...group().querySelectorAll<HTMLElement>("[role=radio]")].find((r) => r.textContent?.trim() === "Ctrl+A")!;
  await act(async () => ctrlA.click());
  assert.deepEqual(set, [["chordPrefix", "ctrl-a"]]);

  await rerender({ prefs: { ...DEFAULTS, chordPrefix: "ctrl-a" } });
  assert.match(described(), /only when you press it twice/);
});
