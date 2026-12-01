/// <reference types="node" />
// The Group chat stage tab says, in text, which Windows sandbox mode the room's Codex seats run under.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom } = await import("./roomFixtures.ts");

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0";

let mounted: { root: Root; container: HTMLElement } | null = null;
const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  if (userAgent) Object.defineProperty(navigator, "userAgent", userAgent);
  else delete (navigator as { userAgent?: string }).userAgent;
});

async function tabText(cli: string, mode: string | null): Promise<string> {
  Object.defineProperty(navigator, "userAgent", { value: WINDOWS, configurable: true });
  const raw: Record<string, unknown> = rawRoom(OPENING, [["seat-1", "running"]]);
  raw.seats = [{ id: "seat-1", name: "Seat 1", cli, sessionId: null }];
  raw.codexWindowsSandbox = mode;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container.textContent ?? "";
}

test("a room with Codex seats under unelevated says its commands can reach the network", async () => {
  const text = await tabText("codex", "unelevated");
  assert.ok(text.includes("unelevated Windows sandbox"), text);
  assert.ok(text.includes("a command they run can reach the network"), text);
});

test("a room with Codex seats and no mode says they can't run commands until a sandbox is set up", async () => {
  const text = await tabText("codex", null);
  assert.ok(text.includes("Codex seats can't run commands until a Windows sandbox is set up for Codex."), text);
});

test("a room with no Codex seat says nothing of a Windows sandbox", async () => {
  const text = await tabText("claude", "elevated");
  assert.ok(!text.includes("Windows sandbox"), text);
});
