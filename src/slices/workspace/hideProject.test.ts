/// <reference types="node" />
// Hiding and showing a project (P21, #1184, #1185): the real `useWorkspace` hook, rendered into
// happy-dom with a fake backend that hides and shows as `set_project_hidden` does, and shows a
// project when work starts in it. They check where the selection goes, what the stage says when
// nothing is left to open, and that the list is read again when the backend says it changed.
import "../../test-support/bundlerImports.ts";
import { emitEvent, fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { EVERY_PROJECT_HIDDEN, PROJECT_LIST_CHANGED_EVENT } from "./projectVisibility.ts";

const { useWorkspace } = await import("./useWorkspace.ts");
type Workspace = ReturnType<typeof useWorkspace>;
type Project = import("./types.ts").Project;

const project = (name: string, extra: Partial<Project> = {}): Project => ({
  path: `C:\\src\\${name}`,
  name,
  terminal_ids: [],
  folder_state: "ok",
  ...extra,
});

const ALPHA = project("alpha");
const GONE = project("gone", { folder_state: "missing" });
const BETA = project("beta");
const GAMMA = project("gamma");

interface Backend {
  /** Every saving command and the path it was sent, in order. */
  calls: string[];
  /** Makes the next hide or show fail with `message`. */
  refuseNext: (message: string) => void;
  /** Shows the project at `path` as the backend does when work starts in it, without telling the hook. */
  showForWork: (path: string) => void;
}

/** A backend holding `projects`, with `active` saved as the active project. */
function fakeBackend(projects: Project[], active: string | null): Backend {
  let held = projects;
  let refusal: string | null = null;
  const calls: string[] = [];
  fakeInvoke(async (cmd, args) => {
    switch (cmd) {
      case "list_projects":
        return held;
      case "get_active_project":
        return active;
      case "set_active_project":
        calls.push(`${cmd} ${String(args.path)}`);
        return null;
      case "set_project_hidden": {
        calls.push(`${cmd} ${String(args.path)} ${String(args.hidden)}`);
        if (refusal) {
          const message = refusal;
          refusal = null;
          throw message;
        }
        held = held.map((p) => (p.path === args.path ? { ...p, hidden: Boolean(args.hidden) } : p));
        return held;
      }
      case "list_terminals":
      case "list_git_worktrees":
        return [];
      case "get_project_views":
        return {};
      default:
        return null;
    }
  });
  return {
    calls,
    refuseNext: (message) => void (refusal = message),
    showForWork: (path) => void (held = held.map((p) => (p.path === path ? { ...p, hidden: false } : p))),
  };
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

async function hide(workspace: { current: Workspace }, path: string, hidden = true) {
  await act(async () => void (await workspace.current.setProjectHidden(path, hidden)));
  await settle();
}

afterEach(unmount);

test("hiding the selected project opens the first visible project whose folder can be used", async () => {
  fakeBackend([project("hidden", { hidden: true }), GONE, ALPHA, BETA], BETA.path);
  const workspace = await renderWorkspace();
  assert.equal(workspace.current.activeProject, BETA.path);

  await hide(workspace, BETA.path);

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.equal(workspace.current.noProjectReason, null);
  assert.equal(workspace.current.projects.find((p) => p.path === BETA.path)?.hidden, true);
});

test("hiding the last visible project leaves the stage empty and says how to show one", async () => {
  fakeBackend([project("hidden", { hidden: true }), ALPHA], ALPHA.path);
  const workspace = await renderWorkspace();

  await hide(workspace, ALPHA.path);

  assert.equal(workspace.current.activeProject, "");
  assert.equal(workspace.current.noProjectReason, EVERY_PROJECT_HIDDEN);
});

test("showing a project when every project is hidden drops the stage's reason, and opens nothing", async () => {
  fakeBackend([project("hidden", { hidden: true }), ALPHA], ALPHA.path);
  const workspace = await renderWorkspace();
  await hide(workspace, ALPHA.path);

  await hide(workspace, ALPHA.path, false);

  assert.equal(workspace.current.activeProject, "");
  assert.equal(workspace.current.noProjectReason, null);
});

test("work starting in a project when every project is hidden drops the stage's reason too", async () => {
  const backend = fakeBackend([ALPHA], ALPHA.path);
  const workspace = await renderWorkspace();
  await hide(workspace, ALPHA.path);

  backend.showForWork(ALPHA.path);
  await act(async () => emitEvent(PROJECT_LIST_CHANGED_EVENT, null));
  await settle();

  assert.equal(workspace.current.noProjectReason, null);
});

test("hiding a project that is not selected, and showing one, leave the selection where it was", async () => {
  const backend = fakeBackend([ALPHA, BETA, project("gamma", { hidden: true })], ALPHA.path);
  const workspace = await renderWorkspace();
  const atLaunch = backend.calls.length;

  await hide(workspace, BETA.path);
  await hide(workspace, GAMMA.path, false);

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.deepEqual(backend.calls.slice(atLaunch), [`set_project_hidden ${BETA.path} true`, `set_project_hidden ${GAMMA.path} false`]);
  assert.deepEqual(workspace.current.projects.map((p) => p.hidden ?? false), [false, true, false]);
});

test("a hide the backend refuses rejects with its words and changes nothing", async () => {
  const backend = fakeBackend([ALPHA, BETA], ALPHA.path);
  const workspace = await renderWorkspace();
  backend.refuseNext("Can't hide alpha while it has 1 running terminal.");

  await act(async () => {
    await assert.rejects(workspace.current.setProjectHidden(ALPHA.path, true), /Can't hide alpha/);
  });
  await settle();

  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.equal(workspace.current.projects.some((p) => p.hidden), false);
});

test("at launch, a hidden saved project is never opened", async () => {
  fakeBackend([ALPHA, project("beta", { hidden: true })], BETA.path);

  const workspace = await renderWorkspace();

  assert.equal(workspace.current.activeProject, ALPHA.path);
});

test("when work starts in a hidden project, the backend's project-list-changed shows it without moving the selection", async () => {
  const backend = fakeBackend([ALPHA, project("beta", { hidden: true }), GAMMA], GAMMA.path);
  const workspace = await renderWorkspace();
  assert.equal(workspace.current.projects.find((p) => p.path === BETA.path)?.hidden, true);

  backend.showForWork(BETA.path);
  await act(async () => emitEvent(PROJECT_LIST_CHANGED_EVENT, null));
  await settle();

  assert.deepEqual(workspace.current.projects.map((p) => p.hidden ?? false), [false, false, false]);
  assert.equal(workspace.current.activeProject, GAMMA.path);
});
