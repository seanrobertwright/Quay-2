# Code review: ticket #1182, call a project a project in the UI

**Stats:**

- Files Modified: 20
- Files Added: 1 (this review)
- Files Deleted: 0
- New lines: 71
- Deleted lines: 71

The change is a wording rename: user-facing "workspace" strings that mean a
project now say "project", with the tests and docs that quote them updated.
Code identifiers, the `workspace` slice, Tauri commands, `workspaces.json`,
the **Workspace Shell** swarm role and the Praxis graph "workspace" are left
alone, as the ticket's out-of-scope list asks.

## Issues found and fixed

```text
severity: low
file: src/slices/workspace/WorkspaceSettingsModal.tsx
line: 388
issue: "Save Project" reads as saving the project itself
detail: The button saves the project's settings (flags and env vars), not the project.
suggestion: Label it "Save Settings". Applied.
```

```text
severity: low
file: docs/reference/cli-flags.md
line: 196
issue: "the project's **Project Environment Variables**" repeats "project"
detail: A mechanical rename left a stutter.
suggestion: "its project's **Project Environment Variables**". Applied.
```

## Checked and fine

- The command palette category type changed from "Workspaces" to "Projects";
  every use of the union was updated and `tsc` passes.
- The trash button's `title` now matches its existing `aria-label`
  ("Remove project {name}"), so tests that find it by either still pass.
- The docs heading renames (`Project Settings`, `Terminal Switching`,
  `Registering a Project`) change their anchors; no link in the repo pointed
  at the old anchors.
- The quickstart already named a palette command that did not exist
  ("Add Project Folder"); it now names the real one, **Add Project...**.

## Left as is

- `README.md` keeps its tagline "Multi-Agent Workspace & Orchestrator", which
  describes the app, not a project.
- `IDEAS.md` and `.scratch/tutorials/outlines/` quote the old strings. They
  are a decision log and draft outlines, not user docs, and the ticket does not
  list them.
