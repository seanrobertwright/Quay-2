import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, useId } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useWorkspace } from "./slices/workspace/useWorkspace";
import { ChordPrefixContext } from "./slices/workspace/useChordHint";
import { useBridgeEvents } from "./slices/bridge/useBridgeEvents";
import { startSurfaces } from "./slices/surface/surfaceHost";
import type { SurfaceKey } from "./slices/surface/surfaceTypes";
import { openBoard } from "./slices/surface/strip/openBoards.ts";
import { useSurfaceTabs } from "./slices/surface/useSurfaceTabs";
import { onSurfaceRequest } from "./slices/surface/surfaceRequests";
import { useAttentionQueue } from "./slices/attention/useAttentionQueue";
import { AttentionSurfaces } from "./slices/attention/AttentionSurfaces";
import { ProjectsPanel } from "./slices/rail/ProjectsPanel";
import { useProjectsPipeline, type PipelineMoves } from "./slices/rail/useProjectsPipeline";
import { appCardPorts } from "./slices/action-cards/cardPorts";
import { useCardStore } from "./slices/action-cards/useCardStore";
import { ModuleBar } from "./slices/shell/ModuleBar";
import { TerminalStatusList } from "./slices/shell/TerminalStatusList";
import { waitingTerminals, nextWaitingTerminal, prevWaitingTerminal, statusRows, terminalDot, waitsOnYou } from "./slices/shell/terminalStatus";
import { useOpenPrCount } from "./slices/github/useOpenPrCount";
import { pollTrouble } from "./slices/github/pollModel";
import { useGithubPoll } from "./slices/github/useGithubPoll";
import { pendingHeads, type PullRequestListRead } from "./slices/github/pendingHeads";
import { ModulePanel } from "./slices/shell/ModulePanel";
import { ProjectPanel, type ProjectPanelFocus } from "./slices/shell/ProjectPanel";
import { SettingsDialog, type SettingsFocusRequest } from "./slices/shell/SettingsDialog";
import { StatusBar } from "./slices/shell/StatusBar";
import { activeProjectBranch, systemOneStatusFrom } from "./slices/shell/statusBarState";
import { useArchonHealth } from "./slices/shell/useArchonHealth";
import { useSystemOne } from "./slices/system-one/useSystemOne";
import { useProjectMark } from "./slices/system-one/useProjectMark";
import { isMarked } from "./slices/system-one/types";
import { SystemOneSettings } from "./slices/system-one/SystemOneSettings";
import { isWindowShown, onWindowShownChange } from "./lib/windowShown";
import { useShellPrefs } from "./slices/shell/useShellPrefs";
import { applyShellAccent } from "./slices/shell/shellAccent";
import { PieMenuHost } from "./slices/pie/PieMenuHost";
import { MERGE_STROKE_METHOD, pieFolder, pieTerminalId, type PieChoice, type PieTarget, type RecentPaletteCommand } from "./slices/pie/pieRing";
import { pieStrokeLog, type PieStrokeRecord } from "./slices/pie/pieStrokeLog";
import { recentCommands } from "./slices/command-palette/recentCommands";
import { requestTerminal } from "./slices/terminal/terminalRequests";
import { revealInExplorer } from "./slices/overlay/menuActions";
import { showNotice } from "./slices/overlay/confirmPrompt";
import { moduleAfterUnfold, type ModuleId } from "./slices/shell/modules";
import { Stage } from "./slices/stage/Stage";
import { companionToggleOf } from "./slices/stage/StageTabBar";
import { Companion, COMPANION_VIEWS, inCompanion, viewRequest, type CompanionInspector, type CompanionShowRequest, type CompanionTicket } from "./slices/companion/Companion";
import { MergeUndoToast } from "./slices/companion/MergeUndoToast";
import { useMergeUndo, type MergeJob } from "./slices/companion/useMergeUndo";
import { useSelectedPullRequest } from "./slices/companion/useSelectedPullRequest";
import { canMerge, DEFAULT_MERGE_METHOD } from "./slices/companion/readiness";
import type { PullRequestAsk } from "./slices/companion/PullRequestView";
import type { PullRequestLocation } from "./slices/companion/usePullRequestReadiness";
import type { MergeMethod } from "./slices/github/types";
import { SlotLayer } from "./slices/stage/SlotLayer";
import { warnOfRedirectionGuard } from "./slices/stage/redirectionGuard";
import { useFrontByFolder, useStageFront } from "./slices/stage/useFrontByFolder";
import { offerConnectAgain, onConnectRowAsked } from "./slices/connect/antigravity";
import { AntigravityRow } from "./slices/connect/AntigravityRow";
import { CannotShowMark } from "./slices/connect/CannotShowMark";
import { ConnectNote } from "./slices/connect/ConnectNote";
import { CanvasHandlesIcon } from "./slices/praxis-builder/CanvasHandlesIcon";
import type { CompanionActivity } from "./slices/companion/ActivityView";
import { messageEntryId } from "./slices/companion/activity";
import { AgentsPanel, type SessionHistoryRequest } from "./slices/agents/AgentsPanel";
import { useTrailMessages } from "./slices/orchestrator/trailMessages";
import { BroadcastDialog } from "./slices/orchestrator/BroadcastDialog";
import { GroupChatNotice } from "./slices/group-chat/GroupChatNotice";
import { ProjectRefusalNotice } from "./slices/workspace/ProjectRefusalNotice";
import { confirmProjectRemoval } from "./slices/workspace/projectRemoval";
import { projectFolders } from "./slices/workspace/projectFolder";
import { NewGroupChatDialog } from "./slices/group-chat/NewGroupChatDialog";
import { removalWords, type ShownFolders } from "./slices/group-chat/roomFolders";
import { useGroupChatTabs } from "./slices/group-chat/useGroupChatTabs";
import type { HandoffWorkspace } from "./slices/group-chat/handoffApi";
import type { MachinaHandoff } from "./slices/group-chat/workOrdersApi";
import type { FactoryInfo } from "./slices/group-chat/workOrdersView";
import { changeTerminalOf } from "./slices/group-chat/changeTerminal";
import { useWaitingRooms } from "./slices/group-chat/useWaitingRooms";
import { useUnreadableRooms } from "./slices/group-chat/useUnreadableRooms";
import { groupChatRows } from "./slices/group-chat/groupChatRows";
import { deleteRoomRecord } from "./slices/group-chat/groupChatApi";
import type { Room } from "./slices/group-chat/roomTypes";
import type { AttentionItem } from "./slices/attention/attentionQueue";
import type { TicketActions, TicketToStart } from "./slices/companion/TicketView";
import { useDiffLens } from "./slices/companion/useDiffLens";
import { DiffLens } from "./slices/companion/DiffLens";
import { diffLensFor, type DiffLensTarget } from "./slices/companion/diffLensTarget";
import { terminalRepository, worktreeDisplayName } from "./slices/companion/terminalRepository";
import { toposTargetOf } from "./slices/companion/toposTarget";
import { useToposFile } from "./slices/companion/useToposFile";
import { ReplyStrip } from "./slices/lens/ReplyStrip";
import { latestPermission } from "./slices/attention/attentionQueue";
import { companionPrefs } from "./slices/companion/companionPrefs";
import { useCompanionFold } from "./slices/companion/useCompanionFold";
import { waitsInCompanion } from "./slices/companion/companionFold";
import { useSurfacesIn } from "./slices/surface/surfacePlaces";
import { askingOf } from "./slices/surface/surfaceAttention";
import { useTerminalLinks } from "./slices/companion/useTerminalLinks";
import { NewTerminalModal } from "./slices/terminal/NewTerminalModal";
import { OpenProjectDialog } from "./slices/workspace/OpenProjectDialog";
import { ActionLogDrawer } from "./slices/bridge/ActionLogDrawer";
import { WorkspaceSettingsModal } from "./slices/workspace/WorkspaceSettingsModal";
import { SwarmBuilder } from "./slices/orchestrator/SwarmBuilder";
import { useSavedSwarms } from "./slices/orchestrator/useSavedSwarms";
import { CommandPalette } from "./slices/command-palette/CommandPalette";
import { DiffViewerDrawer } from "./slices/bridge/DiffViewerDrawer";
import { NewWorktreeModal } from "./slices/git/NewWorktreeModal";
import { RemoveWorktreeDialog, WorktreeRemovalPrompt } from "./slices/git/RemoveWorktreeDialog";
import { SourceControlPanel } from "./slices/github/SourceControlPanel";
import { GithubIssue, GithubPullRequest } from "./slices/github/types";
import type { LinkRef, LinkSlotName, RunKind, TerminalInfo } from "./slices/terminal/types";
import { getGlobalTerminalDimensions } from "./slices/terminal/useTerminal";
import { useTerminalSelectionRequests } from "./slices/terminal/useTerminalSelectionRequests";
import { PrePrAuditModal } from "./slices/audit/PrePrAuditModal";
import { AuditViolation } from "./slices/audit/types";
import { TokenSpendModal } from "./slices/metrics/TokenSpendModal";
import { playAttentionChime, playTurnCompletedChime } from "./slices/metrics/audioChime";
import { todaysSpend } from "./slices/metrics/spendAlert";
import { useSpendAlert } from "./slices/metrics/useSpendAlert";
import { ArchonGraphModal, type ArchonTab } from "./slices/archon/ArchonGraphModal";
import {
  implementIssueArchonLaunch,
  resolvePrConflictsArchonLaunch,
  triageIssueArchonLaunch,
  typedWorkflowArgv,
} from "./slices/archon/archonLaunch";
import { ArchonWorkflow, type SpecTask } from "./slices/archon/types";
import { workflowTerminalName } from "./slices/archon/workflowName";
import { WorkflowsPanel, type StartActions } from "./slices/workflows/WorkflowsPanel";
import { RunView } from "./slices/workflows/RunView";
import { RunLens } from "./slices/workflows/RunLens";
import { FactoryConfigTab, NewWorkOrderTab } from "./slices/workflows/FactoryTabs";
import { lookupGraphRunPage, useWorkflowsData } from "./slices/workflows/useWorkflowsData";
import { runSources } from "./slices/workflows/workflowsData";
import { rowOf, runTerminalId, type RunSource } from "./slices/workflows/workflowRuns";
import { workflowPrefs } from "./slices/workflows/workflowPrefs";
import { openRunPageOf } from "./slices/praxis-builder/runPage";
import type { MachinaWorkOrder } from "./slices/machina/types";
import type { CompanionViewId } from "./slices/companion/companionViews";
import { BuilderProject, PraxisBuilder, type PraxisBuilderHandle } from "./slices/praxis-builder/PraxisBuilder";
import { Topos, type ToposTarget } from "./slices/git/topos/Topos";
import { ToposLayer, ToposLens, useToposDock } from "./slices/companion/ToposDock";
import type { ToposRequestKind } from "./slices/git/topos/toposPalette";
import { commandLine, shellFor, typeCommand } from "./slices/terminal/typedCommand";
import { NEW_AGENT_RUN_KIND } from "./slices/git/topos/handOff";
import { A2AToast } from "./slices/orchestrator/A2AToast";
import { submitPromptToTerminal } from "./slices/terminal/submitPrompt";
import { UpdateModal } from "./slices/updater/UpdateModal";
import { APP_CURRENT_VERSION, checkForUpdates } from "./slices/updater/updaterService";
import { UpdateInfo } from "./slices/updater/types";
import { isSamePath, resolveRootRepo } from "./utils/paths";
import { AlertCircle, Cpu, FileCode2, X, Zap } from "lucide-react";
import type { StageTool } from "./slices/stage/stageTools";

/** What starting work on a ticket needs to know about it. */
type IssueToStart = Pick<GithubIssue, "number" | "title">;

/** The folder a start action works in, and the root repository it belongs to. */
interface WorkPlace {
  rootRepo: string;
  targetDir: string;
  /** Whether `targetDir` is a linked worktree, so Archon stays in it rather than making one. */
  isWorktree: boolean;
}

/** The stage tabs of full-stage tools, by id. */
const SWARM_BUILDER_TOOL = "swarm-builder";
const NEW_WORK_ORDER_TOOL = "new-work-order";
const FACTORY_CONFIG_TOOL = "factory-config";
const PRAXIS_BUILDER_TOOL = "praxis-builder";

export function App() {
  // The Settings dialog's app-wide preferences, kept per machine in the WebView's storage.
  const { prefs: shellPrefs, setPref: setShellPref } = useShellPrefs(window.localStorage);
  const {
    projects,
    activeProject,
    projectRefusal,
    dismissProjectRefusal,
    noProjectReason,
    terminals,
    terminalsLoaded,
    activeTerminalId,
    primaryTerminalId,
    secondaryTerminalId,
    gridTerminalIds,
    layout,
    focusedPane,
    splitRatio,
    zoomedFromLayout,
    bridgePort,
    setActiveTerminalId,
    selectTerminal,
    focusPane,
    switchPaneTerminal,
    setLayout,
    setSplitRatio,
    toggleZoom,
    focusNextPane,
    unsplit,
    splitHorizontal,
    splitVertical,
    splitGrid,
    setActiveProject,
    isNewTerminalOpen,
    setIsNewTerminalOpen,
    openNewTerminal,
    openNewWorktree,
    isAddProjectOpen,
    setIsAddProjectOpen,
    isActionLogOpen,
    setIsActionLogOpen,
    isWorkspaceSettingsOpen,
    workspaceSettingsTarget,
    openWorkspaceSettings,
    closeWorkspaceSettings,
    updateProjectSettings,
    launchSwarm,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isDiffInspectorOpen,
    setIsDiffInspectorOpen,
    projectWorktrees,
    refreshWorktrees,
    isNewWorktreeOpen,
    setIsNewWorktreeOpen,
    worktreeModalTarget,
    openNewWorktreeModal,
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
    setProjectHidden,
    reorderProjects,
    renameTerminal,
    spawnTerminal,
    killTerminal,
    relaunchTerminal,
    toggleTerminalLiveMode,
    openInVsCode,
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
  } = useWorkspace(shellPrefs.chordPrefix);

  const { events, activeTools, getTerminalEvents } = useBridgeEvents();
  useEffect(startSurfaces, []);
  // Group chat rooms that wait on the operator: each is a room item in the attention queue
  const waitingRooms = useWaitingRooms();
  // The day's spend alert (P5): an attention item and a chime, once a day, at the daily spend limit
  const todaysClaudeSpend = useMemo(() => todaysSpend(claudeStats), [claudeStats]);
  const spendAlert = useSpendAlert(window.localStorage, todaysClaudeSpend, shellPrefs.dailySpendLimitUsd);
  const attentionQueue = useAttentionQueue(terminals, waitingRooms, spendAlert.item);
  const { items: waitingItems } = attentionQueue;
  // The A2A trail, newest first: the Activity view's messages and the Agents panel's reply previews.
  const trailMessages = useTrailMessages();
  const [isBroadcastOpen, setIsBroadcastOpen] = useState(false);
  const [isNewGroupChatOpen, setIsNewGroupChatOpen] = useState(false);
  // The room record New Group chat from this record fills the dialog in from, or null for a new team
  const [groupChatFrom, setGroupChatFrom] = useState<Room | null>(null);
  // Stable, so the memoised Group chat tabs aren't drawn again on every render
  const openNewGroupChat = useCallback((from: Room | null = null) => {
    setGroupChatFrom(from);
    setIsNewGroupChatOpen(true);
  }, []);

  // One instance shared by the swarm builder and the command palette
  const { savedSwarms, saveSwarm, removeSwarm } = useSavedSwarms();

  const [detectedUpdate, setDetectedUpdate] = useState<UpdateInfo | null>(null);
  const [worktreeRemovalPrompt, setWorktreeRemovalPrompt] = useState<WorktreeRemovalPrompt | null>(
    null
  );
  const [vscodeError, setVscodeError] = useState<string | null>(null);
  // The module whose panel shows beside the module bar; null while the panel is folded.
  const [openModule, setOpenModule] = useState<ModuleId | null>("projects");
  const modulePanelId = useId();

  // Once at startup: whether Quay inherited RedirectionGuard, shown as a shell-wide warning (#629)
  useEffect(() => {
    void warnOfRedirectionGuard();
  }, []);

  // Once at startup: whether Antigravity's entry is gone or names an old relay (#732)
  useEffect(() => {
    void offerConnectAgain();
  }, []);

  const handleOpenInVsCode = useCallback(
    async (projectPath: string) => {
      try {
        setVscodeError(null);
        await openInVsCode(projectPath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setVscodeError(msg);
      }
    },
    [openInVsCode]
  );

  useEffect(() => {
    if (!vscodeError) return;
    const timer = setTimeout(() => setVscodeError(null), 6000);
    return () => clearTimeout(timer);
  }, [vscodeError]);

  // Remove a worktree from the Projects panel. Git's refusal or error opens the Remove anyway dialog.
  const handleRemoveWorktree = async (repoPath: string, worktreePath: string) => {
    try {
      const result = await removeWorktree(repoPath, worktreePath);
      if (result.status === "blocked") {
        setWorktreeRemovalPrompt({ repoPath, worktreePath, message: result.message });
      }
    } catch (err) {
      setWorktreeRemovalPrompt({
        repoPath,
        worktreePath,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Background check for Quay software updates on launch (3.5s delay)
  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const info = await checkForUpdates();
        if (info.available) {
          setDetectedUpdate(info);
          setIsUpdateModalOpen(true);
        }
      } catch (err) {
        console.warn("Background update check error:", err);
      }
    }, 3500);

    return () => clearTimeout(timer);
  }, [setIsUpdateModalOpen]);

  const currentTool = activeTerminalId ? activeTools[activeTerminalId] : null;
  const currentEvents = getTerminalEvents(activeTerminalId);

  const activeProjectObj =
    workspaceSettingsTarget || projects.find((p) => p.path === activeProject) || null;

  // Resolve base repository root if activeProject is a child worktree folder
  const activeRootRepo = useMemo(
    () => resolveRootRepo(activeProject, projects, projectWorktrees),
    [activeProject, projects, projectWorktrees]
  );
  // The selected repository's name as the Projects panel shows it, until GitHub names it.
  const activeRootRepoName = useMemo(
    () => projects.find((p) => isSamePath(p.path, activeRootRepo))?.name ?? activeRootRepo.split(/[\\/]/).filter(Boolean).pop() ?? "",
    [projects, activeRootRepo]
  );

  // The open stage tabs, in the order they opened, and the one in front of the terminals.
  const [openToolIds, setOpenToolIds] = useState<readonly string[]>([]);
  const stageFront = useStageFront();
  const { id: frontToolId, set: setFrontToolId } = stageFront;

  // The builder works on the active project when it is a registered project or one of its
  // worktrees, the same folders the backend's praxis commands accept. Topos targets the same.
  const builderProject = useMemo<BuilderProject | null>(() => {
    const registered = projects.find((p) => isSamePath(p.path, activeProject));
    if (registered) return { path: registered.path, name: registered.name };
    for (const p of projects) {
      const wt = projectWorktrees[p.path]?.find((w) => isSamePath(w.path, activeProject));
      if (wt) return { path: wt.path, name: worktreeDisplayName(p.name, wt.branch) };
    }
    return null;
  }, [projects, projectWorktrees, activeProject]);
  // The diff lens, the Topos lens and the run lens open over the stage one at a time: opening one
  // closes the others.
  const companionLens = useDiffLens(activeTerminalId);
  const [isRunLensOpen, setIsRunLensOpen] = useState(false);
  // Each open of Topos by a chord, the palette or its Wide toggle moves focus into it.
  const [toposFocus, setToposFocus] = useState(0);
  const toposDock = useToposDock(activeTerminalId, () => {
    companionLens.dismiss();
    setIsRunLensOpen(false);
    setToposFocus((n) => n + 1);
  });
  const dismissTopos = toposDock.dismiss;
  // "Show that worktree" (#393) selects the Projects panel entry for a worktree git names, however its
  // path is spelled, and reports false when the Projects panel lists no such worktree.
  const showToposWorktree = useCallback(
    (path: string) => {
      for (const p of projects) {
        if (isSamePath(p.path, path)) {
          setActiveProject(p.path);
          return true;
        }
        const wt = projectWorktrees[p.path]?.find((w) => isSamePath(w.path, path));
        if (wt) {
          setActiveProject(wt.path);
          return true;
        }
      }
      return false;
    },
    [projects, projectWorktrees, setActiveProject]
  );
  // A conflict Topos can't resolve, such as a submodule's, is resolved by hand in a shell there.
  const openToposTerminal = useCallback(
    (cwd: string) => {
      void spawnTerminal({ project_path: cwd, run_kind: "powershell", name: "conflict" });
      dismissTopos();
    },
    [spawnTerminal, dismissTopos]
  );
  // Types `argv` into a new plain shell terminal in `cwd`, never an agent's, so it gets no commit
  // stamping env, then calls `onOpened` so the modal that asked steps aside. False when the shell
  // can't quote `argv`; throws when the terminal doesn't start.
  const runInShellTerminal = useCallback(
    async (cwd: string, argv: string[], name: string, onOpened: () => void) => {
      const shell = shellFor(navigator.userAgent);
      if (commandLine(argv, shell) === null) return false;
      const terminal = await spawnTerminal({ project_path: cwd, run_kind: "powershell", name });
      if (terminal === null) throw new Error("the terminal didn't start");
      onOpened();
      return typeCommand(terminal.id, argv, shell);
    },
    [spawnTerminal]
  );
  // Run in terminal (#395): the git command typed in for the operator to finish.
  const runInToposTerminal = useCallback(
    (cwd: string, argv: string[]) => runInShellTerminal(cwd, argv, "git", dismissTopos),
    [runInShellTerminal, dismissTopos]
  );
  // The Praxis host chip's actions (#448): `praxis setup`, `serve` or `login` typed in for the
  // operator to answer. The terminals come back in front of the builder's tab so the terminal shows.
  const runInPraxisTerminal = useCallback(
    (cwd: string, argv: string[]) => runInShellTerminal(cwd, argv, "praxis", () => setFrontToolId(null)),
    [runInShellTerminal, setFrontToolId]
  );
  // A conflict handed to a new agent (#392) starts one in the worktree; Topos stays open on the hand-off.
  const startToposAgent = useCallback(
    (cwd: string) => spawnTerminal({ project_path: cwd, run_kind: NEW_AGENT_RUN_KIND, name: "conflict agent" }),
    [spawnTerminal]
  );
  // Normalized paths of the projects with unsaved Praxis drafts, which the Projects panel marks.
  const [praxisUnsaved, setPraxisUnsaved] = useState<ReadonlySet<string>>(new Set());
  const onPraxisUnsavedChange = useCallback((keys: string[]) => setPraxisUnsaved(new Set(keys)), []);
  const praxisBuilder = useRef<PraxisBuilderHandle | null>(null);
  /** Removes a project, from the Projects panel or the notice for a project that can't be opened; resolves to whether it was removed. */
  const removeProjectAndHistories = (path: string) => {
    const worktrees = projectWorktrees[path]?.map((w) => w.path) ?? [];
    return removeProject(path).then((removed) => {
      // Removing a project drops the builder's undo histories for it and its worktrees (#248).
      if (removed) praxisBuilder.current?.forgetProjects([path, ...worktrees]);
      return removed;
    });
  };

  // Where a start action works unless told otherwise: the active worktree, with Archon told to stay
  // in it, or the active project's root repository.
  const activePlace: WorkPlace = {
    rootRepo: activeRootRepo,
    targetDir: activeProject !== activeRootRepo ? activeProject : activeRootRepo,
    isWorktree: activeProject !== activeRootRepo,
  };

  // 1-Click: Execute real Archon Workflow Run for an issue
  const handleImplementIssue = async (
    issue: IssueToStart,
    workflowOverride?: string,
    place: WorkPlace = activePlace,
  ) => {
    const { targetDir, isWorktree } = place;

    try {
      // 1. Fetch available Archon workflows
      let availableWorkflows: ArchonWorkflow[] = [];
      try {
        availableWorkflows = await invoke<ArchonWorkflow[]>("archon_get_workflows");
      } catch (e) {
        console.warn("Could not query Archon workflows:", e);
      }

      // 2. Select workflow:
      let chosenWorkflow = workflowOverride;
      if (!chosenWorkflow) {
        if (
          availableWorkflows.some(
            (w) =>
              w.name === "seanrobertwright/lril-sdlc:implement" ||
              w.id === "seanrobertwright/lril-sdlc:implement"
          )
        ) {
          chosenWorkflow = "seanrobertwright/lril-sdlc:implement";
        } else if (
          availableWorkflows.some(
            (w) => w.name.endsWith("/lril-sdlc:implement") || w.id.endsWith("/lril-sdlc:implement")
          )
        ) {
          chosenWorkflow = availableWorkflows.find((w) =>
            w.name.endsWith("/lril-sdlc:implement")
          )!.name;
        } else if (
          availableWorkflows.some((w) => w.name === "archon-fix-github-issue" || w.id === "archon-fix-github-issue")
        ) {
          chosenWorkflow = "archon-fix-github-issue";
        } else if (availableWorkflows.some((w) => w.name === "archon-ship" || w.id === "archon-ship")) {
          chosenWorkflow = "archon-ship";
        } else if (availableWorkflows.some((w) => w.name === "archon-implement" || w.id === "archon-implement")) {
          chosenWorkflow = "archon-implement";
        } else {
          chosenWorkflow = "seanrobertwright/lril-sdlc:implement";
        }
      }

      // 3. Spawn Archon runner terminal pane with structured arguments (no shell splicing)
      await spawnTerminal(implementIssueArchonLaunch(chosenWorkflow, issue, { targetDir, isWorktree }));

    } catch (err) {
      console.error("Failed to run Archon workflow:", err);
      void showNotice(`Failed to run Archon workflow for issue #${issue.number}: ${err}`);
    }
  };

  // 1-Click: Triage issue with Archon workflow
  const handleTriageIssue = async (
    issue: IssueToStart,
    workflowOverride?: string,
    place: WorkPlace = activePlace,
  ) => {
    const { targetDir, isWorktree } = place;

    try {
      let availableWorkflows: ArchonWorkflow[] = [];
      try {
        availableWorkflows = await invoke<ArchonWorkflow[]>("archon_get_workflows");
      } catch (e) {
        console.warn("Could not query Archon workflows:", e);
      }

      let chosenWorkflow = workflowOverride;
      if (!chosenWorkflow) {
        if (
          availableWorkflows.some(
            (w) =>
              w.name === "seanrobertwright/lril-sdlc:triage" ||
              w.id === "seanrobertwright/lril-sdlc:triage"
          )
        ) {
          chosenWorkflow = "seanrobertwright/lril-sdlc:triage";
        } else if (
          availableWorkflows.some(
            (w) => w.name.endsWith("/lril-sdlc:triage") || w.id.endsWith("/lril-sdlc:triage")
          )
        ) {
          chosenWorkflow = availableWorkflows.find((w) =>
            w.name.endsWith("/lril-sdlc:triage")
          )!.name;
        } else if (availableWorkflows.some((w) => w.name === "archon-triage" || w.id === "archon-triage")) {
          chosenWorkflow = "archon-triage";
        } else if (availableWorkflows.some((w) => w.name.includes("wayfinder"))) {
          chosenWorkflow = availableWorkflows.find((w) => w.name.includes("wayfinder"))!.name;
        } else {
          chosenWorkflow = "seanrobertwright/lril-sdlc:triage";
        }
      }

      await spawnTerminal(triageIssueArchonLaunch(chosenWorkflow, issue, { targetDir, isWorktree }));

    } catch (err) {
      console.error("Failed to run Archon triage workflow:", err);
      void showNotice(`Failed to run Archon triage for issue #${issue.number}: ${err}`);
    }
  };

  // 1-Click: Resolve merge conflicts in PR with Archon workflow
  const handleResolvePrConflicts = async (pr: GithubPullRequest) => {
    const rootRepo = activeRootRepo;
    const targetDir = activeProject !== activeRootRepo ? activeProject : rootRepo;
    const isWorktree = activeProject !== activeRootRepo;

    try {
      await spawnTerminal(resolvePrConflictsArchonLaunch(pr, { targetDir, isWorktree }));

    } catch (err) {
      console.error("Failed to resolve PR conflicts with Archon:", err);
      void showNotice(`Failed to resolve PR conflicts for PR #${pr.number}: ${err}`);
    }
  };

  // 1-Click: Create worktree modal targeting specific issue
  const handleCreateWorktreeForIssue = (issue: IssueToStart, place: WorkPlace = activePlace) => {
    openNewWorktreeModal(place.rootRepo, issue.number);
  };

  // The Ticket view's Implement split button starts work through the handlers above, in the
  // repository of the terminal the ticket belongs to rather than the active project. The handlers
  // change on every render, so the companion gets one stable object that calls the latest of them.
  const ticketHandlers = useRef({ handleImplementIssue, handleTriageIssue, handleCreateWorktreeForIssue });
  ticketHandlers.current = { handleImplementIssue, handleTriageIssue, handleCreateWorktreeForIssue };
  const ticketActions = useMemo<TicketActions>(() => {
    const placeOf = (ticket: TicketToStart): WorkPlace => ({
      rootRepo: ticket.repoPath,
      targetDir: ticket.repoPath,
      isWorktree: false,
    });
    return {
      implement: (ticket) => void ticketHandlers.current.handleImplementIssue(ticket, undefined, placeOf(ticket)),
      triage: (ticket) => void ticketHandlers.current.handleTriageIssue(ticket, undefined, placeOf(ticket)),
      newWorktree: (ticket) => ticketHandlers.current.handleCreateWorktreeForIssue(ticket, placeOf(ticket)),
    };
  }, []);

  // 1-Click: Auto-fix Pre-PR Audit Violations with Claude
  const handleFixAuditWithClaude = async (violations: AuditViolation[]) => {
    const summary = violations
      .map(
        (v) =>
          `- [${v.severity.toUpperCase()}] ${v.category} in ${v.file_path}${
            v.line_number ? `:${v.line_number}` : ""
          }: ${v.message}${v.snippet ? `\n  Match: "${v.snippet.trim()}"` : ""}`
      )
      .join("\n");

    const prompt = `Please fix the following pre-PR audit violations in our git repository:\n\n${summary}\n\nPlease sanitize or clean up these files so they pass the pre-PR audit gate.`;

    try {
      if (activeTerminalId) {
        await submitPromptToTerminal(activeTerminalId, prompt);
      } else {
        const dims = getGlobalTerminalDimensions();
        const spawned = await invoke<TerminalInfo>("spawn_terminal", {
          request: {
            project_path: activeProject,
            run_kind: "claude",
            name: "audit-fixer",
            cols: dims.cols,
            rows: dims.rows,
          },
        });
        selectTerminal(spawned.id);
        submitPromptToTerminal(spawned.id, prompt, { awaitStartup: true }).catch(console.error);
      }
      setIsAuditModalOpen(false);
    } catch (err) {
      console.error("Failed to fix audit with Claude:", err);
    }
  };

  // A terminal with an attention item waiting shows an amber dot: haloed when blocked, plain when ready.
  const asking = useMemo(() => waitingTerminals(waitingItems), [waitingItems]);
  const terminalStatusRows = useMemo(
    () => statusRows(terminals, projects, projectWorktrees, asking),
    [terminals, projects, projectWorktrees, asking]
  );
  // The shared GitHub poll: it checks the selected project for changes and bumps githubChangeSeq,
  // as each change Quay itself makes on GitHub does. Every GitHub view on screen reloads on a bump.
  const activeRepoName = useRef<string | null>(null);
  const githubPendingHeads = useRef<readonly string[]>([]);
  const {
    follow: githubFollow,
    marker: githubPollMarker,
    announcement: githubPollAnnouncement,
    recoverySeq: githubRecoverySeq,
  } = useGithubPoll(activeRootRepo, activeRepoName, githubPendingHeads);
  const { changeSeq: githubChangeSeq, onActed: onGithubActed, onOperatorRefresh } = githubFollow;
  const [openPrCountSeq, setOpenPrCountSeq] = useState(0);
  const openPrCount = useOpenPrCount(activeRootRepo, openPrCountSeq + githubChangeSeq, githubRecoverySeq);
  const spendTodayUsd = claudeStats?.windows?.find((w) => w.key === "today")?.cost_usd ?? null;

  const selectedTerminal = useMemo(
    () => terminals.find((t) => t.id === activeTerminalId) ?? null,
    [terminals, activeTerminalId]
  );
  // localStorage is the WebView's, so the companion's width is kept per machine.
  const companionStore = useMemo(() => companionPrefs(window.localStorage), []);
  // The companion's fold (#861), which the operator's toggle, chord `b` and the palette change. It
  // unfolds when the operator asks for something in it, and for the Praxis Builder's Inspector view
  // while the builder's tab is in front.
  const {
    folded: companionFolded,
    toggle: toggleCompanionFold,
    unfold: unfoldCompanion,
  } = useCompanionFold(companionStore, frontToolId === PRAXIS_BUILDER_TOOL);
  const toggleCompanion = useCallback(() => {
    // Folding takes what is focused in the companion out of sight, so its toggle takes the focus.
    if (!companionFolded && inCompanion(document.activeElement)) companionToggleOf(document)?.focus();
    toggleCompanionFold();
  }, [companionFolded, toggleCompanionFold]);
  companionToggler.current = toggleCompanion;
  // A folded companion's toggle is marked while the selected terminal waits for an answer in it.
  const askingInCompanion = askingOf(useSurfacesIn(activeTerminalId, "companion")).length;
  const companionToggle = useMemo(
    () => ({
      folded: companionFolded,
      waiting: waitsInCompanion(activeTerminalId, askingInCompanion, waitingItems),
      onToggle: toggleCompanion,
    }),
    [companionFolded, activeTerminalId, askingInCompanion, waitingItems, toggleCompanion]
  );
  // The pie palette sets the shell accent; before paint, so the first frame is already lit right.
  useLayoutEffect(() => applyShellAccent(document.documentElement, shellPrefs.piePalette), [shellPrefs.piePalette]);
  const { linking, recordLaunch, repoNameOf, openPullRequestsOf } = useTerminalLinks(terminals, projects, projectWorktrees, {
    changeSeq: githubChangeSeq,
    selectedRepo: activeRootRepo,
  });
  activeRepoName.current = repoNameOf(activeRootRepo);

  const diffLens = companionLens.shown;
  const diffLensControl = useMemo(
    () => ({
      ...companionLens,
      openDiff: (target: DiffLensTarget) => {
        dismissTopos();
        setIsRunLensOpen(false);
        companionLens.openDiff(target);
      },
    }),
    [companionLens, dismissTopos]
  );
  // Chord `d`: the diff lens for the selected terminal's pull request; false leaves it to the
  // workspace to open the Diff Inspector.
  diffLensOpener.current = () => {
    const target =
      selectedTerminal &&
      diffLensFor(
        selectedTerminal.id,
        terminalRepository(selectedTerminal, projects, projectWorktrees).path,
        linking.linkOf(selectedTerminal)?.pull_request
      );
    if (!target) return false;
    diffLensControl.openDiff(target);
    return true;
  };

  // Chords `i` and `a`, and `d` with no pull request to show, open the Source control panel.
  const openSourceControl = () => setOpenModule("source-control");
  sourceControlOpener.current = openSourceControl;

  // A pick in the Source control panel shows it in the companion for the selected terminal, as the
  // viewed ticket or pull request; the terminal link stays as it was.
  const [companionRequest, setCompanionRequest] = useState<CompanionShowRequest | null>(null);
  const pickForCompanion = (slot: LinkSlotName, ref: LinkRef) => {
    if (!selectedTerminal) return;
    const terminalId = selectedTerminal.id;
    unfoldCompanion();
    setCompanionRequest((prev) => viewRequest(terminalId, slot, ref, (prev?.seq ?? 0) + 1));
  };

  // A pie stroke's ask of the companion's pull request view: show the view for the selected
  // terminal and act on the ask there (#650).
  const askPullRequestView = (pullRequest: PullRequestAsk) => {
    if (!selectedTerminal) return;
    const terminalId = selectedTerminal.id;
    // Bringing up the view after a merge is not the operator asking for it, so it unfolds nothing.
    if (pullRequest.kind !== "merged") unfoldCompanion();
    setCompanionRequest((prev) => ({ terminalId, view: "pull-request", pullRequest, seq: (prev?.seq ?? 0) + 1 }));
  };

  // The reply strip at the foot of every lens: the selected terminal's last question.
  const replyStrip = selectedTerminal && (
    <ReplyStrip
      terminalName={selectedTerminal.name}
      permission={latestPermission(waitingItems, selectedTerminal.id)}
      onAnswer={attentionQueue.answerPermission}
      onShowActivity={() => openActivity(selectedTerminal.id)}
    />
  );

  // Topos works on the selected terminal's folder, and draws the graph of its repository's root.
  const selectedRepository = useMemo(
    () => (selectedTerminal ? terminalRepository(selectedTerminal, projects, projectWorktrees) : null),
    [selectedTerminal, projects, projectWorktrees]
  );
  const selectedFolder = selectedTerminal?.project_path ?? null;
  const toposTarget = useMemo<ToposTarget | null>(
    () => (selectedFolder === null ? null : toposTargetOf(selectedFolder, { projects, projectWorktrees })),
    [selectedFolder, projects, projectWorktrees]
  );
  const toposFile = useToposFile({ dock: toposDock, terminalId: activeTerminalId, own: toposTarget, projects, projectWorktrees });
  // The selected terminal's pull request, read so the pie's Merge shows only while it can merge.
  const selectedPrSlot = selectedTerminal ? linking.linkOf(selectedTerminal)?.pull_request : null;
  const { selected: selectedPr, forget: forgetSelectedPr } = useSelectedPullRequest(
    selectedPrSlot && selectedRepository ? { repoPath: selectedRepository.path, repo: selectedPrSlot.repo, number: selectedPrSlot.number } : null,
    githubChangeSeq
  );
  const selectedPrMergeable = !!selectedPr && canMerge(selectedPr.pr);
  // The Merge undo window (#650), started by the pie's Merge stroke: a countdown toast in the
  // companion, then the merge. With the window Off, the pull request view's confirm step opens.
  const mergeUndo = useMergeUndo(shellPrefs.mergeUndoSeconds, {
    onConfirm: (job: MergeJob) => askPullRequestView({ kind: "confirm-merge", method: job.method }),
    onMerged: (job: MergeJob) => {
      // So the pie offers no second Merge should the read after this one fail.
      forgetSelectedPr();
      onGithubActed(job.location);
      askPullRequestView({ kind: "merged" });
      pipelineReloadOthers.current();
    },
  });
  const pipelineReloadOthers = useRef<() => void>(() => {});
  // The Merge undo window merges the terminal link's own pull request, so the companion shows that
  // one, over a viewed pull request, while the countdown names it.
  const showMerging = (terminalId: string, location: PullRequestLocation) =>
    setPendingView({ terminalId, view: "pull-request", ref: { repo: location.repo, number: location.number } });
  const startMerge = (method: MergeMethod) => {
    if (!selectedTerminal || !selectedPr || !canMerge(selectedPr.pr)) return;
    showMerging(selectedTerminal.id, selectedPr.location);
    mergeUndo.start({ location: selectedPr.location, pr: selectedPr.pr, method });
  };

  // Chord `c`, the palette and the panels' Topos buttons show the Topos view in the companion for
  // the selected terminal, whose own worktree it works on again; with none selected there is no
  // repository to show.
  const openToposView = () => {
    if (selectedTerminal) openToposFor(selectedTerminal.id);
  };
  // Topos for a terminal, which is selected first if it isn't; the companion takes the request once it is.
  const openToposFor = (terminalId: string) => {
    toposFile.release();
    unfoldCompanion();
    if (terminalId === activeTerminalId) {
      setCompanionRequest((prev) => ({ terminalId, view: "topos", seq: (prev?.seq ?? 0) + 1 }));
    } else {
      selectTerminal(terminalId);
      setPendingView({ terminalId, view: "topos" });
    }
    setToposFocus((n) => n + 1);
  };
  toposOpener.current = openToposView;
  // A Topos palette entry (#393) opens the Topos view on its dialog; the count makes a repeat run again.
  const [toposRequest, setToposRequest] = useState<{ kind: ToposRequestKind; seq: number } | null>(null);
  const requestTopos = (kind: ToposRequestKind) => {
    setToposRequest((prev) => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
    openToposView();
  };

  // Picking a terminal anywhere brings the terminals back in front of a stage tab; a tab stays open
  // until closed.
  const openTool = (id: string) => {
    setOpenToolIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    setFrontToolId(id);
  };
  const closeTool = useCallback((id: string) => {
    setOpenToolIds((ids) => ids.filter((open) => open !== id));
    setFrontToolId((front) => (front === id ? null : front));
  }, [setFrontToolId]);
  const openSwarmBuilder = () => openTool(SWARM_BUILDER_TOOL);
  // The Praxis Builder's stage tab (chord `p`). The builder is drawn once and never unmounted, so
  // its drafts and undo histories last while its tab is closed; it lays over its tab's slot.
  const openPraxisBuilder = () => openTool(PRAXIS_BUILDER_TOOL);
  praxisBuilderOpener.current = openPraxisBuilder;
  const closePraxisBuilder = useCallback(() => closeTool(PRAXIS_BUILDER_TOOL), [closeTool]);
  const [builderSlot, setBuilderSlot] = useState<HTMLElement | null>(null);
  const [inspectorSlot, setInspectorSlot] = useState<HTMLElement | null>(null);
  const builderInFront = frontToolId === PRAXIS_BUILDER_TOOL;
  const companionInspector = useMemo<CompanionInspector | null>(
    () => (builderInFront ? { slot: setInspectorSlot } : null),
    [builderInFront]
  );
  // While the builder's tab is in front the panel folds, so the canvas has the stage's width; an
  // icon on the module bar still opens a panel on demand. Leaving the tab brings back the panel it
  // folded, and the companion its view from before.
  const [fold, setFold] = useState<{ inFront: boolean; folded: ModuleId | null }>({ inFront: false, folded: null });
  if (builderInFront !== fold.inFront) {
    setFold({ inFront: builderInFront, folded: builderInFront ? openModule : null });
    setOpenModule(builderInFront ? null : moduleAfterUnfold(fold.folded, openModule));
  }
  const closeSwarmBuilder = useCallback(() => closeTool(SWARM_BUILDER_TOOL), [closeTool]);
  // `select` with the terminals brought back in front of any tool tab
  const inFront = (select: (id: string) => void) => (id: string) => {
    setFrontToolId(null);
    select(id);
  };
  const showTerminal = inFront(selectTerminal);
  useTerminalSelectionRequests(terminals, showTerminal);

  // A companion view for a terminal, once it is the selected one: selecting a terminal in another
  // project lands a moment later, and the companion takes a request only for the selected terminal.
  const [pendingView, setPendingView] = useState<Omit<CompanionShowRequest, "seq"> | null>(null);
  useEffect(() => {
    if (!pendingView || pendingView.terminalId !== activeTerminalId) return;
    setPendingView(null);
    setCompanionRequest((prev) => ({ ...pendingView, seq: (prev?.seq ?? 0) + 1 }));
  }, [pendingView, activeTerminalId]);

  // The Projects panel's ticket pipeline (#651). A ticket picked with no terminal, or a lane's
  // blocker, opens in the companion; picking a terminal leaves it, and so does asking for a view.
  const [companionTicket, setCompanionTicket] = useState<CompanionTicket | null>(null);
  const selectFromPanel = (id: string) => {
    setCompanionTicket(null);
    inFront(setActiveTerminalId)(id);
  };
  // An action card's send creates its worktree or its new terminal and links its terminal through
  // the app's own worktree creation, terminal spawn and launch link, reads a terminal's link as the
  // app holds it, and records a sent card and a sent review in the card store; these change on every render, so
  // the ports call the latest.
  const cardStore = useCardStore(window.localStorage);
  const cardMoves = useRef({ createWorktree, spawnTerminal, recordLaunch, linking, markReviewed: cardStore.markReviewed, markSent: cardStore.markSent });
  cardMoves.current = { createWorktree, spawnTerminal, recordLaunch, linking, markReviewed: cardStore.markReviewed, markSent: cardStore.markSent };
  const cardPorts = useMemo(
    () =>
      appCardPorts({
        createWorktree: async (repoPath, { branch, startPoint, terminalName, prompt }) => {
          const newBranch = true;
          const launchClaude = true;
          const created = await cardMoves.current.createWorktree(repoPath, branch, newBranch, startPoint, launchClaude, { terminalName, prompt });
          return created.terminal;
        },
        createTerminal: (folder, { name, prompt }) =>
          cardMoves.current.spawnTerminal({ project_path: folder, run_kind: "claude", name, initial_prompt: prompt }),
        recordLaunch: (terminal, ticket, pullRequest, by) => cardMoves.current.recordLaunch(terminal, ticket, pullRequest, by),
        linkOf: (terminal) => cardMoves.current.linking.linkOf(terminal),
        markReviewed: (pr) => cardMoves.current.markReviewed(pr),
        markSent: (key) => cardMoves.current.markSent(key),
      }),
    []
  );
  const pipelineMoves = useMemo<PipelineMoves>(
    () => ({
      onOpenTicket: (repoPath, ref) => {
        unfoldCompanion();
        setCompanionTicket((prev) => ({ repoPath, repo: ref.repo, number: ref.number, seq: (prev?.seq ?? 0) + 1 }));
      },
      // A lane's Merge selects its terminal, so the companion follows, then starts the Merge undo
      // window; with the window Off the pull request view's confirm step opens instead.
      onMerge: (terminal, location, pr) => {
        if (!canMerge(pr)) return;
        setCompanionTicket(null);
        setFrontToolId(null);
        setActiveTerminalId(terminal.id);
        if (shellPrefsRef.current.mergeUndoSeconds === 0) {
          unfoldCompanion();
          setPendingView({ terminalId: terminal.id, view: "pull-request", pullRequest: { kind: "confirm-merge", method: DEFAULT_MERGE_METHOD } });
        } else {
          showMerging(terminal.id, location);
          mergeUndoRef.current.start({ location, pr, method: DEFAULT_MERGE_METHOD });
        }
      },
      start: ticketActions,
      onMore: () => setOpenModule("source-control"),
      cardPorts,
      onActed: onGithubActed,
      onOperatorRefresh,
    }),
    // The setters are stable, and the refs carry the latest merge window and its setting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ticketActions, cardPorts, onGithubActed, onOperatorRefresh]
  );
  const shellPrefsRef = useRef(shellPrefs);
  shellPrefsRef.current = shellPrefs;
  const mergeUndoRef = useRef(mergeUndo);
  mergeUndoRef.current = mergeUndo;
  const isWaiting = useCallback((terminal: TerminalInfo) => waitsOnYou(terminalDot(terminal, asking)), [asking]);
  const { pipeline: projectsPipeline, reloadOthers: reloadOtherProjects, laneReads } = useProjectsPipeline(
    terminals,
    projects,
    projectWorktrees,
    linking,
    isWaiting,
    pipelineMoves,
    cardStore,
    { open: openModule === "projects", selected: activeRootRepo, changeSeq: githubChangeSeq, recoverySeq: githubRecoverySeq },
    terminalsLoaded
  );
  pipelineReloadOthers.current = reloadOtherProjects;
  // The heads whose checks each poll asks about. Source control's list does not follow a change while
  // its panel is closed or scrolled past page one; the terminal links' list is read again at each one.
  const [sourceControlPrs, setSourceControlPrs] = useState<PullRequestListRead | null>(null);
  const linkedPrs = openPullRequestsOf(activeRootRepo);
  const activeRepo = repoNameOf(activeRootRepo);
  githubPendingHeads.current = useMemo(
    () => pendingHeads({ path: activeRootRepo, repo: activeRepo }, [linkedPrs, sourceControlPrs], laneReads),
    [activeRootRepo, activeRepo, linkedPrs, sourceControlPrs, laneReads]
  );
  const showCompanionView = (terminalId: string, view: CompanionViewId, entryId?: string) => {
    if (terminalId !== activeTerminalId) showTerminal(terminalId);
    unfoldCompanion();
    setPendingView({ terminalId, view, entryId });
  };
  const openActivity = (terminalId: string, entryId?: string) => showCompanionView(terminalId, "activity", entryId);
  const surfaceTabs = useSurfaceTabs({
    terminals,
    activeProject,
    frontId: frontToolId,
    onFront: setFrontToolId,
    onSelectTerminal: ({ id, project_path }) => {
      if (id !== activeTerminalId || !isSamePath(project_path, activeProject)) selectTerminal(id);
    },
  });
  // A Group chat tab's View the change opens Topos, Quay's view of a folder's working-tree changes, on
  // the room's folder through a terminal in it. The opener is kept stable so the memoised tab isn't
  // drawn again on every render.
  const groupChatChangeOpener = useRef<(folder: string) => void>(() => {});
  groupChatChangeOpener.current = (folder) => {
    const terminalId = changeTerminalOf(terminals, activeTerminalId, folder);
    if (terminalId !== null) openToposFor(terminalId);
  };
  const viewGroupChatChange = useCallback((folder: string) => groupChatChangeOpener.current(folder), []);
  const canViewGroupChatChange = (folder: string) => changeTerminalOf(terminals, activeTerminalId, folder) !== null;
  // A Group chat handoff opens its terminal in the backend; the workspace takes it in and puts it in
  // front, and a handed-off room's line brings it forward again. Kept stable but for the names.
  const groupChatTerminalHooks = useRef({ adoptTerminal, showTerminal });
  groupChatTerminalHooks.current = { adoptTerminal, showTerminal };
  const groupChatTerminalNames = useMemo(() => new Map(terminals.map((t) => [t.id, t.name])), [terminals]);
  // Submit as Machina work orders asks Machina about the room's factory config, and opens Factory
  // config or the work orders a room went to through the openers set once the Workflows panel's
  // data is at hand, below. Kept stable, so the picker asks once per folder.
  const groupChatMachinaOpeners = useRef({ openFactoryConfig: () => {}, openWorkOrders: (_ids: string[]) => {} });
  const groupChatMachina = useMemo<MachinaHandoff>(
    () => ({
      readiness: (folder) => invoke<FactoryInfo>("machina_get_project_info", { projectPath: folder }),
      onOpenFactoryConfig: () => groupChatMachinaOpeners.current.openFactoryConfig(),
      onOpenWorkOrders: (ids) => groupChatMachinaOpeners.current.openWorkOrders(ids),
    }),
    [],
  );
  const groupChatHandoff = useMemo<HandoffWorkspace>(
    () => ({
      machina: groupChatMachina,
      terminalNames: groupChatTerminalNames,
      terminalSize: getGlobalTerminalDimensions,
      onOpened: (terminal) => {
        setFrontToolId(null);
        groupChatTerminalHooks.current.adoptTerminal(terminal);
      },
      onShow: (terminalId) => groupChatTerminalHooks.current.showTerminal(terminalId),
    }),
    [groupChatTerminalNames, groupChatMachina, setFrontToolId],
  );
  // The folders the Projects panel shows for a project, once it has listed the project's worktrees:
  // a Group chat in a worktree missing from them is listed under the project as a removed worktree's
  const groupChatShownFolders = useCallback<ShownFolders>(
    (projectFolder) => {
      const project = projects.find((p) => isSamePath(p.path, projectFolder));
      const worktrees = project && Object.prototype.hasOwnProperty.call(projectWorktrees, project.path) ? projectWorktrees[project.path] : null;
      return project && worktrees ? projectFolders(project.path, worktrees) : null;
    },
    [projects, projectWorktrees],
  );
  // The project the selected folder is part of, which a Group chat started in it records: the folder
  // itself when it is a project, or the project that lists it as a worktree
  const groupChatProject = useMemo(() => {
    const registered = projects.find((p) => isSamePath(p.path, activeProject));
    if (registered) return registered.path;
    return projects.find((p) => projectWorktrees[p.path]?.some((wt) => isSamePath(wt.path, activeProject)))?.path ?? null;
  }, [projects, projectWorktrees, activeProject]);
  const groupChatTabs = useGroupChatTabs({
    activeProject,
    shownFolders: groupChatShownFolders,
    frontId: frontToolId,
    onFront: setFrontToolId,
    onViewChange: viewGroupChatChange,
    canViewChange: canViewGroupChatChange,
    onNewFrom: openNewGroupChat,
    handoff: groupChatHandoff,
  });
  const unreadableRooms = useUnreadableRooms();
  // A terminal row's chip and its pane title's button open one of the terminal's surfaces.
  const openSurface = ({ terminal_id, id, moved }: SurfaceKey & Pick<CompanionShowRequest, "moved">) => {
    if (surfaceTabs.open({ terminal_id, id })) {
      // A lens lies over the stage, and over the tab with it
      companionLens.dismiss();
      dismissTopos();
      setIsRunLensOpen(false);
      return;
    }
    if (openBoard({ terminal_id, id })) {
      showTerminal(terminal_id);
      return;
    }
    if (terminal_id !== activeTerminalId) showTerminal(terminal_id);
    unfoldCompanion();
    setPendingView({ terminalId: terminal_id, view: "surface", surfaceId: id, moved });
  };
  // A surface that its own frame moved is brought into view where it went.
  const openSurfaceRef = useRef(openSurface);
  openSurfaceRef.current = openSurface;
  useEffect(() => onSurfaceRequest((key) => openSurfaceRef.current({ ...key, moved: true })), []);
  // A Waiting on you row selects its terminal; a permission request opens in Activity to answer, and
  // an asking surface in the Surface view or its stage tab. A room item selects the room's folder and
  // brings the room's tab in front on its gate or pause; it selects no terminal of its own. The
  // spend alert opens Token Spend and is marked seen.
  const openWaiting = (item: AttentionItem) => {
    if (item.kind === "spend") {
      spendAlert.acknowledge();
      setIsTokenSpendOpen(true);
      return;
    }
    if (item.kind === "room") {
      const room = waitingRooms.find((r) => r.id === item.roomId);
      if (!room) return;
      // The room's tab comes in front once the stage is on its folder, which is checked first
      if (isSamePath(room.folder, activeProject)) groupChatTabs.reveal(room);
      else void setActiveProject(room.folder).then((opened) => {
          if (opened) groupChatTabs.reveal(room);
        });
      // A lens lies over the stage, and over the tab with it
      companionLens.dismiss();
      dismissTopos();
      setIsRunLensOpen(false);
      return;
    }
    if (!item.terminalId) return;
    if (item.kind === "permission") openActivity(item.terminalId);
    else if (item.kind === "surface") openSurface({ terminal_id: item.terminalId, id: item.surfaceId });
    else showTerminal(item.terminalId);
  };
  const [sessionHistoryRequest, setSessionHistoryRequest] = useState<SessionHistoryRequest | null>(null);
  const openSessionHistory = () => {
    setOpenModule("agents");
    setSessionHistoryRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
  };
  const selectNextWaiting = () => {
    const next = nextWaitingTerminal(terminalStatusRows, activeTerminalId);
    if (next) showTerminal(next);
  };
  const selectPrevWaiting = () => {
    const prev = prevWaitingTerminal(terminalStatusRows, activeTerminalId);
    if (prev) showTerminal(prev);
  };
  const openSelectedActivity = () => {
    if (activeTerminalId) openActivity(activeTerminalId);
  };
  agentOpeners.current = { openSwarmBuilder, openSessionHistory, selectNextWaiting, openActivity: openSelectedActivity };

  // The Workflows panel, and the run or work order picked in it, which the companion's Run view and
  // the run lens show. The engines are read while either the panel or a picked run is on screen.
  const workflowStore = useMemo(() => workflowPrefs(window.localStorage), []);
  const [pinnedWorkflows, setPinnedWorkflows] = useState<string[]>(() => workflowStore.readPins());
  const builderPath = builderProject?.path ?? null;
  const [recentGraphIds, setRecentGraphIds] = useState<string[]>([]);
  useEffect(() => setRecentGraphIds(builderPath ? workflowStore.readRecentGraphs(builderPath) : []), [builderPath, workflowStore]);
  const onGraphOpened = useCallback(
    (projectPath: string, id: string) => {
      workflowStore.graphOpened(projectPath, id);
      if (builderPath && isSamePath(projectPath, builderPath)) setRecentGraphIds(workflowStore.readRecentGraphs(builderPath));
    },
    [workflowStore, builderPath],
  );
  const [picked, setPicked] = useState<{ key: string; source: RunSource } | null>(null);
  const workflowsActive = openModule === "workflows" || picked !== null;
  const workflows = useWorkflowsData({
    active: workflowsActive,
    project: activeProject,
    praxisProject: builderPath,
    recentGraphs: recentGraphIds,
  });
  const archonHealth = useArchonHealth({
    enabled: shellPrefs.statusBar,
    workflowsOnline: workflowsActive ? workflows.data.archon.online : null,
  });
  const systemOne = useSystemOne();
  // The active project's Local-only mark, so the System One item shows what answers for it.
  const activeProjectMark = useProjectMark(activeProject || null).mark;
  const statusBarProjectBranch = useMemo(
    () => activeProjectBranch(activeProject, projects, projectWorktrees),
    [activeProject, projects, projectWorktrees],
  );
  // Keep the active repository's checked-out branch fresh while the status bar is visible.
  useEffect(() => {
    if (!shellPrefs.statusBar || !activeRootRepo) return;
    const refresh = () => {
      if (isWindowShown()) void refreshWorktrees(activeRootRepo);
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    const stopFollowing = onWindowShownChange(refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      stopFollowing();
    };
  }, [shellPrefs.statusBar, activeRootRepo, activeProject, refreshWorktrees]);
  // The picked run as last read, or as it was picked until the engines are read again.
  const pickedSource = picked
    ? (runSources(workflows.data).find((source) => rowOf(source, workflows.now).key === picked.key) ?? picked.source)
    : null;
  // Picking a run shows it in the Run view; a run with its own terminal selects that terminal too.
  const pickRun = (source: RunSource) => {
    setPicked({ key: rowOf(source, workflows.now).key, source });
    unfoldCompanion();
    const terminalId = runTerminalId(source, terminals) ?? activeTerminalId;
    if (terminalId) showCompanionView(terminalId, "run");
  };
  const openRunInBrowser = (source: RunSource) => {
    if (source.engine !== "praxis" || !builderPath) return;
    const projectPath = builderPath;
    void openRunPageOf(source.workflow, source.run.runPageAddress, () => lookupGraphRunPage(projectPath, source.run.workOrderId)).then(
      (problem) => {
        if (problem) void showNotice(problem);
      },
    );
  };
  const openRunLens = () => {
    companionLens.dismiss();
    dismissTopos();
    setIsRunLensOpen(true);
  };
  const [engineFocus, setEngineFocus] = useState<{ seq: number } | null>(null);
  const openWorkflows = () => setOpenModule("workflows");
  const openEngineStrip = () => {
    setOpenModule("workflows");
    setEngineFocus((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
  };
  workflowOpeners.current = {
    openWorkflows,
    openEngineStrip,
  };
  const [archonOpenOn, setArchonOpenOn] = useState<ArchonTab>("dag");
  const openArchonGraph = (tab: ArchonTab = "dag") => {
    setArchonOpenOn(tab);
    setIsArchonGraphOpen(true);
  };
  // A pinned workflow's chip types its `archon workflow run` into a new shell terminal without
  // pressing Enter, so the operator adds the `--message` or `--input` values the workflow takes.
  const typeArchonWorkflow = async (name: string) => {
    const { targetDir, isWorktree } = activePlace;
    const placeArgs = await invoke<string[]>("archon_run_place_args", { folder: targetDir, inPlace: isWorktree });
    const line = commandLine(typedWorkflowArgv(name, placeArgs), shellFor(navigator.userAgent));
    if (line === null) return;
    const terminal = await spawnTerminal({ project_path: targetDir, run_kind: "powershell", name: workflowTerminalName(name) });
    if (terminal) await invoke("write_pty", { terminalId: terminal.id, data: `${line} ` });
  };
  // A spec task's Agent button hands the task to a new Claude Code terminal.
  const startSpecTask = async (task: SpecTask) => {
    const terminal = await spawnTerminal({ project_path: activeProject, run_kind: "claude", name: `task-${task.id}`.slice(0, 24) });
    if (!terminal) return;
    const prompt = `Implement task from ${task.file_name}:${task.line_number}: "${task.title}" using test-driven development.`;
    submitPromptToTerminal(terminal.id, prompt, { awaitStartup: true }).catch(console.error);
  };
  const startActions: StartActions = {
    pinned: pinnedWorkflows,
    onRunWorkflow: (name) => void typeArchonWorkflow(name).catch((err) => void showNotice(`Couldn't start ${name}: ${err}`)),
    onPin: (name) => {
      workflowStore.pin(name);
      setPinnedWorkflows(workflowStore.readPins());
    },
    onUnpin: (name) => {
      workflowStore.unpin(name);
      setPinnedWorkflows(workflowStore.readPins());
    },
    onAgentTask: (task) => void startSpecTask(task).catch(console.error),
    onAllTasks: () => openArchonGraph("sdd"),
    onOpenGraph: (id) => {
      openPraxisBuilder();
      praxisBuilder.current?.openGraph(id);
    },
    onNewWorkOrder: () => openTool(NEW_WORK_ORDER_TOOL),
    onFactoryConfig: () => openTool(FACTORY_CONFIG_TOOL),
  };
  const workOrderCreated = (wo: MachinaWorkOrder) => {
    closeTool(NEW_WORK_ORDER_TOOL);
    setOpenModule("workflows");
    void workflows.refresh();
    pickRun({ engine: "factory", workOrder: wo });
  };
  groupChatMachinaOpeners.current = {
    openFactoryConfig: () => openTool(FACTORY_CONFIG_TOOL),
    // The panel lists every work order; the first of the room's is picked into the Run view
    openWorkOrders: (ids) => {
      setOpenModule("workflows");
      const first = workflows.data.factory.workOrders.find((wo) => wo.id === ids[0]);
      if (first) pickRun({ engine: "factory", workOrder: first });
      void workflows.refresh();
    },
  };
  const companionRun = pickedSource && picked
    ? {
        key: picked.key,
        undecided: rowOf(pickedSource, workflows.now).decision !== null,
        content: (
          <RunView
            key={picked.key}
            source={pickedSource}
            now={workflows.now}
            onChanged={() => void workflows.refresh()}
            onOpenLens={openRunLens}
            onOpenInBrowser={() => openRunInBrowser(pickedSource)}
          />
        ),
      }
    : null;

  const STAGE_TOOLS: Record<string, Omit<StageTool, "id">> = {
    [SWARM_BUILDER_TOOL]: {
      label: "Swarm builder",
      icon: <Zap className="w-3.5 h-3.5 text-[#d29922]" />,
      content: (
        <SwarmBuilder
          activeProject={activeProject}
          onClose={closeSwarmBuilder}
          onLaunchSwarm={launchSwarm}
          savedSwarms={savedSwarms}
          onSaveSwarm={saveSwarm}
          onRemoveSwarm={removeSwarm}
        />
      ),
    },
    [NEW_WORK_ORDER_TOOL]: {
      label: "New work order",
      icon: <Cpu className="w-3.5 h-3.5 text-[#58a6ff]" />,
      content: (
        <NewWorkOrderTab
          activeProject={activeProject}
          workOrders={workflows.data.factory.workOrders}
          onCreated={workOrderCreated}
          onClose={() => closeTool(NEW_WORK_ORDER_TOOL)}
          onOpenConfig={() => openTool(FACTORY_CONFIG_TOOL)}
        />
      ),
    },
    [PRAXIS_BUILDER_TOOL]: {
      label: "Praxis Builder",
      icon: <CanvasHandlesIcon className="w-3.5 h-3.5" />,
      // The slot the builder lays over; the builder itself is drawn below, never unmounted.
      content: <div ref={setBuilderSlot} data-praxis-builder-slot className="flex-1 min-h-0" />,
    },
    [FACTORY_CONFIG_TOOL]: {
      label: "Factory config",
      icon: <FileCode2 className="w-3.5 h-3.5 text-[#58a6ff]" />,
      content: <FactoryConfigTab activeProject={activeProject} />,
    },
  };
  const stageTools: StageTool[] = openToolIds.flatMap((id) => (STAGE_TOOLS[id] ? [{ id, ...STAGE_TOOLS[id] }] : []));
  const allStageTools = [...stageTools, ...surfaceTabs.tools, ...groupChatTabs.tools];
  // Coming back to a folder brings back the tab that was in front there, while it is still open.
  useFrontByFolder(stageFront, { folder: activeProject, toolIds: allStageTools.map((tool) => tool.id) });

  const companionActivity = useMemo<CompanionActivity>(
    () => ({ events, messages: trailMessages, waiting: waitingItems, permissionsRead: attentionQueue.permissionsRead, answer: attentionQueue.answerPermission }),
    [events, trailMessages, waitingItems, attentionQueue.permissionsRead, attentionQueue.answerPermission]
  );

  // Chords `t` and `$` open the Project panel on This project. Chord `u` opens the Settings dialog
  // on Check for updates, and a link to the Connect row opens Settings on Connections.
  const [projectFocus, setProjectFocus] = useState<ProjectPanelFocus | null>(null);
  const openProjectPanel = useCallback((target: ProjectPanelFocus["target"]) => {
    setOpenModule("project");
    setProjectFocus((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }));
  }, []);
  const [settingsState, setSettingsState] = useState<{
    open: boolean;
    focus: SettingsFocusRequest | null;
    seq: number;
  }>({ open: false, focus: null, seq: 0 });
  const openSettings = useCallback(
    () => setSettingsState((prev) => ({ ...prev, open: true, focus: null })),
    []
  );
  const closeSettings = useCallback(
    () => setSettingsState((prev) => ({ ...prev, open: false, focus: null })),
    []
  );
  const toggleSettings = useCallback(
    () => setSettingsState((prev) => ({ ...prev, open: !prev.open, focus: null })),
    []
  );
  const openSettingsOn = useCallback(
    (target: SettingsFocusRequest["target"]) =>
      setSettingsState((prev) => {
        const seq = prev.seq + 1;
        return { open: true, focus: { target, seq }, seq };
      }),
    []
  );
  settingsToggler.current = toggleSettings;
  projectOpeners.current = {
    openThisProject: () => openProjectPanel("this-project"),
    openCheckForUpdates: () => openSettingsOn("check-for-updates"),
  };
  useEffect(() => onConnectRowAsked(() => openSettingsOn("connect-antigravity")), [openSettingsOn]);
  const openUpdateModal = () => setIsUpdateModalOpen(true);

  // The palette's three most recent commands, which the pie's Palette slices copy and run (#649).
  const recentCommandStore = useMemo(() => recentCommands(window.localStorage), []);
  const [recentPaletteCommands, setRecentPaletteCommands] = useState<RecentPaletteCommand[]>(() => recentCommandStore.read());
  const paletteRunner = useRef<((id: string) => boolean) | null>(null);
  // Every pie stroke chosen with the pointer, kept so overshoot between neighbouring parents can be
  // checked in use; a second-ring pick near a neighbouring parent is also written to the console.
  const strokeLog = useMemo(() => pieStrokeLog(window.localStorage), []);
  const logPieStroke = (record: PieStrokeRecord) => {
    strokeLog.add(record);
    if (record.neighbour) console.info("[pie] second-ring pick near a neighbouring parent", record);
  };
  const newTerminalOf = (runKind: RunKind) => spawnTerminal({ project_path: activeProject, run_kind: runKind, name: runKind });

  // A pie stroke (#648, #649, #650). N, NE, E, S and W and their second-ring slices act on the
  // selected terminal and its pull request; the diagonals on the terminal, row or companion pull
  // request the pie opened over.
  const runPieStroke = (choice: PieChoice, target: PieTarget) => {
    const terminalId = pieTerminalId(target);
    switch (choice.action) {
      case "next-wait":
        return selectNextWaiting();
      case "prev-wait":
        return selectPrevWaiting();
      case "waiting-list":
        // The Agents panel opens on Waiting on you, which lists every terminal waiting on the operator.
        return setOpenModule("agents");
      case "split-side":
        return void splitHorizontal();
      case "split-stack":
        return void splitVertical();
      case "split-grid":
        return void splitGrid();
      case "palette-command":
        paletteRunner.current?.(choice.commandId);
        return;
      case "new-claude":
        return void newTerminalOf("claude");
      case "new-codex":
        return void newTerminalOf("codex");
      case "new-pwsh":
        return void newTerminalOf("powershell");
      case "split":
        return void splitHorizontal();
      case "palette":
        return setIsCommandPaletteOpen(true);
      case "new-term":
        return openNewTerminal();
      case "zoom":
        if (!terminalId) return;
        showTerminal(terminalId);
        return toggleZoom();
      case "find":
        if (terminalId) requestTerminal(terminalId, "find");
        return;
      case "rename":
        if (!terminalId) return;
        // Over a row, its own rename box; a module bar row, or a row of a collapsed project, has none, so the pane header's opens.
        if (target.surface === "panel" && requestTerminal(terminalId, "rename", "row")) return;
        showTerminal(terminalId);
        requestTerminal(terminalId, "rename");
        return;
      case "show-in-pane":
        if (terminalId) showTerminal(terminalId);
        return;
      case "open-folder": {
        const folder = pieFolder(target);
        if (folder) revealInExplorer(folder);
        return;
      }
      case "agents-panel":
        return setOpenModule("agents");
      case "merge":
      case "merge-squash":
      case "merge-commit":
      case "merge-rebase":
        return startMerge(MERGE_STROKE_METHOD[choice.action]);
      case "diff-lens":
        diffLensOpener.current?.();
        return;
      case "comment":
        return askPullRequestView({ kind: "comment" });
      case "checks":
        return askPullRequestView({ kind: "checks" });
    }
  };

  const openLogsFolder = () => {
    invoke("open_logs_folder").catch((err) => void showNotice(`Failed to open the logs folder: ${err}`));
  };

  return (
    <ChordPrefixContext.Provider value={shellPrefs.chordPrefix}>
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0d1117] text-[#c9d1d9]">
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
      <ModuleBar
        openModule={openModule}
        onOpenModule={setOpenModule}
        panelId={modulePanelId}
        palette={shellPrefs.piePalette}
        onOpenPalette={() => setIsCommandPaletteOpen(true)}
        onOpenSettings={openSettings}
        renderTerminalList={(maxHeight) => (
          <TerminalStatusList
            rows={terminalStatusRows}
            maxHeight={maxHeight}
            selectedTerminalId={activeTerminalId}
            onSelectTerminal={showTerminal}
            onOpenProjects={() => setOpenModule("projects")}
          />
        )}
        waitingCount={waitingItems.length}
        openPrCount={openPrCount}
        spendTodayUsd={spendTodayUsd}
        onOpenSpend={shellPrefs.statusBar ? undefined : () => setIsTokenSpendOpen(true)}
      />
      <ModulePanel
        id={modulePanelId}
        openModule={openModule}
        panels={{
          projects: (
            <ProjectsPanel
              projects={projects}
              activeProject={activeProject}
              unsavedPraxisProjects={praxisUnsaved}
              terminals={terminals}
              activeTerminalId={activeTerminalId}
              bridgePort={bridgePort}
              projectWorktrees={projectWorktrees}
              claudeStats={claudeStats}
              onSelectTerminal={selectFromPanel}
              onCloseTerminal={(id) => killTerminal(id)}
              onNewTerminal={openNewTerminal}
              onSelectProject={(path) => setActiveProject(path)}
              onAddProject={() => setIsAddProjectOpen(true)}
              onRemoveProject={removeProjectAndHistories}
              onReorderProjects={reorderProjects}
              onSetProjectHidden={setProjectHidden}
              liveRoomCount={(folders) => groupChatTabs.liveRoomsIn(folders).length}
              onRenameTerminal={renameTerminal}
              onOpenSettings={(proj) => openWorkspaceSettings(proj)}
              onOpenSwarm={openSwarmBuilder}
              onOpenNewWorktree={openNewWorktree}
              onRemoveWorktree={handleRemoveWorktree}
              removalNote={(folders) => removalWords(groupChatTabs.liveRoomsIn(folders))}
              onOpenTopos={openToposView}
              onOpenInVsCode={handleOpenInVsCode}
              onRelaunchTerminal={relaunchTerminal}
              onToggleTerminalAsk={toggleTerminalLiveMode}
              onOpenSurface={openSurface}
              pipeline={projectsPipeline}
            />
          ),
          "source-control": (
            <SourceControlPanel
              isOpen={openModule === "source-control"}
              repoPath={activeRootRepo}
              repoName={activeRootRepoName}
              pickTarget={selectedTerminal?.name ?? null}
              onPick={pickForCompanion}
              onOpenTopos={openToposView}
              onOpenDiffs={openRepoDiffs}
              onOpenPrePrAudit={openPrePrAudit}
              onResolveConflicts={handleResolvePrConflicts}
              onRefresh={() => {
                setOpenPrCountSeq((n) => n + 1);
                onOperatorRefresh();
              }}
              changeSeq={githubChangeSeq}
              pollMarker={githubPollMarker}
              onPullRequestsRead={setSourceControlPrs}
            />
          ),
          agents: (
            <AgentsPanel
              isOpen={openModule === "agents"}
              project={activeProject}
              terminals={terminals}
              messages={trailMessages}
              waiting={waitingItems}
              droppedPermissionCount={attentionQueue.droppedPermissionCount}
              selectedTerminalId={activeTerminalId}
              sessionHistoryRequest={sessionHistoryRequest}
              onSelectTerminal={showTerminal}
              onOpenWaiting={openWaiting}
              onOpenReply={(terminalId, messageId) => openActivity(terminalId, messageEntryId(messageId))}
              savedSwarms={savedSwarms}
              onLaunchSwarm={(preset) => void launchSwarm(preset)}
              onOpenSwarmBuilder={openSwarmBuilder}
              onNewGroupChat={() => openNewGroupChat()}
              groupChats={{
                rows: groupChatRows(
                  groupChatTabs.rooms,
                  unreadableRooms.unreadable,
                  activeProject,
                  Date.now(),
                  (id) => groupChatTerminalNames.get(id) ?? null,
                  groupChatShownFolders,
                ),
                onOpen: (roomId) => {
                  const room = groupChatTabs.rooms.find((r) => r.id === roomId);
                  if (room) groupChatTabs.open(room);
                },
                onOpenFolder: revealInExplorer,
                onDelete: async (roomId) => {
                  await deleteRoomRecord(roomId);
                  unreadableRooms.forget(roomId);
                  groupChatTabs.forget(roomId);
                },
              }}
              onResumeSession={(sessionId, projectPath) => void resumeSession(sessionId, projectPath)}
            />
          ),
          workflows: (
            <WorkflowsPanel
              data={workflows.data}
              now={workflows.now}
              pickedKey={picked?.key ?? null}
              engineFocus={engineFocus}
              onPickRun={pickRun}
              onRefresh={() => void workflows.refresh()}
              onOpenInBrowser={openRunInBrowser}
              start={startActions}
            />
          ),
          project: (
            <ProjectPanel
              projectName={activeProjectObj?.name ?? null}
              hasProject={activeProject !== ""}
              focusRequest={projectFocus}
              // A worktree's settings are its project's, so the selected worktree resolves to its root repo.
              onOpenWorkspaceSettings={() => openWorkspaceSettings(activeRootRepo)}
              onOpenInVsCode={() => void handleOpenInVsCode(activeProject)}
            />
          ),
        }}
      />

      {/* Main Workspace Stage, with a lens over it when one is open */}
      <div className="relative flex-1 min-w-0 h-full flex">
      <Stage
        terminals={terminals}
        activeProject={activeProject}
        noProjectReason={noProjectReason}
        activeTerminalId={activeTerminalId}
        primaryTerminalId={primaryTerminalId}
        secondaryTerminalId={secondaryTerminalId}
        gridTerminalIds={gridTerminalIds}
        layout={layout}
        focusedPane={focusedPane}
        splitRatio={splitRatio}
        zoomedFromLayout={zoomedFromLayout}
        activeTool={currentTool}
        onSelectTerminal={showTerminal}
        onSelectPane={focusPane}
        onSwitchPaneTerminal={switchPaneTerminal}
        onSetLayout={setLayout}
        onSetSplitRatio={setSplitRatio}
        onToggleZoom={toggleZoom}
        onUnsplit={unsplit}
        onSplitHorizontal={splitHorizontal}
        onSplitVertical={splitVertical}
        onSplitGrid={splitGrid}
        onNewTerminal={() => openNewTerminal()}
        onToggleLiveMode={toggleTerminalLiveMode}
        onRelaunchTerminal={relaunchTerminal}
        onRenameTerminal={renameTerminal}
        onCloseTerminal={(id) => killTerminal(id)}
        onOpenSurface={openSurface}
        terminalMark={(terminal, isVisible) =>
          isVisible && terminal.claude_status !== "exited" && <CannotShowMark terminalId={terminal.id} kind={terminal.run_kind} />
        }
        terminalNote={(terminal, isVisible) =>
          terminal.run_kind === "antigravity" && (
            <ConnectNote terminalId={terminal.id} shown={isVisible && terminal.claude_status !== "exited"} />
          )
        }
        tools={allStageTools}
        frontToolId={frontToolId}
        onSelectTool={(id) => {
          if (!surfaceTabs.select(id) && !groupChatTabs.select(id)) setFrontToolId(id);
        }}
        onCloseTool={(id) => {
          if (!surfaceTabs.close(id) && !groupChatTabs.close(id)) closeTool(id);
        }}
        earlierTabs={surfaceTabs.earlier}
        companion={companionToggle}
      />
      {diffLens && selectedTerminal && (
        <DiffLens
          key={`${diffLens.repoPath}|${diffLens.repo ?? ""}#${diffLens.number}`}
          target={diffLens}
          onClose={companionLens.dismiss}
          changeSeq={githubChangeSeq}
          onOperatorRefresh={onOperatorRefresh}
          replyStrip={replyStrip}
        />
      )}
      {isRunLensOpen && picked && pickedSource && (
        <RunLens
          key={picked.key}
          source={pickedSource}
          now={workflows.now}
          terminalId={activeTerminalId ?? ""}
          projectPath={builderPath ?? activeProject}
          archonOnline={workflows.data.archon.online === true}
          workflows={workflows.data.archon.workflows}
          terminals={terminals}
          onChanged={() => void workflows.refresh()}
          onSelectTerminal={showTerminal}
          onSpawnTerminal={spawnTerminal}
          replyStrip={replyStrip}
          onClose={() => setIsRunLensOpen(false)}
        />
      )}
      {toposDock.wide && selectedTerminal && (
        <ToposLens
          dock={toposDock}
          terminalId={selectedTerminal.id}
          title={toposFile.target ? `Topos · ${toposFile.target.name}` : "Topos"}
          replyStrip={replyStrip}
        />
      )}
      {/* The Merge undo toast, at the window's corner while the companion it shows in is folded (#861) */}
      {companionFolded && (
        <div className="absolute right-0 bottom-0 z-40 w-[340px] max-w-full">
          <MergeUndoToast undo={mergeUndo} />
        </div>
      )}
      </div>

      <Companion
        folded={companionFolded}
        selectedTerminal={selectedTerminal}
        projects={projects}
        projectWorktrees={projectWorktrees}
        views={COMPANION_VIEWS}
        prefs={companionStore}
        linking={linking}
        lens={diffLensControl}
        ticketActions={ticketActions}
        github={githubFollow}
        topos={toposDock.companion}
        activity={companionActivity}
        showRequest={companionRequest}
        run={companionRun}
        inspector={companionInspector}
        toast={companionFolded ? null : <MergeUndoToast undo={mergeUndo} />}
        ticket={companionTicket}
        onShowTicket={(ref) =>
          companionTicket && pipelineMoves.onOpenTicket(companionTicket.repoPath, ref)
        }
      />
      </div>

      {/* The one place GitHub polling speaks to a screen reader; it stays while the status bar is hidden. */}
      <p role="status" className="sr-only">
        {githubPollAnnouncement}
      </p>
      {shellPrefs.statusBar && (
        <StatusBar
          projectBranch={statusBarProjectBranch}
          waitingCount={waitingItems.length}
          spendTodayUsd={spendTodayUsd}
          dailyLimitUsd={shellPrefs.dailySpendLimitUsd}
          spendAllTimeUsd={claudeStats?.total_cost_usd ?? null}
          archon={archonHealth}
          githubTrouble={pollTrouble(githubPollMarker)}
          systemOne={systemOneStatusFrom(systemOne, isMarked(activeProjectMark))}
          soundChime={shellPrefs.soundChime}
          onSetSoundChime={(on) => setShellPref("soundChime", on)}
          onOpenProjects={() => setOpenModule("projects")}
          onOpenBranch={() => (selectedTerminal ? openToposView() : setOpenModule("source-control"))}
          onOpenSourceControl={() => setOpenModule("source-control")}
          onOpenAgents={() => setOpenModule("agents")}
          onOpenWorkflows={openEngineStrip}
          onOpenSpend={() => setIsTokenSpendOpen(true)}
          onOpenSystemOne={() => openSettingsOn("system-one")}
          onHide={() => setShellPref("statusBar", false)}
        />
      )}

      {/* The pie menu, opened at the pointer per surface: middle-click, Alt+Right-click, and plain right-click on the companion, empty stage and module bar */}
      <PieMenuHost
        palette={shellPrefs.piePalette}
        labelOutline={shellPrefs.pieLabelOutline}
        displayDelayMs={shellPrefs.pieDisplayDelayMs}
        recentCommands={recentPaletteCommands}
        mergeable={selectedPrMergeable}
        onChoose={runPieStroke}
        onStroke={logPieStroke}
      />

      {/* Global Command Palette (Ctrl+Shift+P anywhere, Ctrl+K outside a terminal) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        projects={projects}
        activeProject={activeProject}
        terminals={terminals}
        activeTerminalId={activeTerminalId}
        projectWorktrees={projectWorktrees}
        onSelectProject={(p) => setActiveProject(p)}
        // Selecting a terminal in another project switches to it, with that project's folder checked first
        onSelectTerminal={(id) => showTerminal(id)}
        onSetLayout={setLayout}
        onToggleZoom={toggleZoom}
        companion={companionToggle}
        onFocusNextPane={focusNextPane}
        onNewTerminal={(runKind) => {
          if (runKind) {
            spawnTerminal({
              project_path: activeProject,
              run_kind: runKind,
              name: runKind,
            });
          } else {
            openNewTerminal();
          }
        }}
        onOpenWorkspaceSettings={() => openWorkspaceSettings(activeProject)}
        onOpenSettings={openSettings}
        onOpenSwarmBuilder={openSwarmBuilder}
        onLaunchSwarmPreset={launchSwarm}
        savedSwarms={savedSwarms}
        onOpenActionLog={() => setIsActionLogOpen(true)}
        onBroadcast={() => setIsBroadcastOpen(true)}
        onOpenActivity={openSelectedActivity}
        onOpenDiffInspector={openRepoDiffs}
        onOpenNewWorktree={() => openNewWorktreeModal(activeRootRepo)}
        onOpenSourceControl={openSourceControl}
        onOpenPrePrAudit={openPrePrAudit}
        onOpenSessionHistory={openSessionHistory}
        onOpenAttentionQueue={() => setOpenModule("agents")}
        onSelectNextWaiting={selectNextWaiting}
        onOpenTokenSpend={() => setIsTokenSpendOpen(true)}
        onOpenArchonGraph={() => openArchonGraph()}
        onOpenWorkflows={openWorkflows}
        onNewWorkOrder={() => openTool(NEW_WORK_ORDER_TOOL)}
        onOpenFactoryConfig={() => openTool(FACTORY_CONFIG_TOOL)}
        onOpenPraxisBuilder={openPraxisBuilder}
        onNewGroupChat={() => openNewGroupChat()}
        onOpenTopos={openToposView}
        onOpenLogsFolder={openLogsFolder}
        onOpenInVsCode={handleOpenInVsCode}
        toposTarget={toposTarget}
        onToposRequest={requestTopos}
        onCheckForUpdates={openUpdateModal}
        shellPrefs={shellPrefs}
        onSetShellPref={setShellPref}
        onToggleLiveMode={
          activeTerminalId
            ? () => {
                const term = terminals.find((t) => t.id === activeTerminalId);
                if (term) toggleTerminalLiveMode(term.id, term.live_mode);
              }
            : undefined
        }
        onAddProject={() => setIsAddProjectOpen(true)}
        onRanCommand={(command) => setRecentPaletteCommands(recentCommandStore.ran(command))}
        runnerRef={paletteRunner}
      />

      {/* Project Settings Modal (Env Vars & Default Launch Flags) */}
      <WorkspaceSettingsModal
        isOpen={isWorkspaceSettingsOpen}
        project={activeProjectObj}
        onClose={closeWorkspaceSettings}
        onSave={async (path, envVars, defaultFlags) => {
          await updateProjectSettings(path, envVars, defaultFlags);
        }}
      />

      {/* Visual Diff & File Change Inspector Drawer */}
      <DiffViewerDrawer
        isOpen={isDiffInspectorOpen}
        onClose={() => setIsDiffInspectorOpen(false)}
        events={events}
        terminals={terminals}
        activeTerminalId={activeTerminalId}
      />

      {/* The notice for a permission answer that reached no agent */}
      <AttentionSurfaces queue={attentionQueue} terminals={terminals} />

      {/* Broadcast to all agents, from the palette */}
      <BroadcastDialog isOpen={isBroadcastOpen} project={activeProject} onClose={() => setIsBroadcastOpen(false)} />
      <NewGroupChatDialog
        from={groupChatFrom}
        isOpen={isNewGroupChatOpen}
        folder={activeProject}
        projectFolder={groupChatProject}
        onClose={() => setIsNewGroupChatOpen(false)}
        onStarted={groupChatTabs.open}
        onOpenRoom={groupChatTabs.open}
      />
      <GroupChatNotice text={groupChatTabs.notice} />
      {projectRefusal && (
        <ProjectRefusalNotice
          key={projectRefusal.path}
          refusal={projectRefusal}
          onRemove={async (path) => {
            const note = removalWords(groupChatTabs.liveRoomsIn(projectFolders(path, projectWorktrees[path] ?? [])));
            if (!(await confirmProjectRemoval(projectRefusal.name, note))) return undefined;
            return removeProjectAndHistories(path);
          }}
          onDismiss={dismissProjectRefusal}
        />
      )}

      {/* Open Project Dialog */}
      <OpenProjectDialog
        isOpen={isAddProjectOpen}
        onClose={() => setIsAddProjectOpen(false)}
        projects={projects}
        onAddProject={addProject}
        onSelectProject={(path) => setActiveProject(path)}
        onShowProject={(path) => setProjectHidden(path, false)}
      />

      {/* New Terminal Dialog (Ctrl+Shift+B n) */}
      <NewTerminalModal
        isOpen={isNewTerminalOpen}
        projectPath={activeProject}
        onClose={() => setIsNewTerminalOpen(false)}
        onSpawn={spawnTerminal}
      />

      {/* Action Log Drawer */}
      <ActionLogDrawer
        isOpen={isActionLogOpen}
        terminalId={activeTerminalId}
        events={currentEvents}
        allEvents={events}
        onClose={() => setIsActionLogOpen(false)}
      />

      {/* Worktree removal refused by git: show its error and offer Remove anyway */}
      <RemoveWorktreeDialog
        prompt={worktreeRemovalPrompt}
        onCancel={() => setWorktreeRemovalPrompt(null)}
        onRemoveAnyway={async ({ repoPath, worktreePath }) => {
          await removeWorktree(repoPath, worktreePath, true);
          setWorktreeRemovalPrompt(null);
        }}
      />

      {/* Git Worktree Creation Modal (Ctrl+Shift+B w) */}
      <NewWorktreeModal
        isOpen={isNewWorktreeOpen}
        repoPath={worktreeModalTarget?.repoPath || activeRootRepo}
        projectName={worktreeModalTarget?.projectName || activeProjectObj?.name || "Repo"}
        suggestedIssueNumber={worktreeModalTarget?.suggestedIssueNumber}
        onClose={() => setIsNewWorktreeOpen(false)}
        onCreate={async (branch, newBranch, baseBranch, launchClaude) => {
          const fromIssue = worktreeModalTarget?.suggestedIssueNumber;
          const { terminal } = await createWorktree(
            worktreeModalTarget?.repoPath || activeRootRepo,
            branch,
            newBranch,
            baseBranch,
            launchClaude
          );
          // A worktree created from an issue launches its terminal with that ticket as a launch fact
          if (terminal && fromIssue) recordLaunch(terminal, fromIssue);
        }}
      />

      {/* Pre-PR Audit Gate Modal (Ctrl+Shift+B a) */}
      <PrePrAuditModal
        isOpen={isAuditModalOpen}
        projectPath={activeRootRepo}
        projectName={activeProjectObj?.name || "Repo"}
        onClose={() => setIsAuditModalOpen(false)}
        onFixWithClaude={handleFixAuditWithClaude}
      />

      {/* Settings Dialog (Ctrl+,, module bar, palette) */}
      <SettingsDialog
        isOpen={settingsState.open}
        onClose={closeSettings}
        prefs={shellPrefs}
        onSetPref={setShellPref}
        spendTodayUsd={spendTodayUsd}
        appVersion={APP_CURRENT_VERSION}
        connectRow={
          <AntigravityRow
            openRequest={
              settingsState.focus?.target === "connect-antigravity" ? settingsState.focus.seq : undefined
            }
          />
        }
        systemOneSection={<SystemOneSettings snapshot={systemOne} />}
        focusRequest={settingsState.focus}
        onOpenTokenSpend={() => setIsTokenSpendOpen(true)}
        onOpenLogsFolder={openLogsFolder}
        onCheckForUpdates={openUpdateModal}
        onTestCompletionChime={playTurnCompletedChime}
        onTestAttentionChime={playAttentionChime}
      />

      {/* Token spend window, from the Settings dialog, the module bar's spend ticker and the palette */}
      <TokenSpendModal
        isOpen={isTokenSpendOpen}
        stats={claudeStats}
        onRefresh={refreshClaudeStats}
        onClose={() => setIsTokenSpendOpen(false)}
      />

      {/* Archon & SDD Spec Graph Inspector Modal, from the palette and Start's All tasks and ADRs */}
      <ArchonGraphModal
        isOpen={isArchonGraphOpen}
        openOn={archonOpenOn}
        activeProject={activeProject}
        terminals={terminals}
        activeTerminalId={activeTerminalId}
        onClose={() => setIsArchonGraphOpen(false)}
        onSelectTerminal={selectTerminal}
        onSpawnTerminal={spawnTerminal}
      />

      {/* Praxis Builder (Ctrl+Shift+B p), over its stage tab's slot while the tab is in front:
          hidden, never unmounted, otherwise. Its inspector draws in the companion's Inspector view. */}
      <SlotLayer slot={builderInFront ? builderSlot : null} layerClass="z-30 flex" data={{ "data-praxis-builder-layer": true }}>
      <PraxisBuilder
        ref={praxisBuilder}
        isOpen={builderInFront}
        inspectorSlot={builderInFront ? inspectorSlot : undefined}
        project={builderProject}
        onClose={closePraxisBuilder}
        onAddProject={() => setIsAddProjectOpen(true)}
        onUnsavedProjectsChange={onPraxisUnsavedChange}
        onRunInTerminal={runInPraxisTerminal}
        onGraphOpened={onGraphOpened}
      />
      </SlotLayer>

      {/* Topos git cockpit (Ctrl+Shift+B c), over the companion's Topos view or in the Topos lens:
          hidden, never unmounted, when neither shows */}
      <ToposLayer dock={toposDock}>
        <Topos
          isOpen={toposDock.placement !== null}
          wide={toposDock.placement === "lens"}
          focusKey={toposFocus}
          project={toposFile.target}
          terminals={terminals}
          onOpenTerminal={openToposTerminal}
          onNewAgent={startToposAgent}
          onShowWorktree={showToposWorktree}
          onRunInTerminal={runInToposTerminal}
          request={toposRequest}
          fileRequest={toposFile.request}
        />
      </ToposLayer>

      {/* Global Live A2A Dispatch HUD & Swarm Broadcast Toasts */}
      <A2AToast
        terminals={terminals}
        onSelectTerminal={selectTerminal}
      />

      {/* Software Update Checker & Installer Modal, from the Settings dialog's Check for updates and the palette */}
      <UpdateModal
        isOpen={isUpdateModalOpen}
        onClose={() => setIsUpdateModalOpen(false)}
        initialUpdate={detectedUpdate}
      />

      {/* VS Code Launch/Focus Error Toast */}
      {vscodeError && (
        <div
          role="alert"
          className={`fixed ${shellPrefs.statusBar ? "bottom-9" : "bottom-4"} right-4 max-w-md bg-[#161b22] border border-[#f85149] text-white p-3 rounded-lg shadow-xl z-50 flex items-start gap-2.5 animate-in fade-in slide-in-from-bottom-2`}
        >
          <AlertCircle className="w-5 h-5 text-[#f85149] shrink-0 mt-0.5" />
          <div className="flex-1 text-xs">
            <div className="font-semibold text-[#f85149]">VS Code Error</div>
            <div className="text-[#c9d1d9] mt-0.5">{vscodeError}</div>
          </div>
          <button
            onClick={() => setVscodeError(null)}
            className="text-[#8b949e] hover:text-white p-0.5"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
    </ChordPrefixContext.Provider>
  );
}

export default App;
