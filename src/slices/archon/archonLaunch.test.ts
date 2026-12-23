// Structured 1-click Archon launch builders: no shell command strings or PTY splicing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  graphModalArchonLaunch,
  implementIssueArchonLaunch,
  resolvePrConflictsArchonLaunch,
  triageIssueArchonLaunch,
  typedWorkflowArgv,
} from "./archonLaunch.ts";

const HOSTILE = `$(calc) \`whoami\` 'single' "double"\nrm -rf /`;

test("implementIssueArchonLaunch passes structured inputs for lril-sdlc:implement without command_text", () => {
  const req = implementIssueArchonLaunch(
    "seanrobertwright/lril-sdlc:implement",
    { number: 42, title: HOSTILE },
    { targetDir: "E:/Projects/Quay2", isWorktree: true },
  );
  assert.equal(req.run_kind, "archon");
  assert.equal(req.name, "archon-42");
  assert.equal(req.project_path, "E:/Projects/Quay2");
  assert.equal(req.command_text, undefined);
  assert.deepEqual(req.archon_launch, {
    workflow: "seanrobertwright/lril-sdlc:implement",
    cwd: "E:/Projects/Quay2",
    no_worktree: true,
    inputs: [
      { key: "ticket", value: "42" },
      { key: "pr", value: "true" },
    ],
  });
});

test("implementIssueArchonLaunch passes hostile issue titles verbatim in structured message", () => {
  const req = implementIssueArchonLaunch(
    "archon-fix-github-issue",
    { number: 7, title: HOSTILE },
    { targetDir: "E:/Projects/Quay2", isWorktree: false },
  );
  assert.equal(req.command_text, undefined);
  assert.deepEqual(req.archon_launch, {
    workflow: "archon-fix-github-issue",
    cwd: "E:/Projects/Quay2",
    no_worktree: false,
    message: `Fix issue #7: ${HOSTILE}`,
  });
});

test("triageIssueArchonLaunch passes structured target input or verbatim message", () => {
  const withInput = triageIssueArchonLaunch(
    "seanrobertwright/lril-sdlc:triage",
    { number: 99, title: HOSTILE },
    { targetDir: "E:/repo", isWorktree: false },
  );
  assert.equal(withInput.command_text, undefined);
  assert.deepEqual(withInput.archon_launch, {
    workflow: "seanrobertwright/lril-sdlc:triage",
    cwd: "E:/repo",
    no_worktree: false,
    inputs: [{ key: "target", value: "99" }],
  });

  const withMsg = triageIssueArchonLaunch(
    "custom-wayfinder",
    { number: 99, title: HOSTILE },
    { targetDir: "E:/repo", isWorktree: true },
  );
  assert.equal(withMsg.command_text, undefined);
  assert.deepEqual(withMsg.archon_launch, {
    workflow: "custom-wayfinder",
    cwd: "E:/repo",
    no_worktree: true,
    message: `Triage issue #99: ${HOSTILE}`,
  });
});

test("resolvePrConflictsArchonLaunch passes hostile PR title verbatim without command_text", () => {
  const req = resolvePrConflictsArchonLaunch(
    { number: 123, title: HOSTILE },
    { targetDir: "E:/repo-wt", isWorktree: true },
  );
  assert.equal(req.run_kind, "archon");
  assert.equal(req.name, "conflict-pr-123");
  assert.equal(req.command_text, undefined);
  assert.deepEqual(req.archon_launch, {
    workflow: "archon-resolve-conflicts",
    cwd: "E:/repo-wt",
    no_worktree: true,
    message: `Resolve merge conflicts in PR #123: ${HOSTILE}`,
  });
});

test("graphModalArchonLaunch passes hostile workflow name and message verbatim without command_text", () => {
  const req = graphModalArchonLaunch(HOSTILE, HOSTILE, "E:/Projects/Quay2");
  assert.equal(req.run_kind, "archon");
  assert.equal(req.project_path, "E:/Projects/Quay2");
  assert.equal(req.command_text, undefined);
  assert.deepEqual(req.archon_launch, {
    workflow: HOSTILE,
    cwd: "E:/Projects/Quay2",
    no_worktree: true,
    model: "medium=haiku",
    message: HOSTILE,
  });
});

test("typedWorkflowArgv names the workflow with --workflow= and appends the place flags Quay looked up", () => {
  assert.deepEqual(typedWorkflowArgv("--help", ["--project=quay-id", "--no-worktree"]), [
    "archon",
    "workflow",
    "run",
    "--workflow=--help",
    "--project=quay-id",
    "--no-worktree",
  ]);
});
