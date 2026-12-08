# Code review: ticket #1184, hide a project and show it again

**Stats:**

- Files Modified: 18
- Files Added: 4 (`projectVisibility.ts` and its test, `hideProject.test.ts`,
  `hiddenProjects.test.ts`), plus this review
- Files Deleted: 0
- New lines: 1302
- Deleted lines: 47

The change adds the hidden flag to the project record, the `set_project_hidden`
command with its running-work probe, one frontend module of hidden-project
rules (`src/slices/workspace/projectVisibility.ts`), **Hide project** in the
project menu, the "N hidden" line with **Show**, reordering over visible
projects through the anchored reorder, and where the selection goes after a
hide.

## Issues found and fixed

```text
severity: medium
file: src/slices/rail/ProjectsPanel.tsx
line: hidden-project list, Show button
issue: focus was lost to the page after Show and after Hide project
detail: Show removes the row holding the button, and Hide removes the row the
  menu hands focus back to, so a keyboard or screen reader user lost their place.
suggestion: after a hide, focus the "N hidden" line, where the hide can be
  undone; after a show, focus the shown project's row. Applied, with two tests
  in hiddenProjects.test.ts.
```

## Checked and fine

- Hiding the selected project, or the project of the selected worktree, goes
  through `projectToOpen`; with nothing to open, the stage is empty and says
  "Every project is hidden..." (hideProject.test.ts).
- `removeProject` now picks the next project with `projectToOpen`, so removing
  the selected project never opens a hidden one.
- The backend refuses a hide under the workspace lock and writes nothing; a
  failed write leaves the flag as it was (manager tests).
- Showing never lists worktrees or asks the probe.
- `count_within` compares paths case-insensitively and the frontend compares
  them case-sensitively apart from the drive letter. The backend can only refuse
  more than the menu predicts, never less, and its refusal shows in the panel's
  error line.

## Left for later tickets

- low: a terminal still starting, which the PTY manager has not listed yet,
  does not count as running. Spec #1183 closes this with `show_for_work` on
  every start path (#1185).
- low: terminal row numbers in the panel still count a hidden project's dormant
  terminals, so the numbers shown can skip. The terminal status list and its
  numbering are #1187.
- low: the hidden list stays expanded if every project is shown and one is
  hidden again in the same session. The spec only asks that it start folded at
  every launch.
