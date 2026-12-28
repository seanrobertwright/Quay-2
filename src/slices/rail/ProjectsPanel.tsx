import { Fragment, useLayoutEffect, useRef, useState, useId, type MouseEvent, type KeyboardEvent } from "react";
import type { PermissionMode, TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import { useChordHint, useChosenChordPrefix } from "../workspace/useChordHint.ts";
import { confirmProjectRemoval, projectRemovalFailure } from "../workspace/projectRemoval.ts";
import {
  anchoredOrder,
  hiddenProjects,
  inHiddenProject,
  runningTerminalsIn,
  runningWorkWords,
  visibleEnds,
  visibleProjects,
} from "../workspace/projectVisibility.ts";
import { folderMark } from "../workspace/projectFolder.ts";
import type { GitWorktree } from "../git/types.ts";
import type { SurfaceKey } from "../surface/surfaceTypes.ts";
import { TerminalRow } from "./TerminalRow.tsx";
import { GoneLine, LaneCard, LaneView, PipelineSection, laneCardOf, useGoneLine, useRowDismissal, type ProjectsPipeline } from "./TicketPipeline.tsx";
import { readAllSections, writeSectionCollapsed, type SectionId } from "./sectionCollapse.ts";
import { CardChip, useCardOpening } from "../action-cards/ActionCardView.tsx";

export type { ProjectsPipeline } from "./TicketPipeline.tsx";
import {
  FolderGit2,
  Plus,
  Radio,
  Activity,
  Layers,
  ChevronDown,
  ChevronRight,
  ListChevronsDownUp,
  FolderPlus,
  Trash2,
  Settings,
  Zap,
  GitBranch,
  Coins,
  X,
  AlertTriangle,
  FolderTree,
  Eye,
  EyeOff,
  RefreshCw,
} from "lucide-react";
import { VsCodeIcon } from "../workspace/VsCodeIcon.tsx";
import type { ClaudeTokenStats } from "../sessions/types.ts";
import { isSamePath, isSubpathOf, normalizePath } from "../../utils/paths.ts";
import { projectFolders, secondaryWorktrees } from "../workspace/projectFolder.ts";
import { filesRootOf, terminalCountTitle, terminalsInWorktrees, worktreesCollapsed } from "./worktreeList.ts";
import { useContextMenu } from "../overlay/useContextMenu.ts";
import { askToConfirm } from "../overlay/confirmPrompt.ts";
import { ProjectMenu, WorktreeMenu } from "./RailRowMenus.tsx";
import { worktreeRemovalQuestion, worktreeRowName } from "./worktreeMenu.ts";
import { useProjectReorder } from "./useProjectReorder.ts";
import { FilesTree } from "../project-files/FilesTree.tsx";
import { CardSection } from "./CardSection.tsx";

interface ProjectsPanelProps {
  projects: Project[];
  activeProject: string;
  /** Normalized paths of the projects and worktrees with unsaved Praxis Builder drafts. */
  unsavedPraxisProjects?: ReadonlySet<string>;
  terminals: TerminalInfo[];
  activeTerminalId: string | null;
  bridgePort: number;
  projectWorktrees?: Record<string, GitWorktree[]>;
  claudeStats?: ClaudeTokenStats | null;
  onSelectTerminal: (id: string) => void;
  onCloseTerminal: (id: string) => void;
  onNewTerminal: (projectPath?: string) => void;
  onSelectProject: (path: string) => void;
  onAddProject: () => void;
  /** Removes a project. Resolving to `false` says it could not be removed, and the panel says so. */
  onRemoveProject: (path: string) => void | Promise<boolean | void>;
  /** Saves a new project order: every project's path, once. Without it, projects cannot be reordered. */
  onReorderProjects?: (order: string[]) => Promise<void>;
  /**
   * Hides (`hidden` true) or shows a project. Rejects with the words to show when it is refused or
   * can't be saved. Without it, the menu offers no Hide project.
   */
  onSetProjectHidden?: (path: string, hidden: boolean) => Promise<void>;
  /** How many live rooms the app sees in `folders`, which keep a project from being hidden. */
  liveRoomCount?: (folders: readonly string[]) => number;
  onRenameTerminal?: (id: string, name: string) => void;
  onOpenSettings?: (project: Project) => void;
  onOpenSwarm?: () => void;
  onOpenNewWorktree?: (repoPath: string) => void;
  onRemoveWorktree?: (repoPath: string, wtPath: string) => void;
  /**
   * What removing `folders` also stops, said as a sentence the removal's confirmation ends with, or
   * "". Removing a project or a worktree stops its live Group chats, and the operator is asked once.
   */
  removalNote?: (folders: readonly string[]) => string;
  /** Opens Topos on the active project. */
  onOpenTopos?: () => void;
  onOpenTokenSpend?: () => void;
  onOpenInVsCode?: (projectPath: string) => void;
  onRelaunchTerminal?: (id: string) => void;
  /** Switches a terminal between Skip and Ask, from the mode it is in now. */
  onToggleTerminalAsk?: (id: string, currentMode: PermissionMode) => void;
  /** Opens a terminal's agent surface, from its chip on the terminal's row. */
  onOpenSurface?: (key: SurfaceKey) => void;
  /** The ticket pipeline: a lane on each terminal row that holds a ticket, and the lists under the terminals. */
  pipeline?: ProjectsPipeline | null;
}

/** The expanded folders of a Files section root that has none. */
const NOTHING_EXPANDED: ReadonlySet<string> = new Set();

/** The row a Projects panel menu is open for: a project's row, or one of its worktrees' rows. */
type RowMenuTarget = { kind: "project"; path: string } | { kind: "worktree"; repoPath: string; path: string };

/** Marks a project or worktree whose Praxis Builder drafts have unsaved changes. */
const UnsavedDot = () => (
  <span className="w-1.5 h-1.5 rounded-full bg-[#e3b341] shrink-0" title="Unsaved Praxis Builder changes">
    <span className="sr-only">(unsaved Praxis Builder changes)</span>
  </span>
);

export const ProjectsPanel: React.FC<ProjectsPanelProps> = ({
  projects,
  activeProject,
  unsavedPraxisProjects,
  terminals,
  activeTerminalId,
  bridgePort,
  projectWorktrees,
  claudeStats,
  onSelectTerminal,
  onCloseTerminal,
  onNewTerminal,
  onSelectProject,
  onAddProject,
  onRemoveProject,
  onReorderProjects,
  onSetProjectHidden,
  liveRoomCount,
  onRenameTerminal,
  onRelaunchTerminal,
  onToggleTerminalAsk,
  onOpenSurface,
  onOpenSettings,
  onOpenSwarm,
  onOpenNewWorktree,
  onRemoveWorktree,
  removalNote,
  onOpenTopos,
  onOpenTokenSpend,
  onOpenInVsCode,
  pipeline = null,
}) => {
  const chord = useChordHint();
  const chordPrefix = useChosenChordPrefix();
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  // The operator's own fold of each project's sections, kept between launches. A Worktrees list with no
  // entry is collapsed only while none of its worktrees holds a terminal; other sections start collapsed.
  const [sectionCollapsed, setSectionCollapsed] = useState<Record<string, Partial<Record<SectionId, boolean>>>>(() => readAllSections(window.localStorage));
  const railId = useId();
  // Which projects' Files sections are open: folded at every launch, and never saved.
  const [filesOpen, setFilesOpen] = useState<Record<string, boolean>>({});
  const toggleFiles = (path: string, e: MouseEvent) => {
    e.stopPropagation();
    setFilesOpen((prev) => ({ ...prev, [path]: !prev[path] }));
  };
  // The folders expanded in each Files section root, a project's or a worktree's folder, kept while
  // Quay runs so switching roots and back restores them. Never saved.
  const [filesExpanded, setFilesExpanded] = useState<Record<string, ReadonlySet<string>>>({});
  // How many times each project's Files section Refresh button was pressed; each press lists its tree again.
  const [filesRefreshed, setFilesRefreshed] = useState<Record<string, number>>({});
  // The panel lists visible projects only. Its moves reorder them, and each saved order keeps every
  // hidden project in its anchored place.
  const shown = visibleProjects(projects);
  const hidden = hiddenProjects(projects);
  const reorder = useProjectReorder({
    projects: shown,
    onReorder:
      onReorderProjects &&
      ((order: string[]) => {
        const full = anchoredOrder(projects, order);
        return full ? onReorderProjects(full) : Promise.reject(new Error("The project list changed during the move"));
      }),
  });
  // Folded at every launch; whether it is open is never saved.
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const hiddenLineRef = useRef<HTMLButtonElement>(null);
  const hiddenSectionRef = useRef<HTMLDivElement>(null);
  /**
   * Where focus goes once a hide or show shows, since either takes away the element that had it:
   * the hidden line after a hide, where it can be undone, or the shown project's row after a show.
   */
  const refocus = useRef<{ to: "hiddenLine" } | { to: "row"; path: string } | null>(null);
  useLayoutEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    if (target.to === "hiddenLine") hiddenLineRef.current?.focus();
    else
      [...(reorder.listRef.current?.querySelectorAll<HTMLElement>("[data-project-header]") ?? [])]
        .find((el) => el.dataset.projectHeader === target.path)
        ?.focus();
  }, [projects, reorder.listRef]);
  const setAllCollapsed = (collapse: boolean) => {
    setCollapsedProjects((prev) => {
      const next = { ...prev };
      for (const proj of shown) next[proj.path] = collapse;
      return next;
    });
  };
  const allCollapsed = shown.length > 0 && shown.every((proj) => !!collapsedProjects[proj.path]);

  const toggleCollapse = (path: string, e?: MouseEvent) => {
    e?.stopPropagation();
    setCollapsedProjects((prev) => ({
      ...prev,
      [path]: !prev[path],
    }));
  };

  /** Folds or unfolds `section` of the project at `path`, which is drawn collapsed or open as `collapsed` says. */
  const toggleSection = (path: string, section: SectionId, collapsed: boolean, e?: MouseEvent) => {
    e?.stopPropagation();
    const next = !collapsed;
    setSectionCollapsed((prev) => ({ ...prev, [path]: { ...prev[path], [section]: next } }));
    writeSectionCollapsed(window.localStorage, path, section, next);
  };

  const [actionError, setActionError] = useState<string | null>(null);
  /** The gone line of an action card whose lane, or whose project's lists, went with it. */
  const gone = useGoneLine();
  /** What the panel could not do, shown at the top of the list until dismissed. */
  const panelError = actionError ?? reorder.error;

  /** The folders a project's work can run in: its own and each of its worktrees'. */
  const foldersOf = (proj: Project) => projectFolders(proj.path, projectWorktrees?.[proj.path] ?? []);

  /** What runs in `proj` and keeps it from being hidden, in words, or "" when nothing does. */
  const hideBlocked = (proj: Project) => {
    const folders = foldersOf(proj);
    return runningWorkWords({ terminals: runningTerminalsIn(folders, terminals), rooms: liveRoomCount?.(folders) ?? 0 });
  };

  // Hiding asks nothing: Show undoes it. The backend checks for running work again and has the
  // last word; its refusal shows in the error line.
  const setHidden = async (proj: Project, hide: boolean) => {
    if (!onSetProjectHidden) return;
    setActionError(null);
    refocus.current = hide ? { to: "hiddenLine" } : { to: "row", path: proj.path };
    try {
      await onSetProjectHidden(proj.path, hide);
      if (hide) reorder.announce(`Hid ${proj.name}. Show it from the hidden list at the bottom of the panel.`);
      else if (hidden.length <= 1) setHiddenOpen(false);
    } catch (err) {
      refocus.current = null;
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  // Removing a project or a worktree asks first. The trash buttons and the row menus both
  // remove through these, so the question is asked in one place.
  const removeProject = async (proj: Project) => {
    const note = removalNote?.(projectFolders(proj.path, projectWorktrees?.[proj.path] ?? [])) ?? "";
    if (!(await confirmProjectRemoval(proj.name, note))) return;
    setActionError(null);
    if ((await onRemoveProject(proj.path)) === false) setActionError(projectRemovalFailure(proj.name));
  };

  const removeWorktree = async (repoPath: string, wt: GitWorktree) => {
    if (!onRemoveWorktree) return;
    const note = removalNote?.([wt.path]) ?? "";
    const question = worktreeRemovalQuestion(wt, note);
    if (!(await askToConfirm({ question, confirmLabel: "Remove worktree", destructive: true }))) return;
    try {
      await onRemoveWorktree(repoPath, wt.path);
    } catch (err) {
      console.error(err);
    }
  };

  // One menu at a time, for a project row or a worktree row. Opening it never changes the active
  // project; an item that acts on the active project selects the row's project first.
  const rowMenu = useContextMenu<RowMenuTarget>({ keyOf: (t) => `${t.kind} ${t.path}` });
  const selectThen = (path: string, run?: () => void) =>
    run &&
    (() => {
      onSelectProject(path);
      run();
    });

  /**
   * A project or worktree row's `onKeyDown`: Enter and Space activate the row, Shift+F10 and the
   * Menu key open its menu, and Alt+Up and Alt+Down move a project one place.
   */
  const onRowKeyDown = (e: KeyboardEvent<HTMLElement>, target: RowMenuTarget, activate: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate();
    } else if (e.altKey && target.kind === "project" && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const proj = shown.find((p) => p.path === target.path);
      if (proj) reorder.moveBy(proj, e.key === "ArrowUp" ? -1 : 1, true);
    } else {
      rowMenu.onKeyDown(e, target);
    }
  };

  /** A terminal's row, numbered across all open terminals, with its lane when it holds a ticket. */
  const renderTerminal = (term: TerminalInfo) => (
    <Fragment key={term.id}>
      <TerminalRow
        index={terminals.findIndex((t) => t.id === term.id) + 1}
        terminal={term}
        isActive={term.id === activeTerminalId}
        onSelect={() => onSelectTerminal(term.id)}
        onClose={() => onCloseTerminal(term.id)}
        onRename={onRenameTerminal}
        onToggleAsk={onToggleTerminalAsk}
        onRelaunch={onRelaunchTerminal}
        onOpenSurface={onOpenSurface}
      />
      {pipeline && <LaneFor terminal={term} isActive={term.id === activeTerminalId} onSelect={() => onSelectTerminal(term.id)} pipeline={pipeline} showPanelGone={gone.show} />}
    </Fragment>
  );

  const renderRowMenu = () => {
    const open = rowMenu.open;
    if (!open) return null;
    if (open.target.kind === "project") {
      const path = open.target.path;
      const proj = shown.find((p) => p.path === path);
      if (!proj) return null;
      return (
        <ProjectMenu
          project={proj}
          collapsed={!!collapsedProjects[proj.path]}
          {...visibleEnds(projects, proj.path)}
          hideBlocked={hideBlocked(proj)}
          at={open.at}
          onClose={rowMenu.close}
          handlers={{
            newTerminal: () => onNewTerminal(proj.path),
            newWorktree: onOpenNewWorktree && (() => onOpenNewWorktree(proj.path)),
            swarm: selectThen(proj.path, onOpenSwarm),
            topos: selectThen(proj.path, onOpenTopos),
            settings: onOpenSettings && (() => onOpenSettings(proj)),
            moveUp: reorder.canReorder ? () => reorder.moveBy(proj, -1) : undefined,
            moveDown: reorder.canReorder ? () => reorder.moveBy(proj, 1) : undefined,
            toggleCollapse: () => toggleCollapse(proj.path),
            hide: onSetProjectHidden && (() => void setHidden(proj, true)),
            remove: () => void removeProject(proj),
          }}
        />
      );
    }
    const { repoPath, path } = open.target;
    const wt = projectWorktrees?.[repoPath]?.find((w) => w.path === path);
    if (!wt) return null;
    return (
      <WorktreeMenu
        worktree={wt}
        rowName={worktreeRowName(wt)}
        at={open.at}
        onClose={rowMenu.close}
        handlers={{
          newTerminal: () => onNewTerminal(wt.path),
          remove: onRemoveWorktree && (() => void removeWorktree(repoPath, wt)),
        }}
      />
    );
  };

  // Find any terminals that match neither a registered project nor one of its worktrees
  const orphanTerminals = terminals.filter((t) => {
    // Check if terminal belongs to any project directly
    if (projects.some((p) => isSamePath(t.project_path, p.path))) return false;
    // Check if terminal belongs to any known worktree
    const allWorktrees = Object.values(projectWorktrees ?? {}).flat();
    if (allWorktrees.some((wt) => isSamePath(t.project_path, wt.path))) return false;
    // Check if terminal is located within any project directory tree (e.g. newly created Archon worktree)
    if (projects.some((p) => isSubpathOf(t.project_path, p.path))) return false;
    // A hidden project's worktrees are not listed, but the ones saved when it was hidden are still its own
    if (inHiddenProject(t.project_path, projects, projectWorktrees ?? {})) return false;
    return true;
  });

  return (
    <div className="flex flex-col h-full min-h-0 select-none text-[#c9d1d9]">
      {/* App Branding & Quay Logo */}
      <div className="h-12 px-4 border-b border-[#30363d] flex items-center justify-between bg-[#161b22]">
        <div className="flex items-center gap-2">
          <Layers className="w-5 h-5 text-[#58a6ff]" />
          <span className="font-bold tracking-wide text-white text-sm">
            QUAY <span className="text-[10px] text-[#58a6ff] font-mono font-normal">Tauri</span>
          </span>
        </div>
        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#21262d] text-[11px] text-[#8b949e] font-mono">
          <Radio className="w-3 h-3 text-[#3fb950] animate-pulse" />
          <span>:{bridgePort || "..."}</span>
        </div>
      </div>

      {/* Unified Projects & Terminals Section */}
      <div className="flex-1 flex flex-col min-h-0">
        {/* Section Header */}
        <div className="px-3 py-2 border-b border-[#30363d] bg-[#161b22]/50 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#8b949e] uppercase tracking-wider">
            <span>Projects</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-[#21262d] text-[#c9d1d9] font-mono">
              {shown.length}
            </span>
            {hidden.length > 0 && (
              <button
                type="button"
                data-hidden-projects-toggle
                onClick={() => {
                  setHiddenOpen((open) => {
                    const next = !open;
                    if (next) {
                      requestAnimationFrame(() => hiddenSectionRef.current?.scrollIntoView?.({ block: "nearest" }));
                    }
                    return next;
                  });
                }}
                aria-expanded={hiddenOpen}
                aria-controls={`${railId}-hidden`}
                aria-label={`${hiddenOpen ? "Collapse" : "Show"} ${hidden.length} hidden ${hidden.length === 1 ? "project" : "projects"}`}
                title={`${hiddenOpen ? "Collapse" : "Reveal"} ${hidden.length} hidden ${hidden.length === 1 ? "project" : "projects"}`}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono normal-case tracking-normal transition-colors ${
                  hiddenOpen
                    ? "bg-[#58a6ff]/20 text-[#58a6ff] hover:bg-[#58a6ff]/30"
                    : "bg-[#21262d] text-[#8b949e] hover:text-white hover:bg-[#30363d]"
                }`}
              >
                <Eye className="w-3 h-3" aria-hidden="true" />
                <span>{hidden.length}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            {onOpenSwarm && (
              <button
                onClick={onOpenSwarm}
                className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-[#21262d] text-[#d29922] hover:text-white rounded text-xs transition-colors"
                title={`Launch Multi-Agent Swarm Preset (${chord("s")})`}
              >
                <Zap className="w-3.5 h-3.5 fill-current" />
                <span>Swarm</span>
              </button>
            )}
            <button
              onClick={() => onNewTerminal()}
              className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-[#21262d] text-[#58a6ff] hover:text-white rounded text-xs transition-colors"
              title={`New Terminal in active project (${chord("n")})`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Term</span>
            </button>
            <button
              onClick={() => setAllCollapsed(!allCollapsed)}
              className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-[#21262d] text-[#8b949e] hover:text-white rounded text-xs transition-colors"
              title={allCollapsed ? "Expand all projects" : "Collapse all projects"}
              aria-label={allCollapsed ? "Expand all projects" : "Collapse all projects"}
            >
              <ListChevronsDownUp className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={onAddProject}
              className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-[#21262d] text-[#58a6ff] hover:text-white rounded text-xs transition-colors"
              title="Add Project"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </div>

        {/* Above the list, so it is in view however far the list is scrolled */}
        {gone.text && (
          <div className="px-2 py-1">
            <GoneLine line={gone} />
          </div>
        )}

        {/* Tree Container */}
        <div ref={reorder.listRef} data-project-list className="relative flex-1 overflow-y-auto p-2 space-y-2">
          {/*
            Where a dragged project would land. It comes first so that the last card stays the
            list's last child: `space-y-2` gives every child but the last a bottom margin.
          */}
          {reorder.drag && reorder.drag.lineTop !== null && (
            <div
              aria-hidden="true"
              data-project-drop-line
              className="absolute left-2 right-2 h-0.5 rounded bg-[#58a6ff] pointer-events-none"
              style={{ top: reorder.drag.lineTop }}
            />
          )}
          {panelError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-[#f85149]/40 bg-[#f85149]/10 text-xs text-[#ffa198]"
            >
              <span>{panelError}</span>
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  reorder.dismissError();
                }}
                aria-label="Dismiss"
                className="p-0.5 rounded text-[#ffa198] hover:text-white hover:bg-[#30363d] transition-colors"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
          {shown.map((proj, projIdx) => {
            const isCollapsed = !!collapsedProjects[proj.path];
            const isProjectActive = isSamePath(proj.path, activeProject);
            const mark = folderMark(proj);
            const projectTerminals = terminals.filter((t) => isSamePath(t.project_path, proj.path));
            const projectWts = projectWorktrees?.[proj.path] || [];
            const secondaryWts = secondaryWorktrees(proj.path, projectWts);
            const wtTerminalCount = terminalsInWorktrees(secondaryWts, terminals).length;
            const terminalCount = projectTerminals.length + wtTerminalCount;
            const wtCollapsed = worktreesCollapsed(sectionCollapsed[proj.path]?.worktrees, wtTerminalCount);
            const wtListId = `${railId}-worktrees-${projIdx}`;
            const files = filesRootOf(proj, secondaryWts, activeProject);
            // A collapsed header flags when it hides the active worktree or terminal
            const wtHidesActive = secondaryWts.some(
              (wt) =>
                isSamePath(wt.path, activeProject) ||
                terminals.some((t) => isSamePath(t.project_path, wt.path) && t.id === activeTerminalId)
            );

            return (
              <div
                key={proj.path}
                data-project-card
                className={`rounded-md overflow-hidden bg-[#161b22]/30 border border-[#30363d]/40 transition-colors ${
                  reorder.drag?.path === proj.path ? "opacity-50" : ""
                }`}
              >
                {/* Project Header Row */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectProject(proj.path)}
                  onContextMenu={(e) => rowMenu.onContextMenu(e, { kind: "project", path: proj.path })}
                  data-pie-surface="list"
                  data-pie-row
                  data-pie-folder={proj.path}
                  data-project-header={proj.path}
                  {...reorder.headerProps(proj)}
                  onKeyDown={(e) => onRowKeyDown(e, { kind: "project", path: proj.path }, () => onSelectProject(proj.path))}
                  className={`group flex items-center justify-between px-2.5 py-1.5 text-xs rounded-t transition-colors ${
                    reorder.drag ? "cursor-grabbing" : "cursor-pointer"
                  } ${
                    isProjectActive
                      ? "bg-[#21262d] text-white font-medium"
                      : "text-[#c9d1d9] hover:bg-[#161b22]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(e) => toggleCollapse(proj.path, e)}
                      className="p-0.5 text-[#8b949e] hover:text-white rounded transition-colors"
                      title={isCollapsed ? "Expand project" : "Collapse project"}
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <FolderGit2 className="w-3.5 h-3.5 text-[#58a6ff] shrink-0" />
                    {/* The name comes first: the mark wraps below it before the name is cut off */}
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 min-w-0 max-w-full">
                        <span
                          data-project-name
                          className="truncate font-medium"
                          title={proj.path ? `${proj.name}: ${proj.path}` : proj.name}
                        >
                          {proj.name}
                        </span>
                        {unsavedPraxisProjects?.has(normalizePath(proj.path)) && <UnsavedDot />}
                      </span>
                      {mark && (
                        // Said in words, not by color alone: the project's folder can't be used
                        <span
                          data-folder-mark
                          title={`${mark}: ${proj.path || "the project has no folder path"}`}
                          className="flex items-center gap-1 min-w-0 max-w-full px-1.5 rounded border border-[#d29922]/50 text-[10px] text-[#d29922] font-normal"
                        >
                          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{mark}</span>
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      data-terminal-count
                      title={terminalCountTitle(terminalCount, wtTerminalCount)}
                      className="text-[10px] px-1.5 py-0.2 rounded-full bg-[#30363d] text-[#8b949e] font-mono"
                    >
                      {terminalCount}
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNewTerminal(proj.path);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#30363d] text-[#58a6ff] hover:text-white rounded transition-all"
                      title={`New Terminal in ${proj.name}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>

                    {onOpenNewWorktree && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNewWorktree(proj.path);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#58a6ff] rounded transition-all"
                        title={`New Git Worktree for ${proj.name} (${chord("w")})`}
                      >
                        <GitBranch className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {onOpenSettings && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenSettings(proj);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#58a6ff] rounded transition-all"
                        title={`Project Settings (Env Vars & Flags) for ${proj.name}`}
                      >
                        <Settings className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {onOpenInVsCode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenInVsCode(proj.path);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#007acc] rounded transition-all"
                        title={`Open ${proj.name} in VS Code`}
                        aria-label={`Open ${proj.name} in VS Code`}
                      >
                        <VsCodeIcon className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {onSetProjectHidden && (() => {
                      const blocked = hideBlocked(proj);
                      return (
                        <button
                          type="button"
                          disabled={Boolean(blocked)}
                          onClick={(e) => {
                            e.stopPropagation();
                            void setHidden(proj, true);
                          }}
                          className={`opacity-0 ${
                            blocked
                              ? "group-hover:opacity-40 focus-visible:opacity-40 cursor-not-allowed"
                              : "group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[#30363d] hover:text-white"
                          } p-0.5 text-[#8b949e] rounded transition-all`}
                          title={blocked ? `Cannot hide ${proj.name}: ${blocked}` : `Hide project ${proj.name}`}
                          aria-label={`Hide project ${proj.name}`}
                        >
                          <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeProject(proj);
                      }}
                      // A project whose folder can't be used shows its Remove button without a hover
                      className={`${mark ? "" : "opacity-0 group-hover:opacity-100 "}p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#f85149] rounded transition-all`}
                      title={`Remove project ${proj.name}`}
                      aria-label={`Remove project ${proj.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Sub-list of Terminals under this Project */}
                {!isCollapsed && (
                  <div className="ml-3 pl-2 border-l border-[#30363d]/60 space-y-1 my-1 pr-1">
                    {projectTerminals.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => onNewTerminal(proj.path)}
                        className="w-full text-left px-2 py-1.5 text-[11px] text-[#8b949e] hover:text-[#58a6ff] hover:bg-[#161b22] rounded flex items-center gap-1.5 transition-colors group"
                      >
                        <Plus className="w-3 h-3 text-[#58a6ff]" />
                        <span>Launch terminal...</span>
                      </button>
                    ) : (
                      projectTerminals.map(renderTerminal)
                    )}

                    {/* Secondary Git Worktrees under this repo */}
                    {secondaryWts.length > 0 && (
                      <CardSection
                        id={wtListId}
                        name="Worktrees"
                        count={secondaryWts.length}
                        collapsed={wtCollapsed}
                        onToggle={(e) => toggleSection(proj.path, "worktrees", wtCollapsed, e)}
                        hidesActive={wtHidesActive}
                        icon={<GitBranch className="w-3 h-3" />}
                        headerAction={
                          onOpenNewWorktree ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenNewWorktree(proj.path);
                              }}
                              className="p-0.5 text-[#8b949e] hover:text-[#58a6ff] rounded transition-colors"
                              title="Create worktree branch"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          ) : undefined
                        }
                        children={() => (
                        <div className="space-y-1">
                          {secondaryWts.map((wt) => {
                            const branchName = worktreeRowName(wt);
                            const wtMenuTarget: RowMenuTarget = { kind: "worktree", repoPath: proj.path, path: wt.path };
                            const isWtActive = isSamePath(activeProject, wt.path);
                            const wtTerminals = terminals.filter((t) => isSamePath(t.project_path, wt.path));
                            const selectWorktree = () => {
                              onSelectProject(wt.path);
                              if (wtTerminals.length > 0) {
                                onSelectTerminal(wtTerminals[0].id);
                              }
                            };

                            return (
                              <div key={wt.path} className="flex flex-col">
                                <div
                                  role="button"
                                  tabIndex={0}
                                  onClick={selectWorktree}
                                  onContextMenu={(e) => rowMenu.onContextMenu(e, wtMenuTarget)}
                                  data-pie-surface="list"
                                  data-pie-row
                                  data-pie-folder={wt.path}
                                  onKeyDown={(e) => onRowKeyDown(e, wtMenuTarget, selectWorktree)}
                                  className={`group/wt flex items-center justify-between px-2 py-1 text-xs rounded cursor-pointer transition-colors ${
                                    isWtActive
                                      ? "bg-[#21262d] text-[#58a6ff] font-medium border border-[#58a6ff]/30"
                                      : "text-[#c9d1d9] hover:bg-[#161b22] border border-transparent"
                                  }`}
                                  title={`${branchName} • ${wt.path}`}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                    <GitBranch
                                      className={`w-3.5 h-3.5 shrink-0 ${
                                        isWtActive ? "text-[#58a6ff]" : "text-[#8b949e]"
                                      }`}
                                    />
                                    <span className="truncate text-[11px] font-mono">{branchName}</span>
                                    {unsavedPraxisProjects?.has(normalizePath(wt.path)) && <UnsavedDot />}
                                  </div>

                                  <div className="flex items-center gap-1 shrink-0">
                                    {wtTerminals.length > 0 && (
                                      <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-[#30363d] text-[#8b949e] font-mono">
                                        {wtTerminals.length}
                                      </span>
                                    )}

                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onNewTerminal(wt.path);
                                      }}
                                      className="opacity-0 group-hover/wt:opacity-100 p-0.5 hover:bg-[#30363d] text-[#58a6ff] hover:text-white rounded transition-all"
                                      title={`New Terminal in ${branchName}`}
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>

                                    {onOpenInVsCode && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onOpenInVsCode(wt.path);
                                        }}
                                        className="opacity-0 group-hover/wt:opacity-100 p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#007acc] rounded transition-all"
                                        title={`Open worktree ${branchName} in VS Code`}
                                        aria-label={`Open worktree ${branchName} in VS Code`}
                                      >
                                        <VsCodeIcon className="w-3 h-3" />
                                      </button>
                                    )}

                                    {onRemoveWorktree && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void removeWorktree(proj.path, wt);
                                        }}
                                        className="opacity-0 group-hover/wt:opacity-100 p-0.5 hover:bg-[#30363d] text-[#8b949e] hover:text-[#ff7b72] rounded transition-all"
                                        title={`Remove worktree ${branchName}`}
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Active terminals inside this worktree */}
                                {wtTerminals.length > 0 && (
                                  <div className="ml-3 pl-2 border-l border-[#30363d]/60 space-y-1 my-1 pr-1">
                                    {wtTerminals.map(renderTerminal)}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        )}
                      >
                      </CardSection>
                    )}
                    <CardSection
                      id={`${railId}-files-${projIdx}`}
                      name="Files"
                      icon={<FolderTree className="w-3 h-3" aria-hidden="true" />}
                      detail={files.name}
                      detailTitle={files.root}
                      collapsed={!filesOpen[proj.path]}
                      onToggle={(e) => toggleFiles(proj.path, e)}
                      headerAction={
                        filesOpen[proj.path] ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFilesRefreshed((prev) => ({ ...prev, [proj.path]: (prev[proj.path] ?? 0) + 1 }));
                            }}
                            className="p-0.5 text-[#8b949e] hover:text-[#58a6ff] rounded transition-colors"
                            aria-label="Refresh files"
                            title="List the expanded folders again"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                          </button>
                        ) : undefined
                      }
                    >
                      {() => (
                        <FilesTree
                          key={files.key}
                          root={files.root}
                          folderName={files.name}
                          expanded={filesExpanded[files.key] ?? NOTHING_EXPANDED}
                          onExpandedChange={(next) => setFilesExpanded((prev) => ({ ...prev, [files.key]: next }))}
                          refreshToken={filesRefreshed[proj.path] ?? 0}
                        />
                      )}
                    </CardSection>
                    {pipeline && (
                      <PipelineSection
                        projectPath={proj.path}
                        projectName={proj.name}
                        pipeline={pipeline}
                        showPanelGone={gone.show}
                        projectHasActiveTerminal={projectTerminals.some((t) => t.id === activeTerminalId)}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {hidden.length > 0 && (
            <div ref={hiddenSectionRef} data-hidden-projects>
              <button
                ref={hiddenLineRef}
                type="button"
                onClick={() => setHiddenOpen((open) => !open)}
                aria-expanded={hiddenOpen}
                aria-controls={`${railId}-hidden`}
                className="flex items-center gap-1 px-1.5 py-1 rounded text-[11px] text-[#8b949e] hover:text-white hover:bg-[#161b22] transition-colors"
              >
                {hiddenOpen ? (
                  <ChevronDown className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3 h-3" aria-hidden="true" />
                )}
                <span>{hidden.length} hidden</span>
              </button>
              {hiddenOpen && (
                <ul id={`${railId}-hidden`} aria-label="Hidden projects" className="mt-1 space-y-1">
                  {hidden.map((proj) => (
                    <li
                      key={proj.path}
                      data-hidden-project
                      className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-md border border-[#30363d]/40 text-xs text-[#8b949e]"
                    >
                      <span data-hidden-project-name className="truncate" title={proj.path ? `${proj.name}: ${proj.path}` : proj.name}>
                        {proj.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => void setHidden(proj, false)}
                        aria-label={`Show ${proj.name}`}
                        className="shrink-0 px-1.5 py-0.5 rounded text-[#58a6ff] hover:text-white hover:bg-[#21262d] transition-colors"
                      >
                        Show
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Any Terminals without an explicitly matching Project folder */}
          {orphanTerminals.length > 0 && (
            <div className="rounded-md overflow-hidden bg-[#161b22]/30 border border-[#30363d]/40">
              <div className="px-2.5 py-1.5 text-xs text-[#8b949e] font-semibold uppercase tracking-wider">
                Other Terminals
              </div>
              <div className="ml-3 pl-2 border-l border-[#30363d]/60 space-y-1 my-1 pr-1">
                {orphanTerminals.map(renderTerminal)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Status line: spend, the chord hint and the terminal backend */}
      <div className="px-2 py-1.5 border-t border-[#30363d] bg-[#161b22] flex flex-col gap-1">
        <div className="flex items-center justify-between text-[10px] text-[#8b949e] px-1 font-mono">
          {onOpenTokenSpend ? (
            <button
              type="button"
              onClick={onOpenTokenSpend}
              aria-label="Token spend"
              title={`All-time API-equivalent Claude spend · today (UTC) $${(
                claudeStats?.windows?.find((w) => w.key === "today")?.cost_usd ?? 0
              ).toFixed(2)} (${chord("t")})`}
              className="flex items-center gap-1 px-1 -mx-1 rounded hover:bg-[#21262d] hover:text-white transition-colors"
            >
              <Coins className="w-3 h-3 text-[#e3b341]" />
              <span className="text-[#e3b341] font-semibold">
                ${(claudeStats?.total_cost_usd ?? 0).toFixed(2)}
              </span>
            </button>
          ) : (
            <span />
          )}
          <span title={`New terminal: ${chord("n")} · Jump to terminal: ${chord("1..9")}`}>{chordPrefix.short} n · {chordPrefix.short} 1..9</span>
          <span className="flex items-center gap-1" title="Windows ConPTY backend">
            <Activity className="w-3 h-3 text-[#3fb950]" />
            <span>ConPTY</span>
          </span>
        </div>
      </div>
      {reorder.drag && (
        <div
          aria-hidden="true"
          data-project-drag-chip
          className="fixed z-50 flex items-center gap-1.5 max-w-[240px] px-2 py-1 rounded-md border border-[#58a6ff]/50 bg-[#161b22] text-xs text-white shadow-lg pointer-events-none"
          style={{ left: reorder.drag.x + 12, top: reorder.drag.y + 12 }}
        >
          <FolderGit2 className="w-3.5 h-3.5 text-[#58a6ff] shrink-0" />
          <span className="truncate">{reorder.drag.name}</span>
        </div>
      )}
      <div role="status" className="sr-only">
        {reorder.announcement}
      </div>
      {renderRowMenu()}
    </div>
  );
};

/**
 * The lane under a terminal row, when the terminal holds a ticket, with its Review changes card,
 * or that card's Review ready chip on the lane when it does not start open, or the Undo of the
 * card dismissed under it. `showPanelGone` shows the card's gone line once the lane is gone too.
 */
const LaneFor = ({
  terminal,
  isActive,
  onSelect,
  pipeline,
  showPanelGone,
}: {
  terminal: TerminalInfo;
  isActive: boolean;
  onSelect: () => void;
  pipeline: ProjectsPipeline;
  showPanelGone: (text: string) => void;
}) => {
  const lane = pipeline.laneOf(terminal);
  const drawn = laneCardOf(terminal, pipeline);
  const dismissal = useRowDismissal(pipeline);
  const opening = useCardOpening(drawn?.card, dismissal.lastDismissed?.key);
  return lane ? (
    <>
      <LaneView
        terminal={terminal}
        lane={lane}
        isActive={isActive}
        onSelect={onSelect}
        pipeline={pipeline}
        cardChip={drawn && !opening.open ? <CardChip card={drawn.card} ports={drawn.ports} onOpen={opening.openChip} /> : undefined}
      />
      <LaneCard drawn={drawn} opening={opening} dismissal={dismissal} showPanelGone={showPanelGone} />
    </>
  ) : null;
};
