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
    return { entries, remaining: 0, capped: false, pageSize: 500, readCap: 10_000 };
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

const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const menuItems = () => [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].map((i) => i.textContent);

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
  });
}

test("right-click, the Menu key and Shift+F10 open a row's menu, for files and folders alike", async () => {
  renderRail();
  await openFiles();

  rightClick(row("lib.rs"));
  assert.equal(menu()?.getAttribute("aria-label"), "File lib.rs");
  assert.deepEqual(menuItems(), ["Reveal in Explorer", "Copy path", "Copy relative path"]);
  assert.deepEqual([menu()?.style.left, menu()?.style.top], ["40px", "50px"], "a right-click opens the menu at the pointer");
  press("Escape");
  assert.equal(menu() === null, true);

  assert.equal(document.activeElement === row("lib.rs"), true, "focus goes back to the row");
  press("Home");
  const src = row("src");
  assert.equal(document.activeElement === src, true);
  src.getBoundingClientRect = () => ({ left: 12, top: 30, right: 200, bottom: 44, width: 188, height: 14, x: 12, y: 30, toJSON: () => ({}) });
  for (const keys of [{ key: "F10", shiftKey: true }, { key: "ContextMenu" }]) {
    press(keys.key, keys);
    assert.equal(menu()?.getAttribute("aria-label"), "Folder src", keys.key);
    assert.deepEqual([menu()?.style.left, menu()?.style.top], ["12px", "44px"], keys.key);
    assert.equal(document.activeElement?.textContent, "Reveal in Explorer", "focus starts on the first item");
    press("Escape");
    assert.equal(menu() === null, true, "Escape closes the menu");
    assert.equal(document.activeElement === row("src"), true, "focus goes back to the row");
  }
  assert.deepEqual(opened(), [], "opening a menu opens no file");
});

/** Fakes the clipboard; what is written to it lands in the returned list. */
function fakeClipboard(): string[] {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void written.push(text) }, configurable: true });
  return written;
}

/** Opens the menu on `el` and chooses the item named `name`. */
function choose(el: HTMLElement, name: string) {
  rightClick(el);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === name);
  assert.ok(item, `no item ${name}`);
  act(() => item.click());
}

test("Copy path and Copy relative path put the row's absolute and relative path on the clipboard", async () => {
  const written = fakeClipboard();
  renderRail();
  await openFiles();
  choose(row("mod.rs"), "Copy path");
  choose(row("mod.rs"), "Copy relative path");
  choose(row("README.md"), "Copy relative path");
  choose(row("deep"), "Copy path");
  await settle();
  assert.deepEqual(written, ["C:\\src\\beta\\src\\deep\\mod.rs", "src\\deep\\mod.rs", "README.md", "C:\\src\\beta\\src\\deep"]);
  assert.equal(menu() === null, true, "choosing an item closes the menu");
});

test("Reveal in Explorer asks the opener plugin to reveal that row's path", async () => {
  renderRail();
  await openFiles();
  choose(row("lib.rs"), "Reveal in Explorer");
  choose(row("shared.md, link"), "Reveal in Explorer");
  await settle();
  assert.deepEqual(
    invoked.filter((c) => c.cmd.startsWith("plugin:opener")),
    [
      { cmd: "plugin:opener|reveal_item_in_dir", args: { paths: ["C:\\src\\beta\\src\\lib.rs"] } },
      { cmd: "plugin:opener|reveal_item_in_dir", args: { paths: ["C:\\src\\beta\\shared.md"] } },
    ]
  );
  assert.deepEqual(opened(), []);
});
