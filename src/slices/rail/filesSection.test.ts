/// <reference types="node" />
// The Files section of a project card (#1311): the real `ProjectsPanel` rendered into happy-dom,
// with only Tauri's `invoke` faked, which stands in for the `project_files_list` command. They
// check what a user observes: the section folds and unfolds, folders list when expanded, links and
// unreadable folders show as such, and the tree walks by keyboard. An element is compared as a
// boolean or a string, since a failed assertion on a happy-dom element prints the whole document.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;
type GitWorktree = import("../git/types.ts").GitWorktree;

const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };
const BETA_WT: GitWorktree = {
  path: "C:\\src\\beta-wt",
  head: "0123456789abcdef",
  branch: "refs/heads/ticket-1311",
  is_main: false,
  is_bare: false,
  is_locked: false,
};
const BETA_MAIN: GitWorktree = { ...BETA_WT, path: BETA.path, branch: "refs/heads/master", is_main: true };

type Entry = { name: string; kind: "folder" | "file" | "link"; ignored?: boolean };
/** The folders of beta as the backend lists them, already sorted. */
const FOLDERS: Record<string, Entry[]> = {
  "": [
    { name: "docs", kind: "folder" },
    { name: "locked", kind: "folder" },
    { name: "src", kind: "folder" },
    { name: "escape", kind: "link" },
    { name: ".gitignore", kind: "file" },
    { name: "Build.md", kind: "file" },
    { name: "README.md", kind: "file" },
  ],
  docs: [
    { name: "build", kind: "folder", ignored: true },
    { name: "guide.md", kind: "file" },
    { name: "notes.tmp", kind: "file", ignored: true },
  ],
  src: [
    { name: "deep", kind: "folder" },
    { name: "lib.rs", kind: "file" },
  ],
  "src/deep": [],
};

let listed: { root: unknown; path: unknown }[] = [];
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  listed = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd !== "project_files_list") return null;
    listed.push({ root: args.root, path: args.path });
    const path = String(args.path);
    if (path === "locked") throw "Access denied: C:\\src\\beta\\locked";
    const entries = FOLDERS[path];
    if (!entries) throw `no such folder ${path}`;
    return entries.map((e) => ({ ignored: false, ...e }));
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
        projectWorktrees: { [BETA.path]: [BETA_MAIN, BETA_WT] },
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

/** Lets the fake listings resolve and React render what they returned. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

const filesHeader = () => document.querySelector<HTMLButtonElement>("button[data-card-section='Files']");
const tree = () => document.querySelector<HTMLElement>('[role="tree"]');
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const rowNames = () => rows().map((r) => r.getAttribute("aria-label") ?? "");

function row(label: string): HTMLElement {
  const found = rows().find((r) => r.getAttribute("aria-label") === label);
  assert.ok(found, `no row ${label} in ${rowNames().join(" | ")}`);
  return found;
}

/** Unfolds the Files section and waits for the root to list. */
async function openFiles() {
  const header = filesHeader();
  assert.ok(header, "no Files section header");
  act(() => header.click());
  await settle();
}

function press(key: string) {
  const target = document.activeElement as HTMLElement;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const focused = () => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label") ?? null;

test("the Files section comes after Worktrees, starts folded, and unfolds and folds from its header", async () => {
  renderRail();
  const header = filesHeader();
  assert.ok(header, "no Files section header");
  const worktrees = document.querySelector<HTMLElement>('button[title="Expand worktrees"]');
  assert.ok(worktrees, "no Worktrees header");
  assert.equal(Boolean(worktrees.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING), true, "Files comes after Worktrees");
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(tree() === null, true, "a folded section shows no tree");
  assert.deepEqual(listed, [], "a folded section lists nothing");

  await openFiles();
  assert.equal(header.getAttribute("aria-expanded"), "true");
  assert.equal(header.getAttribute("aria-controls"), tree()?.parentElement?.id ?? tree()?.id);
  assert.deepEqual(listed, [{ root: BETA.path, path: "" }]);
  assert.deepEqual(rowNames(), ["docs", "locked", "src", "escape, link", ".gitignore", "Build.md", "README.md"]);

  act(() => header.click());
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(tree() === null, true, "folding hides the tree");
});

test("expanding a folder lists it under the folder, one level deeper", async () => {
  renderRail();
  await openFiles();
  const src = row("src");
  assert.equal(src.getAttribute("aria-expanded"), "false");
  assert.equal(src.getAttribute("aria-level"), "1");
  act(() => src.click());
  await settle();
  assert.deepEqual(listed[listed.length - 1], { root: BETA.path, path: "src" });
  assert.equal(row("src").getAttribute("aria-expanded"), "true");
  assert.deepEqual(rowNames(), ["docs", "locked", "src", "deep", "lib.rs", "escape, link", ".gitignore", "Build.md", "README.md"]);
  assert.equal(row("deep").getAttribute("aria-level"), "2");

  act(() => row("src").click());
  assert.equal(row("src").getAttribute("aria-expanded"), "false");
  assert.equal(rowNames().includes("deep"), false, "collapsing hides the folder's entries");
});

test("a link shows its marker, has no expanded state, and doesn't expand", async () => {
  renderRail();
  await openFiles();
  const link = row("escape, link");
  assert.equal(link.hasAttribute("aria-expanded"), false);
  assert.equal(link.querySelector("[data-link-marker]") !== null, true, "no link marker");
  const before = listed.length;
  act(() => link.click());
  link.focus();
  press("Enter");
  press("ArrowRight");
  await settle();
  assert.equal(listed.length, before, "a link is never listed");
});

test("entries git ignores are dimmed and announce that git ignores them; the rest are not", async () => {
  renderRail();
  await openFiles();
  act(() => row("docs").click());
  await settle();
  const dimmed = () => rows().filter((r) => r.hasAttribute("data-ignored")).map((r) => r.getAttribute("aria-label"));
  assert.deepEqual(dimmed(), ["build, ignored by git", "notes.tmp, ignored by git"]);
  assert.equal(row("guide.md").hasAttribute("data-ignored"), false);
  assert.equal(row("build, ignored by git").getAttribute("aria-expanded"), "false", "an ignored folder still expands");
});

test("a folder Quay can't read shows an inline error row, and the rest of the tree still works", async () => {
  renderRail();
  await openFiles();
  act(() => row("locked").click());
  await settle();
  const error = rows().find((r) => r.textContent?.includes("Access denied"));
  assert.ok(error, `no error row in ${rowNames().join(" | ")}`);
  assert.equal(error.getAttribute("aria-level"), "2");
  assert.equal(rowNames().indexOf(error.getAttribute("aria-label") ?? "") === rowNames().indexOf("locked") + 1, true, "the error sits under its folder");

  act(() => row("docs").click());
  await settle();
  assert.equal(rowNames().includes("guide.md"), true, "another folder still expands");
});

test("a listing that comes back after a newer one for the same folder is dropped", async () => {
  const releases: (() => void)[] = [];
  let calls = 0;
  fakeInvoke(async (cmd, args) => {
    if (cmd !== "project_files_list") return null;
    if (args.path === "") return FOLDERS[""];
    calls += 1;
    const answer: Entry[] = calls === 1 ? [{ name: "stale.rs", kind: "file" }] : [{ name: "fresh.rs", kind: "file" }];
    return new Promise<Entry[]>((resolve) => releases.push(() => resolve(answer)));
  });
  renderRail();
  await openFiles();
  act(() => row("src").click());
  act(() => row("src").click());
  act(() => row("src").click());
  assert.equal(releases.length, 2);
  releases[1]();
  await settle();
  releases[0]();
  await settle();
  assert.equal(rowNames().includes("fresh.rs"), true);
  assert.equal(rowNames().includes("stale.rs"), false, "the older listing replaced the newer one");
});

test("the tree is one tab stop and walks by arrow keys, Home, End, type-ahead and Enter", async () => {
  renderRail();
  await openFiles();
  const tabStops = () => rows().filter((r) => r.tabIndex === 0).map((r) => r.getAttribute("aria-label"));
  assert.deepEqual(tabStops(), ["docs"], "the first row is the one tab stop");

  row("docs").focus();
  press("ArrowDown");
  assert.equal(focused(), "locked");
  press("ArrowDown");
  assert.equal(focused(), "src");
  assert.deepEqual(tabStops(), ["src"], "the tab stop follows focus");
  press("ArrowUp");
  press("ArrowDown");
  assert.equal(focused(), "src");

  press("ArrowRight");
  await settle();
  assert.equal(row("src").getAttribute("aria-expanded"), "true", "→ expands a folded folder");
  assert.equal(focused(), "src", "expanding stays on the folder");
  press("ArrowRight");
  assert.equal(focused(), "deep", "→ on an open folder steps into it");
  press("ArrowLeft");
  assert.equal(focused(), "src", "← on a row inside a folder steps to the folder");
  press("ArrowLeft");
  assert.equal(row("src").getAttribute("aria-expanded"), "false", "← collapses an open folder");
  assert.equal(focused(), "src");

  press("End");
  assert.equal(focused(), "README.md");
  press("ArrowDown");
  assert.equal(focused(), "README.md", "↓ stops at the last row");
  press("Home");
  assert.equal(focused(), "docs");
  press("ArrowUp");
  assert.equal(focused(), "docs", "↑ stops at the first row");

  press("b");
  assert.equal(focused(), "Build.md", "type-ahead jumps to the next name starting with the letter, ignoring case");
  press("u");
  assert.equal(focused(), "Build.md", "letters typed together extend the search");
  await new Promise((resolve) => setTimeout(resolve, 600));
  press("r");
  assert.equal(focused(), "README.md", "after a pause a letter starts a new search");
  press("Home");
  await new Promise((resolve) => setTimeout(resolve, 600));
  press("e");
  assert.equal(focused(), "escape, link", "type-ahead matches a link by its name");

  press("Home");
  press("Enter");
  await settle();
  assert.equal(row("docs").getAttribute("aria-expanded"), "true", "Enter expands a folder");
  assert.equal(rowNames().includes("guide.md"), true);
  press("Enter");
  assert.equal(row("docs").getAttribute("aria-expanded"), "false", "Enter collapses it again");
  assert.deepEqual(tabStops(), ["docs"]);
});
