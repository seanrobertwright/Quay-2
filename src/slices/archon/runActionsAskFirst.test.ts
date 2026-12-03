/// <reference types="node" />
// The Archon run monitor's Cancel and Abandon ask first and do nothing unless the operator confirms
// (#1008). The dialog plugin replaces `window.confirm` with an async function whose Promise is
// truthy, so the monitor asks with Quay's own prompt instead. Tauri's `invoke`, the out-of-process
// boundary, is faked: it answers `archon_get_run_detail` and records `archon_run_action`.
import { fakeInvoke } from "../../test-support/dom.ts";
import { answerConfirm, confirmPrompt, confirmReturnsPromise } from "../../test-support/confirmPrompt.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ArchonRun } from "./types.ts";

const { ArchonRunMonitor } = await import("./ArchonRunMonitor.tsx");

const NOW = Date.UTC(2026, 11, 3, 18, 0);

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
});

/** Renders a run with `status`; the run actions sent to the backend land in the returned list. */
async function render(status: string): Promise<string[]> {
  const run: ArchonRun = { id: "1a2b3c4d5e6f7a8b", workflow_name: "owner/lril-sdlc:implement", status, started_ms: NOW - 60_000 };
  const actions: string[] = [];
  confirmReturnsPromise();
  fakeInvoke(async (command, args) => {
    if (command === "archon_run_action") {
      actions.push(`${String(args.runId)} ${String(args.action)}`);
      return null;
    }
    if (command !== "archon_get_run_detail") throw new Error(`no fake for ${command}`);
    return {
      run,
      nodes: [],
      active_nodes: [],
      logs: [],
      total_events: 0,
      hidden_hook_events: 0,
      logs_truncated: false,
      messages: [],
      pending_approval: null,
      fetched_at_ms: NOW,
    };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () =>
    root.render(
      createElement(ArchonRunMonitor, {
        runs: [run],
        workflows: [],
        selectedRunId: run.id,
        onSelectRun: () => {},
        serviceOnline: true,
        showRunList: false,
      }),
    ),
  );
  // The monitor's first read lands after its effect starts.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return actions;
}

function press(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  assert.ok(button, `no button ${label}`);
  act(() => button.click());
}

const ACTIONS = [
  { label: "Cancel", status: "running", action: "cancel", question: "Cancel run 1a2b3c4d (lril-sdlc:implement)?" },
  { label: "Abandon", status: "failed", action: "abandon", question: "Abandon run 1a2b3c4d? It cannot be resumed afterwards." },
];

for (const { label, status, action, question } of ACTIONS) {
  for (const answer of [false, "escape"] as const) {
    test(`declining ${label} run (${answer === false ? "the button that declines" : "Escape"}) leaves the run as it was`, async () => {
      const actions = await render(status);
      press(label);
      await answerConfirm(answer);
      assert.deepEqual(actions, []);
      assert.equal(confirmPrompt() === null, true, "the prompt closes");
    });
  }

  test(`confirming ${label} run sends it once, after asking the unchanged question`, async () => {
    const actions = await render(status);
    press(label);
    assert.deepEqual(actions, [], "nothing is sent before the operator answers");
    assert.equal(await answerConfirm(true), question);
    assert.deepEqual(actions, [`1a2b3c4d5e6f7a8b ${action}`]);
  });
}
