/// <reference types="node" />
// The palette reports each command it runs, so the pie's Palette slices can copy the most recent
// ones, and runs a command by id for a slice, open or closed.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { CommandPalette } = await import("./CommandPalette.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function mount(isOpen: boolean, companionFolded: boolean | null = null, props: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const ran: { id: string; title: string }[] = [];
  const runner: { current: ((id: string) => boolean) | null } = { current: null };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(CommandPalette, {
        isOpen,
        onClose: () => calls.push("close"),
        projects: [],
        activeProject: "",
        terminals: [],
        activeTerminalId: null,
        onSelectProject: noop,
        onSelectTerminal: noop,
        onSetLayout: (layout: string) => calls.push(`layout:${layout}`),
        onToggleZoom: noop,
        onFocusNextPane: noop,
        onNewTerminal: noop,
        onOpenWorkspaceSettings: noop,
        onOpenSettings: () => calls.push("settings"),
        onOpenSwarmBuilder: noop,
        onLaunchSwarmPreset: noop,
        savedSwarms: [],
        onOpenActionLog: noop,
        onBroadcast: noop,
        onOpenDiffInspector: noop,
        onAddProject: noop,
        onRanCommand: (command: { id: string; title: string }) => ran.push(command),
        runnerRef: runner,
        companion: companionFolded === null ? undefined : { folded: companionFolded, onToggle: () => calls.push("companion") },
        ...props,
      })
    )
  );
  return { calls, ran, runner };
}

const button = (title: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(title))!;

test("a command run from the palette, by click or Enter, is reported with its id and title", async () => {
  const { calls, ran } = await mount(true);
  await act(async () => button("2x2 Quad Grid Layout").click());
  assert.deepEqual(calls, ["layout:grid", "close"]);
  assert.deepEqual(ran, [{ id: "layout-grid", title: "2x2 Quad Grid Layout" }]);

  const input = document.querySelector("input")!;
  await act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  assert.equal(ran.length, 2);
  assert.equal(ran[1].id, "layout-single", "the first command, selected when the palette opens");
});

test("the runner runs a command by id with the palette closed, and says when no command has that id", async () => {
  const { calls, ran, runner } = await mount(false);
  let found = false;
  await act(async () => void (found = runner.current?.("layout-split-v") ?? false));
  assert.equal(found, true);
  assert.deepEqual(calls, ["layout:split-vertical"]);
  assert.equal(runner.current?.("gone"), false);
  assert.deepEqual(ran, [], "a run from the pie is not a run from the palette");
});

test("Open Settings runs onOpenSettings and closes the palette", async () => {
  const { calls } = await mount(true);
  const openSettings = button("Open Settings");
  assert.ok(openSettings, "Open Settings command");
  await act(async () => openSettings.click());
  assert.deepEqual(calls, ["settings", "close"]);
});

test("the palette folds the companion, under the name of what it will do (#861)", async () => {
  const { calls, ran } = await mount(true, false);
  await act(async () => button("Fold companion").click());
  assert.deepEqual(calls, ["companion", "close"]);
  assert.deepEqual(ran, [{ id: "companion-fold", title: "Fold companion" }]);
});

test("while the companion is folded the palette's command unfolds it (#861)", async () => {
  const { calls, ran } = await mount(true, true);
  await act(async () => button("Unfold companion").click());
  assert.deepEqual(calls, ["companion", "close"]);
  assert.deepEqual(ran, [{ id: "companion-fold", title: "Unfold companion" }]);
});

test("a hidden project, its worktrees and their terminals leave the palette, and come back when it is shown (P21)", async () => {
  const terminal = (id: string, name: string, project_path: string) => ({
    id,
    name,
    project_path,
    run_kind: "claude",
    permission_mode: "normal",
    live_mode: "normal",
    claude_status: "exited",
    auto_approved_count: 0,
  });
  const worktree = (path: string, branch: string, is_main = false) => ({ path, head: "abc1234", branch: `refs/heads/${branch}`, is_main, is_bare: false, is_locked: false });
  const shown = { path: "C:/alpha", name: "Alpha project", terminal_ids: [] };
  const hidden = { path: "C:/beta", name: "Beta project", terminal_ids: [], hidden: true };
  const props = {
    activeProject: "C:/alpha",
    terminals: [
      terminal("a1", "alpha-term", "C:/alpha"),
      terminal("b1", "beta-term", "C:/beta"),
      terminal("bwt", "beta-wt-term", "D:/wt/beta-one"),
      terminal("bsub", "beta-sub-term", "C:/beta/sub"),
    ],
    projectWorktrees: {
      "C:/alpha": [worktree("C:/alpha", "main", true), worktree("D:/wt/alpha-one", "alpha-branch")],
      "C:/beta": [worktree("C:/beta", "main", true), worktree("D:/wt/beta-one", "beta-branch")],
    },
  };
  const listed = () => [...document.querySelectorAll("button")].map((b) => b.textContent ?? "");
  const has = (text: string) => listed().some((t) => t.includes(text));

  await mount(true, null, { ...props, projects: [shown, hidden] });
  for (const gone of ["Beta project", "beta-branch", "beta-term", "beta-wt-term", "beta-sub-term"]) assert.equal(has(gone), false, gone);
  for (const kept of ["Alpha project", "alpha-branch", "alpha-term"]) assert.equal(has(kept), true, kept);

  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;
  await mount(true, null, { ...props, projects: [shown, { ...hidden, hidden: false }] });
  for (const back of ["Beta project", "beta-branch", "beta-term", "beta-wt-term", "beta-sub-term"]) assert.equal(has(back), true, back);
});
