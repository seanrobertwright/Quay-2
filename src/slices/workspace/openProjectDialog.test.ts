/// <reference types="node" />
// Component tests for the Open Project dialog's folder list and Recent list (#512): double-click
// goes into a folder, git repo or not, and only Open or Enter in the path bar opens a project.
// They render the real dialog into happy-dom and fake only Tauri's `invoke`, the out-of-process
// boundary, answering it with a small folder tree.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ListedProject } from "./projectVisibility.ts";

const { OpenProjectDialog } = await import("./OpenProjectDialog.tsx");

const HOME = "C:\\Users\\me";
const REPO = "C:\\Users\\me\\repo";
const PLAIN = "C:\\Users\\me\\notes";
const RECENT = "C:\\Work\\recent-repo";

interface Entry {
  name: string;
  path: string;
  is_git: boolean;
  branch: string | null;
}

const entry = (path: string, isGit: boolean): Entry => ({
  name: path.slice(path.lastIndexOf("\\") + 1),
  path,
  is_git: isGit,
  branch: isGit ? "main" : null,
});

/** The fake disk: each folder's subfolders, and which folders are git repos. */
const TREE = new Map<string, Entry[]>([
  [HOME, [entry(REPO, true), entry(PLAIN, false)]],
  [REPO, [entry(`${REPO}\\packages`, false), entry(`${REPO}\\docs`, false)]],
  [PLAIN, [entry(`${PLAIN}\\2026`, false)]],
  ["C:\\Work", [entry(RECENT, true)]],
  [RECENT, []],
]);
const GIT = new Set([...TREE.values()].flat().filter((e) => e.is_git).map((e) => e.path));

let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  mock.timers.reset();
});

/**
 * Renders the open dialog over the fake disk. Recent holds one project in another folder only
 * when `withRecent` is set, since the browser starts beside the first recent project.
 */
async function renderDialog({
  withRecent = false,
  addFails = "",
  projects = [] as ListedProject[],
  showFails = "",
} = {}) {
  const added: string[] = [];
  const selected: string[] = [];
  const shown: string[] = [];
  let closed = 0;
  fakeInvoke(async (command, args) => {
    const path = String(args?.path ?? "");
    switch (command) {
      case "open_project_places":
        return { home: HOME, drives: ["C:\\"] };
      case "list_recent_projects":
        return withRecent
          ? [{ path: RECENT, name: "recent-repo", last_opened: 1, exists: true, is_git: true, branch: "main" }]
          : [];
      case "list_folder": {
        const entries = TREE.get(path);
        if (!entries) throw `Can't read ${path}`;
        return { path, entries, truncated: false };
      }
      case "inspect_folder":
        return { exists: TREE.has(path), is_git: GIT.has(path), branch: GIT.has(path) ? "main" : null };
      default:
        throw new Error(`unexpected invoke ${command}`);
    }
  });
  const element = () =>
    createElement(OpenProjectDialog, {
      isOpen: true,
      onClose: () => {
        closed += 1;
      },
      projects,
      onAddProject: async (path: string) => {
        if (addFails) throw addFails;
        added.push(path);
      },
      onSelectProject: (path: string) => {
        selected.push(path);
      },
      onShowProject: async (path: string) => {
        if (showFails) throw showFails;
        shown.push(path);
      },
    });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(element()));
  await settle();
  return { container, added, selected, shown, closed: () => closed };
}

/**
 * Lets the fake backend answer, then fires the path bar's pending lookup, whatever its typing
 * delay, and lets that answer too.
 */
const settle = () =>
  act(async () => {
    await flush();
    mock.timers.runAll();
    await flush();
  });
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const text = (el: Element | null) => el?.textContent ?? "";
const folderList = (root: HTMLElement) => root.querySelector('ul[aria-label="Folders"]') as HTMLElement;
const folderNames = (root: HTMLElement) =>
  [...folderList(root).querySelectorAll("button")].map((b) => text(b.querySelector("span")));
const label = (b: Element) => b.getAttribute("aria-label") ?? text(b);
const button = (scope: Element, name: RegExp) =>
  [...scope.querySelectorAll("button")].find((b) => name.test(label(b))) as HTMLButtonElement | undefined;
const folder = (root: HTMLElement, name: string) => {
  const found = [...folderList(root).querySelectorAll("button")].find((b) => label(b).startsWith(name));
  assert.ok(found, `${name} is in the folder list`);
  return found;
};
const crumbs = (root: HTMLElement) =>
  [...(root.querySelector("nav") as HTMLElement).querySelectorAll("span > button")].map((b) => text(b));
const pathBar = (root: HTMLElement) => root.querySelector('input[aria-label="Folder path"]') as HTMLInputElement;

async function doubleClick(el: HTMLElement) {
  await act(async () => {
    el.click();
    el.click();
    el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
  });
  await settle();
}

test("double-clicking a git folder goes into it and lists its subfolders, without opening a project", async () => {
  const dialog = await renderDialog();
  assert.deepEqual(folderNames(dialog.container), ["repo", "notes"], "the browser starts at home");
  await doubleClick(folder(dialog.container, "repo"));
  assert.deepEqual(folderNames(dialog.container), ["packages", "docs"]);
  assert.deepEqual(crumbs(dialog.container), ["C:", "Users", "me", "repo"]);
  assert.equal(pathBar(dialog.container).value, REPO, "the path bar follows the browser");
  assert.deepEqual(dialog.added, [], "no project was added");
  assert.deepEqual(dialog.selected, [], "no project was switched to");
  assert.equal(dialog.closed(), 0, "the dialog stays open");
});

test("double-clicking a plain folder goes into it", async () => {
  const dialog = await renderDialog();
  await doubleClick(folder(dialog.container, "notes"));
  assert.deepEqual(folderNames(dialog.container), ["2026"]);
  assert.deepEqual(crumbs(dialog.container), ["C:", "Users", "me", "notes"]);
  assert.deepEqual(dialog.added, []);
});

test("a single click selects a git folder and fills the path bar, and Open then opens it", async () => {
  const dialog = await renderDialog();
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  assert.equal(pathBar(dialog.container).value, REPO);
  assert.deepEqual(folderNames(dialog.container), ["repo", "notes"], "the browser stays where it was");
  assert.match(text(dialog.container), /Git repo · main/, "the verdict chip describes the selection");
  assert.deepEqual(dialog.added, [], "a click alone opens nothing");
  const open = button(dialog.container, /^Open$/);
  assert.ok(open);
  assert.equal(open.disabled, false);
  await act(async () => open.click());
  assert.deepEqual(dialog.added, [REPO]);
  assert.equal(dialog.closed(), 1);
});

test("a project that cannot be saved is not opened: the dialog stays and says why", async () => {
  const dialog = await renderDialog({ addFails: "Couldn't save your projects to workspaces.json: disk full" });
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  await act(async () => button(dialog.container, /^Open$/)!.click());
  assert.match(text(dialog.container), /Couldn't save your projects to workspaces\.json: disk full/);
  assert.equal(dialog.closed(), 0, "the dialog stays open");
});

test("Enter in the path bar opens the folder it names", async () => {
  const dialog = await renderDialog();
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  await act(async () => {
    pathBar(dialog.container).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  assert.deepEqual(dialog.added, [REPO]);
  assert.equal(dialog.closed(), 1);
});

test("double-clicking a Recent entry still opens it", async () => {
  const dialog = await renderDialog({ withRecent: true });
  const aside = dialog.container.querySelector("aside") as HTMLElement;
  const recent = button(aside, /^recent-repo/);
  assert.ok(recent, "the recent project is in the sidebar");
  await doubleClick(recent);
  assert.deepEqual(dialog.added, [RECENT]);
  assert.equal(dialog.closed(), 1);
});

test("a folder that is a hidden project is marked Hidden in Quay, Open shows it", async () => {
  const dialog = await renderDialog({ projects: [{ path: REPO, hidden: true }] });
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  assert.match(text(dialog.container), /Hidden in Quay, Open shows it/);
  assert.doesNotMatch(text(dialog.container), /Already in Quay/);
});

test("a folder that is a visible project is still marked Already in Quay, Open switches to it", async () => {
  const dialog = await renderDialog({ projects: [{ path: REPO }] });
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  assert.match(text(dialog.container), /Already in Quay, Open switches to it/);
  await act(async () => button(dialog.container, /^Open$/)!.click());
  assert.deepEqual(dialog.selected, [REPO]);
  assert.deepEqual(dialog.shown, [], "a visible project is not shown again");
  assert.deepEqual(dialog.added, []);
  assert.equal(dialog.closed(), 1);
});

test("Open on a hidden project's folder shows the project, then switches to it", async () => {
  const dialog = await renderDialog({ projects: [{ path: REPO, hidden: true }] });
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  await act(async () => button(dialog.container, /^Open$/)!.click());
  await settle();
  assert.deepEqual(dialog.shown, [REPO], "the project is shown");
  assert.deepEqual(dialog.selected, [REPO], "then switched to");
  assert.deepEqual(dialog.added, [], "no new project is added");
  assert.equal(dialog.closed(), 1);
});

test("when a hidden project can't be shown, the dialog stays open, says why and does not switch", async () => {
  const dialog = await renderDialog({
    projects: [{ path: REPO, hidden: true }],
    showFails: "Couldn't save your projects to workspaces.json: disk full",
  });
  await act(async () => folder(dialog.container, "repo").click());
  await settle();
  await act(async () => button(dialog.container, /^Open$/)!.click());
  await settle();
  assert.match(text(dialog.container), /Couldn't save your projects to workspaces\.json: disk full/);
  assert.deepEqual(dialog.selected, [], "no switch");
  assert.equal(dialog.closed(), 0, "the dialog stays open");
});

test("Recent still lists a hidden project, and picking it shows the project, then switches to it", async () => {
  const dialog = await renderDialog({ withRecent: true, projects: [{ path: RECENT, hidden: true }] });
  const aside = dialog.container.querySelector("aside") as HTMLElement;
  const recent = button(aside, /^recent-repo/);
  assert.ok(recent, "the hidden project is in Recent");
  await act(async () => recent.click());
  await settle();
  assert.match(text(dialog.container), /Hidden in Quay, Open shows it/, "a single click gives the same verdict");
  await doubleClick(recent);
  assert.deepEqual(dialog.shown, [RECENT]);
  assert.deepEqual(dialog.selected, [RECENT]);
  assert.deepEqual(dialog.added, []);
  assert.equal(dialog.closed(), 1);
});
