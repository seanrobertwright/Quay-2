// Unit tests for the action card model (#1109, #1113, #1115, #1116, #1117): `actionCards` turns a
// snapshot of the Projects panel's reads into each project's action cards, Implement ticket and
// Review changes, each with whether it starts open and whether its data is stale, the cards the
// operator dismissed, and the card store with what went pruned.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GithubIssue } from "../github/types.ts";
import { pullRequest, reviewCard as reviewCardFixture, ticket } from "../../test-support/actionCards.ts";
import { CARD_RULES_VERSION, actionCards, asOfText, drawnFrom, type CardSnapshot, type CardTerminal, type ImplementCard, type ProjectSnapshot } from "./actionCards.ts";
import { readCardStore, writeCardStore, type CardStore, type DismissedRecord, type ReviewedRecord, type ShownRecord } from "./cardStore.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

const issue = (number: number, labels: string[], over: Partial<GithubIssue> = {}): GithubIssue => ticket(number, { labels: labels.map((name) => ({ name })), ...over });

/** A project whose Ready to start lists `ready`, read three minutes before `NOW`. */
const project = (ready: GithubIssue[], over: Partial<ProjectSnapshot> = {}): ProjectSnapshot => ({
  projectPath: "E:/alpha",
  readyToStart: { tickets: ready, readAt: NOW - 3 * MIN },
  ...over,
});

/** The Implement ticket cards `actionCards` gives for `snapshot`. */
const implementCards = (snapshot: CardSnapshot) => ({ cards: actionCards(snapshot).cards.filter((c): c is ImplementCard => c.type === "implement") });

const numbers = (projects: ProjectSnapshot[]) => actionCards({ projects, now: NOW }).cards.map((c) => `${c.projectPath} #${c.number}`);

test("a project's Implement card goes to the lowest-numbered ready-for-agent ticket on Ready to start, whatever order it is given in", () => {
  const { cards } = actionCards({ projects: [project([issue(12, ["ready-for-agent"]), issue(7, ["ready-for-agent"]), issue(3, [])])], now: NOW });
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.type, "implement");
  assert.equal(card.number, 7);
  assert.equal(card.title, "Ticket 7");
  assert.equal(card.repo, "owner/repo");
  assert.equal(card.url, "https://github.com/owner/repo/issues/7");
  assert.equal(card.projectPath, "E:/alpha");
  assert.equal(card.readAt, NOW - 3 * MIN);
});

test("a Wayfinder ticket gets no Implement card even with ready-for-agent, and the next one does", () => {
  assert.deepEqual(numbers([project([issue(4, ["ready-for-agent", "wayfinder:map"]), issue(9, ["Ready-For-Agent"])])]), ["E:/alpha #9"]);
});

test("a ticket with sub-issues gets no Implement card, and the card goes to the next eligible ticket", () => {
  const open = [issue(2, ["ready-for-agent"], { subIssueCount: 4 }), issue(3, ["ready-for-agent"], { subIssueCount: 0 }), issue(5, ["ready-for-agent"])];
  assert.deepEqual(numbers([project(open)]), ["E:/alpha #3"]);
  assert.deepEqual(numbers([project([issue(2, ["ready-for-agent"], { subIssueCount: 1 })])]), []);
});

test("a project with no qualifying ticket, or whose tickets are unread, gets no card; each other project gets its own", () => {
  const cards = numbers([
    project([issue(5, ["ready-for-agent"])], { projectPath: "E:/alpha" }),
    project([issue(6, [])], { projectPath: "E:/beta" }),
    { projectPath: "E:/gamma", readyToStart: null },
    project([issue(8, ["ready-for-agent"]), issue(2, ["ready-for-agent"])], { projectPath: "E:/delta" }),
  ]);
  assert.deepEqual(cards, ["E:/alpha #5", "E:/delta #2"]);
});

test("a ticket whose URL does not name its repository and number is passed over", () => {
  const open = [issue(1, ["ready-for-agent"], { url: "https://github.com/owner/repo/issues/99" }), issue(2, ["ready-for-agent"], { url: "javascript:alert(1)" }), issue(3, ["ready-for-agent"])];
  assert.deepEqual(numbers([project(open)]), ["E:/alpha #3"]);
});

const cardFor = (title: string, number = 1109) =>
  implementCards({ projects: [project([issue(number, ["ready-for-agent"], { title })])], now: NOW }).cards[0];

test("the card's why line names the ticket as next on Ready to start for an agent", () => {
  assert.equal(cardFor("Anything").why, "#1109 is next on Ready to start for an agent");
});

test("the card's branch defaults to feat/<N>-<slug>, the slug made from the title", () => {
  assert.equal(cardFor("Tracer: an Implement ticket card starts a ticket in a new worktree").branch, "feat/1109-tracer-an-implement-ticket-card-starts-a");
  assert.equal(cardFor("Fix ConPTY's résumé `quote` bug!").branch, "feat/1109-fix-conpty-s-resume-quote-bug");
  assert.equal(cardFor("Supercalifragilisticexpialidocious-and-then-some-more-words").branch, "feat/1109-supercalifragilisticexpialidocious-and");
  assert.equal(cardFor("Averyveryveryveryveryveryveryveryveryverylongword").branch, "feat/1109-averyveryveryveryveryveryveryveryveryver");
  assert.equal(cardFor("日本語 ??").branch, "feat/1109");
});

test("a card's age reads as of how long ago its data was read", () => {
  assert.equal(asOfText(NOW - 3 * MIN, NOW), "as of 3 min ago");
  assert.equal(asOfText(NOW - 20_000, NOW), "as of just now");
  assert.equal(asOfText(NOW - 99 * MIN, NOW), "as of 1 h 39 min ago");
});

test("a card's drawn data is every field but when it was read, so a field added later counts too", () => {
  const [card] = implementCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW }).cards;
  assert.equal(drawnFrom({ ...card, readAt: card.readAt + 5 * MIN }), drawnFrom(card));
  for (const changed of [{ projectPath: "E:/beta" }, { repo: "owner/other" }, { number: 8 }, { title: "Ticket 7, renamed" }, { url: "https://github.com/owner/repo/issues/8" }, { why: "another reason" }, { branch: "feat/7-other" }, { unknown: "a field added later" }]) {
    assert.notEqual(drawnFrom({ ...card, ...changed }), drawnFrom(card), JSON.stringify(changed));
  }
});

test("a Review card's drawn data leaves out when it was read, its why line and its target line, which change as its terminal waits", () => {
  const card = reviewCardFixture(40);
  const later = { readAt: card.readAt + 5 * MIN, why: "PR #40 ready for review · claude-3 idle 9m", target: { kind: "new_terminal_in_folder", because: "claude-3 is waiting on you" } } as const;
  assert.equal(drawnFrom({ ...card, ...later }), drawnFrom(card));
  for (const changed of [{ number: 41 }, { headSha: "b".repeat(40) }, { url: "https://github.com/owner/other/pull/40" }, { lane: { ...card.lane, id: "t9" } }, { unknown: "a field added later" }]) {
    assert.notEqual(drawnFrom({ ...card, ...changed }), drawnFrom(card), JSON.stringify(changed));
  }
});

const PR_SLOT = { repo: null, number: 40, source: "branch", pinned: false, at: 0 } as const;
const TICKET_SLOT = { repo: null, number: 41, source: "launch", pinned: false, at: 0 } as const;

/** A terminal in the project, an idle Claude Code terminal with an empty link unless `over` says otherwise. */
const terminal = (id: string, over: Partial<CardTerminal> = {}): CardTerminal => ({
  id,
  name: `claude-${id}`,
  project_path: `E:/alpha/.worktrees/${id}`,
  run_kind: "claude",
  claude_status: "idle",
  link: null,
  ...over,
});

const targetsOf = (terminals: CardTerminal[]) =>
  implementCards({ projects: [project([issue(7, ["ready-for-agent"])], { terminals })], now: NOW }).cards[0].idleTerminals;

test("the card offers each idle agent terminal of its project whose link is empty, by name and folder, in the order given", () => {
  const offered = targetsOf([
    terminal("a"),
    terminal("b", { claude_status: "working" }),
    terminal("c", { link: { ticket: TICKET_SLOT, pull_request: null, candidates: [] } }),
    terminal("d", { link: { ticket: null, pull_request: PR_SLOT, candidates: [] } }),
    terminal("e", { run_kind: "powershell" }),
    terminal("f", { claude_status: "waiting" }),
    terminal("g", { claude_status: "exited" }),
    terminal("h", { name: "codex-main", project_path: "E:/alpha", run_kind: "codex", link: { ticket: null, pull_request: null, candidates: [] } }),
  ]);
  assert.deepEqual(offered, [
    { id: "a", name: "claude-a", folder: "E:/alpha/.worktrees/a" },
    { id: "h", name: "codex-main", folder: "E:/alpha" },
  ]);
  assert.deepEqual(targetsOf([]), []);
  assert.deepEqual(implementCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW }).cards[0].idleTerminals, []);
});

test("the terminals a card offers are not data it was drawn from, so a terminal going idle or busy keeps the card's edits", () => {
  const [card] = implementCards({ projects: [project([issue(7, ["ready-for-agent"])], { terminals: [terminal("a")] })], now: NOW }).cards;
  assert.equal(drawnFrom({ ...card, idleTerminals: [] }), drawnFrom(card));
});

const SHA = "a".repeat(40);

/** A lane terminal's link: ticket #573 set an hour before `NOW`, pull request #574 set `prAt`. */
const laneLink = (pr = 574, prAt = NOW - 10 * MIN, ticketNumber = 573) => ({
  ticket: { repo: null, number: ticketNumber, source: "launch", pinned: false, at: NOW - 60 * MIN } as const,
  pull_request: { repo: null, number: pr, source: "branch", pinned: false, at: prAt } as const,
  candidates: [],
});

/** An idle Claude Code lane terminal, idle for three minutes, holding #573 and pull request #574 as read two minutes before `NOW`. */
const lane = (id: string, over: Partial<CardTerminal> = {}): CardTerminal =>
  terminal(id, { status_since: NOW - 3 * MIN, link: laneLink(), pullRequest: { read: pullRequest(574), readAt: NOW - 2 * MIN }, ...over });

const reviewsOf = (terminals: CardTerminal[], over: Partial<CardSnapshot> = {}) =>
  actionCards({ projects: [project([], { terminals })], now: NOW, ...over }).cards.filter((c) => c.type === "review");

test("a lane whose terminal holds a ticket and an open pull request and has been idle for a minute gets a Review card", () => {
  const cards = reviewsOf([lane("a")]);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.type, "review");
  assert.equal(card.number, 574);
  assert.equal(card.repo, "owner/repo");
  assert.equal(card.url, "https://github.com/owner/repo/pull/574");
  assert.equal(card.headSha, SHA);
  assert.equal(card.projectPath, "E:/alpha");
  assert.equal(card.readAt, NOW - 2 * MIN);
  assert.deepEqual(card.lane, { id: "a", name: "claude-a", folder: "E:/alpha/.worktrees/a", ticket: { repo: null, number: 573 }, pullRequest: { repo: null, number: 574 } });
  assert.deepEqual(card.target, { kind: "lane_terminal" });
});

test("the why line names the pull request, the terminal's state and how long it held, the diff size and the checks in the lane's words", () => {
  const why = (over: Partial<CardTerminal>) => reviewsOf([lane("a", over)])[0].why;
  assert.equal(why({}), "PR #574 ready for review · claude-a idle 3m · +120 −30 in 6 files · checks passing");
  const read = (pr: Parameters<typeof pullRequest>[1]) => ({ pullRequest: { read: pullRequest(574, pr), readAt: NOW } });
  assert.equal(why({ claude_status: "waiting", status_since: NOW - 2 * 60 * MIN, ...read({ additions: 1, deletions: 0, changedFiles: 1, checks: { failing: 1, pending: 0, skipped: 0, passing: 3 } }) }), "PR #574 ready for review · claude-a waiting 2h · +1 −0 in 1 file · checks failing");
  assert.equal(why({ claude_status: "exited", ...read({ checks: { failing: 0, pending: 2, skipped: 0, passing: 0 } }) }), "PR #574 ready for review · claude-a exited 3m · +120 −30 in 6 files · checks running");
  assert.equal(why(read({ checks: { failing: 0, pending: 0, skipped: 0, passing: 0 } })), "PR #574 ready for review · claude-a idle 3m · +120 −30 in 6 files · no checks");
});

test("a lane gets a Review card only once its terminal has been idle, waiting or exited for 60 seconds by status_since", () => {
  const count = (over: Partial<CardTerminal>) => reviewsOf([lane("a", over)]).length;
  assert.equal(count({ status_since: NOW - 60_000 }), 1);
  assert.equal(count({ status_since: NOW - 59_999 }), 0);
  assert.equal(count({ claude_status: "waiting" }), 1);
  assert.equal(count({ claude_status: "exited" }), 1);
  for (const status of ["working", "starting", "unknown"] as const) assert.equal(count({ claude_status: status }), 0, status);
  assert.equal(count({ status_since: undefined }), 0);
});

test("an archon lane, a lane with no ticket slot, and a pull request that is not open or is draft get no Review card", () => {
  const count = (over: Partial<CardTerminal>) => reviewsOf([lane("a", over)]).length;
  assert.equal(count({ run_kind: "archon" }), 0);
  assert.equal(count({ link: { ...laneLink(), ticket: null } }), 0);
  assert.equal(count({ link: { ...laneLink(), pull_request: null } }), 0);
  assert.equal(count({ pullRequest: null }), 0);
  for (const state of ["MERGED", "CLOSED"] as const) assert.equal(count({ pullRequest: { read: pullRequest(574, { state }), readAt: NOW } }), 0, state);
  assert.equal(count({ pullRequest: { read: pullRequest(574, { isDraft: true }), readAt: NOW } }), 0);
  assert.equal(count({ pullRequest: { read: pullRequest(575), readAt: NOW } }), 0);
  assert.equal(count({ pullRequest: { read: pullRequest(574, { url: "javascript:alert(1)" }), readAt: NOW } }), 0);
});

test("no Review card while GitHub shows the pull request approved or with changes requested, and failing checks still show it", () => {
  const count = (pr: Parameters<typeof pullRequest>[1]) => reviewsOf([lane("a", { pullRequest: { read: pullRequest(574, pr), readAt: NOW } })]).length;
  assert.equal(count({ reviewDecision: "APPROVED" }), 0);
  assert.equal(count({ reviewDecision: "CHANGES_REQUESTED" }), 0);
  assert.equal(count({ reviewDecision: "REVIEW_REQUIRED" }), 1);
  assert.equal(count({ checks: { failing: 3, pending: 0, skipped: 0, passing: 0 } }), 1);
});

test("one Review card per pull request: it goes with the terminal whose pull_request slot was set most recently, and none while that one works", () => {
  const older = lane("a", { link: laneLink(574, NOW - 10 * MIN) });
  const newer = lane("b", { link: laneLink(574, NOW - 5 * MIN) });
  assert.deepEqual(reviewsOf([older, newer]).map((c) => c.lane.id), ["b"]);
  assert.deepEqual(reviewsOf([newer, older]).map((c) => c.lane.id), ["b"]);
  assert.deepEqual(reviewsOf([older, { ...newer, claude_status: "working" }]).map((c) => c.lane.id), []);
  const other = lane("c", { link: laneLink(580, NOW - MIN, 579), pullRequest: { read: pullRequest(580), readAt: NOW } });
  assert.deepEqual(reviewsOf([older, other]).map((c) => `${c.lane.id} #${c.number}`), ["a #574", "c #580"]);
  const elsewhere = actionCards({ projects: [project([], { terminals: [newer] }), project([], { projectPath: "E:/beta", terminals: [{ ...older, project_path: "E:/beta" }] })], now: NOW });
  assert.deepEqual(elsewhere.cards.map((c) => `${c.projectPath} ${c.type}`), ["E:/alpha review"]);
});

test("a lane whose terminal is exited, waiting or not Claude Code gets the Review card with a new Claude Code terminal in its folder as the target, saying why", () => {
  const target = (over: Partial<CardTerminal>) => reviewsOf([lane("a", over)])[0].target;
  assert.deepEqual(target({}), { kind: "lane_terminal" });
  const inFolder = (because: string) => ({ kind: "new_terminal_in_folder", because });
  assert.deepEqual(target({ claude_status: "waiting" }), inFolder("claude-a is waiting on you, so the review starts in a new Claude Code terminal"));
  assert.deepEqual(target({ claude_status: "exited" }), inFolder("claude-a has exited, so the review starts in a new Claude Code terminal"));
  assert.deepEqual(target({ name: "codex-a", run_kind: "codex" }), inFolder("codex-a doesn't run Claude Code, so the review starts in a new Claude Code terminal"));
  assert.deepEqual(
    target({ name: "codex-a", run_kind: "codex", claude_status: "waiting" }),
    inFolder("codex-a doesn't run Claude Code, so the review starts in a new Claude Code terminal"),
  );
});

const reviewed = (number: number, headSha: string, at: number, repo = "owner/repo"): ReviewedRecord => ({ repo, number, headSha, at });

test("no Review card once a review was sent from a card at the pull request's head, and the card is back when new commits move it", () => {
  const store = (headSha: string): CardStore => ({ reviewed: [reviewed(574, headSha, NOW - MIN)], dismissed: [], shown: [] });
  assert.equal(reviewsOf([lane("a")], { store: store(SHA) }).length, 0);
  assert.equal(reviewsOf([lane("a", { pullRequest: { read: pullRequest(574, { headRefOid: "b".repeat(40) }), readAt: NOW } })], { store: store(SHA) }).length, 1);
  assert.equal(reviewsOf([lane("a")], { store: { reviewed: [reviewed(574, SHA, NOW - MIN, "owner/other")], dismissed: [], shown: [] } }).length, 1);
  assert.equal(reviewsOf([lane("a")], { store: { reviewed: [reviewed(574, SHA, NOW - MIN, "Owner/Repo")], dismissed: [], shown: [] } }).length, 0);
});

const DAY = 24 * 60 * MIN;
const storeAfter = (terminals: CardTerminal[], store: CardStore) => actionCards({ projects: [project([], { terminals })], now: NOW, store }).store;
const read574 = (over: Parameters<typeof pullRequest>[1]) => lane("a", { pullRequest: { read: pullRequest(574, over), readAt: NOW } });

test("a reviewed record is pruned when its pull request reads merged, closed or at another head, and kept while it reads open at its head", () => {
  const store: CardStore = { reviewed: [reviewed(574, SHA, NOW - MIN)], dismissed: [], shown: [] };
  assert.deepEqual(storeAfter([read574({ state: "MERGED" })], store).reviewed, []);
  assert.deepEqual(storeAfter([read574({ state: "CLOSED" })], store).reviewed, []);
  assert.deepEqual(storeAfter([read574({ headRefOid: "b".repeat(40) })], store).reviewed, []);
  assert.equal(storeAfter([read574({})], store) === store, true);
  assert.equal(storeAfter([read574({ isDraft: true })], store) === store, true);
  assert.equal(storeAfter([lane("a", { claude_status: "working", pullRequest: { read: pullRequest(574, { state: "MERGED" }), readAt: NOW } })], store).reviewed.length, 0);
});

test("reviewed records whose pull request Quay no longer reads are kept for 30 days and at most 500, oldest dropped first", () => {
  const aged = { reviewed: [reviewed(1, SHA, NOW - 30 * DAY), reviewed(2, SHA, NOW - 30 * DAY - 1), reviewed(574, SHA, NOW - 40 * DAY)], dismissed: [], shown: [] };
  assert.deepEqual(storeAfter([read574({})], aged).reviewed.map((r) => r.number), [1, 574]);
  const many = { reviewed: Array.from({ length: 502 }, (_, i) => reviewed(1000 + i, SHA, NOW - (502 - i) * MIN)), dismissed: [], shown: [] };
  const kept = storeAfter([], many).reviewed.map((r) => r.number);
  assert.equal(kept.length, 500);
  assert.deepEqual([kept[0], kept[499]], [1002, 1501]);
  const withRead = { reviewed: [...many.reviewed, reviewed(574, SHA, NOW - 600 * MIN)], dismissed: [], shown: [] };
  assert.equal(storeAfter([read574({})], withRead).reviewed.some((r) => r.number === 574), true);
  const small = { reviewed: [reviewed(1, SHA, NOW - DAY)], dismissed: [], shown: [] };
  assert.equal(storeAfter([], small) === small, true);
});

test("the model says when a lane short of its 60 seconds will qualify, so the panel draws again then without new data", () => {
  const wakeAt = (terminals: CardTerminal[]) => actionCards({ projects: [project([], { terminals })], now: NOW }).wakeAt;
  assert.equal(wakeAt([lane("a", { status_since: NOW - 20_000 }), lane("b", { link: laneLink(580, NOW, 579), pullRequest: { read: pullRequest(580), readAt: NOW }, status_since: NOW - 50_000 })]), NOW + 10_000);
  assert.equal(wakeAt([lane("a")]), null);
  assert.equal(wakeAt([lane("a", { status_since: NOW - 20_000, claude_status: "working" })]), null);
  assert.equal(wakeAt([lane("a", { status_since: NOW - 20_000, run_kind: "archon" })]), null);
  assert.equal(wakeAt([]), null);
});

test("a card whose data is more than 10 minutes old is stale, so it is drawn in the warning colour; a failed read only lets it grow", () => {
  const staleAt = (readAt: number) => implementCards({ projects: [project([issue(7, ["ready-for-agent"])], { readyToStart: { tickets: [issue(7, ["ready-for-agent"])], readAt } })], now: NOW }).cards[0].stale;
  assert.equal(staleAt(NOW - 3 * MIN), false);
  assert.equal(staleAt(NOW - 10 * MIN), false);
  assert.equal(staleAt(NOW - 10 * MIN - 1), true);
  assert.equal(staleAt(NOW - 99 * MIN), true);
  const [review] = reviewsOf([lane("a", { pullRequest: { read: pullRequest(574), readAt: NOW - 11 * MIN } })]);
  assert.equal(review.stale, true);
  assert.equal(reviewsOf([lane("a")])[0].stale, false);
});

test("the model says when the first fresh card's data passes 10 minutes, so the panel draws it in the warning colour then without new data", () => {
  const staleAt = (projects: ProjectSnapshot[]) => actionCards({ projects, now: NOW }).staleAt;
  const ready = [issue(7, ["ready-for-agent"])];
  assert.equal(staleAt([project(ready, { terminals: [lane("a")] })]), NOW - 3 * MIN + 10 * MIN + 1);
  assert.equal(staleAt([project([], { terminals: [lane("a")] })]), NOW - 2 * MIN + 10 * MIN + 1);
  assert.equal(staleAt([project(ready, { readyToStart: { tickets: ready, readAt: NOW - 11 * MIN } })]), null);
  assert.equal(staleAt([project([])]), null);
});

test("whether a card is stale is not data it was drawn from, so going stale keeps the card's edits", () => {
  const [card] = implementCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW }).cards;
  assert.equal(drawnFrom({ ...card, stale: !card.stale }), drawnFrom(card));
  const review = reviewCardFixture(40);
  assert.equal(drawnFrom({ ...review, stale: !review.stale }), drawnFrom(review));
});

/** `E:/p<i>`, a project whose Ready to start holds one ready-for-agent ticket, `#<100 + i>`. */
const readyProject = (i: number, over: Partial<ProjectSnapshot> = {}) => project([issue(100 + i, ["ready-for-agent"])], { projectPath: `E:/p${i}`, ...over });
/** Each card of `snapshot` as `<type> #<number>`, with ` open` when it starts open. */
const opened = (snapshot: CardSnapshot) => actionCards(snapshot).cards.map((c) => `${c.type} #${c.number}${c.open ? " open" : ""}`);

test("at most 10 cards start open across all projects, Implement cards in project order, and every other card is closed", () => {
  const projects = Array.from({ length: 12 }, (_, i) => readyProject(i));
  assert.deepEqual(opened({ projects, now: NOW }), [
    ...Array.from({ length: 10 }, (_, i) => `implement #${100 + i} open`),
    "implement #110",
    "implement #111",
  ]);
  assert.deepEqual(opened({ projects: projects.slice(0, 3), now: NOW }), ["implement #100 open", "implement #101 open", "implement #102 open"]);
});

/** `E:/p<i>`'s lane terminal `r<i>`, holding pull request `#<500 + i>` and stopped `idleMin` minutes before `NOW`. */
const reviewLane = (i: number, idleMin: number) =>
  lane(`r${i}`, { project_path: `E:/p${i}`, status_since: NOW - idleMin * MIN, link: laneLink(500 + i, NOW - 10 * MIN, 400 + i), pullRequest: { read: pullRequest(500 + i), readAt: NOW } });

test("Review cards take the open slots before Implement cards, the one whose terminal has not been working longest first", () => {
  // Ten projects with an Implement card each; four of them also have a lane waiting on review, idle 3, 30, 2 and 90 minutes.
  const idle: Record<number, number> = { 2: 3, 5: 30, 7: 2, 9: 90 };
  const projects = Array.from({ length: 10 }, (_, i) => readyProject(i, { terminals: idle[i] ? [reviewLane(i, idle[i])] : [] }));
  const cards = actionCards({ projects, now: NOW }).cards;
  const open = cards.filter((c) => c.open).map((c) => `${c.type} #${c.number}`);
  assert.deepEqual(open.filter((c) => c.startsWith("review")).sort(), ["review #502", "review #505", "review #507", "review #509"]);
  assert.deepEqual(open.filter((c) => c.startsWith("implement")), ["implement #100", "implement #101", "implement #102", "implement #103", "implement #104", "implement #105"]);
  // With only three slots' worth of room past seven reviews, the reviews that waited longest keep theirs.
  const busy = Array.from({ length: 12 }, (_, i) => readyProject(i, { terminals: [reviewLane(i, 2 + ((i * 7) % 12))] }));
  const reviewsOpen = actionCards({ projects: busy, now: NOW }).cards.filter((c) => c.open);
  assert.equal(reviewsOpen.length, 10);
  assert.equal(reviewsOpen.every((c) => c.type === "review"), true);
  const closedReviews = actionCards({ projects: busy, now: NOW }).cards.filter((c) => c.type === "review" && !c.open).map((c) => c.number);
  // Idle minutes are 2 + (i * 7 mod 12): i = 0 has 2 and i = 7 has 3, the two shortest waits.
  assert.deepEqual(closedReviews.sort(), [500, 507]);
});

test("Review cards whose terminals stopped at the same time keep project order for the last open slot", () => {
  const projects = Array.from({ length: 11 }, (_, i) => project([], { projectPath: `E:/p${i}`, terminals: [reviewLane(i, 5)] }));
  assert.deepEqual(actionCards({ projects, now: NOW }).cards.filter((c) => !c.open).map((c) => c.number), [510]);
});

test("whether a card starts open is not data it was drawn from, so a card moving in or out of the open slots keeps its edits", () => {
  const [card] = implementCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW }).cards;
  assert.equal(drawnFrom({ ...card, open: !card.open }), drawnFrom(card));
  const review = reviewCardFixture(40);
  assert.equal(drawnFrom({ ...review, open: !review.open }), drawnFrom(review));
});

/** The card store with `dismissed` and no reviews. */
const dismissedStore = (...dismissed: DismissedRecord[]): CardStore => ({ reviewed: [], dismissed, shown: [] });
const dismissedTicket = (number: number, at = NOW - MIN, repo = "owner/repo"): DismissedRecord => ({ type: "implement", repo, number, at });
const dismissedReview = (number: number, headSha: string, at = NOW - MIN, repo = "owner/repo"): DismissedRecord => ({ type: "review", repo, number, headSha, at });

test("a dismissed Implement card stays hidden while its ticket is on Ready to start, and the project's card goes to the next eligible ticket", () => {
  const ready = [issue(3, ["ready-for-agent"]), issue(5, ["ready-for-agent"]), issue(8, ["ready-for-agent"])];
  const model = actionCards({ projects: [project(ready)], now: NOW, store: dismissedStore(dismissedTicket(3)) });
  assert.deepEqual(model.cards.map((c) => `${c.type} #${c.number}`), ["implement #5"]);
  assert.deepEqual(model.dismissed.map((d) => `${d.projectPath} ${d.key.type} ${d.key.repo}#${d.key.number} ${d.title}`), ["E:/alpha implement owner/repo#3 Ticket 3"]);
  const both = actionCards({ projects: [project(ready)], now: NOW, store: dismissedStore(dismissedTicket(5), dismissedTicket(3, NOW, "Owner/Repo")) });
  assert.deepEqual(both.cards.map((c) => c.number), [8]);
  assert.deepEqual(both.dismissed.map((d) => d.key.number), [3, 5]);
  assert.deepEqual(numbers([project(ready)]), ["E:/alpha #3"]);
  const elsewhere = actionCards({ projects: [project(ready)], now: NOW, store: dismissedStore(dismissedTicket(3, NOW, "owner/other")) });
  assert.deepEqual(elsewhere.cards.map((c) => c.number), [3]);
  assert.deepEqual(elsewhere.dismissed, []);
});

test("a dismissed Review card stays hidden at the same head, and comes back once the head moves and the terminal has again not been working for 60 s", () => {
  const store = dismissedStore(dismissedReview(574, SHA));
  const hidden = actionCards({ projects: [project([], { terminals: [lane("a")] })], now: NOW, store });
  assert.deepEqual(hidden.cards, []);
  assert.deepEqual(hidden.dismissed.map((d) => `${d.projectPath} ${d.key.type} #${d.key.number} ${d.title}`), ["E:/alpha review #574 null"]);
  assert.equal(hidden.wakeAt, null);
  const moved = (statusSince: number) =>
    actionCards({ projects: [project([], { terminals: [lane("a", { status_since: statusSince, pullRequest: { read: pullRequest(574, { headRefOid: "b".repeat(40) }), readAt: NOW } })] })], now: NOW, store });
  assert.deepEqual(moved(NOW - 20_000).cards, []);
  assert.equal(moved(NOW - 20_000).wakeAt, NOW + 40_000);
  assert.deepEqual(moved(NOW - 60_000).cards.map((c) => `${c.type} #${c.number} ${c.type === "review" ? c.headSha[0] : ""}`), ["review #574 b"]);
  assert.deepEqual(moved(NOW - 60_000).dismissed, []);
  // Hidden at its head however long the terminal waits, and listed only while it would otherwise be drawn.
  assert.equal(reviewsOf([lane("a", { status_since: NOW - 300 * MIN })], { store }).length, 0);
  assert.deepEqual(actionCards({ projects: [project([], { terminals: [lane("a", { claude_status: "working" })] })], now: NOW, store }).dismissed, []);
  assert.deepEqual(actionCards({ projects: [project([], { terminals: [lane("a", { status_since: NOW - 20_000 })] })], now: NOW, store }).wakeAt, null);
});

test("dismissed cards don't count toward the cap of 10, so a dismissal frees a slot", () => {
  const projects = Array.from({ length: 11 }, (_, i) => readyProject(i));
  assert.deepEqual(actionCards({ projects, now: NOW }).cards.filter((c) => !c.open).map((c) => c.number), [110]);
  const model = actionCards({ projects, now: NOW, store: dismissedStore(dismissedTicket(100)) });
  assert.deepEqual(model.cards.map((c) => `${c.number}${c.open ? " open" : ""}`), Array.from({ length: 10 }, (_, i) => `${101 + i} open`));
  assert.deepEqual(model.dismissed.map((d) => d.key.number), [100]);
});

/** A project whose Ready to start, read in full from `owner/repo`, lists `ready`. */
const readProject = (ready: GithubIssue[], over: Partial<NonNullable<ProjectSnapshot["readyToStart"]>> = {}) =>
  project(ready, { readyToStart: { tickets: ready, readAt: NOW - 3 * MIN, complete: true, repo: "owner/repo", ...over } });

test("an Implement dismissal is deleted once its ticket leaves Ready to start, so a ticket that returns can get a card again", () => {
  const store = dismissedStore(dismissedTicket(3), dismissedTicket(9, NOW - 40 * DAY, "owner/other"));
  const left = actionCards({ projects: [readProject([issue(5, ["ready-for-agent"])])], now: NOW, store });
  assert.deepEqual(left.store.dismissed.map((d) => `${d.repo}#${d.number}`), []);
  const back = actionCards({ projects: [readProject([issue(3, ["ready-for-agent"]), issue(5, ["ready-for-agent"])])], now: NOW, store: left.store });
  assert.deepEqual(back.cards.map((c) => c.number), [3]);
  // Still on Ready to start, even without the label an agent needs: the dismissal stands.
  const stays = actionCards({ projects: [readProject([issue(3, []), issue(5, ["ready-for-agent"])])], now: NOW, store });
  assert.deepEqual(stays.store.dismissed.map((d) => `${d.repo}#${d.number}`), ["owner/repo#3"]);
  assert.deepEqual(actionCards({ projects: [readProject([], { repo: "Owner/Repo" })], now: NOW, store }).store.dismissed.map((d) => d.number), []);
  // A read that stopped at its cap, or one whose repository is unknown, doesn't say the ticket left.
  assert.equal(actionCards({ projects: [readProject([], { complete: false })], now: NOW, store: dismissedStore(dismissedTicket(3)) }).store.dismissed.length, 1);
  assert.equal(actionCards({ projects: [readProject([], { repo: null })], now: NOW, store: dismissedStore(dismissedTicket(3)) }).store.dismissed.length, 1);
  assert.equal(actionCards({ projects: [project([])], now: NOW, store: dismissedStore(dismissedTicket(3)) }).store.dismissed.length, 1);
});

test("a Review dismissal is deleted once its pull request reads merged, closed or at another head, and kept while it reads open at its head", () => {
  const store = dismissedStore(dismissedReview(574, SHA));
  const after = (over: Parameters<typeof pullRequest>[1]) => actionCards({ projects: [project([], { terminals: [read574(over)] })], now: NOW, store }).store;
  assert.deepEqual(after({ state: "MERGED" }).dismissed, []);
  assert.deepEqual(after({ state: "CLOSED" }).dismissed, []);
  assert.deepEqual(after({ headRefOid: "b".repeat(40) }).dismissed, []);
  assert.equal(after({}) === store, true);
  assert.equal(after({ isDraft: true }) === store, true);
});

test("dismissals whose subject Quay no longer reads are kept for 30 days and at most 500, oldest dropped first", () => {
  const aged = dismissedStore(dismissedTicket(1, NOW - 30 * DAY), dismissedReview(2, SHA, NOW - 30 * DAY - 1), dismissedTicket(3, NOW - 31 * DAY));
  assert.deepEqual(actionCards({ projects: [], now: NOW, store: aged }).store.dismissed.map((d) => d.number), [1]);
  const many = dismissedStore(...Array.from({ length: 502 }, (_, i) => dismissedTicket(1000 + i, NOW - (502 - i) * MIN)));
  const kept = actionCards({ projects: [], now: NOW, store: many }).store.dismissed.map((d) => d.number);
  assert.equal(kept.length, 500);
  assert.deepEqual([kept[0], kept[499]], [1002, 1501]);
  // A dismissal whose ticket Quay reads on Ready to start is never dropped by the bounds.
  const read = actionCards({ projects: [readProject([issue(574, ["ready-for-agent"])])], now: NOW, store: dismissedStore(...many.dismissed, dismissedTicket(574, NOW - 90 * DAY)) });
  assert.equal(read.store.dismissed.some((d) => d.number === 574), true);
});

/** Card ids handed out in turn, `00000000-0000-4000-8000-00000000000<n>`, so a test can name each one. */
const cardIds = () => {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
};
const ID1 = "00000000-0000-4000-8000-000000000001";

test("a card that first qualifies gets a card_id, a shown record in the store, and one shown line with collapsed and the rules version", () => {
  const model = actionCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW, newCardId: cardIds() });
  assert.equal(model.cards[0].cardId, ID1);
  assert.deepEqual(model.store.shown, [{ type: "implement", repo: "owner/repo", number: 7, cardId: ID1, at: NOW }]);
  assert.deepEqual(model.events, [
    { event: "shown", card_id: ID1, card_type: "implement", repo: "owner/repo", ticket: 7, collapsed: false, rules: CARD_RULES_VERSION },
  ]);
  assert.equal(CARD_RULES_VERSION, 1);
});

test("a card shown before a restart keeps its card_id after it and writes no second shown line, even while it was hidden for a while", () => {
  const ready = [issue(7, ["ready-for-agent"])];
  const before = actionCards({ projects: [project(ready)], now: NOW, newCardId: cardIds() });
  // The restart: the store goes through storage, and the new run makes ids of its own.
  const storage = memoryStorage();
  writeCardStore(storage, before.store);
  const restored = readCardStore(storage, () => assert.fail("the store should read back"));
  const otherIds = () => "00000000-0000-4000-8000-0000000000ff";
  const unread = actionCards({ projects: [{ projectPath: "E:/alpha", readyToStart: null }], now: NOW + MIN, store: restored, newCardId: otherIds });
  assert.deepEqual(unread.events, []);
  const after = actionCards({ projects: [project(ready)], now: NOW + 2 * MIN, store: unread.store, newCardId: otherIds });
  assert.equal(after.cards[0].cardId, ID1);
  assert.deepEqual(after.events, []);
  assert.equal(after.store === unread.store, true);
});

/** The card store holding only `shown`. */
const shownStore = (...shown: ShownRecord[]): CardStore => ({ reviewed: [], dismissed: [], shown });
const shownTicket = (number: number, over: Partial<ShownRecord> = {}): ShownRecord => ({ type: "implement", repo: "owner/repo", number, cardId: ID1, at: NOW - 60 * MIN, ...over }) as ShownRecord;
/** A terminal of the project whose ticket slot holds `number` in its own repository. */
const holding = (id: string, number: number) => terminal(id, { link: { ticket: { repo: null, number, source: "launch", pinned: false, at: NOW - MIN }, pull_request: null, candidates: [] } });

test("an Implement card ends as gone linked_elsewhere once a terminal holds its ticket, which deletes its shown record", () => {
  const store = shownStore(shownTicket(7));
  const model = actionCards({ projects: [{ ...readProject([]), terminals: [holding("x", 7)] }], now: NOW, store });
  assert.deepEqual(model.events, [{ event: "gone", card_id: ID1, card_type: "implement", repo: "owner/repo", ticket: 7, reason: "linked_elsewhere" }]);
  assert.deepEqual(model.store.shown, []);
});

test("a read that failed or hasn't landed ends no card: nothing is written and the shown record stays", () => {
  const store = shownStore(shownTicket(7));
  for (const projects of [[], [{ projectPath: "E:/alpha", readyToStart: null }], [project([], { terminals: [terminal("x")] })]] as ProjectSnapshot[][]) {
    const model = actionCards({ projects, now: NOW, store });
    assert.deepEqual(model.events, []);
    assert.deepEqual(model.store.shown.map((r) => r.number), [7]);
  }
});

const shownReview = (over: Partial<ShownRecord> = {}): ShownRecord => ({ type: "review", repo: "owner/repo", number: 574, headSha: SHA, cardId: ID1, at: NOW - 60 * MIN, ...over }) as ShownRecord;
/** What a Review card shown for #574 at `SHA` leaves once its lane terminal `lane` reads as given: its `gone` reason, or "none". */
const reviewEnd = (terminals: CardTerminal[], over: Partial<CardSnapshot> = {}) => {
  const model = actionCards({ projects: [project([], { terminals })], now: NOW, store: shownStore(shownReview()), ...over });
  const gone = model.events.map((e) => (e.event === "gone" ? e.reason : e.event));
  assert.equal(model.store.shown.length, gone.length ? 0 : 1, "gone deletes the shown record, and only gone does");
  return gone.length ? gone.join(" ") : "none";
};
const readAs = (over: Parameters<typeof pullRequest>[1], lanes: Partial<CardTerminal> = {}) => lane("a", { pullRequest: { read: pullRequest(574, over), readAt: NOW }, ...lanes });

test("a Review card ends as gone when a read shows its pull request merged, closed, draft, at a new head or with a review decision", () => {
  assert.equal(reviewEnd([readAs({ state: "MERGED" })]), "pr_closed_or_merged");
  assert.equal(reviewEnd([readAs({ state: "CLOSED" })]), "pr_closed_or_merged");
  assert.equal(reviewEnd([readAs({ isDraft: true })]), "pr_draft");
  assert.equal(reviewEnd([readAs({ headRefOid: "b".repeat(40) }, { status_since: NOW - 20_000 })]), "head_moved");
  assert.equal(reviewEnd([readAs({ reviewDecision: "APPROVED" })]), "review_decided");
  assert.equal(reviewEnd([readAs({ reviewDecision: "CHANGES_REQUESTED" })]), "review_decided");
  // The line names the card that ended, with its head.
  const model = actionCards({ projects: [project([], { terminals: [readAs({ state: "MERGED" })] })], now: NOW, store: shownStore(shownReview()) });
  assert.deepEqual(model.events, [{ event: "gone", card_id: ID1, card_type: "review", repo: "owner/repo", pull_request: 574, head_sha: SHA, reason: "pr_closed_or_merged" }]);
});

test("a Review card ends as gone terminal_working when its lane's terminal is working again, and not while it is only starting or short of its 60 seconds", () => {
  assert.equal(reviewEnd([lane("a", { claude_status: "working" })]), "terminal_working");
  assert.equal(reviewEnd([lane("a", { claude_status: "starting" })]), "none");
  assert.equal(reviewEnd([lane("a", { status_since: NOW - 20_000 })]), "none");
  assert.equal(reviewEnd([lane("a")]), "none");
  assert.equal(reviewEnd([lane("a", { pullRequest: null })]), "none");
});

test("a Review card ends as gone terminal_closed once Quay has listed its terminals and none holds its pull request, and not before", () => {
  assert.equal(reviewEnd([], { terminalLinks: [] }), "terminal_closed");
  assert.equal(reviewEnd([], { terminalLinks: [null, laneLink(580)] }), "terminal_closed");
  assert.equal(reviewEnd([]), "none");
  assert.equal(reviewEnd([], { terminalLinks: null }), "none");
  // A terminal the panel doesn't place in a project, such as one in a worktree not yet listed, still holds it.
  assert.equal(reviewEnd([], { terminalLinks: [laneLink()] }), "none");
  assert.equal(reviewEnd([lane("a")], { terminalLinks: [laneLink()] }), "none");
});

test("a hidden project, left out of the snapshot, offers no card, takes no open slot, and its cards are not judged gone while Quay lists its terminals", () => {
  // Beta, read and with an idle lane, is hidden: the caller leaves it out, but its terminal stays in terminalLinks.
  const beta = project([issue(9, ["ready-for-agent"], { url: "https://github.com/owner/beta/issues/9" })], { projectPath: "E:/beta", terminals: [lane("b", { project_path: "E:/beta/.worktrees/b" })] });
  const others = Array.from({ length: 10 }, (_, i) => project([issue(7, ["ready-for-agent"], { url: `https://github.com/owner/p${i}/issues/7` })], { projectPath: `E:/p${i}` }));
  const shownBefore = actionCards({ projects: [beta, ...others], now: NOW, newCardId: cardIds() });
  assert.deepEqual(shownBefore.cards.filter((c) => !c.open).map((c) => c.projectPath), ["E:/p8", "E:/p9"], "beta's two cards take two of the ten open slots");

  const hidden = actionCards({ projects: others, now: NOW + MIN, store: shownBefore.store, terminalLinks: [laneLink()] });
  assert.deepEqual(hidden.cards.filter((c) => c.projectPath === "E:/beta"), []);
  assert.equal(hidden.cards.every((c) => c.open), true, "the ten other projects' cards all start open");
  assert.deepEqual(hidden.events, [], "hiding writes nothing to the card record");
  assert.deepEqual(hidden.store.shown, shownBefore.store.shown, "beta's cards keep their shown records");

  const shownAgain = actionCards({ projects: [beta, ...others], now: NOW + 2 * MIN, store: hidden.store, terminalLinks: [laneLink()] });
  assert.deepEqual(shownAgain.events, [], "showing writes nothing either");
  assert.deepEqual(
    shownAgain.cards.filter((c) => c.projectPath === "E:/beta").map((c) => c.cardId),
    shownBefore.cards.filter((c) => c.projectPath === "E:/beta").map((c) => c.cardId),
  );
});

test("a card the operator ended writes no gone: a sent card's record goes silently on the same evidence, a reviewed one at once, and a dismissed one stays for its Undo", () => {
  const linked = actionCards({ projects: [{ ...readProject([]), terminals: [holding("x", 7)] }], now: NOW, store: shownStore(shownTicket(7, { sent: true })) });
  assert.deepEqual([linked.events, linked.store.shown], [[], []]);
  const merged = actionCards({ projects: [project([], { terminals: [readAs({ state: "MERGED" })] })], now: NOW, store: shownStore(shownReview({ sent: true })) });
  assert.deepEqual([merged.events, merged.store.shown], [[], []]);
  const sentNoEvidence = actionCards({ projects: [project([])], now: NOW, store: shownStore(shownTicket(7, { sent: true })) });
  assert.deepEqual(sentNoEvidence.store.shown.map((r) => r.number), [7]);
  const wasReviewed = actionCards({ projects: [project([], { terminals: [lane("a")] })], now: NOW, store: { ...shownStore(shownReview()), reviewed: [reviewed(574, SHA, NOW - MIN)] } });
  assert.deepEqual([wasReviewed.events, wasReviewed.store.shown], [[], []]);
  // Dismissed, then its terminal works again: the card leaves the dismissed list but keeps its record and its card_id.
  const store = { ...shownStore(shownReview()), dismissed: [dismissedReview(574, SHA)] };
  const working = actionCards({ projects: [project([], { terminals: [lane("a", { claude_status: "working" })] })], now: NOW, store });
  assert.deepEqual(working.events, []);
  assert.deepEqual(working.store.shown.map((r) => r.cardId), [ID1]);
  const restored = actionCards({ projects: [project([], { terminals: [lane("a")] })], now: NOW, store: { ...working.store, dismissed: [] }, newCardId: () => "other" });
  assert.deepEqual([restored.cards.map((c) => c.cardId), restored.events], [[ID1], []]);
});

test("a dismissed card carries its card_id, for the Undo and Restore lines; one dismissed before Quay kept shown cards has none", () => {
  const store = { ...shownStore(shownTicket(3)), dismissed: [dismissedTicket(3), dismissedTicket(5)] };
  const model = actionCards({ projects: [project([issue(3, ["ready-for-agent"]), issue(5, ["ready-for-agent"])])], now: NOW, store });
  assert.deepEqual(model.dismissed.map((d) => `#${d.key.number} ${d.cardId}`), [`#3 ${ID1}`, "#5 null"]);
});

test("a shown record is pruned like the other records: once its ticket leaves Ready to start, and kept 30 days and at most 500 while its subject is unread", () => {
  // Closed, or assigned to someone else: no gone reason fits, so the record goes without a line.
  const left = actionCards({ projects: [readProject([issue(9, [])])], now: NOW, store: shownStore(shownTicket(7)) });
  assert.deepEqual([left.events, left.store.shown], [[], []]);
  const stays = actionCards({ projects: [readProject([issue(7, [])])], now: NOW, store: shownStore(shownTicket(7)) });
  assert.deepEqual(stays.store.shown.map((r) => r.number), [7]);
  const aged = shownStore(shownTicket(1, { at: NOW - 30 * DAY }), shownReview({ at: NOW - 30 * DAY - 1 }), shownTicket(3, { at: NOW - 31 * DAY }));
  assert.deepEqual(actionCards({ projects: [], now: NOW, store: aged }).store.shown.map((r) => r.number), [1]);
  const many = shownStore(...Array.from({ length: 502 }, (_, i) => shownTicket(1000 + i, { at: NOW - (502 - i) * MIN })));
  const kept = actionCards({ projects: [], now: NOW, store: many }).store.shown.map((r) => r.number);
  assert.equal(kept.length, 500);
  assert.deepEqual([kept[0], kept[499]], [1002, 1501]);
});
