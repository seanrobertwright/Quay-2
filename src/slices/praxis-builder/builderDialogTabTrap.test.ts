/// <reference types="node" />
// Each dialog the Praxis builder lays over itself keeps Tab inside it (#1012): Tab from its last
// control goes to its first and Shift+Tab from its first to its last. None uses the shared overlay
// hooks; the builder's key handler holds Tab inside whichever is open, and the quit prompt, drawn
// outside the builder, holds it itself. They render the real builder into happy-dom and fake only
// Tauri's `invoke`, the out-of-process boundary.
import { emitEvent, fakeInvoke, mount, pressTab, typeInto, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { PraxisBuilder } = await import("./PraxisBuilder.tsx");

const PROJECT = "C:/project";
const GRAPH = "release-review";
const TEMPLATE = "release";

afterEach(unmount);

/**
 * The backend: the project lists one graph, GRAPH, with one TASK node, changed since the last
 * commit, and one workflow template, TEMPLATE. No host is set up. A save finds the file changed on
 * disk.
 */
fakeInvoke(async (command, args) => {
  switch (command) {
    case "praxis_list":
      return {
        entries: args.kind === "graphs" ? [{ id: GRAPH }] : args.kind === "templates" ? [{ id: TEMPLATE, templateDigest: "digest" }] : [],
        truncated: false,
      };
    case "praxis_changes":
      return { files: [{ kind: "graphs", id: GRAPH, status: "modified" }] };
    case "praxis_diff":
      return { path: `.praxis/graphs/${GRAPH}.json`, status: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n", truncated: false };
    case "praxis_check_context":
      return { contracts: [], unchecked: [] };
    case "praxis_read":
      return args.kind === "templates"
        ? { id: TEMPLATE, kind: "templates", missing: false, contentHash: "h", content: { nodes: [] } }
        : {
            id: GRAPH,
            kind: "graphs",
            missing: false,
            contentHash: "h",
            content: { id: GRAPH, revision: "r", nodes: [{ id: "build", kind: "TASK", dependsOn: [], config: {} }] },
          };
    case "praxis_path":
      return `${PROJECT}/.praxis/templates/${TEMPLATE}.json`;
    case "praxis_delete":
      return { files: [`.praxis/graphs/${GRAPH}.json`], referrers: [], unchecked: [] };
    case "praxis_save":
      return { status: "conflict", reason: "changed" };
    case "praxis_graph_pin":
      return null;
    case "praxis_binding_suggestions":
      return { agentId: [], protocolBindingId: [], action: [], resource: [] };
    case "praxis_validate":
      return { verdict: null, diagnostics: [], omitted: { errors: 0, warnings: 0, info: 0 } };
    case "praxis_host_condition":
      return { state: "noHostSetUp" };
    case "praxis_host_workflows_list":
    case "praxis_host_graphs_list":
      return { kind: "noHost", message: `praxis: There is no Praxis host connection descriptor at ${PROJECT}.` };
    default:
      throw new Error(`unexpected invoke ${command}`);
  }
});

/** Lets the backend's answers land. */
async function settle() {
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function showBuilder(): Promise<HTMLElement> {
  await mount(createElement(PraxisBuilder, { isOpen: true, project: { path: PROJECT, name: "project" }, onClose: () => {}, onAddProject: () => {} }));
  await settle();
  const builder = document.querySelector<HTMLElement>('section[aria-label="Praxis Builder"]');
  assert.ok(builder, "the builder is shown");
  return builder;
}

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")];

/** Clicks the button in `root` that `find` picks, named `what` in a failure. */
async function press(root: ParentNode, find: (b: HTMLButtonElement) => boolean, what: string) {
  const button = buttons(root).find(find);
  assert.ok(button, `the builder has ${what}`);
  await act(async () => button.click());
  await settle();
}

const openGraph = (builder: HTMLElement) => press(builder, (b) => b.title === GRAPH, `a row for ${GRAPH}`);
const openTemplate = (builder: HTMLElement) => press(builder, (b) => b.title === TEMPLATE, `a row for ${TEMPLATE}`);

/** The dialog's controls Tab reaches, in document order. */
function tabbable(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href], [tabindex]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.closest("[hidden]") === null,
  );
}

/** The open modal dialog whose title matches `title`. */
function dialogTitled(title: RegExp): HTMLElement {
  const dialog = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].find((d) => {
    const label = document.getElementById(d.getAttribute("aria-labelledby") ?? "");
    return title.test(label?.textContent ?? d.getAttribute("aria-label") ?? "");
  });
  assert.ok(dialog, `a dialog titled ${title} is open`);
  return dialog;
}

async function assertTabStaysInside(dialog: HTMLElement) {
  const controls = tabbable(dialog);
  assert.equal(controls.length >= 1, true, "the dialog has a control Tab reaches");
  const first = controls[0];
  const last = controls[controls.length - 1];

  last.focus();
  assert.equal(await pressTab(false), true, "Tab from the last control is held in the dialog");
  assert.equal(document.activeElement === first, true, "Tab from the last control lands on the first");

  assert.equal(await pressTab(true), true, "Shift+Tab from the first control is held in the dialog");
  assert.equal(document.activeElement === last, true, "Shift+Tab from the first control lands on the last");
}

test("Keyboard shortcuts: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openGraph(builder);
  await press(builder, (b) => b.getAttribute("aria-label") === "Keyboard shortcuts", "a Keyboard shortcuts button");
  await assertTabStaysInside(dialogTitled(/shortcuts/i));
});

test("Go to node: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openGraph(builder);
  const card = builder.querySelector<HTMLElement>('.react-flow__node[data-id="build"]');
  assert.ok(card, "the graph is drawn");
  card.focus();
  await act(async () => {
    card.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await settle();
  await assertTabStaysInside(dialogTitled(/go to/i));
});

test("Changes diff: Tab stays inside", async () => {
  const builder = await showBuilder();
  await press(builder, (b) => b.getAttribute("aria-label") === `${GRAPH}: changed since last commit. Show the diff`, "the graph's changed badge");
  await assertTabStaysInside(dialogTitled(/^Changes to/));
});

test("Install on host: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openTemplate(builder);
  await press(builder, (b) => b.textContent === "Install on host…", "Install on host…");
  await assertTabStaysInside(dialogTitled(/^Install/));
});

test("Delete prompt: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openGraph(builder);
  await press(builder, (b) => b.getAttribute("aria-label") === `Delete ${GRAPH}`, `Delete ${GRAPH}`);
  await assertTabStaysInside(dialogTitled(/^Delete/));
});

test("Save conflict prompt: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openTemplate(builder);
  await press(builder, (b) => b.textContent === "Save", "Save");
  await assertTabStaysInside(dialogTitled(/changed on disk/));
});

test("Quit prompt: Tab stays inside", async () => {
  const builder = await showBuilder();
  await openTemplate(builder);
  const field = builder.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'form[aria-label^="Workflow template "] input[type="text"], form[aria-label^="Workflow template "] textarea',
  );
  assert.ok(field, "the template has a field to edit");
  await act(async () => typeInto(field, "edited"));
  await act(async () => emitEvent("tauri://close-requested", null));
  await settle();
  await assertTabStaysInside(dialogTitled(/before quitting/));
});
