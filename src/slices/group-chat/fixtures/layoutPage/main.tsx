// The page `tabLayout.test.ts` drives: Group chat's real stage tab, styled by Quay's own
// stylesheet, in a box the size of a stage tab, for a room of nine seats with a long plan. The room
// manager is a stand-in that answers each command with the room as it was; the workspace's
// terminal and Machina hooks do nothing.

import { useState } from "react";
import ReactDOM from "react-dom/client";
import { GroupChatTab } from "../../GroupChatTab.tsx";
import type { HandoffWorkspace } from "../../handoffApi.ts";
import { parseRoom } from "../../roomTypes.ts";
import { OPENING, gateRoom, rawRoom } from "../../roomFixtures.ts";
import "./page.css";

/** The rooms the page can show: running, paused by the operator, and at a Consensus gate. */
export type LayoutRoom = "running" | "paused" | "gate";

export interface LayoutPage {
  /** Draws a fresh tab for `room` in a box `width` by `height` pixels. */
  mount: (room: LayoutRoom, width: number, height: number) => void;
  /** Resizes the tab drawn last to `width` by `height` pixels, keeping it and its state. */
  resize: (width: number, height: number) => void;
}

/** Nine seats on every CLI, four of them on Antigravity, which the handoff picker lists as off with their reason. */
const CLIS = ["claude", "codex", "pig", "opencode", "claude", "antigravity", "antigravity", "antigravity", "antigravity"];
const SEATS = CLIS.map((cli, i) => ({ id: `seat-${i + 1}`, name: `Seat ${i + 1}`, cli, sessionId: null }));
const PRICED = { inputTokens: 52_000, outputTokens: 9_000, costUsd: 4.37 };
const UNPRICED = { inputTokens: 31_000, outputTokens: 5_600, costUsd: null };
/** Each seat's reply, the first one unpriced, so the meter shows dollars and unpriced tokens. */
const REPLIES = SEATS.map((seat, i) => ({
  kind: "reply",
  atMs: 2,
  phase: "proposals",
  round: 0,
  seatId: seat.id,
  text: "A proposal.",
  truncated: false,
  usage: i === 0 ? UNPRICED : PRICED,
  verdict: null,
}));
const LONG_PLAN = `## Problem\n\nWhy is the build slow?\n\n## Agreed approach\n\n${"Cache the index between runs and key it by the lockfile's hash. ".repeat(40)}\n\n## Rationale\n\n${"It is read on every build. ".repeat(60)}\n\n## Work breakdown\n\n${Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1}.`).join("\n")}\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone`;

function running() {
  const turns = SEATS.map((seat, i): [string, string] => [seat.id, i < 4 ? "running" : "queued"]);
  return { ...rawRoom([...OPENING, ...REPLIES], turns), seats: SEATS, budgetUsd: 50 };
}

function rooms(): Record<LayoutRoom, unknown> {
  const gate = gateRoom("consensus");
  return {
    running: running(),
    paused: { ...running(), status: "paused", pauseReason: "operator" },
    gate: {
      ...gate,
      seats: SEATS,
      budgetUsd: 50,
      transcript: [...gate.transcript, ...REPLIES],
      turns: SEATS.map((seat) => ({ seatId: seat.id, state: "answered", verdict: "agree" })),
      draft: { ...gate.draft, plan: LONG_PLAN },
      gate: { ...gate.gate, plan: LONG_PLAN },
    },
  };
}

let shown: unknown = null;
// The room manager's stand-in: the folder is always there, and every command answers the room as it was
Object.assign(window, {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string) => (cmd === "group_chat_folder_found" ? true : shown),
    transformCallback: () => 0,
  },
});

const handoff: HandoffWorkspace = {
  terminalNames: new Map(),
  terminalSize: () => ({ cols: 120, rows: 30 }),
  onOpened: () => {},
  onShow: () => {},
  machina: {
    readiness: async () => ({ configExists: true, configApproved: true, configError: null }),
    onOpenFactoryConfig: () => {},
    onOpenWorkOrders: () => {},
  },
};

interface Shown {
  room: LayoutRoom;
  width: number;
  height: number;
  key: number;
}

let show: (next: Shown) => void = () => {};
let resize: (width: number, height: number) => void = () => {};

function App() {
  const [drawn, setDrawn] = useState<Shown | null>(null);
  show = setDrawn;
  resize = (width, height) => setDrawn((before) => before && { ...before, width, height });
  if (drawn === null) return null;
  const raw = rooms()[drawn.room];
  shown = raw;
  return (
    <div data-tab-box="" style={{ width: drawn.width, height: drawn.height }} className="flex flex-col overflow-hidden">
      <GroupChatTab key={drawn.key} room={parseRoom(raw)} handoff={handoff} />
    </div>
  );
}

let mounts = 0;
const page: LayoutPage = {
  mount: (room, width, height) => show({ room, width, height, key: (mounts += 1) }),
  resize: (width, height) => resize(width, height),
};
(window as unknown as { __layoutPage: LayoutPage }).__layoutPage = page;

const root = document.getElementById("root");
if (root === null) throw new Error("the page has no #root");
ReactDOM.createRoot(root).render(<App />);
