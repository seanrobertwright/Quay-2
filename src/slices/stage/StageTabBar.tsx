import { neonPart } from "../../lib/neon.ts";
import { useChordHint } from "../workspace/useChordHint.ts";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Columns2, Grid2x2, Maximize2, Minimize2, PanelRightClose, PanelRightOpen, Plus, Rows2, Square, X } from "lucide-react";
import type { StageLayout, TerminalInfo } from "../terminal/types";
import type { ContextMenuItem } from "../overlay/ContextMenu.tsx";
import type { StageToolTab } from "./stageTools.ts";
import { AllTabsButton, TabFade, TabScrollArrow } from "./TabScrollControls.tsx";
import { TAB_FADE } from "./tabScroll.ts";
import { useTabScroll } from "./useTabScroll.ts";

/** The stage tab bar's height, in CSS px. */
export const STAGE_TAB_BAR_HEIGHT = 34;

/** The tab in `stage`'s tab bar that is current, if one is. */
export const frontTabOf = (stage: Element): HTMLElement | null =>
  stage.querySelector<HTMLElement>('[aria-label="Stage tabs"] [aria-current="true"]');

/** The companion's fold, as its toggle on the stage tab bar shows and changes it. */
export interface CompanionToggle {
  folded: boolean;
  /** Whether the selected terminal has a question waiting in the companion. */
  waiting: boolean;
  onToggle: () => void;
}

const COMPANION_TOGGLE_MARK = { "data-companion-toggle": "" } as const;

/** The companion's toggle in `root`, which takes the focus a folding companion had. */
export const companionToggleOf = (root: ParentNode): HTMLElement | null =>
  root.querySelector<HTMLElement>("[data-companion-toggle]");

interface StageTabBarProps {
  /** The active project's terminals, in Projects panel order. */
  terminals: TerminalInfo[];
  /** The terminal in the focused pane, whose tab is current. */
  currentTerminalId: string;
  layout: StageLayout;
  /** The layout a zoomed pane came from, or null while nothing is zoomed. */
  zoomedFromLayout: StageLayout | null;
  onSelectTerminal: (id: string) => void;
  onNewTerminal: () => void;
  onUnsplit: () => void;
  onSplitHorizontal: () => void;
  onSplitVertical: () => void;
  onSplitGrid: () => void;
  onToggleZoom: () => void;
  /** The open stage tab tools, each with a tab after the terminals'. */
  tools?: readonly StageToolTab[];
  /** The tool in front of the terminals, whose tab is current instead of a terminal's; null for none. */
  frontToolId?: string | null;
  onSelectTool?: (id: string) => void;
  onCloseTool?: (id: string) => void;
  /** The menu that locked surface tabs are folded under, after the tabs. */
  earlierTabs?: ReactNode;
  /** The companion's fold; without it the bar has no toggle for it. */
  companion?: CompanionToggle;
}

interface LayoutChoice {
  layout: StageLayout;
  label: string;
  chord: string;
  icon: ReactNode;
  run: () => void;
}

/**
 * The bar on top of the stage, `STAGE_TAB_BAR_HEIGHT` tall: a tab per terminal of the active
 * project, then a tab per open stage tab tool, then the locked surface tabs' menu, then New terminal, with the layout switchers,
 * Zoom and the companion's toggle on the right. While the tabs don't fit, an arrow at each end
 * scrolls them, and the All tabs button after them lists them in a menu. A terminal tab selects its terminal: it focuses the pane that shows it, or
 * else takes over the focused pane. A tool tab brings its tool in front of the panes. Tabs are plain
 * buttons marked current, not ARIA tabs, since the panes they show are not tab panels.
 */
export const StageTabBar = ({
  terminals,
  currentTerminalId,
  layout,
  zoomedFromLayout,
  onSelectTerminal,
  onNewTerminal,
  onUnsplit,
  onSplitHorizontal,
  onSplitVertical,
  onSplitGrid,
  onToggleZoom,
  tools = [],
  frontToolId = null,
  onSelectTool,
  onCloseTool,
  earlierTabs,
  companion,
}: StageTabBarProps) => {
  const layoutRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const chord = useChordHint();
  const choices: LayoutChoice[] = [
    { layout: "single", label: "Single", chord: chord("x"), icon: <Square className="w-3.5 h-3.5" />, run: onUnsplit },
    { layout: "split-horizontal", label: "Split horizontal", chord: chord("%"), icon: <Columns2 className="w-3.5 h-3.5" />, run: onSplitHorizontal },
    { layout: "split-vertical", label: "Split vertical", chord: chord('"'), icon: <Rows2 className="w-3.5 h-3.5" />, run: onSplitVertical },
    { layout: "grid", label: "2 x 2 grid", chord: chord("g"), icon: <Grid2x2 className="w-3.5 h-3.5" />, run: onSplitGrid },
  ];
  // A zoomed pane shows in the single layout, but the layout the user chose is the one it came from.
  const zoomed = zoomedFromLayout !== null;
  const chosenLayout = zoomedFromLayout ?? layout;
  const checkedIndex = Math.max(0, choices.findIndex((c) => c.layout === chosenLayout));

  // The radio group's keyboard pattern with manual activation: the arrow keys move focus to the
  // previous or next layout, wrapping, and Space or Enter switches to it. Switching on arrow alone
  // would split the stage at every step, and a split can start a terminal.
  const onLayoutKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    layoutRefs.current[(index + step + choices.length) % choices.length]?.focus();
  };

  // A terminal selected from elsewhere, such as a chord, brings its tab into view.
  const scroll = useTabScroll(frontToolId === null ? `terminal ${currentTerminalId}` : `tool ${frontToolId}`);
  // The current tab may have been scrolled away, and choosing it again changes nothing that would bring it back.
  const choose = (select: () => void, current: boolean) => {
    if (current) scroll.reveal();
    select();
  };
  const allTabs: ContextMenuItem[] = [
    ...terminals.map((term) => ({
      id: `terminal ${term.id}`,
      name: term.name,
      enabled: true,
      group: "terminals",
      hint: term.run_kind,
      checked: frontToolId === null && term.id === currentTerminalId,
      onChoose: () => choose(() => onSelectTerminal(term.id), frontToolId === null && term.id === currentTerminalId),
    })),
    ...tools.map((tool) => ({
      id: `tool ${tool.id}`,
      name: tool.label,
      enabled: true,
      group: "tools",
      hint: [tool.from, tool.waits ? "waiting on you" : undefined].filter(Boolean).join(", ") || undefined,
      title: tool.name,
      checked: tool.id === frontToolId,
      onChoose: () => choose(() => onSelectTool?.(tool.id), tool.id === frontToolId),
    })),
  ];

  return (
    <div
      style={{ height: STAGE_TAB_BAR_HEIGHT }}
      className="shrink-0 z-10 flex items-stretch bg-[#161b22] border-b border-[#30363d] text-xs select-none"
    >
      <div ref={scroll.groupRef} className="min-w-0 flex items-stretch">
        {scroll.overflow && <TabScrollArrow side="left" more={scroll.more.left} waits={scroll.waits.left} onStep={scroll.step} />}
        <div className="relative min-w-0 flex items-stretch">
          <div
            ref={scroll.stripRef}
            role="group"
            aria-label="Stage tabs"
            style={{ scrollPaddingInline: TAB_FADE }}
            className="min-w-0 flex items-stretch overflow-x-auto [scrollbar-width:none] motion-safe:scroll-smooth"
          >
            {terminals.map((term, index) => {
              const current = frontToolId === null && term.id === currentTerminalId;
              return (
                <button
                  key={term.id}
                  type="button"
                  data-terminal-id={term.id}
                  onClick={() => onSelectTerminal(term.id)}
                  aria-label={term.name}
                  aria-current={current ? "true" : undefined}
                  title={index < 9 ? `${term.name} (${chord(String(index + 1))})` : term.name}
                  className={`relative shrink-0 max-w-[12rem] px-3 flex items-center gap-1.5 border-r border-[#30363d] transition-colors ${
                    current ? "bg-[#0d1117] text-white" : "text-[#8b949e] hover:text-[#c9d1d9] hover:bg-[#21262d]"
                  }`}
                >
                  {current && <span aria-hidden="true" data-neon={neonPart("edge", true)} className="absolute left-0 right-0 bottom-0 h-[2px]" />}
                  <span className="truncate">{term.name}</span>
                  <span aria-hidden="true" className="shrink-0 text-[10px] text-[#8b949e] font-mono">
                    {term.run_kind}
                  </span>
                </button>
              );
            })}
            {tools.map((tool) => {
              const current = tool.id === frontToolId;
              return (
                <div
                  key={tool.id}
                  className={`relative shrink-0 flex items-stretch border-r border-[#30363d] ${
                    current ? "bg-[#0d1117] text-white" : "text-[#8b949e] hover:text-[#c9d1d9] hover:bg-[#21262d]"
                  }`}
                >
                  {current && <span aria-hidden="true" data-neon={neonPart("edge", true)} className="absolute left-0 right-0 bottom-0 h-[2px]" />}
                  <button
                    type="button"
                    data-stage-tool={tool.id}
                    onClick={() => onSelectTool?.(tool.id)}
                    aria-label={tool.name ?? tool.label}
                    title={tool.name}
                    aria-current={current ? "true" : undefined}
                    className="max-w-[12rem] pl-3 pr-1 flex items-center gap-1.5"
                  >
                    <span
                      aria-hidden="true"
                      className={`shrink-0 w-3.5 h-3.5 grid place-items-center ${tool.waits && !current ? "motion-safe:animate-pulse" : ""}`}
                    >
                      {tool.icon}
                    </span>
                    <span className="truncate">{tool.label}</span>
                    {tool.from !== undefined && (
                      <span aria-hidden="true" data-tab-from className="max-w-[5rem] shrink-0 truncate font-mono text-[10px] text-[#8b949e]">
                        {tool.from}
                      </span>
                    )}
                    {tool.waits && <span aria-hidden="true" data-waiting-dot className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#d29922]" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCloseTool?.(tool.id)}
                    aria-label={`Close ${tool.label}`}
                    title={`Close ${tool.label}`}
                    className="w-6 my-auto mr-1 h-6 grid place-items-center rounded hover:bg-[#30363d]"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {scroll.more.left && <TabFade side="left" />}
          {scroll.more.right && <TabFade side="right" />}
        </div>
        {scroll.overflow && <TabScrollArrow side="right" more={scroll.more.right} waits={scroll.waits.right} onStep={scroll.step} />}
        {scroll.overflow && <AllTabsButton items={allTabs} />}
      </div>
      {earlierTabs}
      <button
        type="button"
        onClick={onNewTerminal}
        aria-label="New terminal"
        title={`New terminal (${chord("n")})`}
        className="shrink-0 w-[34px] grid place-items-center text-[#58a6ff] hover:text-white hover:bg-[#21262d] transition-colors"
      >
        <Plus className="w-4 h-4" />
      </button>
      <div ref={scroll.spareRef} className="flex-1" />

      <div className="shrink-0 flex items-center gap-1.5 px-2">
        <div role="radiogroup" aria-label="Layout" className="flex items-center bg-[#0d1117] border border-[#30363d] rounded p-0.5 gap-0.5">
          {choices.map((choice, index) => {
            const checked = index === checkedIndex;
            return (
              <button
                key={choice.layout}
                ref={(el) => {
                  layoutRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={choice.label}
                tabIndex={checked ? 0 : -1}
                onClick={choice.run}
                onKeyDown={(e) => onLayoutKeyDown(e, index)}
                title={`${choice.label} (${choice.chord})`}
                className={`w-6 h-6 grid place-items-center rounded transition-colors ${
                  checked ? "bg-[#21262d] text-[#58a6ff]" : "text-[#8b949e] hover:text-[#c9d1d9] hover:bg-[#161b22]"
                }`}
              >
                {choice.icon}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onToggleZoom}
          aria-label="Zoom pane"
          aria-pressed={zoomed}
          title={`${zoomed ? "Restore layout" : "Zoom pane"} (${chord("z")})`}
          className={`w-6 h-6 grid place-items-center rounded transition-colors ${
            zoomed ? "bg-[#58a6ff]/20 text-[#58a6ff]" : "text-[#8b949e] hover:text-white hover:bg-[#21262d]"
          }`}
        >
          {zoomed ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        </button>

        {companion && <CompanionToggleButton {...companion} />}
      </div>
    </div>
  );
};

/**
 * Folds the companion, or unfolds it while it is folded. A folded companion shows nothing of its
 * own, so the amber waiting dot its view switch would carry shows here instead.
 */
const CompanionToggleButton = ({ folded, waiting, onToggle }: CompanionToggle) => {
  const chord = useChordHint();
  const action = folded ? "Unfold companion" : "Fold companion";
  const marked = folded && waiting;
  return (
    <button
      type="button"
      {...COMPANION_TOGGLE_MARK}
      onClick={onToggle}
      aria-label={marked ? `${action}, a question is waiting` : action}
      title={`${action} (${chord("b")})`}
      className="relative w-6 h-6 grid place-items-center rounded text-[#8b949e] hover:text-white hover:bg-[#21262d] transition-colors"
    >
      {folded ? <PanelRightOpen className="w-3.5 h-3.5" aria-hidden="true" /> : <PanelRightClose className="w-3.5 h-3.5" aria-hidden="true" />}
      {marked && <span aria-hidden="true" data-waiting-dot className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-[#d29922]" />}
    </button>
  );
};
