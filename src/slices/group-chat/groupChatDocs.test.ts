/// <reference types="node" />
// The Group chat feature page against the built feature: its place in the docs, its words, and the
// limits and wording it states, read from the constants and labels Quay holds a room to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { GROUP_CHAT_ROWS_SHOWN, WORKTREE_REMOVED } from "./groupChatRows.ts";
import { BUILTIN_PRESETS } from "./presets.ts";
import { handoffPicker, permissionModes } from "./handoffView.ts";
import { BAND_LABELS } from "./pauseBand.ts";
import { waitingWords } from "./roomAttention.ts";
import { gateRoom } from "./roomFixtures.ts";
import { STILL_RUNNING } from "./roomFolders.ts";
import { STATUS_WORDS } from "./roomLabels.ts";
import { parseRoom, WAITING_REASONS } from "./roomTypes.ts";
import { SEAT_CLIS } from "./seatClis.ts";
import { limitsLine, newForm } from "./setupForm.ts";
import { rustConstant } from "../../test-support/rustConstant.ts";

const at = (path: string) => new URL(`../../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(at(path), "utf8");

const PAGE_PATH = "docs/features/group-chat.md";
const page = () => read(PAGE_PATH);
const states = (words: string) => assert.ok(page().includes(words), words);

test("the Group chat page is a feature page in the Features sidebar", () => {
  assert.ok(existsSync(at(PAGE_PATH)), PAGE_PATH);
  assert.ok(read("docs/.vitepress/config.mts").includes("link: '/features/group-chat'"), "sidebar link");
});

test("IDEAS.md marks P17 as built and points to the page", () => {
  const row = read("IDEAS.md").split("\n").find((line) => line.startsWith("| **P17**"));
  assert.ok(row !== undefined, "P17 row");
  assert.ok(row.startsWith("| **P17** ✅ |"), "P17 is ticked");
  assert.ok(row.includes("**Built"), "P17 says built");
  assert.ok(row.includes("(docs/features/group-chat.md)"), "P17 points to the page");
});

test("the page says perspective, never lens", () => {
  assert.ok(page().includes("perspective"), "perspective");
  assert.equal(/\blens(es)?\b/i.test(page()), false, "lens");
});

test("the page states each limit Quay holds a room to", () => {
  const least = rustConstant("group_chat/room.rs", "MIN_PARTICIPANTS");
  const seats = `${least} to ${rustConstant("group_chat/room.rs", "MAX_PARTICIPANTS")}`;
  states(`a team of ${seats} participant`);
  states(`| Participant seats | ${least} | ${seats}, plus the Synthesizer |`);
  const rounds = `${rustConstant("group_chat/room.rs", "MIN_ROUND_CAP")} to ${rustConstant("group_chat/room.rs", "MAX_ROUND_CAP")}`;
  states(`| Round cap | ${rustConstant("group_chat/room.rs", "DEFAULT_ROUND_CAP")} | ${rounds}, fixed`);
  const timeouts = `${rustConstant("group_chat/room.rs", "MIN_TURN_TIMEOUT_MINUTES")} to ${rustConstant("group_chat/room.rs", "MAX_TURN_TIMEOUT_MINUTES")} minutes`;
  const codexTimeout = rustConstant("group_chat/turn_watch.rs", "CODEX_STALL_OUTLASTED_MINUTES");
  states(`| Turn timeout | ${rustConstant("group_chat/room.rs", "DEFAULT_TURN_TIMEOUT_MINUTES")} minutes, or ${codexTimeout} with a Codex seat | ${timeouts}, fixed`);
  states(`the turn timeout defaults to ${codexTimeout} minutes while any seat, the Synthesizer included, runs on Codex`);
  const max = rustConstant("group_chat/budget.rs", "MAX_BUDGET_USD").toLocaleString("en-US");
  states(`| Room budget | $${rustConstant("group_chat/budget.rs", "DEFAULT_BUDGET_USD")} | More than $0 and at most $${max}, or empty for No budget.`);
  states(`| Runs at once, across every room | ${rustConstant("group_chat/pool.rs", "POOL_SIZE")} | Fixed |`);
  const runs = rustConstant("group_chat/failed_turns.rs", "MAX_RUNS_PER_TURN");
  states(`| Runs per seat per phase | ${runs} | Fixed |`);
  states(`at most ${runs} runs per phase`);
  states(`A retry starts ${rustConstant("group_chat/failed_turns.rs", "RETRY_DELAY_MS") / 1000} seconds after the failure`);
  states(`sits out ${rustConstant("group_chat/failed_turns.rs", "SIT_OUTS_TO_BENCH")} phases in a row`);
  states(`fewer than ${rustConstant("group_chat/rounds.rs", "FEWEST_ANSWERS")} participants answered`);
  states(`**At ${rustConstant("group_chat/budget.rs", "NOTICE_SHARE") * 100}%** of the budget`);
  states(`up to ${rustConstant("group_chat/deadlock.rs", "MAX_OPTIONS")} competing options`);
  states(`turn timeout under ${rustConstant("group_chat/turn_watch.rs", "CODEX_STALL_OUTLASTED_MINUTES")} minutes`);
  states(`at most ${rustConstant("group_chat/manager.rs", "MAX_REPLY_BYTES") / 2 ** 20} MB of any one reply`);
  states(`alive ${rustConstant("group_chat/controls.rs", "STOP_PATIENCE_MS") / 1000} seconds after Stop`);
  states(`kept for ${rustConstant("group_chat/room_records.rs", "ROOM_RECORD_KEEP_MS") / (24 * 60 * 60 * 1000)} days`);
  states(`at most the newest ${rustConstant("group_chat/room_records.rs", "ROOM_RECORDS_LISTED")} rooms of a folder`);
  const orders = `$${rustConstant("group_chat/work_orders.rs", "DEFAULT_BUDGET_USD")} and ${rustConstant("group_chat/work_orders.rs", "DEFAULT_MAX_CORRECTIONS")}.`;
  states(`defaults, ${orders}`);
  const caps = ["PROPOSAL_WORDS", "REVIEW_WORDS", "SYNTHESIS_WORDS"].map((name) => rustConstant("group_chat/prompts.rs", name).toLocaleString("en-US"));
  states(`${caps[0]} for a proposal, ${caps[1]} for a Review answer and ${caps[2]} for a draft`);
});

test("the page shows the limits line as the dialog draws it for a new team", () => {
  let key = 0;
  const line = limitsLine(newForm("claude", () => `seat-${key++}`));
  states(`It reads, for example, \`${line}\`.`);
  states(`It shows ${GROUP_CHAT_ROWS_SHOWN} rows and scrolls`);
});

test("the page names each CLI a seat can run on and the built-in presets' perspectives", () => {
  for (const cli of SEAT_CLIS) states(`**${cli.label}**`);
  for (const preset of BUILTIN_PRESETS) states(`| ${preset.title} | ${preset.seats.map((seat) => seat.perspective).join(", ")} |`);
});

test("the page uses the tab's own words for statuses, waiting rows, gate and band actions", () => {
  for (const [status, words] of Object.entries(STATUS_WORDS)) states(status === "paused" ? "**Paused**" : `**${words}**`);
  for (const reason of WAITING_REASONS) states(` | ${waitingWords(reason)} |`);
  states(`says "${STILL_RUNNING}"`);
  const gate = read("src/slices/group-chat/GateActions.tsx");
  for (const label of ["Approve and start work", "Edit", "Another round", "Save plan", "Discard", "Approve as edited", "Send to Review"]) {
    assert.ok(gate.includes(`label="${label}"`), `gate action ${label}`);
    states(`**${label}**`);
  }
  for (const label of Object.values(BAND_LABELS)) states(label);
  const picker = handoffPicker(parseRoom(gateRoom("consensus")));
  for (const target of picker.targets) states(`**${target.label}**`);
  states(`**${permissionModes("claude").options[0].label}**`);
});

test("the page says where a removed worktree's rooms are listed, in the row's own words", () => {
  states(`Each row says **${WORKTREE_REMOVED}** and names the worktree's folder`);
  states("listed in the Group chats section of the project the worktree belonged to");
});
