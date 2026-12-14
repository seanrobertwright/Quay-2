/// <reference types="node" />
// Removing a project or a worktree from the Projects panel asks first and does nothing unless the
// operator confirms (#1008). The dialog plugin replaces `window.confirm` with an async function whose
// Promise is truthy, so the panel asks with Quay's own prompt instead. The real `ProjectsPanel` is
// rendered into happy-dom, with only Tauri's `invoke` faked; the removal callbacks stand in for the
// backend commands they call.
import { fakeInvoke } from "../../test-support/dom.ts";
import { answerConfirm, confirmPrompt, confirmReturnsPromise } from "../../test-support/confirmPrompt.ts";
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
const NOTE = ' Its live Group chat "Why is the build slow?" will be stopped.';

let mounted: { root: Root; container: HTMLElement } | null = null;
let calls: string[] = [];

beforeEach(() => {
  window.localStorage.clear();
  calls = [];
  fakeInvoke(async () => null);
  confirmReturnsPromise();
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

function renderRail(worktree: GitWorktree = BETA_WT) {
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
        projectWorktrees: { [BETA.path]: [BETA_MAIN, worktree] },
        onSelectTerminal: log("selectTerminal"),
        onCloseTerminal: log("closeTerminal"),
        onNewTerminal: log("newTerminal"),
        onSelectProject: log("select"),
        onAddProject: log("addProject"),
        onRemoveProject: log("removeProject"),
        onRemoveWorktree: log("removeWorktree"),
        removalNote: () => NOTE,
      })
    )
  );
}

function press(title: string) {
  const button = document.querySelector<HTMLElement>(`button[title="${title}"]`);
  assert.ok(button, `no button ${title}`);
  act(() => button.click());
}

function trashWorktree() {
  press("Expand worktrees");
  press("Remove worktree ticket-890");
}

for (const answer of [false, "escape"] as const) {
  test(`declining Remove project (${answer === false ? "Cancel" : "Escape"}) leaves the project as it was`, async () => {
    renderRail();
    press("Remove project beta");
    await answerConfirm(answer);
    assert.deepEqual(calls, []);
    assert.equal(confirmPrompt() === null, true, "the prompt closes");
  });

  test(`declining Remove worktree (${answer === false ? "Cancel" : "Escape"}) leaves the worktree as it was`, async () => {
    renderRail();
    trashWorktree();
    await answerConfirm(answer);
    assert.deepEqual(calls, []);
    assert.equal(confirmPrompt() === null, true, "the prompt closes");
  });
}

test("confirming Remove project removes it once, after asking the unchanged question", async () => {
  renderRail();
  press("Remove project beta");
  assert.deepEqual(calls, [], "nothing is removed before the operator answers");
  const question = await answerConfirm(true);
  assert.equal(question, `Remove project "beta"? Any active terminals in this project will be closed.${NOTE}`);
  assert.deepEqual(calls, [`removeProject ${BETA.path}`]);
});

test("confirming Remove worktree removes it once, after asking a question that says its branch is kept, before the removal note", async () => {
  renderRail();
  trashWorktree();
  assert.deepEqual(calls, [], "nothing is removed before the operator answers");
  const question = await answerConfirm(true);
  assert.equal(question, `Remove worktree "ticket-890"? Any active terminals in this worktree will be closed. Its branch is kept.${NOTE}`);
  assert.deepEqual(calls, [`removeWorktree ${BETA.path} ${BETA_WT.path}`]);
});

test("a detached worktree's Remove worktree question says nothing about a branch", async () => {
  renderRail({ ...BETA_WT, branch: "" });
  press("Expand worktrees");
  press("Remove worktree 0123456");
  const question = await answerConfirm(true);
  assert.equal(question, `Remove worktree "0123456"? Any active terminals in this worktree will be closed.${NOTE}`);
  assert.deepEqual(calls, [`removeWorktree ${BETA.path} ${BETA_WT.path}`]);
});
