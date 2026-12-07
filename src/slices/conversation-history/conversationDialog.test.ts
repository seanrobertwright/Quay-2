import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { HistoryEntry } from "./history.ts";
const { HistoryButton } = await import("./ConversationHistory.tsx");
const { HistorySettings } = await import("./HistorySettings.tsx");
let root: Root | null = null;
let container: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); container?.remove(); root = null; });
async function mount(element: ReturnType<typeof createElement>) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(element));
}
function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(b => b.textContent === label);
  assert.ok(found, `button ${label} exists`); return found;
}
const conversation = { id: "a", folder: "project", title: "A2A exchanges", source: "a2a", notice: "Partial history", startedAt: 1 };
const entry = (id: number): HistoryEntry => ({ id, key: String(id), at: 1, speaker: "Ada", participant: "ada", recipient: "bob", detail: "Broadcast delivery", content: "<img src=x onerror=alert(1)>", chars: 28 });

test("choosing a conversation keeps keyboard focus inside the dialog", async () => {
  fakeInvoke(async cmd => {
    if (cmd === "history_list") return { conversations:[conversation], captureStart:1, gaps:false, error:null };
    if (cmd === "history_page") return { conversation, entries:[entry(1)], revision:1, error:null };
    throw new Error(`unexpected ${cmd}`);
  });
  await mount(createElement(HistoryButton, { folder:"project" }));
  await act(async () => button("View conversation").click());
  const choice = [...document.querySelectorAll("button")].find(b => b.textContent?.includes("A2A exchanges"))!;
  choice.focus();
  await act(async () => choice.click());
  assert.equal(document.activeElement === button("All conversations"), true);
  await act(async () => button("All conversations").click());
  assert.equal(document.activeElement === button("Close"), true);
});

test("dialog renders bounded safe bubbles, loads older pages and restores focus after Escape", async () => {
  const calls: string[] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "history_page") return { conversation, entries: Array.from({ length: 40 }, (_, i) => entry((args.before ? 1 : 41) + i)), revision: 1, error: null };
    throw new Error(`unexpected ${cmd}`);
  });
  await mount(createElement(HistoryButton, { folder: "project", id: "a" }));
  const trigger = button("View conversation"); trigger.focus();
  await act(async () => trigger.click());
  assert.ok(document.querySelector('[role="dialog"]'));
  assert.equal(document.querySelectorAll("[data-entry]").length, 40);
  assert.equal(document.querySelectorAll("img").length, 0);
  await act(async () => button("Load older").click());
  assert.equal(document.querySelectorAll("[data-entry]").length, 80);
  await act(async () => button("Load older").click());
  assert.equal(document.querySelectorAll("[data-entry]").length, 80);
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape", bubbles:true })));
  assert.equal(document.querySelector('[role="dialog"]') === null, true);
  assert.equal(document.activeElement === trigger, true);
  assert.ok(calls.every(cmd => cmd === "history_page"), "opening history never sends a message or permission");
});

test("a destructive settings edit offers three choices and export cancellation leaves the saved policy", async () => {
  const changes: unknown[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "history_limits") return { days:90, bytes:1073741824 };
    if (cmd === "history_preview") return { token:"decision", limits:args.limits, entries:10, count:1, affected:[conversation] };
    if (cmd === "history_apply") { changes.push(args); return false; }
    throw new Error(`unexpected ${cmd}`);
  });
  await mount(createElement(HistorySettings));
  const days = document.querySelector("input")!;
  await act(async () => typeInto(days, "1"));
  await act(async () => button("Review and save limits").click());
  assert.ok(button("Apply without export")); assert.ok(button("Cancel"));
  await act(async () => button("Export then apply").click());
  assert.deepEqual(changes, [{ token:"decision", export:true }]);
  assert.match(document.body.textContent ?? "", /Saved: 90 days/);
  assert.match(document.body.textContent ?? "", /Export cancelled/);
});

test("new arrivals preserve a reader away from the bottom until New messages is chosen", async (t) => {
  t.mock.timers.enable({ apis:["setTimeout"] });
  let latest = Array.from({ length:40 }, (_, i) => entry(i + 1));
  fakeInvoke(async cmd => {
    assert.equal(cmd, "history_page");
    return { conversation, entries:latest, revision:1, error:null };
  });
  await mount(createElement(HistoryButton, { folder:"project", id:"a" }));
  await act(async () => button("View conversation").click());
  const region = document.querySelector<HTMLElement>('[aria-label="Conversation entries"]')!;
  Object.defineProperties(region, { scrollHeight:{ value:1000, configurable:true }, clientHeight:{ value:300, configurable:true } });
  region.scrollTop = 200;
  await act(async () => region.dispatchEvent(new Event("scroll", { bubbles:true })));
  latest = Array.from({ length:40 }, (_, i) => entry(i + 2));
  await act(async () => t.mock.timers.tick(2000));
  assert.equal(document.querySelector("[data-entry]")?.getAttribute("data-entry"), "1");
  assert.equal(region.scrollTop, 200);
  await act(async () => button("New messages").click());
  assert.equal(document.querySelector("[data-entry]")?.getAttribute("data-entry"), "2");
});

test("an older page cannot discard the reader's row after they scroll during the request", async () => {
  let finish: ((page: unknown) => void) | undefined;
  fakeInvoke(async (cmd, args) => {
    assert.equal(cmd, "history_page");
    if (args.before && (args.before as number[])[1] === 41) return new Promise(resolve => { finish = resolve; });
    return { conversation, entries:Array.from({ length:40 }, (_, i) => entry((args.before ? 41 : 81) + i)), revision:1, error:null };
  });
  await mount(createElement(HistoryButton, { folder:"project", id:"a" }));
  await act(async () => button("View conversation").click());
  await act(async () => button("Load older").click());
  assert.equal(document.querySelectorAll("[data-entry]").length, 80);
  const rows = [...document.querySelectorAll<HTMLElement>("[data-entry]")];
  let visibleIndex = 0;
  rows.forEach((row, i) => { row.getBoundingClientRect = () => ({ top:i - visibleIndex, bottom:i - visibleIndex + 1 }) as DOMRect; });
  await act(async () => button("Load older").click());
  assert.ok(finish);
  visibleIndex = 60;
  await act(async () => finish!({ conversation, entries:Array.from({ length:40 }, (_, i) => entry(i + 1)), revision:1, error:null }));
  assert.equal(document.querySelectorAll("[data-entry]").length, 80);
  assert.ok(document.querySelector('[data-entry="101"]'), "the reader's current row survives");
  assert.match(document.body.textContent ?? "", /Scroll upward before loading older/);
});
