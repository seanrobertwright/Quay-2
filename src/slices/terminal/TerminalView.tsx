import { neonPart } from "../../lib/neon.ts";
import { useChordHint } from "../workspace/useChordHint.ts";
import { FC, CSSProperties, MouseEvent, ReactNode, useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTerminal } from "./useTerminal";
import { TerminalInfo, isAgentRunKind, relaunchLabel } from "./types";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { AgentIcon } from "./AgentIcons";
import { PluginHint } from "./PluginHint";
import { PaneStatus } from "./PaneStatus.tsx";
import { SkipBanner } from "./SkipBanner";
// The extension is needed: on a case-insensitive disk "./TerminalMenu" resolves to terminalMenu.ts.
import { TerminalBodyMenu, TerminalMenu, type TerminalMenuHandlers } from "./TerminalMenu.tsx";
import { RenameInput } from "./RenameInput";
import { onTerminalRequest } from "./terminalRequests";
import { useTerminalMenu } from "./useTerminalMenu";
import { bodyRightClick, copySelection, pasteClipboard, type BodyTerminal } from "./terminalBody";
import { useContextMenu } from "../overlay/useContextMenu";
import { isCoveredOnStage } from "../stage/stageElements.ts";
import {
  Maximize2,
  X,
  Search,
  Play,
  RotateCw,
} from "lucide-react";

interface TerminalViewProps {
  terminalId: string;
  isVisible: boolean;
  isFocused?: boolean;
  terminal?: TerminalInfo;
  allTerminals?: TerminalInfo[];
  showPaneHeader?: boolean;
  /** Draws the pane's border and focus ring, as a pane of a split or grid has. */
  framed?: boolean;
  /** The bridge's current tool, for the pane whose terminal is selected. */
  activeTool?: string | null;
  onSelect?: () => void;
  onClosePane?: () => void;
  onZoomPane?: () => void;
  onSwitchTerminal?: (newTerminalId: string) => void;
  onRelaunch?: () => void;
  /** Saves a new name for the terminal, from the header menu's Rename. */
  onRename?: (newName: string) => void;
  /** Switches the terminal between Skip and Ask. */
  onToggleAsk?: () => void;
  /** Closes the terminal itself, as the Projects panel row's close button does. */
  onCloseTerminal?: () => void;
  /** What the pane header shows after the session's state. */
  headerExtra?: ReactNode;
  /** What the pane header shows before its own actions, at the other end from `headerExtra`. */
  headerMark?: ReactNode;
  /** What is drawn over the top of the terminal, which keeps its size, as a column that lets clicks through. */
  strip?: ReactNode;
  /** A line the pane shows above the terminal, after the pane's own notices. */
  note?: ReactNode;
  /** How many panes the stage shows, which decides whether Close pane can run. */
  paneCount?: number;
  className?: string;
  style?: CSSProperties;
}

export const TerminalView: FC<TerminalViewProps> = ({
  terminalId,
  isVisible,
  isFocused = false,
  terminal,
  allTerminals = [],
  showPaneHeader = false,
  framed = false,
  activeTool,
  onSelect,
  onClosePane,
  onZoomPane,
  onSwitchTerminal,
  onRelaunch,
  onRename,
  onToggleAsk,
  onCloseTerminal,
  headerExtra,
  headerMark,
  strip,
  note,
  paneCount = 1,
  className = "",
  style,
}) => {
  const chord = useChordHint();
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const { menu, isRenaming, startRename, renameDone, onContextMenu, onKeyDown } = useTerminalMenu(terminalId, onRename);
  // The terminal body menu (#511), for the xterm terminal it acts on. Focus goes back to that
  // terminal when it closes.
  const bodyMenu = useContextMenu<BodyTerminal>();
  const [a2aNotification, setA2aNotification] = useState<{
    fromName: string;
    content: string;
    broadcast: boolean;
  } | null>(null);

  const isAgent = isAgentRunKind(terminal?.run_kind);

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const unlistenDispatchedPromise = listen<{
      id: string;
      from_terminal: string;
      to_terminal: string;
      from_name?: string | null;
      to_name?: string | null;
      content: string;
      broadcast?: boolean;
    }>("a2a-message-dispatched", (event) => {
      // A broadcast notice is dispatched to each peer it reaches, so only those show it.
      if (event.payload.to_terminal === terminalId) {
        setA2aNotification({
          fromName: event.payload.from_name || event.payload.from_terminal,
          content: event.payload.content,
          broadcast: event.payload.broadcast ?? false,
        });
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(() => {
          setA2aNotification(null);
        }, 10000);
      }
    });

    return () => {
      unlistenDispatchedPromise.then((unlisten) => unlisten());
      if (timeout) clearTimeout(timeout);
    };
  }, [terminalId]);

  const handleToggleSearch = useCallback(() => {
    setIsSearchOpen((prev) => !prev);
  }, []);

  // Focus goes back to the terminal's own textarea when its body menu closes.
  const refocus = (term: BodyTerminal) => () => term.textarea ?? null;

  // Shift+F10 or the Menu key in the focused terminal opens its body menu below the body.
  const openBodyMenuBelow = (body: HTMLElement) => {
    const term = getTerminal();
    if (term) bodyMenu.openBelow(term, body, refocus(term));
  };

  const {
    containerRef,
    findNext,
    findPrevious,
    clearSearch,
    exportScrollback,
    searchResult,
    focusTerminal,
    repaintTerminal,
    getTerminal,
  } = useTerminal(terminalId, isVisible, isFocused, {
    onToggleSearch: handleToggleSearch,
    onOpenMenu: openBodyMenuBelow,
  });

  // The open search bar's element; null while it is closed.
  const searchBar = useRef<HTMLDivElement | null>(null);
  // The bar leaves the page when it closes, and the focus it held would fall to the page body, so that
  // focus goes to the terminal's key field first (#810). Focus anywhere else stays where it is.
  const closeSearch = useCallback(() => {
    if (searchBar.current?.contains(document.activeElement)) focusTerminal();
    setIsSearchOpen(false);
  }, [focusTerminal]);
  const toggleSearch = useCallback(() => {
    if (searchBar.current) closeSearch();
    else setIsSearchOpen(true);
  }, [closeSearch]);

  // What the pane's own items do, in its header's menu and its body's menu alike.
  const paneHandlers: Partial<TerminalMenuHandlers> = {
    rename: startRename,
    relaunch: onRelaunch,
    toggleAsk: onToggleAsk,
    // Zooms this pane, not whichever pane had focus.
    zoomPane:
      onZoomPane &&
      (() => {
        onSelect?.();
        onZoomPane();
      }),
    redraw: repaintTerminal,
    find: () => setIsSearchOpen(true),
    closePane: onClosePane,
    closeTerminal: onCloseTerminal,
  };

  // The terminal menu on a Projects panel row asks this pane to redraw or search (#508), and
  // the pie's Find and Rename ask it to search or to open the header's rename box (#648).
  useEffect(
    () =>
      onTerminalRequest(terminalId, (request) => {
        if (request === "redraw") repaintTerminal();
        else if (request === "rename") startRename();
        else setIsSearchOpen(true);
      }),
    [terminalId, repaintTerminal, startRename]
  );

  // Ctrl+F on the window toggles the selected pane's search, unless what has the focus, such as
  // Topos's find, already handled the key, or a stage tab or a lens covers the pane.
  useEffect(() => {
    if (!isVisible || !isFocused) return;

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "f") {
        if (e.defaultPrevented) return;
        if (containerRef.current && isCoveredOnStage(containerRef.current)) return;
        e.preventDefault();
        e.stopPropagation();
        toggleSearch();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isVisible, isFocused, containerRef, toggleSearch]);

  const renderIcon = () => {
    return <AgentIcon kind={terminal?.run_kind} className="w-3.5 h-3.5 shrink-0" />;
  };

  const showPluginHint = !!terminal?.plugin_hint && terminal.claude_status !== "exited";

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- xterm.js owns the focusable textarea inside this pane; keyboard pane switching uses Ctrl+Shift+B o */}
      <div
        data-terminal-pane
        data-pie-terminal={terminalId}
        data-pie-zoomable={onZoomPane ? "" : undefined}
        onClick={(e) => {
          onSelect?.();
          if (!(e.target instanceof Element && e.target.closest("[data-no-terminal-focus]"))) {
            focusTerminal();
          }
        }}
        onMouseDown={(e) => {
          if (!(e.target instanceof Element && e.target.closest("[data-no-terminal-focus]"))) {
            focusTerminal();
          }
        }}
        className={`overflow-hidden transition-colors bg-[#0d1117] ${
          isVisible ? "flex flex-col" : "hidden"
        } ${
          framed
            ? isFocused
              ? "border rounded-md"
              : "border border-[#30363d]/60 rounded-md"
            : "w-full h-full"
        } ${className}`}
        data-neon={neonPart("pane", framed && isFocused)}
        style={{
          display: isVisible ? "flex" : "none",
          ...style,
        }}
      >
        {/* Pane header: the terminal's name, its session's state and the Skip/Ask pill */}
        {showPaneHeader && (
          // Focusable so Shift+F10 and the Menu key open its terminal menu, as on a Projects panel row.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- a labelled group that opens its terminal menu from the keyboard
          <div role="group" tabIndex={0}
            data-pie-surface="list"
            aria-label={`Pane ${terminal?.name ?? terminalId}`}
            onContextMenu={onContextMenu}
            onKeyDown={onKeyDown}
            className={`@container/pane h-7 px-2.5 border-b border-[#30363d]/60 flex items-center justify-between text-xs select-none shrink-0 transition-colors ${
              isFocused ? "bg-[#21262d] text-white" : "bg-[#161b22] text-[#8b949e]"
            }`}
          >
            {/* Left: Terminal Selector / Name & Status */}
            <div className="flex items-center gap-2 min-w-0">
              {renderIcon()}

              {isRenaming && terminal ? (
                <RenameInput name={terminal.name} onDone={renameDone} />
              ) : allTerminals.length > 1 && onSwitchTerminal ? (
                <select
                  value={terminalId}
                  onChange={(e) => onSwitchTerminal(e.target.value)}
                  onClick={(e: MouseEvent<HTMLSelectElement>) => e.stopPropagation()}
                  data-neon={neonPart("title", isFocused)}
                  className={`bg-transparent font-medium text-xs ${isFocused ? "" : "text-[#c9d1d9] hover:text-white"} border-none focus:outline-hidden cursor-pointer min-w-0 max-w-[140px] truncate`}
                >
                  {allTerminals.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#161b22] text-white">
                      {t.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span data-neon={neonPart("title", isFocused)} className="font-medium truncate max-w-[140px] text-xs">
                  {terminal?.name || terminalId}
                </span>
              )}

              {terminal && <PaneStatus terminal={terminal} activeTool={activeTool} onToggleAsk={onToggleAsk} />}
              {headerExtra}
            </div>

            {/* Right: Focus indicator, mark and actions (Redraw, Search, Zoom, Close) */}
            <div className="flex items-center gap-1 shrink-0">
              {framed && isFocused && (
                <span className="hidden @sm/pane:inline text-[10px] px-1 py-0.2 rounded bg-[#58a6ff]/20 text-[#58a6ff] font-mono font-medium">
                  ACTIVE
                </span>
              )}

              {headerMark}

              {/* Repaint / Redraw Terminal */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  repaintTerminal();
                }}
                className="p-1 rounded text-[#8b949e] hover:text-[#58a6ff] hover:bg-[#30363d] transition-colors cursor-pointer"
                title="Redraw terminal screen (Ctrl+L)"
              >
                <RotateCw className="w-3 h-3" />
              </button>

              {/* In-Pane Search Trigger */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSearch();
                }}
                className={`p-1 rounded transition-colors cursor-pointer ${
                  isSearchOpen
                    ? "bg-[#58a6ff]/20 text-[#58a6ff]"
                    : "text-[#8b949e] hover:text-white hover:bg-[#30363d]"
                }`}
                title="Search terminal scrollback (Ctrl+F)"
              >
                <Search className="w-3 h-3" />
              </button>

              {onZoomPane && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onZoomPane();
                  }}
                  className="p-1 hover:bg-[#30363d] text-[#8b949e] hover:text-white rounded transition-colors cursor-pointer"
                  title={`Zoom pane (${chord("z")})`}
                >
                  <Maximize2 className="w-3 h-3" />
                </button>
              )}

              {onClosePane && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClosePane();
                  }}
                  className="p-1 hover:bg-[#30363d] hover:text-[#ff7b72] text-[#8b949e] rounded transition-colors cursor-pointer"
                  title="Close pane / Unsplit"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* The Skip banner is this terminal's own notice, so it stays in its pane */}
        {isAgent && terminal?.permission_mode === "skip" && (
          <SkipBanner runKind={terminal.run_kind} agentName={terminal.name} />
        )}

        {showPluginHint && (
          <PluginHint
            flags={terminal?.custom_flags}
            onDismiss={() => {
              invoke("dismiss_plugin_hint", { terminalId }).catch((err) =>
                console.error("Failed to dismiss the plugin hint:", err)
              );
            }}
          />
        )}

        {/* Restored Dormant / Exited Session Ribbon: a row of its own above the terminal, so it covers none of its rows */}
        {terminal?.claude_status === "exited" && (
          <div className="mx-2 mt-2 shrink-0 flex items-center justify-between px-3 py-1.5 bg-[#161b22]/95 border border-[#30363d] rounded shadow-lg backdrop-blur text-xs">
            <div className="flex items-center gap-2 text-[#8b949e]">
              <span className="w-2 h-2 rounded-full bg-[#ff7b72] shrink-0" />
              <span className="font-medium text-[#c9d1d9]">Session Inactive</span>
              <span className="text-[11px] text-[#8b949e] hidden sm:inline">Scrollback restored from disk</span>
            </div>
            {onRelaunch && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRelaunch();
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 bg-[#238636] hover:bg-[#2ea043] text-white font-medium rounded text-xs transition-colors cursor-pointer shadow-xs"
              >
                <Play className="w-3 h-3 fill-white" />
                <span>{relaunchLabel(terminal?.run_kind)}</span>
              </button>
            )}
          </div>
        )}
        {note}

        {/* Terminal Viewport */}
        <div className="flex-1 w-full h-full min-h-0 relative overflow-hidden bg-[#0d1117] p-2">
          {/* Floating Search Bar */}
          <TerminalSearchBar
            isOpen={isSearchOpen}
            searchResult={searchResult}
            terminalName={terminal?.name}
            onFindNext={findNext}
            onFindPrevious={findPrevious}
            onClear={clearSearch}
            onClose={closeSearch}
            barRef={searchBar}
            onGetScrollback={exportScrollback}
          />

          {/* Over the terminal and never beside it, so its rows and columns stay as they are. The notices
              come under the strip and cover none of it. */}
          <div data-over-terminal className="pointer-events-none absolute inset-0 z-20 flex flex-col">
            {strip}

            {/* Incoming A2A Task Floating Banner */}
            {a2aNotification && (
              <div className="pointer-events-auto mx-2 mt-2 shrink-0 flex items-center justify-between px-3 py-1.5 bg-[#161b22]/95 border border-[#1f6feb]/70 rounded shadow-lg backdrop-blur text-xs animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#58a6ff] opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-[#58a6ff]" />
                  </span>
                  <span className="font-semibold text-[#58a6ff] shrink-0">
                    {a2aNotification.broadcast ? "Swarm Broadcast" : "Incoming A2A Task"} from {a2aNotification.fromName}:
                  </span>
                  <span className="text-[#c9d1d9] truncate font-mono text-[11px]">
                    {a2aNotification.content}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setA2aNotification(null)}
                  className="text-[#8b949e] hover:text-white p-0.5 rounded cursor-pointer shrink-0 ml-2"
                  title="Dismiss"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* A plain right-click here copies the selection, or pastes, unless the running program
              has turned on mouse reporting and has the click; Shift+right-click opens the body
              menu. The app-wide policy cancels the native menu here either way, and the pie
              (middle-click, Alt+right-click) is opened by the document's pie listener first. */}
          <div
            ref={containerRef}
            tabIndex={-1}
            onContextMenu={(e) => {
              const term = getTerminal();
              if (!term) return;
              const action = bodyRightClick(term, e);
              if (action === "program") return;
              e.preventDefault();
              e.stopPropagation();
              if (action === "copy") copySelection(term);
              else if (action === "paste") pasteClipboard(term);
              else bodyMenu.openAt(term, { x: e.clientX, y: e.clientY }, refocus(term));
            }}
            className="w-full h-full focus:outline-hidden"
          />
        </div>
      </div>

      {/* Outside the pane, whose clicks select it and focus the terminal: the portal still
          bubbles React events from the menu to the element that renders it. */}
      {menu.open && terminal && (
        <TerminalMenu
          terminal={terminal}
          surface={{ kind: "pane", paneCount }}
          at={menu.open.at}
          onClose={menu.close}
          handlers={paneHandlers}
        />
      )}
      {bodyMenu.open && terminal && (
        <TerminalBodyMenu
          terminal={terminal}
          paneCount={paneCount}
          term={bodyMenu.open.target}
          scrollback={exportScrollback}
          at={bodyMenu.open.at}
          onClose={bodyMenu.close}
          // The rename box sits in the pane header, so a pane without one leaves Rename… out;
          // the terminal's Projects panel row still offers it.
          handlers={showPaneHeader ? paneHandlers : { ...paneHandlers, rename: undefined }}
        />
      )}
    </>
  );
};
