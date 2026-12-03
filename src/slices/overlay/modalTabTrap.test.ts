/// <reference types="node" />
// The modals built on `useOverlay` alone keep Tab inside their panel (#985): Tab from the last
// control goes to the first and Shift+Tab from the first to the last, never out to the page behind.
// Each renders the real modal into happy-dom, with Tauri's `invoke`, the out-of-process boundary,
// faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { PrePrAuditModal } = await import("../audit/PrePrAuditModal.tsx");
const { CommandPalette } = await import("../command-palette/CommandPalette.tsx");
const { BroadcastDialog } = await import("../orchestrator/BroadcastDialog.tsx");
const { OpenProjectDialog } = await import("../workspace/OpenProjectDialog.tsx");
const { DiffViewerDrawer } = await import("../bridge/DiffViewerDrawer.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

fakeInvoke(async (command) => {
  switch (command) {
    case "run_pre_pr_audit":
      return {
        passed: true,
        blocker_count: 0,
        warning_count: 0,
        info_count: 0,
        files_scanned: 1,
        violations: [],
        generated_at: "2026-12-03T00:00:00Z",
      };
    case "open_project_places":
      return { home: "C:\\Users\\me", drives: ["C:\\"] };
    case "list_recent_projects":
      return [];
    case "list_folder":
      return { path: "C:\\Users\\me", entries: [], truncated: false };
    case "inspect_folder":
      return { exists: false, is_git: false, branch: null };
    default:
      throw new Error(`no fake for ${command}`);
  }
});

const noop = () => {};

const MODALS: { name: string; element: () => ReactElement }[] = [
  {
    name: "Pre-PR audit",
    element: () =>
      createElement(PrePrAuditModal, { isOpen: true, projectPath: "C:/repo", projectName: "repo", onClose: noop }),
  },
  {
    name: "Command palette",
    element: () =>
      createElement(CommandPalette, {
        isOpen: true,
        onClose: noop,
        projects: [],
        activeProject: "",
        terminals: [],
        activeTerminalId: null,
        onSelectProject: noop,
        onSelectTerminal: noop,
        onSetLayout: noop,
        onToggleZoom: noop,
        onFocusNextPane: noop,
        onNewTerminal: noop,
        onOpenWorkspaceSettings: noop,
        onOpenSettings: noop,
        onOpenSwarmBuilder: noop,
        onLaunchSwarmPreset: noop,
        savedSwarms: [],
        onOpenActionLog: noop,
        onBroadcast: noop,
        onOpenDiffInspector: noop,
        onAddProject: noop,
      }),
  },
  {
    name: "Broadcast",
    element: () => createElement(BroadcastDialog, { isOpen: true, project: "C:/repo", onClose: noop }),
  },
  {
    name: "Open project",
    element: () =>
      createElement(OpenProjectDialog, {
        isOpen: true,
        onClose: noop,
        projects: [],
        onAddProject: async () => {},
        onSelectProject: noop,
      }),
  },
  {
    name: "Diff viewer",
    element: () => createElement(DiffViewerDrawer, { isOpen: true, onClose: noop, events: [], terminals: [], activeTerminalId: null }),
  },
];

async function render(modal: () => ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  mounted = { root: createRoot(container), container };
  const { root } = mounted;
  await act(async () =>
    root.render(createElement("div", null, createElement("button", { type: "button" }, "Behind"), modal())),
  );
  // Let a modal's first backend answers land.
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

/** The panel's controls Tab reaches, in document order. */
function tabbable(): HTMLElement[] {
  const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
  return [...panel.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href], [tabindex]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.closest("[hidden]") === null,
  );
}

/** Presses Tab, with Shift when `shift`, on the focused element; true when the browser's own Tab was held back. */
async function pressTab(shift: boolean): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
  await act(async () => {
    document.activeElement!.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

for (const { name, element } of MODALS) {
  test(`${name}: Tab from the last control goes to the first, Shift+Tab from the first to the last`, async () => {
    await render(element);
    const controls = tabbable();
    assert.equal(controls.length >= 1, true, "the panel has a control Tab reaches");
    const first = controls[0];
    const last = controls[controls.length - 1];

    last.focus();
    assert.equal(await pressTab(false), true, "Tab from the last control is held in the panel");
    assert.equal(document.activeElement === first, true, "Tab from the last control lands on the first");

    assert.equal(await pressTab(true), true, "Shift+Tab from the first control is held in the panel");
    assert.equal(document.activeElement === last, true, "Shift+Tab from the first control lands on the last");
  });
}
