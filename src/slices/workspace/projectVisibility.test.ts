/// <reference types="node" />
// The rules about hidden projects (P21, #1184): which projects show, how a reorder of the shown ones
// keeps each hidden project in its place, the ends of the shown list, which project opens, and why
// Hide project is off.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GitWorktree } from "../git/types.ts";
import type { TerminalInfo } from "../terminal/types.ts";
import type { Project } from "./types.ts";
import {
  EVERY_PROJECT_HIDDEN,
  NO_USABLE_PROJECT,
  anchoredOrder,
  emptyStageReason,
  hiddenProjects,
  inHiddenProject,
  launchProject,
  projectToOpen,
  runningTerminalsIn,
  runningWorkWords,
  visibleEnds,
  visibleProjects,
} from "./projectVisibility.ts";

const project = (name: string, extra: Partial<Project> = {}): Project => ({
  path: `C:\\src\\${name}`,
  name,
  terminal_ids: [],
  folder_state: "ok",
  ...extra,
});

/** Projects named by `names`, in order; a name in lower case is a hidden project. */
const listOf = (names: string) =>
  [...names].map((n) => project(n.toUpperCase(), { hidden: n === n.toLowerCase() }));

const names = (paths: readonly string[] | null) => paths?.map((p) => p.split("\\").pop()).join("") ?? null;
const pathsOf = (letters: string) => [...letters].map((n) => `C:\\src\\${n}`);

test("visibleProjects keeps the project order and drops hidden projects", () => {
  const projects = listOf("AhBCi");

  assert.deepEqual(visibleProjects(projects).map((p) => p.name), ["A", "B", "C"]);
  assert.deepEqual(hiddenProjects(projects).map((p) => p.name), ["H", "I"]);
});

test("a project with no hidden flag, as from an older backend, is visible", () => {
  const older: Project = { path: "C:\\src\\A", name: "A", terminal_ids: [] };

  assert.deepEqual(visibleProjects([older]), [older]);
});

test("the anchored reorder keeps a hidden project directly after the visible project it followed", () => {
  // The spec's example: A, H, B, C with H hidden, and C dragged to the top.
  assert.equal(names(anchoredOrder(listOf("AhBC"), pathsOf("CAB"))), "CAHB");
});

test("the anchored reorder keeps hidden projects at the top there", () => {
  assert.equal(names(anchoredOrder(listOf("hAB"), pathsOf("BA"))), "HBA");
});

test("the anchored reorder moves a run of hidden projects together, with their anchor", () => {
  assert.equal(names(anchoredOrder(listOf("AhiBC"), pathsOf("BCA"))), "BCAHI");
});

test("a hidden project whose anchor is also hidden follows the next visible project above", () => {
  // I followed H, which is hidden too, so both follow A.
  assert.equal(names(anchoredOrder(listOf("AhiB"), pathsOf("BA"))), "BAHI");
});

test("the anchored reorder names every project once", () => {
  const projects = listOf("hAiBjCk");
  const order = anchoredOrder(projects, pathsOf("CAB"));

  assert.ok(order);
  assert.equal(order.length, projects.length);
  assert.deepEqual([...order].sort(), projects.map((p) => p.path).sort());
});

test("the anchored reorder refuses an order that is not exactly the visible projects", () => {
  const projects = listOf("AhB");

  assert.equal(anchoredOrder(projects, pathsOf("A")), null, "a visible project is missing");
  assert.equal(anchoredOrder(projects, pathsOf("ABH")), null, "a hidden project is named");
  assert.equal(anchoredOrder(projects, pathsOf("AAB")), null, "a project is named twice");
});

test("first and last among visible projects ignore hidden neighbours", () => {
  const projects = listOf("hABi");

  assert.deepEqual(visibleEnds(projects, project("A").path), { first: true, last: false });
  assert.deepEqual(visibleEnds(projects, project("B").path), { first: false, last: true });
});

test("the project to open is the first visible one whose folder can be used", () => {
  const projects = [project("H", { hidden: true }), project("GONE", { folder_state: "missing" }), project("A"), project("B")];

  assert.deepEqual(projectToOpen(projects), { path: project("A").path, reason: null });
});

test("with every project hidden, no project opens and the stage says how to show one", () => {
  const projects = listOf("ab");

  assert.deepEqual(projectToOpen(projects), { path: "", reason: EVERY_PROJECT_HIDDEN });
  assert.equal(EVERY_PROJECT_HIDDEN, "Every project is hidden. Show one from the bottom of the Projects panel, or add a project.");
});

test("with no visible project usable, no project opens and the stage says the folders can't be used", () => {
  const projects = [project("H", { hidden: true }), project("GONE", { folder_state: "missing" })];

  assert.deepEqual(projectToOpen(projects), { path: "", reason: NO_USABLE_PROJECT });
});

test("with no projects at all, no project opens and there is nothing to explain", () => {
  assert.deepEqual(projectToOpen([]), { path: "", reason: null });
});

test("the empty stage's reason follows the projects as they are now", () => {
  const allHidden = [project("A", { hidden: true }), project("B", { hidden: true })];
  const oneShown = [project("A"), project("B", { hidden: true })];
  const shownUnusable = [project("A", { folder_state: "missing" }), project("B", { hidden: true })];

  assert.equal(emptyStageReason(EVERY_PROJECT_HIDDEN, allHidden), EVERY_PROJECT_HIDDEN);
  assert.equal(emptyStageReason(EVERY_PROJECT_HIDDEN, oneShown), null);
  assert.equal(emptyStageReason(EVERY_PROJECT_HIDDEN, shownUnusable), NO_USABLE_PROJECT);
  assert.equal(emptyStageReason(NO_USABLE_PROJECT, oneShown), null);
});

test("a stage left empty with no reason gets none from the projects", () => {
  assert.equal(emptyStageReason(null, [project("A", { hidden: true })]), null);
});

test("at launch, a hidden saved project gives way to the first visible one", () => {
  const projects = listOf("hAB");

  assert.deepEqual(launchProject(projects, project("H").path), { path: project("A").path, reason: null });
});

test("at launch, a saved worktree of a hidden project gives way to the first visible one", () => {
  const projects = listOf("hA");

  assert.deepEqual(launchProject(projects, `${project("H").path}\\.wt\\one`), { path: project("A").path, reason: null });
});

test("at launch, a visible saved project and a saved worktree of a visible project open as they are", () => {
  const projects = listOf("AhB");

  assert.deepEqual(launchProject(projects, project("B").path), { path: project("B").path, reason: null });
  assert.deepEqual(launchProject(projects, "D:\\wt\\one"), { path: "D:\\wt\\one", reason: null });
});

test("at launch with every project hidden, no project opens and the stage says why", () => {
  assert.deepEqual(launchProject(listOf("ab"), project("A").path), { path: "", reason: EVERY_PROJECT_HIDDEN });
});

test("why Hide project is off: running terminals, live Group chats, or both, singular and plural", () => {
  assert.equal(runningWorkWords({ terminals: 0, rooms: 0 }), "");
  assert.equal(runningWorkWords({ terminals: 1, rooms: 0 }), "1 running terminal");
  assert.equal(runningWorkWords({ terminals: 2, rooms: 0 }), "2 running terminals");
  assert.equal(runningWorkWords({ terminals: 0, rooms: 1 }), "1 live Group chat");
  assert.equal(runningWorkWords({ terminals: 0, rooms: 3 }), "3 live Group chats");
  assert.equal(runningWorkWords({ terminals: 2, rooms: 1 }), "2 running terminals, 1 live Group chat");
});

test("running terminals are those not exited, in a folder or inside one", () => {
  const term = (id: string, project_path: string, claude_status: TerminalInfo["claude_status"]) =>
    ({ id, project_path, claude_status }) as TerminalInfo;
  const terminals = [
    term("own", "C:\\src\\A", "working"),
    term("idle", "c:/src/A/", "idle"),
    term("inside", "C:\\src\\A\\.wt\\one", "waiting"),
    term("worktree", "D:\\wt\\a", "starting"),
    term("dormant", "C:\\src\\A", "exited"),
    term("neighbour", "C:\\src\\AB", "working"),
  ];

  assert.equal(runningTerminalsIn(["C:\\src\\A", "D:\\wt\\a"], terminals), 4);
});

test("a folder that is a visible project's own and a hidden project's worktree stays visible, whatever the project order", () => {
  // A worktree of the hidden repo was also registered as a project of its own, which is visible.
  const repo = project("REPO", { hidden: true });
  const wt = project("WT");
  const worktrees = { [repo.path]: [{ path: repo.path, is_main: true }, { path: wt.path, is_main: false }] } as unknown as Record<string, GitWorktree[]>;

  assert.equal(inHiddenProject(wt.path, [repo, wt], worktrees), false, "hidden repo listed first");
  assert.equal(inHiddenProject(wt.path, [wt, repo], worktrees), false, "visible project listed first");
  // Git lists worktrees with forward slashes, so the same folder can be spelt longer or shorter.
  const slashed = { [repo.path]: [{ path: repo.path, is_main: true }, { path: `${wt.path.replace(/\\/g, "/")}/`, is_main: false }] } as unknown as Record<string, GitWorktree[]>;
  assert.equal(inHiddenProject(wt.path, [repo, wt], slashed), false, "a longer spelling of the folder changes nothing");
  assert.equal(inHiddenProject(repo.path, [repo, wt], worktrees), true, "the hidden repo's own folder is still hidden");
});

test("a hidden project's saved worktrees are its own even when nothing lists them, as after a restart", () => {
  const repo = project("REPO", { hidden: true, hidden_worktrees: ["D:/wt/repo-one"] });
  const shown = project("SHOWN", { hidden_worktrees: ["D:/wt/stale"] });

  assert.equal(inHiddenProject("D:/wt/repo-one", [repo, shown], {}), true, "a saved worktree");
  assert.equal(inHiddenProject("D:/wt/repo-one/src", [repo, shown], {}), true, "a folder inside it");
  assert.equal(inHiddenProject("D:/wt/stale", [repo, shown], {}), false, "a shown project's leftover is nobody's");
});
