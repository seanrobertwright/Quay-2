/// <reference types="node" />
// A terminal launched under a project whose folder can't be used (#1009): the real Projects panel,
// wired to the real `useWorkspace` hook as the app wires it, rendered into happy-dom with a fake
// backend that refuses an unusable folder as `parse_project_folder` does.
import "../../test-support/bundlerImports.ts";
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { useWorkspace } = await import("./useWorkspace.ts");
const { ProjectsPanel } = await import("../rail/ProjectsPanel.tsx");
type Workspace = ReturnType<typeof useWorkspace>;
type Project = import("./types.ts").Project;

const EMPTY: Project = { path: "", name: "empty", terminal_ids: [], folder_state: "invalid" };
const GONE: Project = { path: "C:\\src\\gone989", name: "gone989", terminal_ids: [], folder_state: "missing" };
const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [], folder_state: "ok" };

/** How the fake backend refuses `path`, worded as `parse_project_folder` words it. */
const refusalOf = (path: string) => (path === "" ? 'The project folder path is empty: "".' : `There is no folder at "${path}".`);

/** A backend holding `projects`; it opens only a folder listed as usable. */
function fakeBackend(projects: Project[]) {
  fakeInvoke(async (cmd, args) => {
    switch (cmd) {
      case "list_projects":
        return projects;
      case "get_active_project":
        return null;
      case "set_active_project": {
        const path = String(args.path);
        if (projects.find((p) => p.path === path)?.folder_state !== "ok") throw refusalOf(path);
        return null;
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
}

/** Renders the panel wired to the hook; read the hook's latest state from `.current`. */
async function renderRail(): Promise<{ current: Workspace }> {
  const out = { current: null as unknown as Workspace };
  const noop = () => {};
  const Rail = () => {
    const workspace = useWorkspace("ctrl-shift-b");
    out.current = workspace;
    return createElement(ProjectsPanel, {
      projects: workspace.projects,
      activeProject: workspace.activeProject,
      terminals: [],
      activeTerminalId: null,
      bridgePort: 0,
      onSelectTerminal: noop,
      onCloseTerminal: noop,
      onNewTerminal: workspace.openNewTerminal,
      onOpenNewWorktree: workspace.openNewWorktree,
      onSelectProject: (path: string) => void workspace.selectProject(path),
      onAddProject: noop,
      onRemoveProject: async () => true,
    });
  };
  await mount(createElement(Rail));
  await settle();
  return out;
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => {});
}

/** Clicks "Launch terminal..." under the project at `path`. */
async function launchTerminalUnder(path: string) {
  const card = [...document.querySelectorAll<HTMLElement>("[data-project-card]")].find(
    (el) => el.querySelector<HTMLElement>("[data-project-header]")?.dataset.projectHeader === path
  );
  assert.ok(card, `no card for ${JSON.stringify(path)}`);
  const button = [...card.querySelectorAll("button")].find((b) => b.textContent?.includes("Launch terminal"));
  assert.ok(button, "no Launch terminal button");
  await act(async () => button.click());
  await settle();
}

afterEach(unmount);

for (const unusable of [EMPTY, GONE]) {
  test(`Launch terminal under a project marked ${unusable.folder_state} shows the refusal and opens no New terminal dialog`, async () => {
    fakeBackend([unusable]);
    const workspace = await renderRail();
    assert.equal(workspace.current.activeProject, "", "no project is usable, so the stage is empty");

    await launchTerminalUnder(unusable.path);

    assert.equal(workspace.current.isNewTerminalOpen, false);
    assert.equal(workspace.current.projectRefusal?.message, refusalOf(unusable.path));
    assert.equal(workspace.current.projectRefusal?.name, unusable.name);
  });
}

test("Launch terminal under a usable project opens the New terminal dialog on it", async () => {
  fakeBackend([GONE, ALPHA]);
  const workspace = await renderRail();

  await launchTerminalUnder(ALPHA.path);

  assert.equal(workspace.current.isNewTerminalOpen, true);
  assert.equal(workspace.current.activeProject, ALPHA.path);
  assert.equal(workspace.current.projectRefusal, null);
});

test("New terminal with no project on the stage opens no dialog and blames no project", async () => {
  fakeBackend([EMPTY, GONE]);
  const workspace = await renderRail();

  await act(async () => workspace.current.openNewTerminal());
  await settle();

  assert.equal(workspace.current.isNewTerminalOpen, false);
  assert.equal(workspace.current.projectRefusal, null);
  assert.match(workspace.current.noProjectReason ?? "", /None of your projects can be opened/, "the stage says why");
});

test("New Git Worktree under a project marked missing shows the refusal and opens no worktree dialog", async () => {
  fakeBackend([GONE, ALPHA]);
  const workspace = await renderRail();
  const button = document.querySelector<HTMLButtonElement>(`button[title^="New Git Worktree for ${GONE.name}"]`);
  assert.ok(button, "no New Git Worktree button");

  await act(async () => button.click());
  await settle();

  assert.equal(workspace.current.isNewWorktreeOpen, false);
  assert.equal(workspace.current.projectRefusal?.message, refusalOf(GONE.path));
});

test("New Git Worktree under a usable project opens the worktree dialog for it without switching the stage", async () => {
  fakeBackend([GONE, ALPHA]);
  const workspace = await renderRail();
  const button = document.querySelector<HTMLButtonElement>(`button[title^="New Git Worktree for ${ALPHA.name}"]`);
  assert.ok(button, "no New Git Worktree button");

  await act(async () => button.click());
  await settle();

  assert.equal(workspace.current.isNewWorktreeOpen, true);
  assert.equal(workspace.current.worktreeModalTarget?.repoPath, ALPHA.path);
});

test("Relaunch of a terminal whose project folder is gone shows the refusal instead of failing silently", async () => {
  const gone: Project = { ...GONE, folder_state: "ok" };
  const listed: Project[] = [gone, ALPHA];
  fakeInvoke(async (cmd) => {
    switch (cmd) {
      case "list_projects":
        return listed;
      case "list_terminals":
        return [{ id: "t-gone", project_path: GONE.path, name: "pwsh", run_kind: "shell", status: "exited" }];
      case "relaunch_terminal":
        // The folder went away after the list was read: the backend refuses, and a fresh list marks it
        listed[0] = { ...GONE };
        throw refusalOf(GONE.path);
      case "get_active_project":
        return ALPHA.path;
      case "list_git_worktrees":
        return [];
      case "get_project_views":
        return {};
      default:
        return null;
    }
  });
  const workspace = await renderRail();

  await act(async () => workspace.current.relaunchTerminal("t-gone"));
  await settle();

  assert.equal(workspace.current.projectRefusal?.message, refusalOf(GONE.path));
  assert.equal(workspace.current.projectRefusal?.name, GONE.name);
});

test("A project marked invalid with an empty path says so in its mark's tooltip, not an empty string", async () => {
  fakeBackend([EMPTY, ALPHA]);
  await renderRail();
  const mark = document.querySelector<HTMLElement>("[data-folder-mark]");
  assert.ok(mark, "no folder mark");
  assert.equal(mark.title, "Invalid path: the project has no folder path");
});
