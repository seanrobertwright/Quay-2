// Structured 1-click Archon workflow launch request builders.
// Arguments are passed as discrete fields to Rust (`CommandBuilder`), never spliced into a shell command.
import type { ArchonWorkflowLaunch, SpawnTerminalRequest } from "../terminal/types.ts";
import { workflowTerminalName } from "./workflowName.ts";

export interface ArchonWorkPlace {
  targetDir: string;
  isWorktree: boolean;
}

export interface ArchonIssueRef {
  number: number;
  title: string;
}

export function implementIssueArchonLaunch(
  chosenWorkflow: string,
  issue: ArchonIssueRef,
  place: ArchonWorkPlace,
): SpawnTerminalRequest {
  const launch: ArchonWorkflowLaunch = {
    workflow: chosenWorkflow,
    cwd: place.targetDir,
    no_worktree: place.isWorktree,
  };
  if (chosenWorkflow.includes("lril-sdlc:implement")) {
    launch.inputs = [
      { key: "ticket", value: String(issue.number) },
      { key: "pr", value: "true" },
    ];
  } else if (chosenWorkflow === "archon-ship" || chosenWorkflow === "archon-triage") {
    launch.inputs = [{ key: "target", value: String(issue.number) }];
  } else if (chosenWorkflow === "archon-fix-github-issue") {
    launch.message = `Fix issue #${issue.number}: ${issue.title}`;
  } else {
    launch.message = `Issue #${issue.number}: ${issue.title}`;
  }
  return {
    project_path: place.targetDir,
    run_kind: "archon",
    name: `archon-${issue.number}`,
    archon_launch: launch,
  };
}

export function triageIssueArchonLaunch(
  chosenWorkflow: string,
  issue: ArchonIssueRef,
  place: ArchonWorkPlace,
): SpawnTerminalRequest {
  const launch: ArchonWorkflowLaunch = {
    workflow: chosenWorkflow,
    cwd: place.targetDir,
    no_worktree: place.isWorktree,
  };
  if (chosenWorkflow.includes("lril-sdlc:triage") || chosenWorkflow === "archon-triage") {
    launch.inputs = [{ key: "target", value: String(issue.number) }];
  } else {
    launch.message = `Triage issue #${issue.number}: ${issue.title}`;
  }
  return {
    project_path: place.targetDir,
    run_kind: "archon",
    name: `triage-${issue.number}`,
    archon_launch: launch,
  };
}

export function resolvePrConflictsArchonLaunch(
  pr: ArchonIssueRef,
  place: ArchonWorkPlace,
): SpawnTerminalRequest {
  return {
    project_path: place.targetDir,
    run_kind: "archon",
    name: `conflict-pr-${pr.number}`,
    archon_launch: {
      workflow: "archon-resolve-conflicts",
      cwd: place.targetDir,
      no_worktree: place.isWorktree,
      message: `Resolve merge conflicts in PR #${pr.number}: ${pr.title}`,
    },
  };
}

export function graphModalArchonLaunch(
  workflowName: string,
  message: string,
  activeProject: string,
): SpawnTerminalRequest {
  return {
    project_path: activeProject,
    run_kind: "archon",
    name: workflowTerminalName(workflowName),
    archon_launch: {
      workflow: workflowName,
      cwd: activeProject,
      no_worktree: true,
      model: "medium=haiku",
      message,
    },
  };
}

/**
 * The `archon workflow run` a pinned workflow's chip types: the workflow, joined to its flag so a
 * name that starts with `-` stays a value, then `placeArgs`, the `--project` and place flags the
 * `archon_run_place_args` command looked up for the folder.
 */
export function typedWorkflowArgv(name: string, placeArgs: readonly string[]): string[] {
  return ["archon", "workflow", "run", `--workflow=${name}`, ...placeArgs];
}
