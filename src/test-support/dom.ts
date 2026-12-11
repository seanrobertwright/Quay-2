/// <reference types="node" />
// Component tests under `node --test`. Importing this module installs a happy-dom window as the
// globals React renders into, a fake Tauri `invoke` (the out-of-process boundary), stand-ins for
// Tauri's event listening and for the window a component is in, and a load hook that compiles
// `.tsx` with TypeScript, which Node's own type stripping doesn't handle,
// and loads a stylesheet a component imports as an empty module.
// Static imports are all loaded before any module runs, so a test imports the components it
// renders with `await import(...)` after this module.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { Window } from "happy-dom";
import { act, type ReactElement } from "react";
import type { Root } from "react-dom/client";

/** The module at `url`, a file of TypeScript, as a load hook returns it: compiled, with `options` over those every module is compiled with. */
export function compiled(url: string, options: ts.CompilerOptions): { format: "module"; source: string; shortCircuit: true } {
  const fileName = fileURLToPath(url);
  const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, ...options },
  });
  return { format: "module", source: outputText, shortCircuit: true };
}

registerHooks({
  load(url, context, nextLoad) {
    // A stylesheet a component imports, such as React Flow's, styles nothing a test reads.
    if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    return compiled(url, { verbatimModuleSyntax: true });
  },
});

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

const window = new Window({ url: "http://localhost/" });
let invokeImpl: Invoke = (cmd) => Promise.reject(new Error(`no fake for ${cmd}`));
// A component's `listen` and its unlisten reach Tauri's event internals and the event plugin's
// commands as well as `invoke`. They get stand-ins, so a test fakes only the commands its component
// calls, and an event is delivered only when the test sends it with `emitEvent`.
type Callback = (event: { event: string; id: number; payload: unknown }) => void;
const callbacks: Callback[] = [];
const listeners = new Map<number, { event: string; callback: Callback }>();
let lastListener = 0;
let minimized = false;
const fakeEventCommands = new Map<string, (args: Record<string, unknown>) => unknown>([
  [
    "plugin:event|listen",
    ({ event, handler }) => {
      listeners.set((lastListener += 1), { event: String(event), callback: callbacks[Number(handler)] });
      return lastListener;
    },
  ],
  ["plugin:event|unlisten", () => null],
  ["plugin:window|is_minimized", () => minimized],
]);
Object.assign(window, {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args: Record<string, unknown>) => {
      const fake = fakeEventCommands.get(cmd);
      return fake ? Promise.resolve(fake(args)) : invokeImpl(cmd, args);
    },
    transformCallback: (callback: Callback) => callbacks.push(callback) - 1,
    // A component that asks which window it is in, with `getCurrentWindow()`, is in Quay's main one.
    metadata: { currentWindow: { label: "main" } },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (_event: string, id: number) => void listeners.delete(id) },
});

const globals = globalThis as Record<string, unknown>;
// React Flow, which draws the run canvas, observes its pane's size with a bare `ResizeObserver`, and a
// paged list watches its last row with a bare `IntersectionObserver`, and CodeMirror, which draws the
// conflict resolver's panes, watches its content with a bare `MutationObserver`.
for (const key of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "getComputedStyle", "ResizeObserver", "IntersectionObserver", "MutationObserver"]) {
  // Node's own `navigator` is a getter, so each global is defined rather than assigned.
  Object.defineProperty(globalThis, key, { value: (window as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
}
for (const key of ["requestAnimationFrame", "cancelAnimationFrame"] as const) {
  // Called bare by components, so each is bound to the window it belongs to.
  globals[key] = window[key].bind(window);
}
for (const key of ["setTimeout", "clearTimeout"] as const) {
  // happy-dom keeps its own copy of Node's timers, so a component's `window.setTimeout` would
  // escape `mock.timers`. Each call goes to the global at call time instead.
  Object.assign(window, { [key]: (...args: unknown[]) => (globalThis[key] as (...a: unknown[]) => unknown)(...args) });
}
globals.window = window;
// Tells React that updates are wrapped in `act`.
globals.IS_REACT_ACT_ENVIRONMENT = true;

/** Answers the components' Tauri `invoke` calls, except event listening, with `impl` until the next call. */
export function fakeInvoke(impl: Invoke): void {
  invokeImpl = impl;
}

/** Delivers the Tauri event `event` to whatever listens for it. */
export function emitEvent(event: string, payload: unknown): void {
  for (const [id, listener] of [...listeners]) if (listener.event === event) listener.callback({ event, id, payload });
}

/** Minimizes Quay's window, or restores it, telling the page only what Tauri does: that the window was resized. Call it inside `act`, and restore it before the test ends. */
export function setMinimized(to: boolean): void {
  minimized = to;
  emitEvent("tauri://resize", to ? { width: 0, height: 0 } : { width: 1280, height: 800 });
}

/** Types `value` into `field` as the operator would: sets its value past React's tracker and fires the input event React listens for. Call it inside `act`. */
export function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

// Loaded on first use: react-dom decides whether it has a DOM when it loads, so it must load after
// the globals above are in place.
let mounted: { root: Root; container: HTMLElement } | null = null;

/** Renders `element` into a container on the page, into the same root when one is mounted already. Pair it with `afterEach(unmount)`. */
export async function mount(element: ReactElement): Promise<void> {
  if (!mounted) {
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.append(container);
    mounted = { root: createRoot(container), container };
  }
  const { root } = mounted;
  await act(async () => root.render(element));
}

/** Unmounts what `mount` rendered and removes its container; does nothing when nothing is mounted. */
export function unmount(): void {
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  mounted = null;
}

/** Presses Tab, with Shift when `shift`, on the focused element; true when a handler held the browser's own Tab back. */
export async function pressTab(shift: boolean): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
  await act(async () => {
    document.activeElement!.dispatchEvent(event);
  });
  return event.defaultPrevented;
}
