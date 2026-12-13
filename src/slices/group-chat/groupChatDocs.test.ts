/// <reference types="node" />
// The Group chat feature page against the built feature: its place in the docs, its words, and the
// limits and wording it states, read from the constants and labels Quay holds a room to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { GROUP_CHAT_ROWS_SHOWN, WORKTREE_REMOVED } from "./groupChatRows.ts";
import { progressChips } from "./controlBarView.ts";
import { formatDebateOutcome, streamCards } from "./phaseCards.ts";
import { BUILTIN_PRESETS } from "./presets.ts";
import { handoffPicker, permissionModes } from "./handoffView.ts";
import { BAND_LABELS } from "./pauseBand.ts";
import { waitingWords } from "./roomAttention.ts";
import { gateRoom, OPENING, rawRoom, replyEntry } from "./roomFixtures.ts";
import { STILL_RUNNING } from "./roomFolders.ts";
import { STATUS_WORDS } from "./roomLabels.ts";
import { parseRoom, WAITING_REASONS } from "./roomTypes.ts";
import { SEAT_CLIS } from "./seatClis.ts";
import { limitsLine, mostTurns, newForm, resizeSeats } from "./setupForm.ts";
import { rustConstant } from "../../test-support/rustConstant.ts";

const at = (path: string) => new URL(`../../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(at(path), "utf8");

const PAGE_PATH = "docs/features/group-chat.md";
const page = () => read(PAGE_PATH);
const states = (words: string) => assert.ok(page().includes(words), words);
/** The page from its heading `heading` to the next heading of any level. */
const section = (heading: string) => {
  const [, after] = page().replace(/\r\n/g, "\n").split(`\n${heading}\n`);
  assert.ok(after !== undefined, heading);
  return after.split(/\n##+ /)[0];
};
const sectionStates = (heading: string, words: string) => assert.ok(section(heading).includes(words), `${heading}: ${words}`);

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

test("IDEAS.md marks P25 as built, still experimental after the pilot the page names, and points to the pilot's result and the page's Debate section", () => {
  const row = read("IDEAS.md").split("\n").find((line) => line.startsWith("| **P25**"));
  assert.ok(row !== undefined, "P25 row");
  assert.ok(row.startsWith("| **P25** ✅ |"), "P25 is ticked");
  assert.ok(row.includes("**Built as the Debate round**"), "P25 says built");
  const [, pilot, result] = /\/issues\/(\d+)\)[^[]*\[the pilot's result\]\(([^)]+)\)/.exec(section("### The Debate")) ?? [];
  assert.ok(pilot !== undefined, "the page links the pilot ticket");
  assert.ok(row.includes(`stays *experimental* after the pilot, #${pilot},`), "P25 stays experimental after the page's pilot");
  assert.ok(row.includes(`(${result})`), "P25 links the result the page links");
  assert.ok(row.includes("(docs/features/group-chat.md#the-debate)"), "P25 points to the page's Debate section");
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
  const debateCap = rustConstant("group_chat/debate.rs", "DEBATE_WORDS");
  states(`${caps[0]} for a proposal, ${debateCap} for a Debate reply, ${caps[1]} for a Review answer and ${caps[2]} for a draft`);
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

test("the page names the Debate round as the dialog's checkbox does, and says it stays experimental after the pilot, linking the result", () => {
  const dialog = read("src/slices/group-chat/NewGroupChatDialog.tsx");
  const [, label] = /<label htmlFor=\{ids\.debate\}[^>]*>\s*([^<]+?)\s*<\/label>/.exec(dialog) ?? [];
  assert.equal(label, "Debate round");
  sectionStates("## Starting a room", `- **${label}** (*experimental*).`);
  assert.equal(newForm("claude", () => "seat").debate, false);
  sectionStates("## Starting a room", "It is off by default");
  const pilot = "[P25 pilot: run and judge](https://github.com/seanrobertwright/Quay-2/issues/1214)";
  sectionStates("### The Debate", `The **${label}** stays *experimental* after ${pilot}.`);
  sectionStates("### The Debate", `[the pilot's result](${pilot.slice(pilot.indexOf("(") + 1, -1)}#issuecomment-`);
});

test("the page gives the Debate round's turn formula and limits line as Quay works them out", () => {
  const cost = "## What a room costs and how it is bounded";
  sectionStates(cost, "`p + r × (p + 1) + 1`");
  sectionStates(cost, "`2p + r × (p + 1) + 1`");
  for (const [p, r] of [[2, 1], [3, 3], [9, 5]]) {
    assert.equal(mostTurns(p, r, false), p + r * (p + 1) + 1);
    assert.equal(mostTurns(p, r, true), 2 * p + r * (p + 1) + 1);
  }
  let key = 0;
  const newKey = () => `seat-${key++}`;
  const form = { ...resizeSeats(newForm("claude", newKey), 3, newKey), debate: true };
  sectionStates(cost, `\`${limitsLine(form)}\``);
});

test("the page describes the Debate with Quay's own limits and words, in each section it changes", () => {
  assert.equal(BUILTIN_PRESETS.some((preset) => preset.debate), false);
  sectionStates("### Presets", "the **Debate round** setting");
  sectionStates("### Presets", "and the Debate round off");

  assert.equal(rustConstant("group_chat/debate.rs", "MAX_ADDRESSED"), 2);
  sectionStates("### The Debate", "one or two of the other seats");
  sectionStates("### The Debate", `at most ${rustConstant("group_chat/debate.rs", "DEBATE_WORDS")} words`);
  const replies = read("src-tauri/src/slices/group_chat/replies.rs");
  assert.ok(replies.includes('DEBATE_OUTCOME_HEADING: &str = "Debate outcome"'), "the heading Quay reads");
  sectionStates("### The Debate", "**Debate outcome**");
  const room = parseRoom(gateRoom("consensus"));
  sectionStates("### The Debate", `"${formatDebateOutcome(room, "", true, []).text}"`);
  sectionStates("### The Debate", `"${formatDebateOutcome(room, "", false, []).text}"`);

  const chips = progressChips({ ...room, setup: { ...room.setup, debate: true } }).map((chip) => chip.label);
  assert.deepEqual(chips.slice(1, 4), ["Proposals", "Debate", "Round 1"]);
  sectionStates("## Watching a room", "a **Debate** chip between Proposals and Round 1");
  const reply = { ...replyEntry("seat-1", "## To Security"), phase: "debate", to: ["Security", "Testing"] };
  const [toLine] = streamCards(parseRoom(rawRoom([...OPENING, reply], []))).flatMap((item) => (item.kind === "card" ? item.tiles.flatMap((tile) => tile.to ?? []) : []));
  assert.equal(toLine, "to Security, Testing");
  sectionStates("## Watching a room", `\`${toLine}\``);

  const title = "Debate outcome (round 1's draft)";
  assert.ok(read("src/slices/group-chat/GroupChatGate.tsx").includes(`<span>${title}</span>`), title);
  sectionStates("## The gate", `**${title}**`);

  // The format string that writes the block, not the comment that names it
  assert.ok(read("src-tauri/src/slices/group_chat/export.rs").includes("\\n\\n#### Debate outcome\\n\\n{outcome}"), "the export's block");
  sectionStates("## The Group chats section and room records", "A transcript carries the Debate");
  sectionStates("## The Group chats section and room records", "a Debate outcome block after its open disagreements");
});
