// The project row menu (#509), opened from a project's row in the Projects panel. This module only says
// what the menu offers; the Projects panel binds each action to the handler its own buttons already use.

import type { ContextMenuItem } from "../overlay/ContextMenu.tsx";
import type { Project } from "../workspace/types.ts";
import type { ChordHint } from "../workspace/chordPrefix.ts";

/** What a project menu item asks for. */
export type ProjectMenuAction =
  | "newTerminal"
  | "newWorktree"
  | "swarm"
  | "topos"
  | "settings"
  | "copyPath"
  | "openFolder"
  | "moveUp"
  | "moveDown"
  | "toggleCollapse"
  | "hide"
  | "remove";

/** One item of the project menu, before its action is bound to a handler. */
export type ProjectMenuEntry = Omit<ContextMenuItem, "onChoose"> & { action: ProjectMenuAction };

/** What the menu reads from the project's row. */
export interface ProjectMenuState {
  /** Whether its terminals and worktrees are folded away. */
  collapsed: boolean;
  /** Whether it is the first visible project in the project order, or the last. */
  first: boolean;
  last: boolean;
  /** What runs in the project's folders and keeps it from being hidden, in words, or "" when nothing does. */
  hideBlocked: string;
}

/** The project menu for a row in `state`, in order, its groups kept together; `chord` writes its chord hints. */
export function projectMenu({ collapsed, first, last, hideBlocked }: ProjectMenuState, chord: ChordHint): ProjectMenuEntry[] {
  return [
    { action: "newTerminal", name: "New terminal", group: "new", enabled: true },
    { action: "newWorktree", name: "New worktree…", group: "new", enabled: true, hint: chord("w") },
    { action: "swarm", name: "Swarm preset…", group: "new", enabled: true },
    { action: "topos", name: "Open Topos", group: "tools", enabled: true },
    { action: "settings", name: "Project settings…", group: "tools", enabled: true },
    { action: "copyPath", name: "Copy path", group: "folder", enabled: true },
    { action: "openFolder", name: "Open folder in Explorer", group: "folder", enabled: true },
    first
      ? { action: "moveUp", name: "Move up", group: "row", enabled: false, hint: "Already first" }
      : { action: "moveUp", name: "Move up", group: "row", enabled: true, hint: "Alt+Up", ariaKeyShortcuts: "Alt+ArrowUp" },
    last
      ? { action: "moveDown", name: "Move down", group: "row", enabled: false, hint: "Already last" }
      : { action: "moveDown", name: "Move down", group: "row", enabled: true, hint: "Alt+Down", ariaKeyShortcuts: "Alt+ArrowDown" },
    { action: "toggleCollapse", name: collapsed ? "Expand" : "Collapse", group: "row", enabled: true },
    hideBlocked
      ? { action: "hide", name: "Hide project", group: "row", enabled: false, hint: hideBlocked }
      : { action: "hide", name: "Hide project", group: "row", enabled: true },
    { action: "remove", name: "Remove project…", group: "row", enabled: true },
  ];
}

/** The menu's accessible name, which names the project it acts on. */
export function projectMenuLabel(project: Pick<Project, "name">): string {
  return `Project ${project.name}`;
}
