// The full-width status bar along the bottom edge of Quay's window: selected project and branch on
// the left, Archon server health, System One while it is on, GitHub while polling is in trouble, Waiting on you count, today's
// spend, and the chime mute button on the right. Each other item opens its panel or modal when pressed, and right-clicking offers "Hide
// status bar" via Quay's shared context menu.
import { useMemo, type CSSProperties } from "react";
import { Bell, Coins, Folder, GitBranch, Volume2, VolumeX } from "lucide-react";
import { neonPart } from "../../lib/neon.ts";
import { ContextMenu, type ContextMenuItem } from "../overlay/ContextMenu.tsx";
import { useContextMenu } from "../overlay/useContextMenu.ts";
import {
  STATUS_BAR_HEIGHT,
  spendDisplay,
  waitingSummary,
  type ActiveBranchInfo,
  type ArchonHealthState,
  type SpendTone,
  type SystemOneStatus,
} from "./statusBarState.ts";

export interface StatusBarProps {
  /** Selected project name and checked-out git branch, or null when no project is selected. */
  projectBranch: ActiveBranchInfo | null;
  /** Number of items waiting in the attention queue across every project. */
  waitingCount: number;
  /** Today's Claude spend (UTC) in USD, or null before the first read. */
  spendTodayUsd: number | null;
  /** All-time Claude spend in USD for the spend button's tooltip, or null before the first read. */
  spendAllTimeUsd?: number | null;
  /** The daily spend limit in USD from Settings, or null for none; colors spend amber at 80% and red at 100%+. */
  dailyLimitUsd?: number | null;
  /** Archon server health state. Hidden while unknown or not installed. */
  archon: ArchonHealthState;
  /**
   * What is wrong with GitHub polling, or null while it is healthy and no item shows: the dot's
   * class, the state in words for the button's name, and its tooltip.
   */
  githubTrouble: { dotClass: string; text: string; tooltip: string } | null;
  /** The System One item, from `systemOneStatusFrom`, or null while System One is off. */
  systemOne: SystemOneStatus | null;
  /** The saved Sound chime setting: false while Quay is muted. */
  soundChime: boolean;
  /** Saves the Sound chime setting; the mute button passes the opposite of `soundChime`. */
  onSetSoundChime: (on: boolean) => void;
  onOpenProjects: () => void;
  onOpenBranch: () => void;
  onOpenSourceControl: () => void;
  onOpenAgents: () => void;
  onOpenWorkflows: () => void;
  onOpenSpend: () => void;
  /** Opens Settings at the System One section. */
  onOpenSystemOne: () => void;
  onHide: () => void;
}

const BAR_STYLE: CSSProperties = { height: STATUS_BAR_HEIGHT };

const ITEM_BASE =
  "h-full inline-flex items-center gap-1.5 px-2 rounded-xs transition-colors hover:bg-[#21262d] hover:text-[#e6edf3] cursor-pointer";

const SYSTEM_ONE_DOT_CLASS: Record<SystemOneStatus["dot"], string> = {
  green: "bg-[#3fb950] text-[#3fb950]",
  amber: "bg-[#d29922] text-[#d29922]",
  red: "bg-[#f85149] text-[#f85149]",
};

const SPEND_TONE_CLASS: Record<SpendTone, string> = {
  normal: "text-[#e3b341] hover:text-[#f2cc60]",
  warning: "text-[#d29922] bg-[#d29922]/15 hover:bg-[#d29922]/25 hover:text-[#f2cc60]",
  over: "text-[#ff7b72] bg-[#f85149]/15 hover:bg-[#f85149]/25 hover:text-[#ffa198]",
};

export const StatusBar = ({
  projectBranch,
  waitingCount,
  spendTodayUsd,
  spendAllTimeUsd = null,
  dailyLimitUsd = null,
  archon,
  githubTrouble,
  systemOne,
  soundChime,
  onSetSoundChime,
  onOpenProjects,
  onOpenBranch,
  onOpenSourceControl,
  onOpenAgents,
  onOpenWorkflows,
  onOpenSpend,
  onOpenSystemOne,
  onHide,
}: StatusBarProps) => {
  const menu = useContextMenu<"bar">();
  const menuItems = useMemo<ContextMenuItem[]>(
    () => [
      {
        id: "hide-status-bar",
        name: "Hide status bar",
        enabled: true,
        group: "view",
        title: "Hide the status bar (re-enable from Settings or the Command Palette)",
        onChoose: onHide,
      },
    ],
    [onHide],
  );

  const waiting = waitingSummary(waitingCount);
  const spend = spendDisplay(spendTodayUsd, dailyLimitUsd);
  const spendTooltipParts = [
    spendTodayUsd === null
      ? "Today's Claude spend (UTC)"
      : `Today's Claude spend (UTC): $${spendTodayUsd.toFixed(2)}`,
  ];
  if (dailyLimitUsd !== null && Number.isFinite(dailyLimitUsd) && dailyLimitUsd > 0) {
    spendTooltipParts.push(`Daily limit: $${dailyLimitUsd.toFixed(2)}`);
  }
  if (spendAllTimeUsd !== null && Number.isFinite(spendAllTimeUsd) && spendAllTimeUsd >= 0) {
    spendTooltipParts.push(`All time: $${spendAllTimeUsd.toFixed(2)}`);
  }
  const spendTooltip = `${spendTooltipParts.join(" · ")} — open Token Spend`;

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- status bar right-click and Shift+F10/Menu key from buttons inside open its Hide menu */}
      <footer
        aria-label="Status bar"
        data-pie-surface="list"
        style={BAR_STYLE}
        onContextMenu={(e) => menu.onContextMenu(e, "bar")}
        onKeyDown={(e) => menu.onKeyDown(e, "bar")}
        className="@container shrink-0 w-full flex items-center justify-between gap-2 px-1.5 bg-[#161b22] border-t border-[#30363d] text-[11px] text-[#8b949e] select-none overflow-hidden"
      >
        {/* Left: selected project and checked-out branch */}
        <div className="flex items-center h-full min-w-0">
          {projectBranch && (
            <button
              type="button"
              onClick={onOpenProjects}
              aria-label={`Project: ${projectBranch.projectName}`}
              title={`${projectBranch.projectPath} — open Projects panel`}
              className={`${ITEM_BASE} min-w-0 max-w-[200px] text-[#c9d1d9]`}
            >
              <Folder className="w-3.5 h-3.5 shrink-0 text-[#8b949e]" aria-hidden="true" />
              <span className="truncate font-medium">{projectBranch.projectName}</span>
            </button>
          )}
          {projectBranch?.branchLabel && (
            <button
              type="button"
              onClick={onOpenBranch}
              aria-label={`Branch: ${projectBranch.branchLabel}`}
              title={
                projectBranch.isWorktree
                  ? `Worktree branch ${projectBranch.branchLabel} — open Topos`
                  : `Branch ${projectBranch.branchLabel} — open Topos`
              }
              className={`${ITEM_BASE} min-w-0 max-w-[260px] font-mono`}
            >
              <GitBranch className="w-3.5 h-3.5 shrink-0 text-[#8b949e]" aria-hidden="true" />
              <span className="truncate">{projectBranch.branchLabel}</span>
            </button>
          )}
        </div>

        {/* Right: Archon health, System One, GitHub polling in trouble, Waiting on you, Today's spend, chime mute */}
        <div className="flex items-center h-full shrink-0 gap-0.5">
          {(archon.kind === "online" || archon.kind === "offline") && (
            <button
              type="button"
              onClick={onOpenWorkflows}
              aria-label={archon.kind === "online" ? "Archon: online" : "Archon: offline"}
              title={
                archon.kind === "online"
                  ? `Archon · listening on port ${archon.port} — open Workflows panel`
                  : "Archon is not running — run 'archon serve' — open Workflows panel"
              }
              className={`${ITEM_BASE} shrink-0 ${archon.kind === "online" ? "text-[#c9d1d9]" : "text-[#8b949e]"}`}
            >
              <span
                aria-hidden="true"
                data-neon={neonPart("dot", archon.kind === "online")}
                className={`w-2 h-2 rounded-full shrink-0 ${
                  archon.kind === "online" ? "bg-[#3fb950] text-[#3fb950]" : "bg-[#6e7681]"
                }`}
              />
              <span>Archon</span>
              {archon.kind === "offline" && (
                <span className="text-[#6e7681] @max-[42rem]:hidden">offline</span>
              )}
            </button>
          )}

          {systemOne && (
            <button
              type="button"
              onClick={onOpenSystemOne}
              aria-label={systemOne.label}
              title={`${systemOne.tooltip} — open Settings`}
              className={`${ITEM_BASE} shrink-0 text-[#c9d1d9]`}
            >
              <span
                aria-hidden="true"
                data-dot={systemOne.dot}
                className={`w-2 h-2 rounded-full shrink-0 ${SYSTEM_ONE_DOT_CLASS[systemOne.dot]}`}
              />
              <span>{systemOne.label}</span>
            </button>
          )}

          {githubTrouble && (
            <button
              type="button"
              onClick={onOpenSourceControl}
              aria-label={`${githubTrouble.text} — open Source control`}
              title={githubTrouble.tooltip}
              className={`${ITEM_BASE} shrink-0 text-[#c9d1d9]`}
            >
              <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${githubTrouble.dotClass}`} />
              <span>GitHub</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAgents}
            aria-label={waiting.accessibleName}
            title={waiting.tooltip}
            className={`${ITEM_BASE} shrink-0 ${
              waiting.active
                ? "bg-[#d29922]/15 text-[#e3b341] font-semibold hover:bg-[#d29922]/25 hover:text-[#f2cc60]"
                : "text-[#8b949e]"
            }`}
          >
            {waiting.active ? (
              <span
                aria-hidden="true"
                data-neon={neonPart("dot", true)}
                className="w-2 h-2 rounded-full shrink-0 bg-[#d29922] text-[#d29922]"
              />
            ) : (
              <Bell className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="font-mono">{waiting.count}</span>
            <span className="@max-[42rem]:hidden">waiting</span>
          </button>

          <button
            type="button"
            onClick={onOpenSpend}
            aria-label={spend.accessibleName}
            title={spendTooltip}
            className={`${ITEM_BASE} shrink-0 font-mono font-semibold ${SPEND_TONE_CLASS[spend.tone]}`}
          >
            <Coins className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{spend.text}</span>
          </button>

          {/* The label stays put and aria-pressed says whether Quay is muted. Grey either way: muting is a choice, not a warning. */}
          <button
            type="button"
            onClick={() => onSetSoundChime(!soundChime)}
            aria-label="Mute chimes"
            aria-pressed={!soundChime}
            title={soundChime ? "Chimes on — click to mute" : "Chimes muted — click to unmute"}
            className={`${ITEM_BASE} shrink-0 text-[#8b949e]`}
          >
            {soundChime ? (
              <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
          </button>
        </div>
      </footer>

      {menu.open && (
        <ContextMenu
          label="Status bar menu"
          at={menu.open.at}
          items={menuItems}
          onClose={menu.close}
        />
      )}
    </>
  );
};
