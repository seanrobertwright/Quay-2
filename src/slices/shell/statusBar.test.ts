/// <reference types="node" />
// Unit and component tests for the status bar (P12): pure branch, Archon health, waiting, and
// spend helpers, plus rendered controls, neon glow on live dots, right-click Hide status bar menu,
// the chime mute button (P22), the GitHub polling item (#1238), background Archon health polling, and
// the System One item's states, including the Jev key states (#1349).
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GitWorktree } from "../git/types.ts";
import type { JevKeyState, JevReach, SystemOneChoice, SystemOneLocal, SystemOneSnapshot } from "../system-one/types.ts";
import type { Project } from "../workspace/types.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import { readShellPrefs } from "./shellPrefs.ts";
import {
  STATUS_BAR_HEIGHT,
  activeProjectBranch,
  archonHealthFrom,
  mergeArchonHealth,
  spendDisplay,
  systemOneStatusFrom,
  type SystemOneStatus,
  waitingSummary,
} from "./statusBarState.ts";

const { StatusBar } = await import("./StatusBar.tsx");
const { useArchonHealth } = await import("./useArchonHealth.ts");
const { useShellPrefs } = await import("./useShellPrefs.ts");

const QUAY_PROJECT: Project = {
  path: "D:/repos/Quay-2",
  name: "Quay-2",
  terminal_ids: [],
};

const WORKTREES: Record<string, GitWorktree[]> = {
  "D:/repos/Quay-2": [
    {
      path: "D:/repos/Quay-2",
      head: "abcdef1234567890",
      branch: "main",
      is_main: true,
      is_bare: false,
      is_locked: false,
    },
    {
      path: "D:/repos/Quay-2/.worktrees/status-bar",
      head: "1234567890abcdef",
      branch: "feat/status-bar",
      is_main: false,
      is_bare: false,
      is_locked: false,
    },
    {
      path: "D:/repos/Quay-2/.worktrees/detached",
      head: "9876543210fedcba",
      branch: "detached",
      is_main: false,
      is_bare: false,
      is_locked: false,
    },
  ],
};

// --- Pure helper tests ---

test("activeProjectBranch returns null when no project is selected", () => {
  assert.equal(activeProjectBranch("", [QUAY_PROJECT], WORKTREES), null);
});

test("activeProjectBranch resolves root project and main branch", () => {
  assert.deepEqual(activeProjectBranch("D:\\repos\\Quay-2", [QUAY_PROJECT], WORKTREES), {
    projectName: "Quay-2",
    projectPath: "D:\\repos\\Quay-2",
    branchLabel: "main",
    isWorktree: false,
  });
});

test("activeProjectBranch keeps root project name and shows worktree branch for a linked worktree", () => {
  assert.deepEqual(
    activeProjectBranch("D:/repos/Quay-2/.worktrees/status-bar", [QUAY_PROJECT], WORKTREES),
    {
      projectName: "Quay-2",
      projectPath: "D:/repos/Quay-2/.worktrees/status-bar",
      branchLabel: "feat/status-bar",
      isWorktree: true,
    },
  );
});

test("activeProjectBranch formats detached HEAD with short SHA and handles non-git folders", () => {
  assert.deepEqual(
    activeProjectBranch("D:/repos/Quay-2/.worktrees/detached", [QUAY_PROJECT], WORKTREES),
    {
      projectName: "Quay-2",
      projectPath: "D:/repos/Quay-2/.worktrees/detached",
      branchLabel: "detached @ 9876543",
      isWorktree: true,
    },
  );

  const plain: Project = { path: "D:/notes", name: "Notes", terminal_ids: [] };
  assert.deepEqual(activeProjectBranch("D:/notes", [plain], {}), {
    projectName: "Notes",
    projectPath: "D:/notes",
    branchLabel: null,
    isWorktree: false,
  });
});

test("archonHealthFrom maps backend probes to unknown, online, offline, and not-installed", () => {
  assert.deepEqual(archonHealthFrom(null), { kind: "unknown" });
  assert.deepEqual(archonHealthFrom({ running: true, installed: true, port: 3090 }), {
    kind: "online",
    port: 3090,
  });
  assert.deepEqual(archonHealthFrom({ running: false, installed: true, port: 3090 }), {
    kind: "offline",
    port: 3090,
  });
  assert.deepEqual(archonHealthFrom({ running: false, installed: false, port: 3090 }), {
    kind: "not-installed",
  });
});

test("mergeArchonHealth reflects immediate online/offline transitions from the Workflows panel", () => {
  assert.deepEqual(mergeArchonHealth({ kind: "offline", port: 3737 }, true), {
    kind: "online",
    port: 3737,
  });
  assert.deepEqual(mergeArchonHealth({ kind: "online", port: 3090 }, false), {
    kind: "offline",
    port: 3090,
  });
  assert.deepEqual(mergeArchonHealth({ kind: "not-installed" }, false), {
    kind: "not-installed",
  });
  assert.deepEqual(mergeArchonHealth({ kind: "online", port: 3090 }, null), {
    kind: "online",
    port: 3090,
  });
});

test("systemOneStatusFrom hides the item while System One is off or not yet read", () => {
  assert.equal(systemOneStatusFrom(null), null);
  assert.equal(systemOneStatusFrom(snapshot({ runLocalLaya: false, port: 8000 })), null);
});

test("systemOneStatusFrom shows an adopted laya-serve as Laya, green, owned by someone else", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "adopted" } }));
  assert.ok(status);
  assert.equal(status.label, "System One · Laya");
  assert.equal(status.dot, "green");
  assert.match(status.tooltip, /Quay won't restart or stop it/);
  assert.match(status.tooltip, /8765/);
});

test("systemOneStatusFrom shows a port held by another program as port N taken, red", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "port-taken" } }));
  assert.ok(status);
  assert.equal(status.label, "System One · port 8765 taken");
  assert.equal(status.dot, "red");
});

test("systemOneStatusFrom shows a laya-serve Quay is starting as starting, amber, with the time so far", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "starting", elapsedSecs: 12, stillStarting: false } }));
  assert.ok(status);
  assert.deepEqual([status.label, status.dot], ["System One · starting", "amber"]);
  assert.match(status.tooltip, /12 s/);
  assert.doesNotMatch(status.tooltip, /first run/);
  const slow = systemOneStatusFrom(snapshot({ local: { kind: "starting", elapsedSecs: 75, stillStarting: true } }));
  assert.deepEqual([slow?.label, slow?.dot], ["System One · starting", "amber"]);
  assert.match(slow?.tooltip ?? "", /Still starting\. A first run downloads models\./);
});

test("systemOneStatusFrom shows a laya-serve Quay started as Laya, green, started by Quay", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "supervised" } }));
  assert.ok(status);
  assert.deepEqual([status.label, status.dot], ["System One · Laya", "green"]);
  assert.match(status.tooltip, /started by Quay/);
  assert.doesNotMatch(status.tooltip, /won't restart or stop/);
});

test("systemOneStatusFrom shows a command that can't be started as Laya not found, red", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "not-found" } }));
  assert.ok(status);
  assert.deepEqual([status.label, status.dot], ["System One · Laya not found", "red"]);
  assert.match(status.tooltip, /Command/);
});

test("systemOneStatusFrom shows Quay giving up on restarts as Laya stopped, red, pointing at Restart", () => {
  const gaveUp = systemOneStatusFrom(snapshot({ local: { kind: "gave-up" } }));
  assert.ok(gaveUp);
  assert.deepEqual([gaveUp.label, gaveUp.dot], ["System One · Laya stopped", "red"]);
  assert.match(gaveUp.tooltip, /Restart/);
});

test("systemOneStatusFrom shows a restart wait as restarting, amber, with the attempt and the wait", () => {
  const restarting = systemOneStatusFrom(snapshot({ local: { kind: "restarting", attempt: 2, waitSecs: 10 } }));
  assert.ok(restarting);
  assert.deepEqual([restarting.label, restarting.dot], ["System One · restarting", "amber"]);
  assert.match(restarting.tooltip, /attempt 2 of 3/);
  assert.match(restarting.tooltip, /10 s/);
});

test("systemOneStatusFrom shows an adopted laya-serve that wants a key as unavailable, red", () => {
  const status = systemOneStatusFrom(snapshot({ local: { kind: "adopted-needs-key" } }));
  assert.ok(status);
  assert.deepEqual([status.label, status.dot], ["System One · unavailable", "red"]);
  assert.match(status.tooltip, /this laya-serve needs a key/);
});

test("systemOneStatusFrom shows a server being stopped as stopping, amber", () => {
  const stopping = systemOneStatusFrom(snapshot({ local: { kind: "stopping" } }));
  assert.deepEqual([stopping?.label, stopping?.dot], ["System One · stopping", "amber"]);
});

test("systemOneStatusFrom shows a port check as checking, amber", () => {
  const checking = systemOneStatusFrom(snapshot({ local: { kind: "checking-port" } }));
  assert.deepEqual([checking?.label, checking?.dot], ["System One · checking", "amber"]);
});

/** A System One snapshot: running the local Laya on port 8765, Local only, key not read, no error lines, then `overrides`. */
function snapshot(overrides: Partial<SystemOneSnapshot> = {}): SystemOneSnapshot {
  return { runLocalLaya: true, port: 8765, command: "", models: "", choice: "local-only", local: { kind: "off" }, jevKey: { kind: "not-read" }, lastErrors: [], layaBusy: false, jevReach: "unknown", ...overrides };
}

/** A System One snapshot on `choice`, with the key in `jevKey`, running the local Laya only when `local` isn't off. */
function hostedSnapshot(choice: SystemOneChoice, jevKey: JevKeyState, local: SystemOneLocal = { kind: "off" }): SystemOneSnapshot {
  return snapshot({ runLocalLaya: local.kind !== "off", choice, local, jevKey });
}

test("systemOneStatusFrom shows the item whenever the choice allows hosted, even with the run checkbox off", () => {
  for (const choice of ["local-first", "hosted-first"] as const) {
    assert.ok(systemOneStatusFrom(hostedSnapshot(choice, { kind: "valid", checkedAt: 1 })), choice);
  }
  assert.equal(systemOneStatusFrom(hostedSnapshot("local-only", { kind: "not-read" })), null);
});

test("systemOneStatusFrom shows no stored Jev key as no Jev key, red, while the choice allows hosted", () => {
  for (const choice of ["local-first", "hosted-first"] as const) {
    const status = systemOneStatusFrom(hostedSnapshot(choice, { kind: "not-set" }));
    assert.deepEqual([status?.label, status?.dot], ["System One · no Jev key", "red"], choice);
    assert.match(status?.tooltip ?? "", /no Jev key is stored/i);
  }
});

test("systemOneStatusFrom shows a key Jev refused as Jev key rejected, red", () => {
  const status = systemOneStatusFrom(hostedSnapshot("hosted-first", { kind: "rejected" }));
  assert.deepEqual([status?.label, status?.dot], ["System One · Jev key rejected", "red"]);
  assert.match(status?.tooltip ?? "", /refused/);
});

test("systemOneStatusFrom shows a key Quay couldn't check as Jev key not checked, amber", () => {
  const status = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "not-checked" }));
  assert.deepEqual([status?.label, status?.dot], ["System One · Jev key not checked", "amber"]);
  assert.match(status?.tooltip ?? "", /Check now/);
});

test("systemOneStatusFrom shows a valid key under hosted first as Jev, green", () => {
  const status = systemOneStatusFrom(hostedSnapshot("hosted-first", { kind: "valid", checkedAt: 1 }));
  assert.deepEqual([status?.label, status?.dot], ["System One · Jev", "green"]);
});

test("systemOneStatusFrom under local first shows Laya while it is up and Jev (Laya down) while it isn't", () => {
  const up = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "valid", checkedAt: 1 }, { kind: "adopted" }));
  assert.deepEqual([up?.label, up?.dot], ["System One · Laya", "green"]);
  const started = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "valid", checkedAt: 1 }, { kind: "supervised" }));
  assert.deepEqual([started?.label, started?.dot], ["System One · Laya", "green"]);
  assert.match(started?.tooltip ?? "", /started by Quay/);
  for (const local of [
    { kind: "gave-up" },
    { kind: "adopted-needs-key" },
    { kind: "restarting", attempt: 1, waitSecs: 2 },
    { kind: "starting", elapsedSecs: 3, stillStarting: false },
  ] as const) {
    const down = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "valid", checkedAt: 1 }, local));
    assert.deepEqual([down?.label, down?.dot], ["System One · Jev (Laya down)", "amber"], local.kind);
  }
  const down = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "valid", checkedAt: 1 }, { kind: "not-found" }));
  assert.deepEqual([down?.label, down?.dot], ["System One · Jev (Laya down)", "amber"]);
  const off = systemOneStatusFrom(hostedSnapshot("local-first", { kind: "valid", checkedAt: 1 }));
  assert.deepEqual([off?.label, off?.dot], ["System One · Jev (Laya down)", "amber"]);
});

const VALID_KEY: JevKeyState = { kind: "valid", checkedAt: 1 };

/** A snapshot on `choice` with a valid key, the local Laya in `local`, and what the last asks found. */
function asked(choice: SystemOneChoice, local: SystemOneLocal, layaBusy: boolean, jevReach: JevReach): SystemOneSnapshot {
  return { ...hostedSnapshot(choice, VALID_KEY, local), layaBusy, jevReach };
}

const UP: SystemOneLocal = { kind: "supervised" };
const OFF: SystemOneLocal = { kind: "off" };

test("systemOneStatusFrom shows Jev, green, under hosted first while Jev answers or hasn't been asked", () => {
  const locals: SystemOneLocal[] = [UP, OFF];
  for (const reach of ["unknown", "answers"] as const) {
    for (const local of locals) {
      const status: SystemOneStatus | null = systemOneStatusFrom(asked("hosted-first", local, false, reach));
      assert.deepEqual([status?.label, status?.dot], ["System One · Jev", "green"], `${reach} ${local.kind}`);
    }
  }
});

test("systemOneStatusFrom shows Jev (Laya down), amber, under local first while Laya is unavailable and Jev answers", () => {
  for (const [local, layaBusy] of [[OFF, false], [UP, true], [{ kind: "gave-up" }, false]] as const) {
    const status = systemOneStatusFrom(asked("local-first", local, layaBusy, "answers"));
    assert.deepEqual([status?.label, status?.dot], ["System One · Jev (Laya down)", "amber"], `${local.kind} busy=${layaBusy}`);
    assert.match(status?.tooltip ?? "", /Jev/);
  }
});

test("systemOneStatusFrom shows busy, amber, when nothing can answer and a backend is busy", () => {
  const cases: [SystemOneChoice, SystemOneLocal, boolean, JevReach][] = [
    ["local-only", UP, true, "unknown"],
    ["local-first", UP, true, "busy"],
    ["local-first", UP, true, "unreachable"],
    ["local-first", OFF, false, "busy"],
    ["hosted-first", OFF, false, "busy"],
    ["hosted-first", UP, true, "unreachable"],
  ];
  for (const [choice, local, layaBusy, reach] of cases) {
    const given = choice === "local-only" ? snapshot({ local, layaBusy }) : asked(choice, local, layaBusy, reach);
    const status = systemOneStatusFrom(given);
    assert.deepEqual([status?.label, status?.dot], ["System One · busy", "amber"], `${choice} ${local.kind} ${layaBusy} ${reach}`);
    assert.match(status?.tooltip ?? "", /busy/);
  }
});

test("systemOneStatusFrom shows unavailable, red, when no backend the choice allows can answer", () => {
  for (const choice of ["local-first", "hosted-first"] as const) {
    const status = systemOneStatusFrom(asked(choice, OFF, false, "unreachable"));
    assert.deepEqual([status?.label, status?.dot], ["System One · unavailable", "red"], choice);
    assert.match(status?.tooltip ?? "", /Neither/);
  }
});

test("systemOneStatusFrom shows Laya, green, under hosted first while Jev is unavailable and Laya answers", () => {
  for (const reach of ["busy", "unreachable"] as const) {
    const status = systemOneStatusFrom(asked("hosted-first", UP, false, reach));
    assert.deepEqual([status?.label, status?.dot], ["System One · Laya", "green"], reach);
  }
});

test("systemOneStatusFrom shows Laya (local-only project), green, for a marked project under hosted first", () => {
  const MARKED = true;
  for (const local of [UP, { kind: "adopted" }] as const) {
    for (const reach of ["unknown", "answers", "busy"] as const) {
      const status = systemOneStatusFrom(asked("hosted-first", local, false, reach), MARKED);
      assert.deepEqual([status?.label, status?.dot], ["System One · Laya (local-only project)", "green"], `${local.kind} ${reach}`);
      assert.match(status?.tooltip ?? "", /Local-only project/);
    }
  }
  // A key problem doesn't show: a marked project never uses Jev.
  const noKey = systemOneStatusFrom(hostedSnapshot("hosted-first", { kind: "not-set" }, UP), MARKED);
  assert.equal(noKey?.label, "System One · Laya (local-only project)");
  // The same snapshot for an unmarked project shows Jev.
  assert.equal(systemOneStatusFrom(asked("hosted-first", UP, false, "answers"), false)?.label, "System One · Jev");
});

test("systemOneStatusFrom never shows Jev for a marked project", () => {
  const MARKED = true;
  const cases: [SystemOneChoice, SystemOneLocal, boolean, string, SystemOneStatus["dot"]][] = [
    ["local-first", UP, false, "System One · Laya", "green"],
    ["local-first", OFF, false, "System One · unavailable", "red"],
    ["hosted-first", OFF, false, "System One · unavailable", "red"],
    ["hosted-first", UP, true, "System One · busy", "amber"],
    ["hosted-first", { kind: "not-found" }, false, "System One · Laya not found", "red"],
  ];
  for (const [choice, local, layaBusy, label, dot] of cases) {
    const status = systemOneStatusFrom(asked(choice, local, layaBusy, "answers"), MARKED);
    assert.deepEqual([status?.label, status?.dot], [label, dot], `${choice} ${local.kind} busy=${layaBusy}`);
  }
  // Local only reads the same for a marked project.
  assert.equal(systemOneStatusFrom(hostedSnapshot("local-only", { kind: "not-read" }), MARKED), null);
});

test("systemOneStatusFrom shows a key check in progress as Jev key not checked (yet), amber", () => {
  const status = systemOneStatusFrom(hostedSnapshot("hosted-first", { kind: "checking" }));
  assert.deepEqual([status?.label, status?.dot], ["System One · Jev key not checked", "amber"]);
});

test("spendDisplay formats unknown, normal, warning (80%+), and over-limit (100%+) spend", () => {
  assert.deepEqual(spendDisplay(null), {
    text: "$–",
    tone: "normal",
    ratio: null,
    accessibleName: "Today's spend: unknown",
  });
  assert.deepEqual(spendDisplay(4.25), {
    text: "$4.25",
    tone: "normal",
    ratio: null,
    accessibleName: "Today's spend: $4.25",
  });
  assert.deepEqual(spendDisplay(8, 10), {
    text: "$8.00",
    tone: "warning",
    ratio: 0.8,
    accessibleName: "Today's spend: $8.00 of $10.00 daily limit",
  });
  assert.deepEqual(spendDisplay(10.5, 10), {
    text: "$10.50",
    tone: "over",
    ratio: 1.05,
    accessibleName: "Today's spend: $10.50 of $10.00 daily limit",
  });
});

test("waitingSummary clamps invalid counts and formats singular/plural tooltips", () => {
  assert.deepEqual(waitingSummary(0), {
    count: 0,
    active: false,
    accessibleName: "Waiting on you: 0",
    tooltip: "Nothing waiting on you — open Agents panel",
  });
  assert.deepEqual(waitingSummary(-3).count, 0);
  assert.deepEqual(waitingSummary(1), {
    count: 1,
    active: true,
    accessibleName: "Waiting on you: 1",
    tooltip: "1 item waiting on you — open Agents panel",
  });
  assert.match(waitingSummary(3).tooltip, /^3 items waiting on you/);
});

// --- Component & hook tests ---

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

type Props = Parameters<typeof StatusBar>[0];

function renderBar(over: Partial<Props> = {}) {
  const calls: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const props: Props = {
    projectBranch: {
      projectName: "Quay-2",
      projectPath: "D:/repos/Quay-2",
      branchLabel: "main",
      isWorktree: false,
    },
    waitingCount: 0,
    spendTodayUsd: 4.12,
    spendAllTimeUsd: 42.5,
    archon: { kind: "online", port: 3090 },
    githubTrouble: null,
    systemOne: null,
    soundChime: true,
    onSetSoundChime: (on) => calls.push(`soundChime:${on}`),
    onOpenProjects: () => calls.push("projects"),
    onOpenBranch: () => calls.push("branch"),
    onOpenSourceControl: () => calls.push("source-control"),
    onOpenAgents: () => calls.push("agents"),
    onOpenWorkflows: () => calls.push("workflows"),
    onOpenSpend: () => calls.push("spend"),
    onOpenSystemOne: () => calls.push("system-one"),
    onHide: () => calls.push("hide"),
    ...over,
  };
  act(() => root.render(createElement(StatusBar, props)));
  const footer = container.querySelector('footer[aria-label="Status bar"]') as HTMLElement;
  assert.ok(footer, "status bar footer landmark");
  const buttonNamed = (name: string) => {
    const found = [...footer.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-label") === name,
    );
    assert.ok(found, `button ${name}`);
    return found;
  };
  return { footer, buttonNamed, calls };
}

test("StatusBar renders at 26 px and each item opens its panel or modal", () => {
  const { footer, buttonNamed, calls } = renderBar();
  assert.equal(getComputedStyle(footer).height, `${STATUS_BAR_HEIGHT}px`);

  act(() => buttonNamed("Project: Quay-2").click());
  act(() => buttonNamed("Branch: main").click());
  act(() => buttonNamed("Archon: online").click());
  act(() => buttonNamed("Waiting on you: 0").click());
  act(() => buttonNamed("Today's spend: $4.12").click());

  assert.deepEqual(calls, ["projects", "branch", "workflows", "agents", "spend"]);
});

test("StatusBar hides Archon when unknown or not-installed and glows only live dots", () => {
  const notInstalled = renderBar({ archon: { kind: "not-installed" }, waitingCount: 0 });
  assert.equal(
    notInstalled.footer.querySelector('button[aria-label^="Archon"]') === null,
    true,
    "not-installed hides Archon",
  );
  assert.equal(notInstalled.footer.querySelector('[data-neon="dot"]') === null, true, "no live dots when idle");

  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;

  const live = renderBar({ archon: { kind: "online", port: 3090 }, waitingCount: 2 });
  assert.equal(live.footer.querySelectorAll('[data-neon="dot"]').length, 2, "Archon online + waiting active glow");
  assert.equal(live.buttonNamed("Waiting on you: 2").textContent, "2waiting");
});

test("StatusBar shows Archon offline without a glowing dot and omits missing project/branch", () => {
  const { footer, buttonNamed } = renderBar({
    projectBranch: null,
    archon: { kind: "offline", port: 3090 },
  });
  assert.equal(footer.querySelector('button[aria-label^="Project:"]') === null, true);
  assert.equal(footer.querySelector('button[aria-label^="Branch:"]') === null, true);
  const archonBtn = buttonNamed("Archon: offline");
  assert.match(archonBtn.textContent ?? "", /Archon.*offline/);
  assert.equal(archonBtn.querySelector('[data-neon="dot"]') === null, true);
});

test("the System One item sits beside Archon, is labelled with its state and opens Settings", () => {
  const hidden = renderBar({ systemOne: null });
  assert.equal(hidden.footer.querySelector('button[aria-label^="System One"]') === null, true, "hidden while off");
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;

  const status = systemOneStatusFrom(snapshot({ local: { kind: "adopted" } }));
  const { footer, buttonNamed, calls } = renderBar({ systemOne: status });
  const item = buttonNamed("System One · Laya");
  assert.match(item.title, /Quay won't restart or stop it/);
  assert.equal(item.textContent, "System One · Laya");
  const buttons = [...footer.querySelectorAll("button")];
  assert.equal(buttons.indexOf(item), buttons.indexOf(buttonNamed("Archon: online")) + 1, "right after Archon");
  act(() => item.click());
  assert.deepEqual(calls, ["system-one"]);
});

test("the System One item's dot is coloured by its state", () => {
  const taken = systemOneStatusFrom(snapshot({ local: { kind: "port-taken" } }));
  const { buttonNamed } = renderBar({ systemOne: taken });
  const dot = buttonNamed("System One · port 8765 taken").querySelector("[data-dot]");
  assert.equal(dot?.getAttribute("data-dot"), "red");
});

test("right-clicking the status bar opens Hide status bar and invokes onHide", () => {
  const { footer, calls } = renderBar();
  act(() => {
    footer.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 500 }),
    );
  });
  const menu = document.body.querySelector<HTMLElement>('[role="menu"][aria-label="Status bar menu"]');
  assert.ok(menu, "status bar context menu");
  const hideItem = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === "Hide status bar",
  );
  assert.ok(hideItem, "Hide status bar menuitem");
  act(() => hideItem.click());
  assert.deepEqual(calls, ["hide"]);
});

test("the mute button is the bar's last item and shows the Sound chime setting as aria-pressed", () => {
  const sounding = renderBar({ soundChime: true });
  const buttons = sounding.footer.querySelectorAll("button");
  const mute = sounding.buttonNamed("Mute chimes");
  assert.equal(buttons[buttons.length - 1], mute, "after today's spend, at the far right");
  assert.equal(mute.getAttribute("aria-pressed"), "false");
  assert.match(mute.title, /Chimes on/);
  act(() => mute.click());
  assert.deepEqual(sounding.calls, ["soundChime:false"]);

  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;

  const muted = renderBar({ soundChime: false });
  const unmute = muted.buttonNamed("Mute chimes");
  assert.equal(unmute.getAttribute("aria-pressed"), "true");
  assert.match(unmute.title, /Chimes muted/);
  act(() => unmute.click());
  assert.deepEqual(muted.calls, ["soundChime:true"]);
});

test("muting from the status bar turns the saved Sound chime setting off and keeps the chime volume", () => {
  const storage = memoryStorage({ quay_chime_volume: "0.6" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };

  const Bar = () => {
    const { prefs, setPref } = useShellPrefs(storage);
    return createElement(StatusBar, {
      projectBranch: null,
      waitingCount: 0,
      spendTodayUsd: null,
      archon: { kind: "unknown" },
      githubTrouble: null,
      systemOne: null,
      soundChime: prefs.soundChime,
      onSetSoundChime: (on: boolean) => setPref("soundChime", on),
      onOpenProjects: () => {},
      onOpenBranch: () => {},
      onOpenSourceControl: () => {},
      onOpenAgents: () => {},
      onOpenWorkflows: () => {},
      onOpenSpend: () => {},
      onOpenSystemOne: () => {},
      onHide: () => {},
    });
  };
  act(() => root.render(createElement(Bar)));
  const mute = () => container.querySelector<HTMLButtonElement>('button[aria-label="Mute chimes"]')!;

  act(() => mute().click());
  assert.equal(readShellPrefs(storage).soundChime, false, "muted is saved, so a restart stays muted");
  assert.equal(readShellPrefs(storage).chimeVolume, 0.6);
  assert.equal(mute().getAttribute("aria-pressed"), "true");

  act(() => mute().click());
  assert.equal(readShellPrefs(storage).soundChime, true);
  assert.equal(readShellPrefs(storage).chimeVolume, 0.6);
  assert.equal(mute().getAttribute("aria-pressed"), "false");
});

test("useArchonHealth probes archon_check_health only while enabled", async () => {
  const calls: string[] = [];
  fakeInvoke(async (cmd) => {
    calls.push(cmd);
    if (cmd === "archon_check_health") {
      return { running: true, installed: true, port: 3090 };
    }
    return null;
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };

  const Probe = ({ enabled, workflowsOnline }: { enabled: boolean; workflowsOnline: boolean | null }) => {
    const state = useArchonHealth({ enabled, workflowsOnline });
    return createElement("span", { "data-state": JSON.stringify(state) });
  };

  await act(async () => root.render(createElement(Probe, { enabled: false, workflowsOnline: null })));
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("span")?.getAttribute("data-state"), '{"kind":"unknown"}');

  await act(async () => root.render(createElement(Probe, { enabled: true, workflowsOnline: null })));
  assert.deepEqual(calls, ["archon_check_health"]);
  assert.equal(
    container.querySelector("span")?.getAttribute("data-state"),
    '{"kind":"online","port":3090}',
  );

  await act(async () => root.render(createElement(Probe, { enabled: true, workflowsOnline: false })));
  assert.equal(
    container.querySelector("span")?.getAttribute("data-state"),
    '{"kind":"offline","port":3090}',
  );
});

test("a GitHub item shows only while polling is in trouble, and opens Source control (#1238)", () => {
  const github = (footer: HTMLElement) => footer.querySelector<HTMLButtonElement>('button[aria-label^="GitHub"]');
  const trouble = { dotClass: "bg-[#f85149]", text: "GitHub polling stopped: not signed in", tooltip: "Polling stopped · not signed in" };
  const { footer, calls } = renderBar({ githubTrouble: trouble, onOpenSourceControl: () => calls.push("source-control") });
  const item = github(footer);
  assert.ok(item);
  assert.equal(item.textContent, "GitHub");
  assert.equal(item.getAttribute("aria-label"), "GitHub polling stopped: not signed in — open Source control");
  assert.equal(item.title, "Polling stopped · not signed in");
  assert.ok(item.querySelector("[aria-hidden='true']")?.classList.contains("bg-[#f85149]"));
  act(() => item.click());
  assert.deepEqual(calls, ["source-control"]);
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;

  assert.equal(github(renderBar({ githubTrouble: null }).footer) === null, true);
});
