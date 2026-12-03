import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  TerminalInfo,
  TerminalStatusPayload,
  TerminalExitedPayload,
  SpawnTerminalRequest,
  StageLayout,
  PermissionMode,
  showsWorkingOnDelivery,
  notificationBlocks,
} from "../terminal/types";
import { Envelope, isSubagentTurn } from "../bridge/useBridgeEvents";
import { Project, ProjectRefusal } from "./types";
import { SwarmPreset } from "../orchestrator/swarmTypes";
import { GitWorktree } from "../git/types";
import { playTurnCompletedChime, playAttentionChime } from "../metrics/audioChime";
import { ClaudeTokenStats } from "../sessions/types";
import { isSamePath, isSubpathOf, resolveRootRepo } from "../../utils/paths";
import { getGlobalTerminalDimensions, getTerminalDimensions } from "../terminal/useTerminal";
import { reportTerminalRelaunched } from "../terminal/terminalRelaunched";
import { focusTerminal } from "../terminal/terminalRequests";
import { removeWorktreeSafely, WorktreeRemovalResult } from "./worktreeRemoval";
import { stopRoomsIn } from "../group-chat/groupChatApi";
import { projectFolders, removeProjectSafely } from "./projectRemoval";
import { isUsable, launchProject } from "./projectFolder";
import { createCtrlBKeyHandler, type CtrlBActions } from "./ctrlBPrefix";
import { useCtrlBPrefix } from "./useCtrlBPrefix";
import { messageTitle, promptTitle } from "./taskTitle";
import { opensCommandPalette, opensSettingsDialog } from "./paletteKey";
import { chooseGridSlots } from "./gridSlots";
import { areWorktreesEqual, findProjectsNeedingWorktreeRefresh } from "./worktreeSync";
import {
  ProjectView,
  StoredProjectView,
  dropMissingTerminals,
  findStoredView,
  restoreProjectView,
  showTerminal,
  switchLayout,
  toStoredView,
} from "./viewState";

export type { Project, ProjectRefusal };

/** How long a project's view must sit still before it is written to disk. */
const VIEW_SAVE_DEBOUNCE_MS = 500;

/** The chords whose targets the app owns: the swarm builder tab, the Agents panel and the companion. */
export type AgentOpeners = Pick<CtrlBActions, "openSwarmBuilder" | "openSessionHistory" | "selectNextWaiting" | "openActivity">;
/** What chords `r` and `f` open, owned by the app. */
export type WorkflowOpeners = Pick<CtrlBActions, "openWorkflows" | "openEngineStrip">;
/** What chords `t`, `$` (Project panel) and `u` (Settings dialog) open, owned by the app. */
export type ProjectOpeners = Pick<CtrlBActions, "openThisProject" | "openCheckForUpdates">;

/** The refusal of the project at `path`, worded by the backend's `err`; `name` defaults to the folder's own name. */
function refusalOf(path: string, err: unknown, name?: string): ProjectRefusal {
  const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  return { path, name: name ?? path.split(/[/\\]/).filter(Boolean).pop() ?? path, message };
}

export function useWorkspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  // Empty until the backend reports the persisted active project
  const [activeProject, setActiveProject] = useState<string>("");
  /** The last project the stage would not open, until the operator dismisses it or opens a project. */
  const [projectRefusal, setProjectRefusal] = useState<ProjectRefusal | null>(null);
  /** Why the stage is empty at launch when no project's folder can be used, or null. */
  const [noProjectReason, setNoProjectReason] = useState<string | null>(null);
  /** Bumped on each switch of project, so the check of an earlier selection can't open its project over a later one. */
  const switchRequestRef = useRef(0);
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  /** The terminals as last rendered, for a switch that resumes after its folder check. */
  const terminalsRef = useRef<TerminalInfo[]>([]);
  terminalsRef.current = terminals;
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null);
  const [bridgePort, setBridgePort] = useState<number>(0);
  const [isNewTerminalOpen, setIsNewTerminalOpen] = useState(false);
  const [isActionLogOpen, setIsActionLogOpen] = useState(false);
  const [isAddProjectOpen, setIsAddProjectOpen] = useState(false);
  const [isWorkspaceSettingsOpen, setIsWorkspaceSettingsOpen] = useState(false);
  const [workspaceSettingsTarget, setWorkspaceSettingsTarget] = useState<Project | null>(null);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isDiffInspectorOpen, setIsDiffInspectorOpen] = useState(false);
  const [projectWorktrees, setProjectWorktrees] = useState<Record<string, GitWorktree[]>>({});
  const [isNewWorktreeOpen, setIsNewWorktreeOpen] = useState(false);
  const [worktreeModalTarget, setWorktreeModalTarget] = useState<{
    repoPath: string;
    projectName: string;
    suggestedIssueNumber?: number;
  } | null>(null);
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);
  const [isTokenSpendOpen, setIsTokenSpendOpen] = useState(false);
  const [isArchonGraphOpen, setIsArchonGraphOpen] = useState(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [claudeStats, setClaudeStats] = useState<ClaudeTokenStats | null>(null);

  // Multi-terminal layout and split pane state
  const [layout, setLayout] = useState<StageLayout>("single");
  const [primaryTerminalId, setPrimaryTerminalId] = useState<string | null>(null);
  const [secondaryTerminalId, setSecondaryTerminalId] = useState<string | null>(null);
  const [gridTerminalIds, setGridTerminalIds] = useState<[string | null, string | null, string | null, string | null]>([
    null,
    null,
    null,
    null,
  ]);
  const [focusedPane, setFocusedPane] = useState<
    "primary" | "secondary" | "grid-0" | "grid-1" | "grid-2" | "grid-3"
  >("primary");
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [zoomedFromLayout, setZoomedFromLayout] = useState<StageLayout | null>(null);

  // Per-project view state, saved to workspaces.json. The stage shows the view of
  // viewOwnerRef's project; until the first restore it is null and nothing is saved.
  const storedViewsRef = useRef<Record<string, StoredProjectView>>({});
  const [storedViewsLoaded, setStoredViewsLoaded] = useState(false);
  const [terminalsLoaded, setTerminalsLoaded] = useState(false);
  const viewOwnerRef = useRef<string | null>(null);
  const pendingViewSavesRef = useRef<Map<string, StoredProjectView>>(new Map());
  const viewSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    invoke<number>("get_bridge_port")
      .then((port) => {
        if (port) setBridgePort(port);
      })
      .catch(console.error);
  }, []);

  // Load projects and active terminals
  const refreshProjects = useCallback(async () => {
    try {
      const projs = await invoke<Project[]>("list_projects");
      setProjects(projs);
      const active = await invoke<string | null>("get_active_project");
      // Once a project's view is showing, switching goes through enterProject. At launch the stage
      // opens the saved project only when its folder can be used, and no project is dropped.
      if (viewOwnerRef.current === null) {
        const launch = launchProject(projs, active);
        if (launch.path) setActiveProject(launch.path);
        setNoProjectReason(launch.reason);
      }
    } catch (err) {
      console.error("Failed to load projects:", err);
    }
  }, []);

  // The selected terminal comes from the restored project view, not from this list
  const refreshTerminals = useCallback(async () => {
    try {
      const terms = await invoke<TerminalInfo[]>("list_terminals");
      setTerminals(terms);
      setTerminalsLoaded(true);
    } catch (err) {
      console.error("Failed to load terminals:", err);
    }
  }, []);

  useEffect(() => {
    invoke<Record<string, StoredProjectView>>("get_project_views")
      .then((views) => {
        storedViewsRef.current = views ?? {};
      })
      .catch((err) => console.error("Failed to load project views:", err))
      .finally(() => setStoredViewsLoaded(true));
  }, []);

  // Write every view changed since the last flush
  const flushViewSaves = useCallback(() => {
    if (viewSaveTimerRef.current) {
      clearTimeout(viewSaveTimerRef.current);
      viewSaveTimerRef.current = null;
    }
    for (const [path, view] of pendingViewSavesRef.current) {
      invoke("save_project_view", { path, view }).catch((err) =>
        console.error("Failed to save project view:", err)
      );
    }
    pendingViewSavesRef.current.clear();
  }, []);

  // Record a project's view now and write it once it stops changing (a split drag fires per mousemove)
  const rememberView = useCallback(
    (path: string, view: ProjectView) => {
      const stored = toStoredView(view);
      if (JSON.stringify(storedViewsRef.current[path]) === JSON.stringify(stored)) return;
      storedViewsRef.current = { ...storedViewsRef.current, [path]: stored };
      pendingViewSavesRef.current.set(path, stored);
      if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
      viewSaveTimerRef.current = setTimeout(flushViewSaves, VIEW_SAVE_DEBOUNCE_MS);
    },
    [flushViewSaves]
  );

  useEffect(() => {
    window.addEventListener("beforeunload", flushViewSaves);
    return () => {
      window.removeEventListener("beforeunload", flushViewSaves);
      flushViewSaves();
    };
  }, [flushViewSaves]);

  // Make `path` the active project and show its saved view. `terminalList` must include any
  // terminal just spawned for it; `targetTerminalId` is selected on top of the restored view.
  // `saved` is true when `set_active_project` has already accepted `path`.
  const enterProject = useCallback(
    (path: string, terminalList: TerminalInfo[], targetTerminalId?: string, saved = false) => {
      const ids = terminalList.filter((t) => isSamePath(t.project_path, path)).map((t) => t.id);
      let view = restoreProjectView(findStoredView(storedViewsRef.current, path), ids);
      if (targetTerminalId && ids.includes(targetTerminalId)) {
        view = showTerminal(view, targetTerminalId);
      }
      viewOwnerRef.current = path;
      const request = (switchRequestRef.current += 1);
      setActiveProject(path);
      if (path) setNoProjectReason(null);
      if (path && !saved) {
        // A path the list doesn't hold, such as a worktree, is saved after the switch: a refusal
        // tells the operator, unless they have switched again since, and the list is read again
        invoke("set_active_project", { path }).catch((err) => {
          console.error("Failed to save active project:", err);
          if (request === switchRequestRef.current) setProjectRefusal(refusalOf(path, err));
          void refreshProjects();
        });
      }
      setLayout(view.layout);
      setPrimaryTerminalId(view.primaryTerminalId);
      setSecondaryTerminalId(view.secondaryTerminalId);
      setGridTerminalIds(view.gridTerminalIds);
      setFocusedPane(view.focusedPane);
      setSplitRatio(view.splitRatio);
      setZoomedFromLayout(view.zoomedFromLayout);
      setActiveTerminalId(view.activeTerminalId);
    },
    [refreshProjects]
  );

  const refreshClaudeStats = useCallback(async () => {
    try {
      const res = await invoke<ClaudeTokenStats>("get_claude_stats");
      setClaudeStats(res);
      return res;
    } catch (err) {
      console.error("Failed to load Claude token stats:", err);
      return null;
    }
  }, []);

  useEffect(() => {
    refreshProjects();
    refreshTerminals();
    refreshClaudeStats();
  }, [refreshProjects, refreshTerminals, refreshClaudeStats]);

  // Keep the spend figure current; rescans only re-read transcripts that changed
  useEffect(() => {
    const timer = setInterval(refreshClaudeStats, 120_000);
    return () => clearInterval(timer);
  }, [refreshClaudeStats]);

  // Listen for terminal process exits
  useEffect(() => {
    const unlistenPromise = listen<TerminalExitedPayload>("terminal-exited", (event) => {
      const { terminal_id, exit_code } = event.payload;
      setTerminals((prev) =>
        prev.map((t) =>
          t.id === terminal_id
            ? { ...t, claude_status: "exited", exit_code }
            : t
        )
      );
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Listen for claude-mod-events bridge telemetry for live status, tool badges, and auto-naming
  useEffect(() => {
    const unlistenPromise = listen<Envelope>("bridge-event", (event) => {
      const envelope = event.payload;
      const tag = envelope.tag;
      if (!tag) return;
      if (isSubagentTurn(envelope)) return;

      setTerminals((prev) =>
        prev.map((t) => {
          if (t.id !== tag) return t;

          const updated = { ...t };
          switch (envelope.type) {
            case "turn.started": {
              updated.claude_status = "working";
              const rawPrompt =
                envelope.data?.prompt ||
                envelope.data?.text ||
                envelope.data?.query ||
                envelope.data?.user_input;
              if (rawPrompt && typeof rawPrompt === "string") {
                const clean = promptTitle(rawPrompt);
                if (clean) {
                  updated.task_title = clean;
                  // Auto-update session display name if it hasn't been custom-named
                  if (
                    !t.custom_name &&
                    (t.name === "claude" ||
                      t.name === "claude.cmd" ||
                      t.name.startsWith("term-") ||
                      t.name.startsWith("claude-"))
                  ) {
                    updated.name = clean;
                  }
                }
              }
              break;
            }
            case "turn.completed": {
              // Its status comes in the `terminal-status` that the backend sends. A Codex turn can
              // be reported while its terminal is still Working, or is already again
              playTurnCompletedChime();
              updated.current_tool = null;
              updated.tool_detail = null;
              break;
            }
            case "tool.started": {
              updated.claude_status = "working";
              const tool = envelope.data?.tool || "Tool";
              let detail = "";
              if (envelope.data?.input) {
                const inp = envelope.data.input;
                if (typeof inp === "object") {
                  detail =
                    inp.command ||
                    inp.file_path ||
                    inp.path ||
                    inp.pattern ||
                    inp.query ||
                    inp.prompt ||
                    "";
                } else if (typeof inp === "string") {
                  detail = inp;
                }
              }
              if (detail) {
                detail = detail.trim().split("\n")[0].trim().slice(0, 32);
              }
              updated.current_tool = tool;
              updated.tool_detail = detail || null;
              break;
            }
            case "tool.finished": {
              updated.current_tool = null;
              updated.tool_detail = null;
              updated.auto_approved_count = (updated.auto_approved_count || 0) + 1;
              break;
            }
            case "attention.notification": {
              if (notificationBlocks(envelope.data?.notificationType)) {
                playAttentionChime();
                updated.claude_status = "waiting";
              }
              break;
            }
            case "session.started": {
              updated.claude_status = "idle";
              break;
            }
            case "session.ended": {
              updated.claude_status = "exited";
              updated.current_tool = null;
              updated.tool_detail = null;
              break;
            }
          }
          return updated;
        })
      );
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // The backend's plugin rules: a Claude terminal leaves Starting on its first plugin event,
  // goes Unknown with the plugin hint after 30 silent seconds, and drops the hint when dismissed
  useEffect(() => {
    const unlistenPromise = listen<TerminalStatusPayload>("terminal-status", (event) => {
      const { terminal_id, claude_status, status_since, plugin_hint } = event.payload;
      setTerminals((prev) =>
        prev.map((t) => (t.id === terminal_id ? { ...t, claude_status, status_since, plugin_hint } : t))
      );
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // A `terminal-status` the backend sent before a new or relaunched terminal reached this
  // list is lost, so a terminal still Starting here takes the backend's status once listed.
  // Only a terminal's latest sync applies, so a slow answer can't overwrite a newer launch.
  const statusSyncSeq = useRef(0);
  const latestStatusSync = useRef(new Map<string, number>());
  const syncStartingStatus = useCallback(async (terminalIds: string[]) => {
    const seq = ++statusSyncSeq.current;
    terminalIds.forEach((id) => latestStatusSync.current.set(id, seq));
    try {
      const terms = await invoke<TerminalInfo[]>("list_terminals");
      const owned = new Set(terminalIds.filter((id) => latestStatusSync.current.get(id) === seq));
      owned.forEach((id) => latestStatusSync.current.delete(id));
      const listed = new Map(terms.filter((t) => owned.has(t.id)).map((t) => [t.id, t]));
      if (listed.size === 0) return;
      setTerminals((prev) =>
        prev.map((t) => {
          const backend = listed.get(t.id);
          return backend && t.claude_status === "starting"
            ? { ...t, claude_status: backend.claude_status, status_since: backend.status_since, plugin_hint: backend.plugin_hint }
            : t;
        })
      );
    } catch (err) {
      console.error("Failed to sync terminal status:", err);
    }
  }, []);

  // Listen for A2A message dispatches to immediately update receiver's status and task title.
  // The receiver shows Working only when Quay will also see that turn end.
  useEffect(() => {
    const unlistenPromise = listen<{
      id: string;
      from_terminal: string;
      to_terminal: string;
      content: string;
    }>("a2a-message-dispatched", (event) => {
      const { to_terminal, content } = event.payload;
      const cleanTitle = messageTitle(content);

      setTerminals((prev) =>
        prev.map((t) => {
          if (t.id === to_terminal) {
            return {
              ...t,
              claude_status: showsWorkingOnDelivery(t) ? "working" : t.claude_status,
              task_title: cleanTitle || t.task_title,
            };
          }
          return t;
        })
      );
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Add a new project workspace
  const addProject = async (path: string) => {
    try {
      const proj = await invoke<Project>("add_project", { path });
      await refreshProjects();
      await selectProject(proj.path);
    } catch (err) {
      console.error("Failed to add project:", err);
      throw err;
    }
  };

  /**
   * Removes a project, stopping the live Group chats of it and its worktrees first, and closes its
   * terminals. Resolves to whether the project was removed. When the rooms can't be stopped the
   * removal is not saved, and the terminals close only once the removal is saved, so a removal
   * that fails leaves the project and its terminals as they were (#854).
   */
  const removeProject = async (path: string): Promise<boolean> => {
    let updated: Project[];
    try {
      updated = await removeProjectSafely({
        stopRooms: () => stopRoomsIn(projectFolders(path, projectWorktrees[path] ?? [])),
        save: () => invoke<Project[]>("remove_project", { path }),
      });
    } catch (err) {
      console.error("Failed to remove project:", err);
      return false;
    }

    const projectTerms = terminals.filter((t) => isSamePath(t.project_path, path) || isSubpathOf(t.project_path, path));
    for (const term of projectTerms) {
      try {
        await invoke("kill_terminal", { terminalId: term.id });
      } catch (e) {
        console.error("Failed to kill terminal during project removal:", e);
      }
    }
    setTerminals((prev) => prev.filter((t) => !isSamePath(t.project_path, path) && !isSubpathOf(t.project_path, path)));
    setProjects(updated);

    if (projectRefusal && isSamePath(projectRefusal.path, path)) setProjectRefusal(null);
    if (isSamePath(activeProject, path)) {
      const next = launchProject(updated, null);
      enterProject(next.path, terminals.filter((t) => !projectTerms.includes(t)));
      setNoProjectReason(next.reason);
    }
    return true;
  };

  /**
   * Puts the projects in `order`, every project's path once. The new project order shows at
   * once; when it cannot be saved, the list is read again and the promise rejects.
   */
  const reorderProjects = useCallback(
    async (order: string[]) => {
      setProjects((prev) => {
        const byPath = new Map(prev.map((p) => [p.path, p]));
        const next = order.flatMap((path) => byPath.get(path) ?? []);
        return next.length === prev.length ? next : prev;
      });
      try {
        setProjects(await invoke<Project[]>("reorder_projects", { order }));
      } catch (err) {
        console.error("Failed to reorder projects:", err);
        await refreshProjects();
        throw err;
      }
    },
    [refreshProjects]
  );

  // Open workspace settings modal
  const openWorkspaceSettings = (target?: Project | string) => {
    let proj: Project | undefined;
    if (typeof target === "string") {
      proj = projects.find((p) => isSamePath(p.path, target));
    } else if (target) {
      proj = target;
    } else {
      proj = projects.find((p) => isSamePath(p.path, activeProject));
    }
    if (proj) {
      setWorkspaceSettingsTarget(proj);
      setIsWorkspaceSettingsOpen(true);
    }
  };

  const closeWorkspaceSettings = () => {
    setIsWorkspaceSettingsOpen(false);
    setWorkspaceSettingsTarget(null);
  };

  // Update project settings (env vars and default flags)
  const updateProjectSettings = async (
    path: string,
    envVars: Record<string, string>,
    defaultFlags?: string | null
  ) => {
    try {
      const updated = await invoke<Project>("update_project_settings", {
        path,
        envVars,
        defaultFlags: defaultFlags || null,
      });
      setProjects((prev) => prev.map((p) => (isSamePath(p.path, path) ? updated : p)));
      return updated;
    } catch (err) {
      console.error("Failed to update project settings:", err);
      throw err;
    }
  };

  // Launch a multi-agent swarm preset in active project
  const launchSwarm = async (preset: SwarmPreset) => {
    try {
      const dims = getGlobalTerminalDimensions();
      // One launch prompt per agent, null where the CLI takes none
      const launchPrompts = await invoke<(string | null)[]>("swarm_launch_prompts", {
        members: preset.agents.map((agent) => ({
          name: agent.name,
          role: agent.role,
          run_kind: agent.run_kind,
          role_prompt: agent.role_prompt || null,
        })),
      });
      const spawnedTerms: TerminalInfo[] = [];
      for (const [index, agent] of preset.agents.entries()) {
        const term = await invoke<TerminalInfo>("spawn_terminal", {
          request: {
            project_path: activeProject,
            run_kind: agent.run_kind,
            name: agent.name,
            custom_flags: agent.custom_flags || null,
            initial_prompt: launchPrompts[index] ?? null,
            cols: dims.cols,
            rows: dims.rows,
          },
        });
        spawnedTerms.push(term);
      }

      setTerminals((prev) => [...prev, ...spawnedTerms]);
      void syncStartingStatus(spawnedTerms.map((t) => t.id));

      if (preset.layout === "single") {
        setLayout("single");
        setPrimaryTerminalId(spawnedTerms[0]?.id || null);
        setActiveTerminalId(spawnedTerms[0]?.id || null);
      } else if (preset.layout === "split-horizontal" || preset.layout === "split-vertical") {
        setLayout(preset.layout);
        setPrimaryTerminalId(spawnedTerms[0]?.id || null);
        setSecondaryTerminalId(spawnedTerms[1]?.id || spawnedTerms[0]?.id || null);
        setActiveTerminalId(spawnedTerms[0]?.id || null);
      } else if (preset.layout === "grid") {
        setLayout("grid");
        setGridTerminalIds([
          spawnedTerms[0]?.id || null,
          spawnedTerms[1]?.id || null,
          spawnedTerms[2]?.id || null,
          spawnedTerms[3]?.id || null,
        ]);
        setActiveTerminalId(spawnedTerms[0]?.id || null);
      }
    } catch (err) {
      console.error("Failed to launch swarm:", err);
      throw err;
    }
  };

  // In-flight refresh promises to prevent parallel duplicate spawns
  const inFlightWorktreeRefreshes = useRef<Map<string, Promise<GitWorktree[]>>>(new Map());
  const checkedTerminalPathsRef = useRef<Set<string>>(new Set());

  // Refresh git worktrees for a repo
  const refreshWorktrees = useCallback(async (repoPath: string) => {
    const existing = inFlightWorktreeRefreshes.current.get(repoPath);
    if (existing) {
      return existing;
    }
    const promise = (async () => {
      try {
        const list = await invoke<GitWorktree[]>("list_git_worktrees", { projectPath: repoPath });
        setProjectWorktrees((prev) => {
          const current = prev[repoPath];
          if (areWorktreesEqual(current, list)) {
            return prev;
          }
          return { ...prev, [repoPath]: list };
        });
        return list;
      } catch (err) {
        console.error("Failed to list worktrees:", err);
        return [];
      } finally {
        inFlightWorktreeRefreshes.current.delete(repoPath);
      }
    })();
    inFlightWorktreeRefreshes.current.set(repoPath, promise);
    return promise;
  }, []);

  // Auto-refresh worktrees when projects update
  useEffect(() => {
    projects.forEach((p) => {
      refreshWorktrees(p.path);
    });
  }, [projects, refreshWorktrees]);

  // Auto-refresh worktrees if any terminal belongs to a worktree subpath not yet cached
  useEffect(() => {
    const needingRefresh = findProjectsNeedingWorktreeRefresh(
      projects,
      terminals,
      projectWorktrees,
      checkedTerminalPathsRef.current
    );
    needingRefresh.forEach((path) => {
      refreshWorktrees(path);
    });
  }, [projects, terminals, projectWorktrees, refreshWorktrees]);

  // Open New Worktree modal. Without a repoPath it targets the active project's root,
  // so a worktree is never nested inside the selected worktree.
  const openNewWorktreeModal = useCallback(
    (repoPath?: string, suggestedIssueNumber?: number) => {
      const targetPath = repoPath || resolveRootRepo(activeProject, projects, projectWorktrees);
      const proj = projects.find((p) => isSamePath(p.path, targetPath)) || {
        name: targetPath.split(/[/\\]/).filter(Boolean).pop() || "Repo",
      };
      setWorktreeModalTarget({
        repoPath: targetPath,
        projectName: proj.name,
        suggestedIssueNumber,
      });
      setIsNewWorktreeOpen(true);
    },
    [activeProject, projects, projectWorktrees]
  );

  // Create a worktree and optionally launch Claude Code
  const createWorktree = async (
    repoPath: string,
    branch: string,
    newBranch: boolean,
    baseBranch?: string,
    launchClaude: boolean = true
  ) => {
    try {
      const created = await invoke<GitWorktree>("create_git_worktree", {
        request: {
          repo_path: repoPath,
          branch,
          new_branch: newBranch,
          base_branch: baseBranch || null,
          custom_path: null,
        },
      });

      await refreshWorktrees(repoPath);

      let term: TerminalInfo | null = null;
      if (launchClaude) {
        const dims = getGlobalTerminalDimensions();
        const branchClean = branch.replace(/^feat\//, "").replace(/^fix\//, "").replace(/^wayfinder\//, "");
        term = await invoke<TerminalInfo>("spawn_terminal", {
          request: {
            project_path: created.path,
            run_kind: "claude",
            name: `wt-${branchClean}`,
            cols: dims.cols,
            rows: dims.rows,
          },
        });
        setTerminals((prev) => [...prev, term!]);
        void syncStartingStatus([term!.id]);
        enterProject(created.path, [...terminals, term], term.id);
      }

      return { worktree: created, terminal: term };
    } catch (err) {
      console.error("Failed to create worktree:", err);
      throw err;
    }
  };

  // Remove a worktree. Unless forced, a worktree with uncommitted changes comes back
  // "blocked" with git's refusal, and none of its terminals are closed.
  const removeWorktree = async (
    repoPath: string,
    worktreePath: string,
    force: boolean = false
  ): Promise<WorktreeRemovalResult> => {
    try {
      const result = await removeWorktreeSafely(
        {
          checkClean: () => invoke<string | null>("check_git_worktree_clean", { worktreePath }),
          stopRooms: () => stopRoomsIn([worktreePath]),
          closeTerminals: async () => {
            const matchingTerms = terminals.filter((t) => isSamePath(t.project_path, worktreePath));
            for (const term of matchingTerms) {
              try {
                await invoke("kill_terminal", { terminalId: term.id });
              } catch (e) {
                console.error(e);
              }
            }
            setTerminals((prev) => prev.filter((t) => !isSamePath(t.project_path, worktreePath)));
          },
          remove: (forceRemove) =>
            invoke<void>("remove_git_worktree", {
              repoPath,
              worktreePath,
              force: forceRemove,
            }),
        },
        force
      );
      if (result.status === "blocked") return result;

      await refreshWorktrees(repoPath);

      if (isSamePath(activeProject, worktreePath)) {
        enterProject(
          repoPath,
          terminals.filter((t) => !isSamePath(t.project_path, worktreePath))
        );
      }
      return result;
    } catch (err) {
      console.error("Failed to remove worktree:", err);
      // A failed removal can still have closed terminals or unregistered the worktree
      const remaining = await refreshWorktrees(repoPath);
      const stillListed = remaining.some((w) => isSamePath(w.path, worktreePath));
      if (!stillListed && isSamePath(activeProject, worktreePath)) {
        enterProject(
          repoPath,
          terminals.filter((t) => !isSamePath(t.project_path, worktreePath))
        );
      }
      throw err;
    }
  };

  // Resume an existing Claude session
  const resumeSession = async (sessionId: string, projectPath?: string) => {
    const targetPath = projectPath || activeProject;
    try {
      const shortId = sessionId.slice(0, 8);
      const dims = getGlobalTerminalDimensions();
      const term = await invoke<TerminalInfo>("spawn_terminal", {
        request: {
          project_path: targetPath,
          run_kind: "claude",
          name: `res-${shortId}`,
          custom_flags: `--resume ${sessionId}`,
          cols: dims.cols,
          rows: dims.rows,
        },
      });
      setTerminals((prev) => [...prev, term]);
      void syncStartingStatus([term.id]);
      enterProject(targetPath, [...terminals, term], term.id);
      return term;
    } catch (err) {
      console.error("Failed to resume session:", err);
      throw err;
    }
  };

  // Takes in a terminal the backend opened for another feature, such as a Group chat handoff, and
  // shows it on the stage for its folder, as a resumed session is shown
  const adoptTerminal = (term: TerminalInfo) => {
    setTerminals((prev) => (prev.some((t) => t.id === term.id) ? prev : [...prev, term]));
    void syncStartingStatus([term.id]);
    enterProject(term.project_path, [...terminals, term], term.id);
  };

  // Visible terminals for active project
  const visibleTerminals = useMemo(
    () => terminals.filter((t) => isSamePath(t.project_path, activeProject)),
    [terminals, activeProject]
  );

  // Keep the panes and the selection on terminals that exist in the active project. A pane
  // whose terminal is gone is left empty rather than given another terminal.
  useEffect(() => {
    const current: ProjectView = {
      layout,
      primaryTerminalId,
      secondaryTerminalId,
      gridTerminalIds,
      focusedPane,
      splitRatio,
      zoomedFromLayout,
      activeTerminalId,
    };
    const next = dropMissingTerminals(current, visibleTerminals.map((t) => t.id));
    if (next === current) return;
    setPrimaryTerminalId(next.primaryTerminalId);
    setSecondaryTerminalId(next.secondaryTerminalId);
    setGridTerminalIds(next.gridTerminalIds);
    setActiveTerminalId(next.activeTerminalId);
  }, [
    visibleTerminals,
    activeTerminalId,
    primaryTerminalId,
    secondaryTerminalId,
    gridTerminalIds,
    layout,
    focusedPane,
    splitRatio,
    zoomedFromLayout,
  ]);

  // On startup, once the active project, its saved view and the terminals are known, show that view
  useEffect(() => {
    if (viewOwnerRef.current !== null || !activeProject || !storedViewsLoaded || !terminalsLoaded) return;
    enterProject(activeProject, terminals);
  }, [activeProject, storedViewsLoaded, terminalsLoaded, terminals, enterProject]);

  // Save the active project's view whenever it changes
  useEffect(() => {
    const owner = viewOwnerRef.current;
    if (!activeProject || owner === null || !isSamePath(owner, activeProject)) return;
    rememberView(activeProject, {
      layout,
      primaryTerminalId,
      secondaryTerminalId,
      gridTerminalIds,
      focusedPane,
      splitRatio,
      zoomedFromLayout,
      activeTerminalId,
    });
  }, [
    activeProject,
    layout,
    primaryTerminalId,
    secondaryTerminalId,
    gridTerminalIds,
    focusedPane,
    splitRatio,
    zoomedFromLayout,
    activeTerminalId,
    rememberView,
  ]);

  // Switch active project, restoring the layout it was left in. A listed project's folder is
  // checked first, however it was last listed, and the stage switches to it only when it can be
  // used. A path the list doesn't hold, such as a worktree, switches at once. Resolves to whether
  // the stage switched to `path`: false when the folder is refused or a later switch came first.
  const selectProject = useCallback(
    async (path: string, targetTerminalId?: string): Promise<boolean> => {
      const target = projects.find((p) => isSamePath(p.path, path));
      if (!target) {
        enterProject(path, terminals, targetTerminalId);
        return true;
      }
      const request = (switchRequestRef.current += 1);
      try {
        await invoke("set_active_project", { path });
      } catch (err) {
        if (request === switchRequestRef.current) setProjectRefusal(refusalOf(path, err, target.name));
        // The list is read again so it marks the folder
        void refreshProjects();
        return false;
      }
      // A project marked unusable that opens loses its mark
      if (!isUsable(target)) void refreshProjects();
      if (request !== switchRequestRef.current) return false;
      setProjectRefusal(null);
      enterProject(path, terminalsRef.current, targetTerminalId, true);
      return true;
    },
    [projects, terminals, enterProject, refreshProjects]
  );

  // Runs `open` for the project at `path`: at once when `ready`, otherwise once the project is
  // selected. Selecting refuses a project whose folder can't be used with the select path's
  // notice, and then `open` never runs.
  const openOnceSelected = useCallback(
    (path: string, ready: boolean, open: () => void) => {
      if (ready) {
        open();
        return;
      }
      void selectProject(path).then((opened) => {
        if (opened) open();
      });
    },
    [selectProject]
  );

  // Opens the New terminal dialog on `projectPath`'s project, or on the stage's without one. The
  // dialog opens on a project only once the stage is on it and its folder can be used: any other
  // project is selected first. With no project on the stage nothing opens, as the stage already
  // says why.
  const openNewTerminal = useCallback(
    (projectPath?: string) => {
      const stageIsEmpty = !activeProject.trim();
      if (projectPath === undefined && stageIsEmpty) return;
      const path = projectPath ?? activeProject;
      const hasPath = path.trim() !== "";
      const listed = projects.find((p) => isSamePath(p.path, path));
      // An empty path is only ever a listed project, which selecting refuses
      if (!hasPath && !listed) return;
      const onStageAndUsable =
        hasPath && isSamePath(path, activeProject) && (!listed || isUsable(listed));
      openOnceSelected(path, onStageAndUsable, () => setIsNewTerminalOpen(true));
    },
    [activeProject, projects, openOnceSelected]
  );

  // Opens the New worktree dialog for the project at `repoPath`. A project listed as unusable is
  // selected first, which checks its folder again: refused, it shows the notice selecting it shows
  // and no dialog opens; back, the stage switches to it and the dialog opens.
  const openNewWorktree = useCallback(
    (repoPath: string) => {
      const listed = projects.find((p) => isSamePath(p.path, repoPath));
      openOnceSelected(repoPath, !listed || isUsable(listed), () => openNewWorktreeModal(repoPath));
    },
    [projects, openOnceSelected, openNewWorktreeModal]
  );

  // Select / activate a terminal (e.g. from the Projects panel or shortcut)
  const selectTerminal = useCallback(
    (id: string) => {
      const targetTerm = terminals.find((t) => t.id === id);
      if (targetTerm && targetTerm.project_path && !isSamePath(targetTerm.project_path, activeProject)) {
        selectProject(targetTerm.project_path, id);
        return;
      }

      setActiveTerminalId(id);
      if (layout === "single") {
        setPrimaryTerminalId(id);
        setFocusedPane("primary");
      } else if (layout === "split-horizontal" || layout === "split-vertical") {
        if (id === primaryTerminalId) {
          setFocusedPane("primary");
        } else if (id === secondaryTerminalId) {
          setFocusedPane("secondary");
        } else {
          // Replace terminal in currently focused pane
          if (focusedPane === "secondary") {
            setSecondaryTerminalId(id);
          } else {
            setPrimaryTerminalId(id);
          }
        }
      } else if (layout === "grid") {
        const idx = gridTerminalIds.indexOf(id);
        if (idx !== -1) {
          setFocusedPane(`grid-${idx}` as any);
        } else {
          const curIdx = parseInt(focusedPane.replace("grid-", ""), 10) || 0;
          setGridTerminalIds((prev) => {
            const next = [...prev] as [string | null, string | null, string | null, string | null];
            next[curIdx] = id;
            return next;
          });
        }
      }

      // Lock focus on the newly selected terminal
      setTimeout(() => {
        focusTerminal(id);
      }, 20);
      setTimeout(() => {
        focusTerminal(id);
      }, 100);
    },
    [terminals, activeProject, selectProject, layout, primaryTerminalId, secondaryTerminalId, focusedPane, gridTerminalIds]
  );

  // Focus a specific pane
  const focusPane = useCallback(
    (pane: "primary" | "secondary" | number) => {
      if (pane === "primary") {
        setFocusedPane("primary");
        if (primaryTerminalId) setActiveTerminalId(primaryTerminalId);
      } else if (pane === "secondary") {
        setFocusedPane("secondary");
        if (secondaryTerminalId) setActiveTerminalId(secondaryTerminalId);
      } else if (typeof pane === "number") {
        setFocusedPane(`grid-${pane}` as any);
        const target = gridTerminalIds[pane];
        if (target) setActiveTerminalId(target);
      }
    },
    [primaryTerminalId, secondaryTerminalId, gridTerminalIds]
  );

  // Switch which terminal is shown in a pane
  const switchPaneTerminal = useCallback(
    (pane: "primary" | "secondary" | number, terminalId: string) => {
      if (pane === "primary") {
        setPrimaryTerminalId(terminalId);
        setActiveTerminalId(terminalId);
        setFocusedPane("primary");
      } else if (pane === "secondary") {
        setSecondaryTerminalId(terminalId);
        setActiveTerminalId(terminalId);
        setFocusedPane("secondary");
      } else if (typeof pane === "number") {
        setGridTerminalIds((prev) => {
          const next = [...prev] as [string | null, string | null, string | null, string | null];
          next[pane] = terminalId;
          return next;
        });
        setActiveTerminalId(terminalId);
        setFocusedPane(`grid-${pane}` as any);
      }
    },
    []
  );

  // Change the layout at the user's request; a new split gets a terminal in its second pane
  const changeLayout = useCallback(
    (nextLayout: StageLayout) => {
      const next = switchLayout(
        {
          layout,
          primaryTerminalId,
          secondaryTerminalId,
          gridTerminalIds,
          focusedPane,
          splitRatio,
          zoomedFromLayout,
          activeTerminalId,
        },
        nextLayout,
        visibleTerminals.map((t) => t.id)
      );
      setLayout(next.layout);
      setSecondaryTerminalId(next.secondaryTerminalId);
    },
    [
      layout,
      primaryTerminalId,
      secondaryTerminalId,
      gridTerminalIds,
      focusedPane,
      splitRatio,
      zoomedFromLayout,
      activeTerminalId,
      visibleTerminals,
    ]
  );

  // Toggle Zoom on active pane
  const toggleZoom = useCallback(() => {
    if (layout !== "single") {
      setZoomedFromLayout(layout);
      setLayout("single");
    } else if (zoomedFromLayout) {
      setLayout(zoomedFromLayout);
      setZoomedFromLayout(null);
    } else if (visibleTerminals.length > 1) {
      changeLayout("split-horizontal");
    }
  }, [layout, zoomedFromLayout, visibleTerminals.length, changeLayout]);

  // Focus next pane
  const focusNextPane = useCallback(() => {
    if (layout === "single") return;
    if (layout === "split-horizontal" || layout === "split-vertical") {
      if (focusedPane === "primary") {
        setFocusedPane("secondary");
        if (secondaryTerminalId) setActiveTerminalId(secondaryTerminalId);
      } else {
        setFocusedPane("primary");
        if (primaryTerminalId) setActiveTerminalId(primaryTerminalId);
      }
    } else if (layout === "grid") {
      const paneKeys: Array<"grid-0" | "grid-1" | "grid-2" | "grid-3"> = [
        "grid-0",
        "grid-1",
        "grid-2",
        "grid-3",
      ];
      const curIdx = paneKeys.indexOf(focusedPane as any);
      const nextIdx = (curIdx + 1) % 4;
      setFocusedPane(paneKeys[nextIdx]);
      const targetId = gridTerminalIds[nextIdx];
      if (targetId) setActiveTerminalId(targetId);
    }
  }, [layout, focusedPane, primaryTerminalId, secondaryTerminalId, gridTerminalIds]);

  // Unsplit back to single layout
  const unsplit = useCallback(() => {
    setLayout("single");
    setZoomedFromLayout(null);
  }, []);

  // Split Horizontal (side-by-side)
  const splitHorizontal = useCallback(async () => {
    if (
      secondaryTerminalId &&
      secondaryTerminalId !== activeTerminalId &&
      visibleTerminals.some((t) => t.id === secondaryTerminalId)
    ) {
      setLayout("split-horizontal");
      setZoomedFromLayout(null);
      return;
    }
    const other = visibleTerminals.find((t) => t.id !== activeTerminalId);
    if (other) {
      setSecondaryTerminalId(other.id);
      setLayout("split-horizontal");
      setZoomedFromLayout(null);
    } else {
      try {
        const dims = getGlobalTerminalDimensions();
        const newTerm = await invoke<TerminalInfo>("spawn_terminal", {
          request: {
            project_path: activeProject,
            run_kind: "powershell",
            name: "powershell",
            cols: dims.cols,
            rows: dims.rows,
          },
        });
        setTerminals((prev) => [...prev, newTerm]);
        void syncStartingStatus([newTerm.id]);
        setSecondaryTerminalId(newTerm.id);
        setLayout("split-horizontal");
        setZoomedFromLayout(null);
      } catch (e) {
        console.error("Failed to spawn terminal for split:", e);
      }
    }
  }, [secondaryTerminalId, activeTerminalId, visibleTerminals, activeProject, syncStartingStatus]);

  // Split Vertical (stacked)
  const splitVertical = useCallback(async () => {
    if (
      secondaryTerminalId &&
      secondaryTerminalId !== activeTerminalId &&
      visibleTerminals.some((t) => t.id === secondaryTerminalId)
    ) {
      setLayout("split-vertical");
      setZoomedFromLayout(null);
      return;
    }
    const other = visibleTerminals.find((t) => t.id !== activeTerminalId);
    if (other) {
      setSecondaryTerminalId(other.id);
      setLayout("split-vertical");
      setZoomedFromLayout(null);
    } else {
      try {
        const dims = getGlobalTerminalDimensions();
        const newTerm = await invoke<TerminalInfo>("spawn_terminal", {
          request: {
            project_path: activeProject,
            run_kind: "powershell",
            name: "powershell",
            cols: dims.cols,
            rows: dims.rows,
          },
        });
        setTerminals((prev) => [...prev, newTerm]);
        void syncStartingStatus([newTerm.id]);
        setSecondaryTerminalId(newTerm.id);
        setLayout("split-vertical");
        setZoomedFromLayout(null);
      } catch (e) {
        console.error("Failed to spawn terminal for split:", e);
      }
    }
  }, [secondaryTerminalId, activeTerminalId, visibleTerminals, activeProject, syncStartingStatus]);

  // Split Grid (2x2)
  const splitGrid = useCallback(() => {
    setGridTerminalIds((prev) =>
      chooseGridSlots({
        layout,
        currentSlots: prev,
        visibleTerminalIds: visibleTerminals.map((t) => t.id),
        activeTerminalId,
      })
    );
    setLayout("grid");
    setZoomedFromLayout(null);
  }, [layout, visibleTerminals, activeTerminalId]);

  // Spawn terminal. Resolves with the new terminal, or null when it couldn't start.
  const spawnTerminal = async (request: SpawnTerminalRequest): Promise<TerminalInfo | null> => {
    try {
      const dims = getGlobalTerminalDimensions();
      const enrichedRequest: SpawnTerminalRequest = {
        cols: request.cols ?? dims.cols,
        rows: request.rows ?? dims.rows,
        ...request,
      };
      const newTerm = await invoke<TerminalInfo>("spawn_terminal", { request: enrichedRequest });
      setTerminals((prev) => [...prev, newTerm]);
      void syncStartingStatus([newTerm.id]);
      if (layout === "single") {
        setPrimaryTerminalId(newTerm.id);
        setActiveTerminalId(newTerm.id);
        setFocusedPane("primary");
      } else if (layout === "split-horizontal" || layout === "split-vertical") {
        if (focusedPane === "secondary") {
          setSecondaryTerminalId(newTerm.id);
          setActiveTerminalId(newTerm.id);
        } else {
          setPrimaryTerminalId(newTerm.id);
          setActiveTerminalId(newTerm.id);
        }
      } else if (layout === "grid") {
        const emptyIdx = gridTerminalIds.indexOf(null);
        if (emptyIdx !== -1) {
          setGridTerminalIds((prev) => {
            const next = [...prev] as [string | null, string | null, string | null, string | null];
            next[emptyIdx] = newTerm.id;
            return next;
          });
          setFocusedPane(`grid-${emptyIdx}` as any);
          setActiveTerminalId(newTerm.id);
        } else {
          const curIdx = parseInt(focusedPane.replace("grid-", ""), 10) || 0;
          setGridTerminalIds((prev) => {
            const next = [...prev] as [string | null, string | null, string | null, string | null];
            next[curIdx] = newTerm.id;
            return next;
          });
          setActiveTerminalId(newTerm.id);
        }
      }

      // Proactively notify the terminal to lock focus as soon as it mounts in the DOM
      setTimeout(() => {
        focusTerminal(newTerm.id);
      }, 20);
      setTimeout(() => {
        focusTerminal(newTerm.id);
      }, 100);
      setTimeout(() => {
        focusTerminal(newTerm.id);
      }, 250);
      return newTerm;
    } catch (err) {
      console.error("Failed to spawn terminal:", err);
      return null;
    }
  };

  // Close / kill terminal
  const killTerminal = async (id: string) => {
    try {
      await invoke("kill_terminal", { terminalId: id });
      setTerminals((prev) => prev.filter((t) => t.id !== id));

      const remainingVisible = visibleTerminals.filter((t) => t.id !== id);

      if (primaryTerminalId === id) {
        if (secondaryTerminalId && secondaryTerminalId !== id) {
          setPrimaryTerminalId(secondaryTerminalId);
          setActiveTerminalId(secondaryTerminalId);
          setSecondaryTerminalId(null);
          setLayout("single");
        } else {
          const next = remainingVisible[0]?.id || null;
          setPrimaryTerminalId(next);
          setActiveTerminalId(next);
          setLayout("single");
        }
      } else if (secondaryTerminalId === id) {
        setSecondaryTerminalId(null);
        setLayout("single");
      }

      if (gridTerminalIds.includes(id)) {
        setGridTerminalIds((prev) =>
          prev.map((gid) => (gid === id ? null : gid)) as [
            string | null,
            string | null,
            string | null,
            string | null
          ]
        );
        if (remainingVisible.length < 2) {
          setLayout("single");
        }
      }
    } catch (err) {
      console.error("Failed to kill terminal:", err);
    }
  };

  // Relaunch an exited or restored dormant terminal
  const relaunchTerminal = async (terminalId: string) => {
    // Before the new launch can raise anything of its own
    reportTerminalRelaunched(terminalId);
    try {
      const dims = getTerminalDimensions(terminalId);
      const updated = await invoke<TerminalInfo>("relaunch_terminal", {
        terminalId,
        rows: dims.rows,
        cols: dims.cols,
      });
      setTerminals((prev) => prev.map((t) => (t.id === terminalId ? updated : t)));
      void syncStartingStatus([terminalId]);
      setActiveTerminalId(terminalId);

      // Lock focus on the relaunched terminal
      setTimeout(() => {
        focusTerminal(terminalId);
      }, 50);
      setTimeout(() => {
        focusTerminal(terminalId);
      }, 150);
    } catch (err) {
      console.error("Failed to relaunch terminal:", err);
      // The backend refuses a relaunch whose folder can't be used: read the list again, which
      // marks the folder, and when the terminal's project is now marked, show the operator why
      const term = terminalsRef.current.find((t) => t.id === terminalId);
      const projs = await invoke<Project[]>("list_projects").catch(() => null);
      if (!term || !projs) return;
      setProjects(projs);
      const project = projs.find((p) => isSamePath(p.path, term.project_path));
      if (project && !isUsable(project)) setProjectRefusal(refusalOf(project.path, err, project.name));
    }
  };


  // Keyboard shortcut listener: the command palette keys in paletteKey.ts, the Ctrl+Shift+B prefix
  // chords in ctrlBPrefix.ts, and Alt+1..9. Ctrl+B, Ctrl+K and the other shell keys pass through
  // to a focused terminal. The prefix outlives each render, so a re-render between Ctrl+Shift+B and
  // its second key keeps it.
  const ctrlBPrefix = useCtrlBPrefix();
  // Chord `d` asks the app to open the diff lens, which needs the terminal links the app works out
  // from what this hook returns. The app sets the opener each render; it returns false when the
  // selected terminal has no pull request, and the chord then opens the repo-wide Diffs (the Diff
  // Inspector) from the Source control panel.
  const diffLensOpener = useRef<(() => boolean) | null>(null);
  // Chords `i` and `a` open the Source control panel, a module the app owns. The app sets the opener
  // each render.
  const sourceControlOpener = useRef<(() => void) | null>(null);
  // Chord `c` opens the Topos view in the companion for the selected terminal, which the app owns.
  // The app sets the opener each render.
  const toposOpener = useRef<(() => void) | null>(null);
  // Chord `b` folds and unfolds the companion, whose fold the app owns. The app sets the toggler
  // each render.
  const companionToggler = useRef<(() => void) | null>(null);
  // The app opens the Praxis Builder stage tab, whose tabs it owns.
  const praxisBuilderOpener = useRef<(() => void) | null>(null);
  // Chords `s`, `h`, `q` and `m` open the swarm builder stage tab, the Agents panel's Session
  // history, the next waiting terminal and the companion's Activity view, which the app owns. The
  // app sets the openers each render.
  const agentOpeners = useRef<AgentOpeners | null>(null);
  // Chords `r` and `f` open the Workflows panel, `f` with its engine strip focused. The app sets
  // the openers each render.
  const workflowOpeners = useRef<WorkflowOpeners | null>(null);
  // Chords `t` and `$` open the Project panel's This project group, `u` opens Settings on Check
  // for updates. `Ctrl+,` toggles the Settings dialog. The app sets these each render.
  const projectOpeners = useRef<ProjectOpeners | null>(null);
  const settingsToggler = useRef<(() => void) | null>(null);
  // The repo-wide Diffs and the Pre-PR Audit open with the Source control panel, their home. The
  // chords and the app's palette and panel share these.
  const openSourceControl = useCallback(() => sourceControlOpener.current?.(), []);
  const openRepoDiffs = useCallback(() => {
    openSourceControl();
    setIsDiffInspectorOpen(true);
  }, [openSourceControl]);
  const openPrePrAudit = useCallback(() => {
    openSourceControl();
    setIsAuditModalOpen(true);
  }, [openSourceControl]);

  useEffect(() => {
    const handleCtrlBChord = createCtrlBKeyHandler(ctrlBPrefix, {
      openNewTerminal: () => openNewTerminal(),
      splitHorizontal,
      splitVertical,
      splitGrid,
      openSwarmBuilder: () => agentOpeners.current?.openSwarmBuilder(),
      openDiffs: () => {
        if (diffLensOpener.current?.()) return;
        openRepoDiffs();
      },
      openNewWorktreeModal,
      openSourceControl,
      openPrePrAudit,
      openSessionHistory: () => agentOpeners.current?.openSessionHistory(),
      openThisProject: () => projectOpeners.current?.openThisProject(),
      openWorkflows: () => workflowOpeners.current?.openWorkflows(),
      openEngineStrip: () => workflowOpeners.current?.openEngineStrip(),
      openPraxisBuilder: () => praxisBuilderOpener.current?.(),
      openTopos: () => toposOpener.current?.(),
      openCheckForUpdates: () => projectOpeners.current?.openCheckForUpdates(),
      selectNextWaiting: () => agentOpeners.current?.selectNextWaiting(),
      openActivity: () => agentOpeners.current?.openActivity(),
      toggleCompanion: () => companionToggler.current?.(),
      focusNextPane,
      toggleZoom,
      unsplit,
      selectTerminalAt: (index) => {
        const target = visibleTerminals[index];
        if (target) {
          selectTerminal(target.id);
        }
      },
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+Shift+P anywhere, or Ctrl+K / Cmd+K outside a terminal, toggles the command palette
      if (opensCommandPalette(e)) {
        e.preventDefault();
        e.stopPropagation();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }

      // Ctrl+, / Cmd+, from anywhere toggles the Settings dialog
      if (opensSettingsDialog(e)) {
        e.preventDefault();
        e.stopPropagation();
        settingsToggler.current?.();
        return;
      }

      if (handleCtrlBChord(e)) return;

      // Also support standard Alt+1..9 for accessibility
      if (e.altKey && !isNaN(parseInt(e.key, 10))) {
        const num = parseInt(e.key, 10);
        const target = visibleTerminals[num - 1];
        if (target) {
          e.preventDefault();
          selectTerminal(target.id);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [
    ctrlBPrefix,
    visibleTerminals,
    layout,
    focusedPane,
    primaryTerminalId,
    secondaryTerminalId,
    gridTerminalIds,
    zoomedFromLayout,
    splitHorizontal,
    splitVertical,
    splitGrid,
    focusNextPane,
    toggleZoom,
    unsplit,
    selectTerminal,
    openNewTerminal,
    openNewWorktreeModal,
    openSourceControl,
    openRepoDiffs,
    openPrePrAudit,
  ]);

  // Rename terminal
  const renameTerminal = async (terminalId: string, name: string) => {
    try {
      await invoke("rename_terminal", { terminalId, name });
      setTerminals((prev) =>
        prev.map((t) => (t.id === terminalId ? { ...t, name, custom_name: true } : t))
      );
    } catch (err) {
      console.error("Failed to rename terminal:", err);
    }
  };

  // Toggle terminal live permission mode between Skip and Normal
  const toggleTerminalLiveMode = async (terminalId: string, currentMode: PermissionMode) => {
    const newMode: PermissionMode = currentMode === "skip" ? "normal" : "skip";
    try {
      // The backend keeps Skip for a CLI that never asks, so take the mode it stored
      const stored = await invoke<PermissionMode>("set_terminal_live_mode", {
        terminalId,
        mode: newMode,
      });
      setTerminals((prev) =>
        prev.map((t) => (t.id === terminalId ? { ...t, live_mode: stored } : t))
      );
    } catch (err) {
      console.error("Failed to toggle live permission mode:", err);
    }
  };

  // Open or focus project in VS Code
  const openInVsCode = useCallback(async (projectPath: string) => {
    const result = await invoke<{
      success: boolean;
      action: "focused" | "launched";
      target: string;
      message?: string;
    }>("open_in_vscode", { path: projectPath });
    return result;
  }, []);

  return {
    projects,
    activeProject,
    projectRefusal,
    dismissProjectRefusal: () => setProjectRefusal(null),
    noProjectReason,
    terminals,
    visibleTerminals,
    activeTerminalId,
    primaryTerminalId,
    secondaryTerminalId,
    gridTerminalIds,
    layout,
    focusedPane,
    splitRatio,
    zoomedFromLayout,
    bridgePort,
    setActiveTerminalId: selectTerminal,
    selectTerminal,
    focusPane,
    switchPaneTerminal,
    setLayout: changeLayout,
    setSplitRatio,
    toggleZoom,
    focusNextPane,
    unsplit,
    splitHorizontal,
    splitVertical,
    splitGrid,
    setActiveProject: selectProject,
    selectProject,
    isNewTerminalOpen,
    setIsNewTerminalOpen,
    openNewTerminal,
    isAddProjectOpen,
    setIsAddProjectOpen,
    isActionLogOpen,
    setIsActionLogOpen,
    isWorkspaceSettingsOpen,
    setIsWorkspaceSettingsOpen,
    workspaceSettingsTarget,
    openWorkspaceSettings,
    closeWorkspaceSettings,
    updateProjectSettings,
    launchSwarm,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isDiffInspectorOpen,
    setIsDiffInspectorOpen,
    diffLensOpener,
    sourceControlOpener,
    toposOpener,
    companionToggler,
    praxisBuilderOpener,
    agentOpeners,
    workflowOpeners,
    projectOpeners,
    settingsToggler,
    openRepoDiffs,
    openPrePrAudit,
    projectWorktrees,
    refreshWorktrees,
    isNewWorktreeOpen,
    setIsNewWorktreeOpen,
    worktreeModalTarget,
    openNewWorktreeModal,
    openNewWorktree,
    createWorktree,
    removeWorktree,
    isAuditModalOpen,
    setIsAuditModalOpen,
    isTokenSpendOpen,
    setIsTokenSpendOpen,
    isArchonGraphOpen,
    setIsArchonGraphOpen,
    isUpdateModalOpen,
    setIsUpdateModalOpen,
    claudeStats,
    refreshClaudeStats,
    resumeSession,
    adoptTerminal,
    addProject,
    removeProject,
    reorderProjects,
    renameTerminal,
    spawnTerminal,
    killTerminal,
    relaunchTerminal,
    toggleTerminalLiveMode,
    openInVsCode,
  };
}
