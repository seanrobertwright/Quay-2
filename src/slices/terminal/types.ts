export const RUN_KINDS = [
  "claude",
  "antigravity",
  "codex",
  "pi",
  "gemini",
  "grok",
  "aider",
  "kiro",
  "copilot",
  "opencode",
  "pig",
  "powershell",
  "command",
  "archon",
] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export function isAgentRunKind(kind?: RunKind | string | null): boolean {
  return (
    kind === "claude" ||
    kind === "antigravity" ||
    kind === "codex" ||
    kind === "pi" ||
    kind === "gemini" ||
    kind === "grok" ||
    kind === "aider" ||
    kind === "kiro" ||
    kind === "copilot" ||
    kind === "opencode" ||
    kind === "pig" ||
    kind === "archon"
  );
}
/**
 * What a control that restarts a terminal's process is called: "Relaunch agent" on an agent
 * terminal, plain "Relaunch" on a shell, which has no agent. The terminal menu and the Projects panel
 * row's relaunch button both use it.
 */
export function relaunchLabel(kind?: RunKind | string | null): "Relaunch agent" | "Relaunch" {
  return isAgentRunKind(kind) ? "Relaunch agent" : "Relaunch";
}
/**
 * Each CLI's level on the A2A bus. Mirrors `RunKind::bus_level` in the backend, which
 * decides how Quay treats a message; a run kind in none of these lists is not a peer.
 * Each list stays on one line: the backend's `bus_levels_match_the_frontend` test reads it.
 */
export const FULL_PEER_RUN_KINDS = ["claude", "codex", "opencode", "pig"] as const satisfies readonly RunKind[];
export const RESPONDER_RUN_KINDS = ["antigravity"] as const satisfies readonly RunKind[];
export const LISTENER_RUN_KINDS = ["pi", "gemini", "grok", "aider", "kiro", "copilot"] as const satisfies readonly RunKind[];
export type BusLevel = "full peer" | "responder" | "listener";

/**
 * The run kinds whose turn end Quay sees. Mirrors `RunKind::reports_turn_end` in the backend.
 * Kept on one line: the backend's `turn_end_run_kinds_match_the_frontend` test reads it.
 */
export const TURN_END_RUN_KINDS = ["claude", "antigravity", "codex", "opencode", "pig"] as const satisfies readonly RunKind[];

/**
 * The run kinds whose CLI never asks before a tool call, so they get no Skip and Ask toggle
 * and always run as Skip. Mirrors `RunKind::never_asks_before_tools` in the backend.
 * Kept on one line: the backend's `never_asks_run_kinds_match_the_frontend` test reads it.
 */
export const NEVER_ASKS_RUN_KINDS = ["pi", "pig"] as const satisfies readonly RunKind[];

/** Whether the CLI never asks before a tool call. */
export function neverAsksBeforeTools(kind?: RunKind | string | null): boolean {
  return (NEVER_ASKS_RUN_KINDS as readonly unknown[]).includes(kind);
}

/**
 * Whether a terminal of this run kind can switch between Skip and Ask: an agent whose CLI asks
 * before tool calls. The pane header's Skip/Ask pill and the terminal menu's Ask toggle show
 * under this rule.
 */
export function offersAskToggle(kind?: RunKind | string | null): boolean {
  return isAgentRunKind(kind) && !neverAsksBeforeTools(kind);
}

/**
 * The run kinds that report through a plugin or extension that may stay silent: Claude
 * Code's event-bridge plugin and Quay's PiG extension. Mirrors
 * `RunKind::reports_through_plugin` in the backend.
 * Kept on one line: the backend's `plugin_run_kinds_match_the_frontend` test reads it.
 */
export const PLUGIN_RUN_KINDS = ["claude", "pig"] as const satisfies readonly RunKind[];

/**
 * Whether the terminal is a Claude or PiG terminal that counts as a listener only because
 * Quay hasn't heard from its event-bridge plugin or PiG extension. Mirrors
 * `TerminalInfo::plugin_silent`.
 */
export function isPluginSilent(t: Pick<TerminalInfo, "run_kind" | "claude_status">): boolean {
  return (PLUGIN_RUN_KINDS as readonly RunKind[]).includes(t.run_kind) && t.claude_status === "unknown";
}

/**
 * Whether a message reaching the terminal shows it Working: only when Quay will also see that
 * turn end. Mirrors `TerminalInfo::shows_working_on_delivery`.
 */
export function showsWorkingOnDelivery(t: Pick<TerminalInfo, "run_kind" | "claude_status">): boolean {
  return (TURN_END_RUN_KINDS as readonly RunKind[]).includes(t.run_kind) && t.claude_status !== "unknown";
}

/**
 * The terminal's level on the A2A bus now, or null when it is not a peer. Mirrors
 * `TerminalInfo::bus_level`: an Unknown Claude terminal is a listener.
 */
export function busLevel(t: Pick<TerminalInfo, "run_kind" | "claude_status">): BusLevel | null {
  if (isPluginSilent(t)) return "listener";
  const has = (kinds: readonly RunKind[]) => kinds.includes(t.run_kind);
  if (has(FULL_PEER_RUN_KINDS)) return "full peer";
  if (has(RESPONDER_RUN_KINDS)) return "responder";
  if (has(LISTENER_RUN_KINDS)) return "listener";
  return null;
}

/**
 * The run kinds whose CLI takes a launch prompt on its command line. Mirrors
 * `RunKind::launch_prompt_form` in the backend, which decides what is actually sent.
 */
export const LAUNCH_PROMPT_RUN_KINDS = [
  "claude",
  "codex",
  "pi",
  "gemini",
  "kiro",
  "copilot",
  "opencode",
  "pig",
] as const satisfies readonly RunKind[];
export type LaunchPromptRunKind = (typeof LAUNCH_PROMPT_RUN_KINDS)[number];

/** Whether the CLI takes a launch prompt on its command line. */
export function takesLaunchPrompt(kind?: RunKind | string | null): boolean {
  return (LAUNCH_PROMPT_RUN_KINDS as readonly unknown[]).includes(kind);
}
export type PermissionMode = "skip" | "normal";
export type ClaudeStatus =
  | "starting"
  | "working"
  | "waiting"
  | "idle"
  | "exited"
  | "unknown";

/**
 * The `attention.notification` types that mean the operator must act: a permission prompt, an
 * MCP server's form or URL request, a usage-limit resume waiting for Enter, and a background
 * session or teammate that needs input. Mirrors `BLOCKING_NOTIFICATIONS` in the backend.
 */
const BLOCKING_NOTIFICATION_TYPES: readonly unknown[] = [
  "permission_prompt",
  "elicitation_dialog",
  "elicitation_url_dialog",
  "quota_auto_resume_stale",
  "agent_needs_input",
];

/**
 * Whether an `attention.notification` of this `notificationType` blocks the agent, which
 * decides whether the attention chime plays. Only the five types in the allowlist
 * (`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`,
 * `quota_auto_resume_stale` and `agent_needs_input`) block; any other type, one Quay doesn't
 * know, and a missing type do not. Mirrors `PtyManager::apply_notification` in the backend.
 */
export function notificationBlocks(notificationType: unknown): boolean {
  return BLOCKING_NOTIFICATION_TYPES.includes(notificationType);
}
// Kept on one line: the saved-swarm store's `stage_layouts_match_the_launcher` test reads it.
export const STAGE_LAYOUTS = ["single", "split-horizontal", "split-vertical", "grid"] as const;
export type StageLayout = (typeof STAGE_LAYOUTS)[number];

export interface TerminalInfo {
  id: string;
  name: string;
  project_path: string;
  run_kind: RunKind;
  permission_mode: PermissionMode;
  live_mode: PermissionMode;
  claude_status: ClaudeStatus;
  /** When `claude_status` last changed, in epoch milliseconds. Absent from an older backend. */
  status_since?: number;
  auto_approved_count: number;
  exit_code?: number | null;
  task_title?: string | null;
  current_tool?: string | null;
  tool_detail?: string | null;
  custom_name?: boolean;
  /** Extra CLI flags the terminal was launched with; reused on relaunch. */
  custom_flags?: string | null;
  command_text?: string | null;
  /** Structured Archon workflow run arguments; reused on relaunch. */
  archon_launch?: ArchonWorkflowLaunch | null;
  created_at?: number;
  /** Whether the pane shows the plugin hint: this launch went 30 seconds without a plugin event. */
  plugin_hint?: boolean;
  /** The terminal link: the ticket and pull request the terminal belongs to. Absent when none was recorded. */
  link?: TerminalLink | null;
}

/** The two slots of a terminal link. Mirrors `LinkSlotName` in the backend. */
export type LinkSlotName = "ticket" | "pull_request";

/**
 * What set a terminal link slot, strongest first: the operator's pin, the terminal's launch facts,
 * the agent's activity, or the working folder's branch. Mirrors `LinkSource` in the backend.
 */
export const LINK_SOURCES = ["pin", "launch", "activity", "branch"] as const;
export type LinkSource = (typeof LINK_SOURCES)[number];

/** A ticket or pull request: its number, in `repo` (`owner/name`), or in the terminal's own repository when null. */
export interface LinkRef {
  repo: string | null;
  number: number;
}

/** One filled slot of a terminal link. Mirrors `LinkSlot` in the backend. */
export interface LinkSlot extends LinkRef {
  source: LinkSource;
  pinned: boolean;
  /** When the signal that set it arrived, in epoch ms. */
  at: number;
  /** A pull request's state as last seen (`OPEN`, `MERGED` or `CLOSED`); absent when not yet seen. */
  state?: string | null;
  /** The tickets a pull request closes, from its `Closes #N`; absent when not yet seen. */
  closes?: number[] | null;
}

/** Two or more refs tied at one strength for one slot: Quay asks instead of guessing. */
export interface LinkCandidates {
  slot: LinkSlotName;
  source: LinkSource;
  options: LinkRef[];
  at: number;
}

/** A terminal's two slots and any tie waiting on the operator. Mirrors `TerminalLink` in the backend. */
export interface TerminalLink {
  ticket: LinkSlot | null;
  pull_request: LinkSlot | null;
  candidates: LinkCandidates[];
}

/** A terminal's status after the backend's plugin rules moved it, sent as `terminal-status`. */
export interface TerminalStatusPayload {
  terminal_id: string;
  claude_status: ClaudeStatus;
  /** When `claude_status` last changed, in epoch milliseconds. */
  status_since: number;
  plugin_hint: boolean;
}

/**
 * The model a terminal was launched with, read from its `--model X`, `--model=X` or `-m X`
 * flag, or null when it runs the agent's default model.
 */
export function launchModel(flags?: string | null): string | null {
  if (!flags) return null;
  const tokens = flags.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith("--model=")) return t.slice("--model=".length) || null;
    if ((t === "--model" || t === "-m") && i + 1 < tokens.length) return tokens[i + 1];
  }
  return null;
}

export interface ArchonWorkflowInput {
  key: string;
  value: string;
}

/** Structured arguments for launching `archon workflow run` directly without a shell. */
export interface ArchonWorkflowLaunch {
  workflow: string;
  cwd?: string | null;
  no_worktree?: boolean;
  inputs?: ArchonWorkflowInput[];
  model?: string | null;
  message?: string | null;
}

export interface SpawnTerminalRequest {
  id?: string;
  name?: string;
  project_path: string;
  run_kind: RunKind;
  permission_mode?: PermissionMode;
  command_text?: string;
  archon_launch?: ArchonWorkflowLaunch;
  rows?: number;
  cols?: number;
  env_vars?: Record<string, string>;
  custom_flags?: string;
  /** The launch prompt, passed to the CLI as one argument; a relaunch never resends it. */
  initial_prompt?: string | null;
}

/** The backend's `terminal-exited` payload: the terminal whose process ended, and its exit code. */
export interface TerminalExitedPayload {
  terminal_id: string;
  exit_code?: number | null;
}

export interface PtyOutputPayload {
  terminal_id: string;
  data: string;
  seq: number;
}

export interface TerminalOutputPayload {
  terminal_id: string;
  data: string;
  last_seq: number;
  /** The running PTY's size, which `data` was laid out for; null once the terminal has exited. */
  rows: number | null;
  cols: number | null;
}
