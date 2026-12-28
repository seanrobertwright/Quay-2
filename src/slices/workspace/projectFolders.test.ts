/// <reference types="node" />
// Projects whose folder can't be used (#989): the real `useWorkspace` hook, rendered into happy-dom
// with a fake backend that refuses an unusable folder as `parse_project_folder` does.
import "../../test-support/bundlerImports.ts";
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { useWorkspace } = await import("./useWorkspace.ts");
type Workspace = ReturnType<typeof useWorkspace>;
type Project = import("./types.ts").Project;

const project = (path: string, folder_state: Project["folder_state"]): Project => ({
  path,
  name: path.split("\\").pop() ?? path,
  terminal_ids: [],
  folder_state,
});

const GONE = project("C:\\src\\gone", "missing");
const RELATIVE = project("src\\relative", "invalid");
const ALPHA = project("C:\\src\\alpha", "ok");
const BETA = project("C:\\src\\beta", "ok");

/** A refusal worded as the backend words one. */
const refusalOf = (path: string) => `There is no folder at "${path}".`;

interface Backend {
  /** Every project command and the path it was sent, in order. */
  calls: string[];
  /** Makes the folder at `path` usable, as when its drive comes back. */
  bringBack: (path: string) => void;
  /** Makes the folder at `path` unusable, as when its drive goes after the projects were listed. */
  takeAway: (path: string) => void;
}

/** A backend holding `projects`, with `active` saved as the active project. */
function fakeBackend(projects: Project[], active: string | null): Backend {
  const usable = new Set(projects.filter((p) => p.folder_state === "ok").map((p) => p.path));
  const calls: string[] = [];
  fakeInvoke(async (cmd, args) => {
    switch (cmd) {
      case "list_projects":
        return projects.map((p) => ({
          ...p,
          folder_state: usable.has(p.path) ? "ok" : p.folder_state === "ok" ? "missing" : p.folder_state,
        }));
      case "get_active_project":
        return active;
      case "set_active_project": {
        const path = String(args.path);
        calls.push(`${cmd} ${path}`);
        if (!usable.has(path)) throw refusalOf(path);
        return null;
      }
      case "remove_project":
      case "save_project_view":
        calls.push(`${cmd} ${String(args.path)}`);
        return cmd === "remove_project" ? projects.filter((p) => p.path !== args.path) : null;
      case "list_terminals":
      case "list_git_worktrees":
        return [];
      case "get_project_views":
        return {};
      default:
        return null;
    }
  });
  return { calls, bringBack: (path) => void usable.add(path), takeAway: (path) => void usable.delete(path) };
}

/** Renders `useWorkspace` and waits for it to load; read the hook's latest state from `.current`. */
async function renderWorkspace(): Promise<{ current: Workspace }> {
  const out = { current: null as unknown as Workspace };
  const Probe = () => {
    out.current = useWorkspace("ctrl-shift-b");
    return null;
  };
  await mount(createElement(Probe));
  await settle();
  return out;
}

/** Lets the hook's pending backend calls and the renders they cause finish. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => {});
}

afterEach(unmount);

test("at launch, a saved active project whose folder can't be used gives way to the first project whose folder can", async () => {
  const backend = fakeBackend([GONE, RELATIVE, ALPHA, BETA], GONE.path);

  const workspace = await renderWorkspace();

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.deepEqual(backend.calls.filter((c) => c.startsWith("set_active_project")), [`set_active_project ${ALPHA.path}`]);
  assert.equal(workspace.current.projects.length, 4, "no project is dropped");
  assert.equal(workspace.current.noProjectReason, null);
});

test("at launch, when no project's folder can be used, the stage stays empty and says why", async () => {
  const backend = fakeBackend([GONE, RELATIVE], GONE.path);

  const workspace = await renderWorkspace();

  assert.equal(workspace.current.activeProject, "");
  assert.match(workspace.current.noProjectReason ?? "", /None of your projects can be opened/);
  assert.deepEqual(backend.calls, [], "nothing is saved and nothing removed");
});

test("selecting a project whose folder can't be used leaves the stage where it was and says why", async () => {
  const backend = fakeBackend([ALPHA, GONE], ALPHA.path);
  const workspace = await renderWorkspace();

  await act(async () => void (await workspace.current.selectProject(GONE.path)));
  await settle();

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.deepEqual(workspace.current.projectRefusal, { path: GONE.path, name: "gone", message: refusalOf(GONE.path) });
  assert.ok(!backend.calls.some((c) => c.startsWith("remove_project")), "the project is not removed");
  assert.equal(workspace.current.projects.length, 2);
});

test("selecting a project marked missing checks its folder again, and opens it once it is back", async () => {
  const backend = fakeBackend([ALPHA, GONE], ALPHA.path);
  const workspace = await renderWorkspace();
  backend.bringBack(GONE.path);

  await act(async () => void (await workspace.current.selectProject(GONE.path)));
  await settle();

  assert.equal(workspace.current.activeProject, GONE.path);
  assert.equal(workspace.current.projectRefusal, null);
  assert.equal(workspace.current.projects.find((p) => p.path === GONE.path)?.folder_state, "ok", "its mark is gone");
});

test("selecting a project listed as usable whose folder has gone since leaves the stage where it was and says why", async () => {
  const backend = fakeBackend([ALPHA, BETA], ALPHA.path);
  const workspace = await renderWorkspace();
  backend.takeAway(BETA.path);

  await act(async () => void (await workspace.current.selectProject(BETA.path)));
  await settle();

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.equal(workspace.current.projectRefusal?.message, refusalOf(BETA.path));
  assert.equal(workspace.current.projects.find((p) => p.path === BETA.path)?.folder_state, "missing", "the list marks it");
});

test("selecting a usable project checks its folder once and opens it", async () => {
  const backend = fakeBackend([ALPHA, BETA], ALPHA.path);
  const workspace = await renderWorkspace();
  backend.calls.length = 0;

  await act(async () => void (await workspace.current.selectProject(BETA.path)));
  await settle();

  assert.equal(workspace.current.activeProject, BETA.path);
  assert.deepEqual(backend.calls.filter((c) => c.startsWith("set_active_project")), [`set_active_project ${BETA.path}`]);
});
