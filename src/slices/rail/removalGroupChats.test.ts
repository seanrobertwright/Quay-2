/// <reference types="node" />
// Removing a project or a worktree stops its live Group chats, so the one confirmation names them:
// the real `ProjectsPanel` rendered into happy-dom, with only Tauri's `invoke` and the confirmation
// prompt faked. An element is compared as a boolean, never printed.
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
  branch: "refs/heads/ticket-890",
  is_main: false,
  is_bare: false,
  is_locked: false,
};
const BETA_MAIN: GitWorktree = { ...BETA_WT, path: BETA.path, branch: "refs/heads/master", is_main: true };

let mounted: { root: Root; container: HTMLElement } | null = null;
let calls: string[] = [];
/** The folders the panel asked about, each time it asked. */
let askedAbout: string[][] = [];

beforeEach(() => {
  calls = [];
  askedAbout = [];
  fakeInvoke(async () => null);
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

function renderRail(note: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const log = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map(String)].join(" "));
  act(() =>
    root.render(
      createElement(ProjectsPanel, {
        projects: [BETA],
        activeProject: BETA.path,
        terminals: [],
        activeTerminalId: null,
        bridgePort: 0,
        projectWorktrees: { [BETA.path]: [BETA_MAIN, BETA_WT] },
        onSelectTerminal: log("selectTerminal"),
        onCloseTerminal: log("closeTerminal"),
        onNewTerminal: log("newTerminal"),
        onSelectProject: log("select"),
        onAddProject: log("addProject"),
        onRemoveProject: log("removeProject"),
        onRemoveWorktree: log("removeWorktree"),
        removalNote: (folders: readonly string[]) => {
          askedAbout.push([...folders]);
          return note;
        },
      })
    )
  );
}

function fakeConfirm(answer: boolean): string[] {
  const asked: string[] = [];
  (window as unknown as { confirm: (message: string) => boolean }).confirm = (message) => {
    asked.push(message);
    return answer;
  };
  return asked;
}

function trash(title: string) {
  const button = document.querySelector<HTMLElement>(`button[title="${title}"]`);
  assert.ok(button, `no button ${title}`);
  act(() => button.click());
}

const NOTE = ' Its live Group chat "Why is the build slow?" will be stopped.';

test("removing a project asks once, naming the live Group chats of the project and its worktrees", async () => {
  renderRail(NOTE);
  const asked = fakeConfirm(true);
  trash("Remove workspace beta");
  await act(async () => {});
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith('Remove workspace "beta"?'));
  assert.ok(asked[0].endsWith(NOTE), asked[0]);
  assert.deepEqual(askedAbout, [[BETA.path, BETA_WT.path]], "the project and each of its worktrees");
  assert.deepEqual(calls, [`removeProject ${BETA.path}`]);
});

test("removing a worktree asks once, naming its live Group chat", async () => {
  renderRail(NOTE);
  // The worktree list starts folded
  const expand = document.querySelector<HTMLElement>('button[title="Expand worktrees"]');
  assert.ok(expand, "no Expand worktrees button");
  act(() => expand.click());
  const asked = fakeConfirm(true);
  trash("Remove worktree ticket-890");
  await act(async () => {});
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith('Remove worktree "ticket-890"?') && asked[0].endsWith(NOTE), asked[0]);
  assert.deepEqual(askedAbout, [[BETA_WT.path]]);
  assert.deepEqual(calls, [`removeWorktree ${BETA.path} ${BETA_WT.path}`]);
});

test("with no live Group chat the confirmation is as it was", async () => {
  renderRail("");
  const asked = fakeConfirm(false);
  trash("Remove workspace beta");
  assert.equal(asked[0], 'Remove workspace "beta"? Any active terminals in this workspace will be closed.');
});
