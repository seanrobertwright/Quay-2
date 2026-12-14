/// <reference types="node" />
// The Files section follows the card's selected row into worktrees (#1315): the real
// `ProjectsPanel` rendered into happy-dom, with only Tauri's `invoke` faked, which stands in for
// the `project_files_list` command. Selecting a worktree row re-roots the section and its header
// names the folder shown; each root keeps its own expanded folders while Quay runs; a worktree
// that goes away while its tree is shown falls back to the project's folder.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;
type GitWorktree = import("../git/types.ts").GitWorktree;

const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };
const BETA_MAIN: GitWorktree = {
  path: "C:/src/beta",
  head: "0123456789abcdef",
  branch: "refs/heads/master",
  is_main: true,
  is_bare: false,
  is_locked: false,
};
const BETA_WT: GitWorktree = { ...BETA_MAIN, path: "C:/src/beta-wt", branch: "refs/heads/ticket-1315", is_main: false };

type Entry = { name: string; kind: "folder" | "file" | "link" };
/** Each root's folders as the backend lists them, already sorted. */
const FOLDERS: Record<string, Record<string, Entry[]>> = {
  [BETA.path]: {
    "": [
      { name: "src", kind: "folder" },
      { name: "README.md", kind: "file" },
    ],
    src: [{ name: "main.rs", kind: "file" }],
  },
  [BETA_WT.path]: {
    "": [
      { name: "docs", kind: "folder" },
      { name: "wt-only.md", kind: "file" },
    ],
    docs: [{ name: "guide.md", kind: "file" }],
  },
};

let listed: { root: unknown; path: unknown }[] = [];
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  listed = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd !== "project_files_list") return null;
    listed.push({ root: args.root, path: args.path });
    const entries = FOLDERS[String(args.root)]?.[String(args.path)];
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

/** Changes the worktrees the panel is given, as a refresh after a removal does. */
let setWorktrees: (wts: GitWorktree[]) => void = () => {};

/** The panel with the selection the app keeps: selecting a row makes its folder the active one. */
function Harness() {
  const [active, setActive] = useState<string>(BETA.path);
  const [wts, setWts] = useState<GitWorktree[]>([BETA_MAIN, BETA_WT]);
  setWorktrees = setWts;
  const none = () => {};
  return createElement(ProjectsPanel, {
    projects: [BETA],
    activeProject: active,
    terminals: [],
    activeTerminalId: null,
    bridgePort: 0,
    projectWorktrees: { [BETA.path]: wts },
    onSelectTerminal: none,
    onCloseTerminal: none,
    onNewTerminal: none,
    onSelectProject: setActive,
    onAddProject: none,
    onRemoveProject: none,
    onOpenSettings: none,
    onOpenSwarm: none,
    onOpenTopos: none,
    onOpenNewWorktree: none,
    onRemoveWorktree: none,
  });
}

function renderRail() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(createElement(Harness)));
}

/** Lets the fake listings resolve and React render what they returned. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

const filesHeader = () => {
  const header = document.querySelector<HTMLButtonElement>("button[data-card-section='Files']");
  assert.ok(header, "no Files section header");
  return header;
};
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const rowNames = () => rows().map((r) => r.getAttribute("aria-label") ?? "");

function row(label: string): HTMLElement {
  const found = rows().find((r) => r.getAttribute("aria-label") === label);
  assert.ok(found, `no row ${label} in ${rowNames().join(" | ")}`);
  return found;
}

function click(el: HTMLElement) {
  act(() => el.click());
}

/** The worktree's row in the Worktrees section, unfolding the section first. */
function worktreeRow(): HTMLElement {
  const expand = document.querySelector<HTMLElement>('button[title="Expand worktrees"]');
  if (expand) click(expand);
  const found = document.querySelector<HTMLElement>(`[data-pie-folder="${BETA_WT.path}"]`);
  assert.ok(found, "no worktree row");
  return found;
}

const projectRow = () => {
  const found = [...document.querySelectorAll<HTMLElement>("[data-project-header]")].find((el) => el.dataset.projectHeader === BETA.path);
  assert.ok(found, "no project row");
  return found;
};

test("selecting a worktree row re-roots the Files section, its header names the folder, and the project's expanded folders come back", async () => {
  renderRail();
  click(filesHeader());
  await settle();
  assert.equal(filesHeader().textContent?.includes("beta"), true, `header: ${filesHeader().textContent}`);
  click(row("src"));
  await settle();
  assert.deepEqual(rowNames(), ["src", "main.rs", "README.md"]);

  click(worktreeRow());
  await settle();
  assert.deepEqual(listed[listed.length - 1], { root: BETA_WT.path, path: "" });
  assert.deepEqual(rowNames(), ["docs", "wt-only.md"], "the worktree's own folder is shown");
  assert.equal(filesHeader().textContent?.includes("ticket-1315"), true, `header: ${filesHeader().textContent}`);
  click(row("docs"));
  await settle();
  assert.deepEqual(rowNames(), ["docs", "guide.md", "wt-only.md"]);

  click(projectRow());
  await settle();
  assert.deepEqual(rowNames(), ["src", "main.rs", "README.md"], "the project's expanded folders are restored");
  assert.equal(filesHeader().textContent?.includes("ticket-1315"), false, `header: ${filesHeader().textContent}`);

  click(worktreeRow());
  await settle();
  assert.deepEqual(rowNames(), ["docs", "guide.md", "wt-only.md"], "the worktree's expanded folders are restored");
});

test("a worktree removed while its tree is shown falls back to the project's folder", async () => {
  renderRail();
  click(filesHeader());
  await settle();
  click(worktreeRow());
  await settle();
  assert.deepEqual(rowNames(), ["docs", "wt-only.md"]);

  act(() => setWorktrees([BETA_MAIN]));
  await settle();
  assert.deepEqual(listed[listed.length - 1], { root: BETA.path, path: "" });
  assert.deepEqual(rowNames(), ["src", "README.md"], "the project's folder is shown");
  assert.equal(filesHeader().textContent?.includes("ticket-1315"), false, `header: ${filesHeader().textContent}`);
});
