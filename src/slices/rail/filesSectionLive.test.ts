/// <reference types="node" />
// Live updates in the Files section (#1316): the real `ProjectsPanel` rendered into happy-dom, with
// only Tauri's `invoke` faked, which stands in for the `project_files_list`, `project_files_watch`
// and `project_files_unwatch` commands, and the backend's "folder changed" event sent with
// `emitEvent`. They check what a user observes, and which folders the backend is asked to watch:
// a changed folder lists again, a folder past the watch limit is marked "not live", what the tree
// stops showing is unwatched, and the Refresh button lists the expanded folders again.
import { emitEvent, fakeInvoke } from "../../test-support/dom.ts";
import { FOLDER_CHANGED_EVENT } from "../project-files/fileTree.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;
type GitWorktree = import("../git/types.ts").GitWorktree;

const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };
const BETA_MAIN: GitWorktree = {
  path: BETA.path,
  head: "0123456789abcdef",
  branch: "refs/heads/master",
  is_main: true,
  is_bare: false,
  is_locked: false,
};
const BETA_WT: GitWorktree = { ...BETA_MAIN, path: "C:\\src\\beta-wt", branch: "refs/heads/ticket-1316", is_main: false };

type Entry = { name: string; kind: "folder" | "file" | "link"; ignored?: boolean };
/** Each root's folders as the backend lists them now, already sorted; a test changes them as an agent would. */
let folders: Record<string, Record<string, Entry[]>> = {};
/** The folders the fake backend watches, as `root|path`. */
let watched = new Set<string>();
/** Folders the fake backend reports as over the watch limit. */
let overLimit = new Set<string>();
let listed: { root: unknown; path: unknown }[] = [];
let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  folders = {
    [BETA.path]: {
      "": [
        { name: "docs", kind: "folder" },
        { name: "src", kind: "folder" },
        { name: "README.md", kind: "file" },
      ],
      docs: [{ name: "guide.md", kind: "file" }],
      src: [
        { name: "deep", kind: "folder" },
        { name: "lib.rs", kind: "file" },
      ],
      "src/deep": [{ name: "mod.rs", kind: "file" }],
    },
    [BETA_WT.path]: {
      "": [{ name: "wt-only.md", kind: "file" }],
    },
  };
  watched = new Set();
  overLimit = new Set();
  listed = [];
  fakeInvoke(async (cmd, args) => {
    const key = `${String(args.root)}|${String(args.path)}`;
    if (cmd === "project_files_watch") {
      if (overLimit.has(String(args.path))) return "overLimit";
      watched.add(key);
      return "live";
    }
    if (cmd === "project_files_unwatch") {
      watched.delete(key);
      return null;
    }
    if (cmd !== "project_files_list") return null;
    listed.push({ root: args.root, path: args.path });
    const entries = folders[String(args.root)]?.[String(args.path)];
    if (!entries) throw `no such folder ${String(args.path)}`;
    return { entries: entries.map((e) => ({ ignored: false, ...e })), remaining: 0, capped: false, pageSize: 500, readCap: 10_000 };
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

/** Lets the panel's projects and worktrees be changed, as the app does. */
let setActive: (path: string) => void = () => {};
let setProjects: (projects: Project[]) => void = () => {};

function Harness() {
  const [active, setA] = useState<string>(BETA.path);
  const [projects, setP] = useState<Project[]>([BETA]);
  setActive = setA;
  setProjects = setP;
  const none = () => {};
  return createElement(ProjectsPanel, {
    projects,
    activeProject: active,
    terminals: [],
    activeTerminalId: null,
    bridgePort: 0,
    projectWorktrees: { [BETA.path]: [BETA_MAIN, BETA_WT] },
    onSelectTerminal: none,
    onCloseTerminal: none,
    onNewTerminal: none,
    onSelectProject: setA,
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

/** Lets the fake commands resolve, one after another, and React render what they returned. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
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

async function click(el: HTMLElement) {
  act(() => el.click());
  await settle();
}

/** The folders of `root` the fake backend watches, sorted. */
function watchedIn(root: string): string[] {
  return [...watched].filter((k) => k.startsWith(`${root}|`)).map((k) => k.slice(root.length + 1)).sort();
}

test("a folder changed event lists that folder again, and only that folder", async () => {
  renderRail();
  await click(filesHeader());
  await click(row("src"));
  assert.deepEqual(watchedIn(BETA.path), ["", "src"], "the root and the expanded folder are watched");

  folders[BETA.path].src = [...folders[BETA.path].src, { name: "new.rs", kind: "file" }];
  listed = [];
  act(() => emitEvent(FOLDER_CHANGED_EVENT, { root: BETA.path, path: "src" }));
  await settle();
  assert.deepEqual(listed, [{ root: BETA.path, path: "src" }]);
  assert.deepEqual(rowNames(), ["docs", "src", "deep", "lib.rs", "new.rs", "README.md"]);

  listed = [];
  act(() => emitEvent(FOLDER_CHANGED_EVENT, { root: BETA_WT.path, path: "" }));
  act(() => emitEvent(FOLDER_CHANGED_EVENT, { root: BETA.path, path: "docs" }));
  await settle();
  assert.deepEqual(listed, [], "another root's folder, or a folder not shown, isn't listed");
});

test("a folder past the watch limit shows a not live marker and announces it, and loses it when collapsed", async () => {
  overLimit.add("docs");
  renderRail();
  await click(filesHeader());
  assert.equal(row("docs").querySelector("[data-not-live]") === null, true, "a folded folder isn't watched, so has no marker");
  await click(row("docs"));
  const docs = row("docs, not live");
  assert.equal(docs.querySelector("[data-not-live]")?.textContent, "not live");
  assert.equal(row("src").querySelector("[data-not-live]") === null, true, "a folder that isn't expanded has no marker");
  assert.deepEqual(watchedIn(BETA.path), [""]);

  await click(docs);
  assert.equal(row("docs").querySelector("[data-not-live]") === null, true, "collapsing drops the marker");
});

test("collapsing a folder unwatches it and the expanded folders inside it, and expanding it again watches and lists them", async () => {
  renderRail();
  await click(filesHeader());
  await click(row("src"));
  await click(row("deep"));
  assert.deepEqual(watchedIn(BETA.path), ["", "src", "src/deep"]);

  await click(row("src"));
  assert.deepEqual(watchedIn(BETA.path), [""], "what the collapse hid is unwatched");

  folders[BETA.path]["src/deep"] = [{ name: "added.rs", kind: "file" }];
  listed = [];
  await click(row("src"));
  assert.deepEqual(watchedIn(BETA.path), ["", "src", "src/deep"]);
  assert.deepEqual(listed.map((l) => l.path).sort(), ["src", "src/deep"], "a folder shown again lists afresh, as it wasn't watched while hidden");
  assert.deepEqual(rowNames(), ["docs", "src", "deep", "added.rs", "lib.rs", "README.md"]);
});

test("folding the section, re-rooting it, hiding the project and unmounting each unwatch what the tree showed", async () => {
  renderRail();
  await click(filesHeader());
  await click(row("src"));
  assert.deepEqual(watchedIn(BETA.path), ["", "src"]);

  await click(filesHeader());
  assert.deepEqual([...watched], [], "folding the section unwatches everything");

  await click(filesHeader());
  assert.deepEqual(watchedIn(BETA.path), ["", "src"], "unfolding watches the shown folders again");

  act(() => setActive(BETA_WT.path));
  await settle();
  assert.deepEqual(watchedIn(BETA.path), [], "the old root is unwatched");
  assert.deepEqual(watchedIn(BETA_WT.path), [""], "the new root is watched");

  act(() => setActive(BETA.path));
  await settle();
  assert.deepEqual(watchedIn(BETA.path), ["", "src"]);
  act(() => setProjects([{ ...BETA, hidden: true }]));
  await settle();
  assert.deepEqual([...watched], [], "hiding the project unwatches its tree");

  act(() => setProjects([BETA]));
  await settle();
  assert.deepEqual(watchedIn(BETA.path), ["", "src"]);
  act(() => setProjects([]));
  await settle();
  assert.deepEqual([...watched], [], "removing the project unwatches its tree");

  act(() => setProjects([BETA]));
  await settle();
  assert.deepEqual(watchedIn(BETA.path), ["", "src"]);
  const { root, container } = mounted!;
  act(() => root.unmount());
  container.remove();
  mounted = null;
  await settle();
  assert.deepEqual([...watched], [], "unmounting the panel unwatches everything");
});

test("the Refresh button in the section header lists the root and the shown expanded folders again", async () => {
  renderRail();
  const refreshButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Refresh files"]');
  assert.equal(refreshButton() === null, true, "a folded section has no Refresh button");
  await click(filesHeader());
  await click(row("src"));
  await click(row("deep"));
  await click(row("docs"));
  await click(row("src"));

  folders[BETA.path].docs = [...folders[BETA.path].docs, { name: "later.md", kind: "file" }];
  listed = [];
  const refresh = refreshButton();
  assert.ok(refresh, "no Refresh button");
  await click(refresh);
  assert.deepEqual(listed.map((l) => l.path).sort(), ["", "docs"], "folders hidden under a collapsed one aren't listed");
  assert.equal(rowNames().includes("later.md"), true, `rows: ${rowNames().join(" | ")}`);
  assert.equal(filesHeader().getAttribute("aria-expanded"), "true", "Refresh doesn't fold the section");
});
