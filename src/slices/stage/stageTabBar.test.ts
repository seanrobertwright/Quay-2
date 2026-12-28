/// <reference types="node" />
// Component tests for the stage tab bar (#634): a tab per terminal of the active project, one click
// to show one, the layout switchers and Zoom on its right, and nothing else on it.
import "../../test-support/dom.ts";
import { installShellLook } from "../../test-support/shellLook.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { StageLayout, TerminalInfo } from "../terminal/types.ts";
import type { ChordPrefixId } from "../workspace/chordPrefix.ts";

const { StageTabBar, STAGE_TAB_BAR_HEIGHT } = await import("./StageTabBar.tsx");
const { ChordPrefixContext } = await import("../workspace/useChordHint.ts");

const terminal = (id: string, name: string): TerminalInfo => ({
  id,
  name,
  project_path: "C:/work/repo",
  run_kind: "claude",
  permission_mode: "normal",
  live_mode: "normal",
  claude_status: "idle",
  auto_approved_count: 0,
});
const TERMINALS = [terminal("a", "planner"), terminal("b", "coder"), terminal("c", "pwsh")];

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

function render({
  layout = "single" as StageLayout,
  zoomedFromLayout = null as StageLayout | null,
  currentId = "a",
  tools = [] as { id: string; label: string }[],
  frontToolId = null as string | null,
  companion = null as { folded: boolean; waiting: boolean } | null,
  chordPrefix = "ctrl-shift-b" as ChordPrefixId,
} = {}) {
  const calls: string[] = [];
  const log = (name: string) => () => void calls.push(name);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      // The app provides the operator's chord prefix, which every chord hint on the bar names.
      createElement(ChordPrefixContext.Provider, { value: chordPrefix }, createElement(StageTabBar, {
        terminals: TERMINALS,
        currentTerminalId: currentId,
        layout,
        zoomedFromLayout,
        onSelectTerminal: (id: string) => void calls.push(`select ${id}`),
        onNewTerminal: log("new"),
        onUnsplit: log("single"),
        onSplitHorizontal: log("split-horizontal"),
        onSplitVertical: log("split-vertical"),
        onSplitGrid: log("grid"),
        onToggleZoom: log("zoom"),
        tools: tools.map((t) => ({ ...t, icon: null })),
        frontToolId,
        onSelectTool: (id: string) => void calls.push(`tool ${id}`),
        onCloseTool: (id: string) => void calls.push(`close ${id}`),
        companion: companion ? { ...companion, onToggle: log("companion") } : undefined,
      })),
    ),
  );
  mounted = { root, container };
  const bar = container.firstElementChild as HTMLElement;
  const tabs = () => [...bar.querySelectorAll('[aria-label="Stage tabs"] button[data-terminal-id]')] as HTMLButtonElement[];
  const radios = () => [...bar.querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
  const named = (name: string) => {
    const found = ([...bar.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.getAttribute("aria-label") === name);
    assert.ok(found, `no button named ${name}`);
    return found;
  };
  return { bar, calls, tabs, radios, named };
}

test("the stage tab bar is 34 px tall", () => {
  const { bar } = render();
  assert.equal(STAGE_TAB_BAR_HEIGHT, 34);
  assert.equal(getComputedStyle(bar).height, "34px");
});

test("each terminal has a tab named for it, and the shown terminal's tab is current", () => {
  const { tabs } = render({ currentId: "b" });
  assert.deepEqual(tabs().map((t) => t.getAttribute("aria-label")), ["planner", "coder", "pwsh"]);
  assert.deepEqual(tabs().map((t) => t.getAttribute("aria-current")), [null, "true", null]);
});

test("one click on a tab shows its terminal", () => {
  const { tabs, calls } = render();
  act(() => tabs()[2].click());
  assert.deepEqual(calls, ["select c"]);
});

test("no element claims role=tab, which would promise the tab keyboard pattern", () => {
  const { bar } = render();
  assert.equal(bar.querySelectorAll('[role="tab"], [role="tablist"]').length, 0);
});

test("the bar holds only the tabs, New terminal, the layout switchers and Zoom", () => {
  const { bar } = render({ layout: "grid" });
  const names = ([...bar.querySelectorAll("button")] as HTMLButtonElement[]).map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(names, ["planner", "coder", "pwsh", "New terminal", "Single", "Split horizontal", "Split vertical", "2 x 2 grid", "Zoom pane"]);
});

test("the layout switchers are one radio group, checked on the current layout", () => {
  const { bar, radios } = render({ layout: "split-horizontal" });
  assert.equal(bar.querySelector('[role="radiogroup"]')?.getAttribute("aria-label"), "Layout");
  assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "true", "false", "false"]);
  // Only the checked radio is in the tab order; the arrow keys move within the group.
  assert.deepEqual(radios().map((r) => r.tabIndex), [-1, 0, -1, -1]);
});

test("each layout switcher runs the same action as its chord", () => {
  const { radios, calls } = render();
  for (const radio of radios()) act(() => radio.click());
  assert.deepEqual(calls, ["single", "split-horizontal", "split-vertical", "grid"]);
});

test("the arrow keys move focus between layouts, wrapping, without switching the layout", () => {
  const { radios, calls } = render({ layout: "split-horizontal" });
  const key = (el: HTMLElement, k: string) =>
    act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
  key(radios()[1], "ArrowRight");
  assert.equal(document.activeElement === radios()[2], true);
  key(radios()[2], "ArrowLeft");
  assert.equal(document.activeElement === radios()[1], true);
  key(radios()[0], "ArrowLeft");
  assert.equal(document.activeElement === radios()[3], true);
  assert.deepEqual(calls, []);
});

test("while a pane is zoomed, the layout it came from stays checked", () => {
  const { radios, named } = render({ layout: "single", zoomedFromLayout: "grid" });
  assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "false", "false", "true"]);
  assert.equal(named("Zoom pane").getAttribute("aria-pressed"), "true");
});

test("Zoom is a toggle that shows whether the pane is zoomed and runs the zoom action", () => {
  const off = render();
  assert.equal(off.named("Zoom pane").getAttribute("aria-pressed"), "false");
  act(() => off.named("Zoom pane").click());
  assert.deepEqual(off.calls, ["zoom"]);
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;
  const on = render({ layout: "single", zoomedFromLayout: "split-horizontal" });
  assert.equal(on.named("Zoom pane").getAttribute("aria-pressed"), "true");
});

test("a stage tab tool has its own tab after the terminals; in front, it is the current tab", () => {
  const { bar, tabs, named, calls } = render({ tools: [{ id: "swarm-builder", label: "Swarm builder" }], frontToolId: "swarm-builder" });
  const toolTab = bar.querySelector('[aria-label="Stage tabs"] button[data-stage-tool="swarm-builder"]') as HTMLButtonElement;
  assert.ok(toolTab, "the tool has a tab");
  assert.equal(toolTab.getAttribute("aria-label"), "Swarm builder");
  assert.equal(toolTab.getAttribute("aria-current"), "true");
  assert.deepEqual(tabs().map((t) => t.getAttribute("aria-current")), [null, null, null], "no terminal tab is current");

  act(() => toolTab.click());
  act(() => named("Close Swarm builder").click());
  assert.deepEqual(calls, ["tool swarm-builder", "close swarm-builder"]);
});

test("with the tool behind the terminals its tab is not current", () => {
  const { bar, tabs } = render({ tools: [{ id: "swarm-builder", label: "Swarm builder" }], frontToolId: null, currentId: "b" });
  const toolTab = bar.querySelector('button[data-stage-tool="swarm-builder"]') as HTMLButtonElement;
  assert.equal(toolTab.getAttribute("aria-current"), null);
  assert.deepEqual(tabs().map((t) => t.getAttribute("aria-current")), [null, "true", null]);
});

test("the active stage tab's underline glows in the accent, for a terminal tab and a tool tab", () => {
  installShellLook("tron");
  const { bar } = render({ currentId: "b" });
  const underline = (scope: Element | null) => {
    const line = scope?.querySelector("[data-neon]");
    assert.ok(line, "no underline");
    return getComputedStyle(line);
  };
  const coder = bar.querySelector('[data-terminal-id="b"]');
  assert.equal(underline(coder).backgroundColor, "#18e0ff");
  assert.match(underline(coder).boxShadow, /#18e0ff/);
  assert.equal(bar.querySelector('[data-terminal-id="a"] [data-neon]') === null, true, "only the active tab is lit");
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;
  const withTool = render({ tools: [{ id: "swarm", label: "Swarm builder" }], frontToolId: "swarm" });
  const tool = withTool.bar.querySelector('[data-stage-tool="swarm"]')?.parentElement ?? null;
  assert.equal(underline(tool).backgroundColor, "#18e0ff");
});

test("the companion's toggle is the last button on the bar, after Zoom", () => {
  const { bar } = render({ companion: { folded: false, waiting: false } });
  const names = ([...bar.querySelectorAll("button")] as HTMLButtonElement[]).map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(names.slice(-2), ["Zoom pane", "Fold companion"]);
});

test("the toggle folds the companion, and names its chord", () => {
  const { named, calls } = render({ companion: { folded: false, waiting: false } });
  const toggle = named("Fold companion");
  assert.equal(toggle.title, "Fold companion (Ctrl+Shift+B b)");
  act(() => toggle.click());
  assert.deepEqual(calls, ["companion"]);
});

test("while the companion is folded the same button unfolds it", () => {
  const { named, calls } = render({ companion: { folded: true, waiting: false } });
  const toggle = named("Unfold companion");
  assert.equal(toggle.title, "Unfold companion (Ctrl+Shift+B b)");
  act(() => toggle.click());
  assert.deepEqual(calls, ["companion"]);
});

test("a folded companion with a question waiting marks the toggle, in its name and with the waiting dot", () => {
  const { named } = render({ companion: { folded: true, waiting: true } });
  const toggle = named("Unfold companion, a question is waiting");
  assert.ok(toggle.querySelector("[data-waiting-dot]"));
});

test("the toggle has no waiting mark while the companion shows, since its view switch has one", () => {
  const { named } = render({ companion: { folded: false, waiting: true } });
  assert.equal(named("Fold companion").querySelector("[data-waiting-dot]") === null, true);
});

test("the toggle of a folded companion has no waiting mark while nothing waits", () => {
  const { named } = render({ companion: { folded: true, waiting: false } });
  assert.equal(named("Unfold companion").querySelector("[data-waiting-dot]") === null, true);
});

test("every chord hint on the bar names the chord prefix the operator picked", () => {
  const { bar, tabs, named } = render({ layout: "split-horizontal", companion: { folded: false, waiting: false }, chordPrefix: "ctrl-a" });
  assert.equal(tabs()[0].title, "planner (Ctrl+A 1)");
  assert.equal(named("New terminal").title, "New terminal (Ctrl+A n)");
  assert.equal(named("Zoom pane").title, "Zoom pane (Ctrl+A z)");
  assert.equal(named("Fold companion").title, "Fold companion (Ctrl+A b)");
  const titles = ([...bar.querySelectorAll("[title]")] as HTMLElement[]).map((el) => el.title);
  assert.deepEqual(
    titles.filter((title) => title.includes("Ctrl+Shift+B")),
    [],
    "no hint still names the default prefix"
  );
  assert.equal(titles.filter((title) => title.includes("Ctrl+A ")).length, titles.length, "every titled control names Ctrl+A");
});
