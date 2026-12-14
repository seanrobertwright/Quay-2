/// <reference types="node" />
// Opening files and the row menu of the Files section (#1314): the real `ProjectsPanel` rendered
// into happy-dom, with only Tauri's `invoke` (the listing, the open-in-VS-Code command and the
// opener plugin) and the clipboard faked. They check what a user observes: what a click or Enter
// on a file asks for, and what each menu item does, from each way of opening the menu. An element
// is compared as a boolean or a string, since a failed assertion on a happy-dom element prints the
// whole document.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;

const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };

type Entry = { name: string; kind: "folder" | "file" | "link" };
/** The folders of beta as the backend lists them, already sorted. */
const FOLDERS: Record<string, Entry[]> = {
  "": [
    { name: "src", kind: "folder" },
    { name: "shared.md", kind: "link" },
    { name: "README.md", kind: "file" },
  ],
  src: [
    { name: "deep", kind: "folder" },
    { name: "lib.rs", kind: "file" },
  ],
  "src/deep": [{ name: "mod.rs", kind: "file" }],
};

let invoked: { cmd: string; args: Record<string, unknown> }[] = [];
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  invoked = [];
  fakeInvoke(async (cmd, args) => {
    invoked.push({ cmd, args });
    if (cmd !== "project_files_list") return null;
    const entries = FOLDERS[String(args.path)];
    if (!entries) throw `no such folder ${String(args.path)}`;
    return entries;
  });
});
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
});

function renderRail() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const none = () => {};
  act(() =>
    root.render(
      createElement(ProjectsPanel, {
        projects: [BETA],
        activeProject: BETA.path,
        terminals: [],
        activeTerminalId: null,
        bridgePort: 0,
        projectWorktrees: {},
        onSelectTerminal: none,
        onCloseTerminal: none,
        onNewTerminal: none,
        onSelectProject: none,
        onAddProject: none,
        onRemoveProject: none,
        onOpenSettings: none,
        onOpenSwarm: none,
        onOpenTopos: none,
        onOpenNewWorktree: none,
        onRemoveWorktree: none,
      })
    )
  );
  return container;
}

/** Lets the fakes resolve and React render what they returned. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const rowNames = () => rows().map((r) => r.getAttribute("aria-label") ?? "");

function row(label: string): HTMLElement {
  const found = rows().find((r) => r.getAttribute("aria-label") === label);
  assert.ok(found, `no row ${label} in ${rowNames().join(" | ")}`);
  return found;
}

/** Unfolds the Files section and `src/deep`, and waits for them to list. */
async function openFiles() {
  const header = document.querySelector<HTMLButtonElement>("button[data-card-section='Files']");
  assert.ok(header, "no Files section header");
  act(() => header.click());
  await settle();
  act(() => row("src").click());
  await settle();
  act(() => row("deep").click());
  await settle();
}

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement as HTMLElement;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

/** The open-in-VS-Code calls made so far. */
const opened = () => invoked.filter((c) => c.cmd === "open_file_in_vscode").map((c) => c.args);

test("clicking a file, a linked file, or pressing Enter on a file opens it in VS Code by its absolute path", async () => {
  renderRail();
  await openFiles();

  act(() => row("README.md").click());
  act(() => row("shared.md, link").click());
  row("shared.md, link").focus();
  press("Home");
  press("ArrowDown");
  press("ArrowDown");
  assert.equal(document.activeElement?.getAttribute("aria-label"), "mod.rs");
  press("Enter");
  await settle();

  assert.deepEqual(opened(), [
    { root: BETA.path, path: "C:\\src\\beta\\README.md" },
    { root: BETA.path, path: "C:\\src\\beta\\shared.md" },
    { root: BETA.path, path: "C:\\src\\beta\\src\\deep\\mod.rs" },
  ]);
});

test("clicking or pressing Enter on a folder toggles it and opens nothing", async () => {
  renderRail();
  await openFiles();
  act(() => row("src").click());
  assert.equal(row("src").getAttribute("aria-expanded"), "false", "a click folds the folder");
  row("src").focus();
  press("Enter");
  await settle();
  assert.equal(row("src").getAttribute("aria-expanded"), "true", "Enter unfolds it");
  assert.deepEqual(opened(), []);
});
